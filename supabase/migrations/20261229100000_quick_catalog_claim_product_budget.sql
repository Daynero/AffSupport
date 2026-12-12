-- Quick catalogs claim within a budget of products in flight (owner, 2026-12-05: «abc роби,
-- базу не збільшуємо»).
--
-- next, 2026-12-05: eight 2 500-product catalogs took 2.5–10+ minutes each. Eight lanes
-- (20261227500000's drain) each rewrote a ~12 MB checkpoint, 5–8 s a write, on one Small
-- database and one Edge invocation's CPU: retries, three attempts on several rows, and
-- GLOBAL_IMAGE_POOL_UNAVAILABLE refusals. A 1 000-product catalog is ~20 s of work.
--
-- A claimer may now pass p_product_budget: a row is claimed only while the products of every
-- row under a live lease, across every invocation, plus its own stay within the budget. A row
-- larger than the budget still runs, alone. Rows that are due but held back are counted, so a
-- lane knows to wait rather than leave. Claims are serialized by one advisory lock: they are a
-- few milliseconds each, and two claimers reading the same total would both overrun it.
--
-- Without p_product_budget nothing changes, and the answer keeps its old shape (an array), so
-- an Edge function deployed before this migration keeps working. The new shape — an object
-- {rows, deferred} — is returned only to a caller that passes the budget.
begin;

-- What a row weighs against the budget: its products, never less than one.
create or replace function private.quick_catalog_row_products(p_request jsonb)
returns integer language sql immutable set search_path = '' as $$
  select greatest(1, least(100000,
    case when jsonb_typeof(p_request->'productCount') = 'number'
         then floor((p_request->>'productCount')::numeric)::integer else 1 end));
$$;
revoke all on function private.quick_catalog_row_products(jsonb) from public, anon, authenticated;

drop function if exists public.service_claim_quick_catalog_rows(uuid, integer, uuid);

create function public.service_claim_quick_catalog_rows(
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
  return jsonb_build_object('rows', receipt, 'deferred', deferred);
end;
$$;

revoke all on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer)
  to service_role;

commit;
