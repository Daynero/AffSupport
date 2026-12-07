-- Quick catalogs are made by several Edge invocations at once, and a hand-off wakes only them
-- (perf/catalog-many, 2026-12-07).
--
-- Production, 14 days to 2026-12-07: batches of 2–8 quick catalogs ran ~2× in parallel, an
-- 8-row batch took p50 207 s. Every row of a batch ran in the one invocation that admitted it
-- (8 lanes sharing its CPU and memory), and every hand-off went through `/launches/recover`,
-- which made Launch catalogs and creations first and gave the quick drain 30 s.
--
-- 1. The claim takes `p_room`: products the calling invocation may still take on. A row larger
--    than the room, but within the products budget, is left for another invocation and counted
--    in `roomDeferred`, so the caller knows to fan out instead of waiting. A caller holding nothing passes no room: a big row
--    always runs, alone in its invocation. The products-in-flight budget across every
--    invocation stays as it was (20261229100000). The answer also counts `dueLeft`: due rows
--    the call left within that budget. An invocation whose lanes are all busy hands them to
--    another one instead of making them wait for a lane: on beta, rows of one invocation share
--    its CPU (quick-10: 8 rows of 100 products took 16–19 s each, 2 at once 5 s, one of 2 000
--    alone 4.5 s), so a row's cost is the invocation's crowd, not its products.
-- 2. `service_wake_quick_catalogs` wakes drive-ops `/quick-catalogs/drain`, a route that only
--    drains quick catalogs in the background with the full drain budget, instead of the whole
--    recovery route. With `p_fan_out` it is more invocations beside a full one
--    (`p_invocations`, 1–4), at most once a second; a hand-off keeps its 5 s throttle. The per-minute cron still reaches the quick
--    drain through `/launches/recover`.
--
-- The claim keeps both answer shapes; an Edge function without `p_room` is answered as before.
-- Deploy the drive-ops function first: until it has the route, a wake reaches nothing and the
-- per-minute cron takes the rows, as before 20261229110000. Rollback: ROLLBACK.md.
begin;

drop function if exists public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer);

create function public.service_claim_quick_catalog_rows(
  p_owner uuid,
  p_limit integer,
  p_attempt uuid default null,
  p_product_budget integer default null,
  p_room integer default null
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
  room_deferred integer := 0;
  room bigint := p_room;
  due_left integer := 0;
  products integer;
  candidate record;
  picked jsonb := '[]'::jsonb;
  next_due bigint;
begin
  if p_owner is null or p_limit is null or p_limit not between 1 and 4
     or (p_product_budget is not null and p_product_budget < 1)
     or (p_room is not null and p_room < 0) then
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
    products := private.quick_catalog_row_products(candidate.request);
    -- A row larger than the whole budget runs alone; any other waits for room. First, so a row
    -- no invocation may take now is never a reason to wake another one.
    if p_product_budget is not null and in_flight > 0 and in_flight + products > p_product_budget then
      deferred := deferred + 1;
      continue;
    end if;
    -- Fits the budget, not what this invocation still holds: another invocation takes it.
    if room is not null and products > room then
      room_deferred := room_deferred + 1;
      -- Nothing fits an invocation with no room left, and one such row is enough to fan out:
      -- a full invocation's lanes ask every 2 s and must not lock the whole queue each time.
      exit when room < 1;
      continue;
    end if;
    if p_product_budget is not null then
      in_flight := in_flight + products;
    end if;
    if room is not null then
      room := room - products;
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
  -- Due rows this call left, as far as the products budget reaches, the next eight at most (a
  -- plain read: the rows taken above are leased by now). Past the caller's lanes they are another
  -- invocation's to start now rather than when a lane frees (quick-10 on beta, 2026-12-07: rows 9
  -- and 10 of 10 waited 16 s). Eight, not all: the caller only asks whether any are left, and
  -- this runs under the claim's lock (all of a 1 000-row queue: 718 → 118 claims/s).
  select pg_catalog.count(*) into due_left
    from (
      select pg_catalog.sum(next_rows.products) over (order by next_rows.position) as running
        from (
          select private.quick_catalog_row_products(r.request) as products,
                 pg_catalog.row_number() over (order by r.next_attempt_at, r.attempt_id, r.ordinal) as position
            from private.quick_catalog_rows r
            join private.quick_catalog_attempts a on a.id = r.attempt_id
           where a.canceled_at is null and r.canceled_at is null
             and (p_attempt is null or a.id = p_attempt)
             and r.state in ('pending', 'running')
             and r.next_attempt_at <= clock_timestamp()
             and (r.lease_until is null or r.lease_until <= clock_timestamp())
           order by r.next_attempt_at, r.attempt_id, r.ordinal
           limit 8
        ) next_rows
    ) due
   where in_flight + due.running <= p_product_budget;
  return jsonb_build_object('rows', receipt, 'deferred', deferred, 'roomDeferred', room_deferred,
    'dueLeft', due_left, 'nextDueInMs', next_due);
