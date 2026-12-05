-- Quick catalogs: no row waits for the minute cron (next, 2026-12-05).
--
-- 8 × 2 500 products on next 20f6405e: rows 1–6 ready at 20–85 s, ~12 s each, then row 7 ran
-- from 85 to 280 s and row 8 from 280 to 290 s. A row left at the end of a request's drain —
-- claimed late, waiting for its turn, or held by a request that ended — had nothing to take it
-- up but the per-minute cron, and one held under a lease waited out the lease (180 s).
--
-- 1. The claim tells a budgeted caller when the next waiting row of its scope is due
--    (`nextDueInMs`), so a drain sleeps until then instead of leaving.
-- 2. `service_wake_quick_catalogs` wakes the recovery route at once (private.wake_launch_recovery,
--    the dispatch launches already use) when a row is claimable now or within 20 s. A drain
--    calls it as it ends; the woken request drains in turn, so a batch goes on request after
--    request without the cron. At most one wake per 5 s, so drains ending together never fan
--    out, and none when nothing is near due, so it cannot spin.
--
-- Additive: the claim keeps its signature and both answer shapes (20261229100000).
begin;

create or replace function public.service_claim_quick_catalog_rows(
  p_owner uuid,
  p_limit integer,
  p_attempt uuid default null,
  p_product_budget integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt jsonb;
  in_flight bigint := 0;
  taken integer := 0;
  deferred integer := 0;
  products integer;
  candidate record;
  picked jsonb := '[]'::jsonb;
  next_due bigint;
begin
  if p_owner is null or p_limit is null or p_limit not between 1 and 4
     or (p_product_budget is not null and p_product_budget < 1) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.quick_catalog_rows r
    set state = 'failed', error_code = coalesce(r.error_code, 'LAUNCH_RESULT_UNCERTAIN'),
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where r.state in ('pending', 'running') and r.claims >= 24 and r.canceled_at is null
      and (r.lease_until is null or r.lease_until <= clock_timestamp());
  update private.quick_catalog_rows r
    set state = 'canceled', lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    from private.quick_catalog_attempts a
    where a.id = r.attempt_id and (a.canceled_at is not null or r.canceled_at is not null)
      and r.state in ('pending', 'running')
      and (r.lease_until is null or r.lease_until <= clock_timestamp());

  if p_product_budget is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('quick-catalog-claim-budget', 0));
    select coalesce(sum(private.quick_catalog_row_products(r.request)), 0) into in_flight
      from private.quick_catalog_rows r
     where r.state = 'running' and r.lease_owner is not null
       and r.lease_until > clock_timestamp();
  end if;

  for candidate in
    select r.attempt_id, r.ordinal, r.request
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id
     where a.canceled_at is null and r.canceled_at is null
       and (p_attempt is null or a.id = p_attempt)
       and r.state in ('pending', 'running')
       and r.next_attempt_at <= clock_timestamp()
       and (r.lease_until is null or r.lease_until <= clock_timestamp())
     order by r.next_attempt_at, r.attempt_id, r.ordinal
     for update of r skip locked
  loop
    exit when taken >= p_limit;
    if p_product_budget is not null then
      products := private.quick_catalog_row_products(candidate.request);
      -- A row larger than the whole budget runs alone; any other waits for room.
      if in_flight > 0 and in_flight + products > p_product_budget then
        deferred := deferred + 1;
        continue;
      end if;
      in_flight := in_flight + products;
    end if;
    picked := picked || jsonb_build_object('attemptId', candidate.attempt_id, 'ordinal', candidate.ordinal);
    taken := taken + 1;
  end loop;

  with claimed as (
      update private.quick_catalog_rows r
      set state = 'running', claims = claims + 1, updated_at = clock_timestamp(),
          lease_owner = p_owner, lease_until = clock_timestamp() + interval '180 seconds'
      from jsonb_to_recordset(picked) as due("attemptId" uuid, ordinal integer)
      where r.attempt_id = due."attemptId" and r.ordinal = due.ordinal
      returning r.*
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'attemptId', c.attempt_id, 'ordinal', c.ordinal, 'actorId', a.actor_id,
      'request', c.request || jsonb_build_object('idempotencyKey', 'product-catalog:' || c.child_key)
    )), '[]'::jsonb) into receipt
    from claimed c join private.quick_catalog_attempts a on a.id = c.attempt_id;

  if p_product_budget is null then
    return receipt;
  end if;
  -- When the next row that is waiting (copies, variations, a pool draw's turn) is due again, so
  -- the drain can be there for it instead of leaving it to the minute cron.
  select ceil(extract(epoch from min(r.next_attempt_at) - clock_timestamp()) * 1000)::bigint
    into next_due
    from private.quick_catalog_rows r
    join private.quick_catalog_attempts a on a.id = r.attempt_id
   where a.canceled_at is null and r.canceled_at is null
     and (p_attempt is null or a.id = p_attempt)
     and r.state in ('pending', 'running')
     and r.next_attempt_at > clock_timestamp()
     and (r.lease_until is null or r.lease_until <= clock_timestamp());
  return jsonb_build_object('rows', receipt, 'deferred', deferred, 'nextDueInMs', next_due);
end;
$$;

revoke all on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer)
  to service_role;

create table private.quick_catalog_wakes (
  singleton boolean primary key default true check (singleton),
  woken_at timestamptz not null
);
revoke all on table private.quick_catalog_wakes from public, anon, authenticated;

create function public.service_wake_quick_catalogs()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id
     where a.canceled_at is null and r.canceled_at is null
       and r.state in ('pending', 'running')
       and r.next_attempt_at <= clock_timestamp() + interval '20 seconds'
       and (r.lease_until is null or r.lease_until <= clock_timestamp())
  ) then
    return false;
  end if;
  insert into private.quick_catalog_wakes as w (singleton, woken_at)
  values (true, clock_timestamp())
  on conflict (singleton) do update set woken_at = excluded.woken_at
   where w.woken_at <= clock_timestamp() - interval '5 seconds';
  if not found then
    return false;
  end if;
  perform private.wake_launch_recovery();
  return true;
end;
$$;
revoke all on function public.service_wake_quick_catalogs() from public, anon, authenticated;
grant execute on function public.service_wake_quick_catalogs() to service_role;

commit;
