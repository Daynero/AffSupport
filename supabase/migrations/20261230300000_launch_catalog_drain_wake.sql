-- A bulk launch's catalogs go on pass after pass, not three a minute (perf/catalog-many,
-- 2026-12-07).
--
-- `/launches/recover` listed three due Launch catalogs (service_list_launch_catalog_recovery,
-- p_limit 3), made them one after another and ended. Nothing woke a pass for the fourth: a bulk
-- launch of twelve catalogs made three, waited for the per-minute cron, made three more, and so
-- on — about four minutes of idle around a minute of work. The route now makes several at once
-- and keeps taking due ones while its time lasts (drive-ops runLaunchCatalogRecovery); when it
-- stops with work left (out of time, or a generation yielded the invocation's CPU) it calls
-- `service_wake_launch_recovery`, which wakes the recovery route at once through the dispatch
-- the other hand-offs use (private.wake_launch_recovery, 20261226920000).
--
-- The wake fires only when a Launch catalog is due now, and at most once per 2 s, so passes
-- ending together never fan out and an empty queue cannot spin. Best effort: the minute cron is
-- still the fallback.
--
-- `p_fan_out`: a pass whose first listing holds more due catalogs than its lanes asks for a
-- second pass beside it, so twelve catalogs are not three lanes' worth of turns. That wake is
-- refused while six generations already run under a live lease (each catalog is checkpoints,
-- picture draws and sheet rows on one database); the passes running then take the rest as
-- their lanes free up.
--
-- `p_accepted`: a Launch was just accepted. Production, 14 days to 2026-12-07: the executor
-- started p50 31 s, p90 62 s after acceptance (142 Drive launches, 40 % of the median launch) —
-- the per-minute cron's wait, since nothing else woke the route for a Drive launch or an R2 one
-- with re-stitch — and a Drive launch's re-stitch set is only made once it starts. drive-ops now
-- wakes the route as it accepts one. Acceptances are one per click, so this wake skips the 2 s
-- throttle (a burst must not leave the second one to the cron).
--
-- Additive: a new table and a new function; nothing existing changes. Rollback: ROLLBACK.md.
begin;

-- When each kind of wake last fired, for its throttle (keyed: 20261230310000 adds its own).
create table private.recovery_route_wakes (
  route text primary key check (route ~ '^[a-z-]{1,40}$'),
  woken_at timestamptz not null
);
revoke all on table private.recovery_route_wakes from public, anon, authenticated;

create function public.service_wake_launch_recovery(
  p_fan_out boolean default false,
  p_accepted boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if pg_catalog.jsonb_array_length(public.service_list_launch_catalog_recovery(1)) = 0 then
    return false;
  end if;
  if coalesce(p_fan_out, false) and (
    select pg_catalog.count(*) from public.team_launch_generations g
     where g.state = 'running' and g.lease_expires_at > pg_catalog.clock_timestamp()
  ) >= 6 then
    return false;
  end if;
  if coalesce(p_accepted, false) then
    perform private.wake_launch_recovery();
    return true;
  end if;
  -- Stamped at the update, not the statement (a caller queued behind the row lock would write
  -- a time already past the window); the plain read keeps a crowd off the row lock.
  if exists (
    select 1 from private.recovery_route_wakes w
     where w.route = 'launch' and w.woken_at > pg_catalog.clock_timestamp() - interval '2 seconds'
  ) then
    return false;
  end if;
  insert into private.recovery_route_wakes as w (route, woken_at)
  values ('launch', pg_catalog.clock_timestamp())
  on conflict (route) do update set woken_at = pg_catalog.clock_timestamp()
   where w.woken_at <= pg_catalog.clock_timestamp() - interval '2 seconds';
  if not found then
    return false;
  end if;
  perform private.wake_launch_recovery();
  return true;
end;
$$;
revoke all on function public.service_wake_launch_recovery(boolean, boolean) from public, anon, authenticated;
grant execute on function public.service_wake_launch_recovery(boolean, boolean) to service_role;

commit;