end;
$$;

revoke all on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer, integer)
  to service_role;

-- The quick drain route of drive-ops, from the same vault entries every other dispatch reads.
create function private.wake_quick_catalog_drain()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare endpoint text; worker_secret text; drain_endpoint text;
begin
  select private.catalog_updater_endpoint(secret.decrypted_secret) into endpoint
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then return; end if;
  drain_endpoint := regexp_replace(endpoint, '/catalog-updater$', '/drive-ops/quick-catalogs/drain');
  if drain_endpoint = endpoint then return; end if;
  perform net.http_post(
    url := drain_endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json', 'x-catalog-sync-secret', worker_secret),
    body := '{}'::jsonb, timeout_milliseconds := 10000
  );
exception when others then
  -- The per-minute pass takes the rows up; a failed dispatch never undoes the caller.
  null;
end $$;
revoke all on function private.wake_quick_catalog_drain() from public, anon, authenticated, service_role;

drop function if exists public.service_wake_quick_catalogs();

create function public.service_wake_quick_catalogs(
  p_fan_out boolean default false,
  p_invocations integer default 1
)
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
  -- The throttle stamps the time of the update, not of the statement: a caller that queued
  -- behind the row lock would otherwise write a time already past the window, and the next one
  -- in the queue would wake again (measured: 64 callers, 12 wakes in 6 s, 3 ms apart). The
  -- plain read first keeps a crowd of lanes off the row lock while a wake is fresh.
  if coalesce(p_fan_out, false) then
    if exists (
      select 1 from private.recovery_route_wakes w
       where w.route = 'quick-fan-out' and w.woken_at > clock_timestamp() - interval '1 second'
    ) then
      return false;
    end if;
    insert into private.recovery_route_wakes as w (route, woken_at)
    values ('quick-fan-out', clock_timestamp())
    on conflict (route) do update set woken_at = clock_timestamp()
     where w.woken_at <= clock_timestamp() - interval '1 second';
  else
    if exists (
      select 1 from private.quick_catalog_wakes w
       where w.woken_at > clock_timestamp() - interval '5 seconds'
    ) then
      return false;
    end if;
    insert into private.quick_catalog_wakes as w (singleton, woken_at)
    values (true, clock_timestamp())
    on conflict (singleton) do update set woken_at = clock_timestamp()
     where w.woken_at <= clock_timestamp() - interval '5 seconds';
  end if;
  if not found then
    return false;
  end if;
  -- A fan-out asks for as many invocations as the rows it saw left need (at most four): one a
  -- second would start ten rows over several seconds, since every other full invocation's
  -- fan-out in that second is refused.
  for i in 1 .. case when coalesce(p_fan_out, false)
                     then least(greatest(coalesce(p_invocations, 1), 1), 4)
                     else 1 end loop
    perform private.wake_quick_catalog_drain();
  end loop;
  return true;
end;
$$;
revoke all on function public.service_wake_quick_catalogs(boolean, integer)
  from public, anon, authenticated;
grant execute on function public.service_wake_quick_catalogs(boolean, integer) to service_role;

commit;
