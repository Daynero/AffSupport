-- A video's R2 copy turning ready wakes the Launch that waits for it (perf/catalog-many,
-- 2026-12-07; perf-bench on beta, 782664f3: copies ready at 177.7 and 206.4 s, Launch passes at
-- 197.1 and 225.9 s, 19.5 s each; 0.4 s before the branch).
--
-- 20261230350000 opened only `running` generations, as 20261226620000 did. A Launch waiting for
-- its videos parks through service_wait_launch_catalog_video as `accepted`/`catalog_planning`
-- (+15 s), so it was never opened and the Launch route never woken: the pass came from the
-- 10 s safety net (20261230340000) once the park was 10 s overdue. Before 350000 the updater's
-- invoker ran on every copy and covered it by chance.
--
-- Now:
-- - `accepted` and `running` generations of the space that come due within 15 s are made due
--   now (an `interrupted` one keeps its back-off: a copy is not what it waits for);
-- - the Launch route is woken when one was opened, or one is already due and free (a wake lost
--   before the copy was ready; not one left for 10 minutes, as the safety net), as the quick
--   rows are;
-- - the 2 s throttle of the route is read first, so a batch of copies turning ready together
--   does not list the recovery queue for each.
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
       and state in ('accepted', 'running')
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
    if (
      opened_launches > 0
      or exists (
        select 1 from public.team_launch_generations g
         where g.team_id = new.team_id
           and g.state in ('accepted', 'running')
           and g.next_attempt_at <= pg_catalog.clock_timestamp()
           and g.next_attempt_at > pg_catalog.clock_timestamp() - interval '10 minutes'
           and (g.lease_expires_at is null or g.lease_expires_at <= pg_catalog.clock_timestamp())
      )
    ) and not exists (
      select 1 from private.recovery_route_wakes w
       where w.route = 'launch' and w.woken_at > pg_catalog.clock_timestamp() - interval '2 seconds'
    ) then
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
