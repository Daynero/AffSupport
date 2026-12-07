-- A video's R2 copy turning ready wakes the route of what waits for it, at most once a second
-- (perf/catalog-many, 2026-12-07; coordinator: «копія ready → прохід створення/запуску»).
--
-- 20261226610000/620000 opened, on `ready`, the gates of the quick rows and running Launch
-- generations of the space that close within 15 s, then called the whole catalog updater's
-- invoker: one unthrottled pair of requests (the updater, and the recovery route when due) for
-- every copy, from inside the copy worker's own transaction. A batch whose eight copies turned
-- ready together sent sixteen; the quick rows went through the recovery route's one quick lane,
-- not the drain of 20261230310000 that spreads them over invocations; and nothing was woken for
-- a row that was already due and free (a wake lost before the copy was ready).
--
-- Now the trigger opens the same gates and then wakes only what waits:
-- - quick rows of the space due now (opened here or already due and free) → the drain, through
--   service_wake_quick_catalogs' fan-out wake (1 s apart);
-- - Launch generations opened here → service_wake_launch_recovery (2 s apart, only when the
--   listing has one);
-- - an update round of the space that waits (a spare is taken only once its public copy is
--   ready, 20261227200000) → the updater's invoker, as before.
-- A failure is a warning in the log, never the copy's failure.
--
-- Same trigger, same signature. Rollback: ROLLBACK.md.
begin;

create or replace function private.catalog_video_r2_ready_wakes_waiters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  opened_launches integer := 0;
begin
  begin
    update public.team_launch_generations
       set next_attempt_at = pg_catalog.clock_timestamp()
     where team_id = new.team_id
       and state = 'running'
       and next_attempt_at > pg_catalog.clock_timestamp()
       and next_attempt_at <= pg_catalog.clock_timestamp() + interval '15 seconds'
       and (lease_expires_at is null or lease_expires_at <= pg_catalog.clock_timestamp());
    get diagnostics opened_launches = row_count;
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters launches: % %', sqlstate, sqlerrm;
  end;
  begin
    update private.quick_catalog_rows
       set next_attempt_at = pg_catalog.clock_timestamp()
     where team_id = new.team_id
       and state in ('pending', 'running')
       and next_attempt_at > pg_catalog.clock_timestamp()
       and next_attempt_at <= pg_catalog.clock_timestamp() + interval '15 seconds'
       and (lease_until is null or lease_until <= pg_catalog.clock_timestamp());
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters quick rows: % %', sqlstate, sqlerrm;
  end;

  begin
    if exists (
      select 1 from private.quick_catalog_rows r
       where r.team_id = new.team_id
         and r.state in ('pending', 'running')
         and r.next_attempt_at <= pg_catalog.clock_timestamp()
         and (r.lease_until is null or r.lease_until <= pg_catalog.clock_timestamp())
    ) then
      perform public.service_wake_quick_catalogs(p_fan_out => true, p_invocations => 1);
    end if;
    if opened_launches > 0 then
      perform public.service_wake_launch_recovery();
    end if;
    if exists (
      select 1 from public.team_catalog_updater_items i
       where i.team_id = new.team_id
         and i.round_due_at is not null
         and (i.lease_expires_at is null or i.lease_expires_at <= pg_catalog.clock_timestamp())
    ) then
      perform private.invoke_catalog_updater_worker();
    end if;
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters wake: % %', sqlstate, sqlerrm;
  end;
  return null;
end
$$;
revoke all on function private.catalog_video_r2_ready_wakes_waiters() from public, anon, authenticated;

commit;
