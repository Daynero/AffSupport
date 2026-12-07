-- Every 10 s, due catalog work that nothing is doing is woken (perf/catalog-many, 2026-12-07;
-- launch pipeline map #6).
--
-- Each stage now wakes the next one (20261230300000–330000), but a wake can still be lost: the
-- pg_net request fails, the woken invocation dies before it claims, a lease runs out under a
-- dead invocation. The only net under that was the per-minute cron (`wishly-catalog-updater`),
-- so a lost wake cost up to 60 s. This adds a light cron every 10 s that only looks and wakes;
-- the heavy updater stays at one minute.
--
-- It wakes only work that waited, so it never doubles the passes that are running:
-- - Catalog update rounds (R2 and Drive): a schedule that came due within the last 10 min (only
--   an updater tick opens its round), or a round due and free for 5 s, while fewer than 12
--   rounds hold a lease (the claim's own cap); not a round whose video is being re-stitched,
--   which the landed copy wakes. The wake is the updater's own invoker, which
--   also sends the recovery route when that is due; the launch branch below then stays quiet.
--   Before, rounds scheduled for one moment started at the next minute's tick (0–60 s late),
--   and a round whose retry or restitch came due mid-minute waited the same.
-- - Quick catalogs: a row due for 5 s and unclaimed while no quick row runs. A drain that is
--   running claims a due row within its 2 s poll or hands it on as it ends; when none runs,
--   nobody else will. The wake is the drain hand-off (service_wake_quick_catalogs, 5 s apart).
-- - Launch catalogs: a generation free and due for 10 s, the recovery listing not empty, and
--   fewer than six generations at work (the fan-out cap of 20261230300000). Only waits of up
--   to 10 min: a generation due for longer is not a lost wake but one the route cannot move,
--   and it keeps the per-minute cadence instead of waking the route every 10 s.
--
-- Cost: partial-index probes and, only while something is due, a count or a listing of one row.
-- Measured on beta Postgres (5 000 updater items, 2 000 generations, 1 000 quick rows): 0.15–2 ms
-- a call, 5–6 ms with the cron's own connection.
--
-- Its history: 8 640 rows a day in cron.job_run_details (prod 2026-12-07: ~30 200 a day from
-- 34 jobs, ~250 bytes a row, 204 000 rows / 48 MB held at seven days by
-- soty-cron-history-retention, 20261202110000, which can delete 144 000 a day). This job adds
-- ~2 MB a day and ~60 000 rows / ~15 MB to the steady state; the retention keeps 3.7x headroom.
-- Rollback: ROLLBACK.md.
begin;

create function private.recovery_safety_net()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  woke text[] := '{}';
begin
  -- now(), not clock_timestamp(): a stable bound lets each probe use its partial index (a volatile
  -- one scans the table). The cron runs every call in a transaction of its own.
  if exists (
       select 1 from public.team_catalog_updater_items i
        where i.update_interval is not null and i.round_due_at is null
          and not i.reconciliation_required
          and i.next_run_at <= pg_catalog.now()
          and i.next_run_at > pg_catalog.now() - interval '10 minutes'
     )
     or exists (
       select 1 from public.team_catalog_updater_items i
        where i.round_due_at is not null and not i.reconciliation_required
          and i.next_attempt_at <= pg_catalog.now() - interval '5 seconds'
          and i.next_attempt_at > pg_catalog.now() - interval '10 minutes'
          and (i.lease_expires_at is null or i.lease_expires_at <= pg_catalog.now())
          -- A round whose video is being re-stitched waits for it; the landed copy wakes the
          -- updater itself (service_record_restitch_output).
          and not exists (
            select 1 from private.catalog_restitch_jobs job
             where job.catalog_material_id = i.catalog_material_id
          )
     ) then
    if (
      select pg_catalog.count(*) from public.team_catalog_updater_items i
       where i.lease_expires_at > pg_catalog.now()
    ) < 12 then
      perform private.invoke_catalog_updater_worker();
      woke := woke || 'updater'::text;
    end if;
  end if;

  if not exists (
       select 1 from private.quick_catalog_rows r
        where r.state = 'running' and r.lease_until > pg_catalog.now()
     )
     and exists (
       select 1
         from private.quick_catalog_rows r
         join private.quick_catalog_attempts a on a.id = r.attempt_id
        where a.canceled_at is null and r.canceled_at is null
          and r.state in ('pending', 'running')
          and r.next_attempt_at <= pg_catalog.now() - interval '5 seconds'
          and (r.lease_until is null
               or r.lease_until <= pg_catalog.now() - interval '5 seconds')
     ) then
    if public.service_wake_quick_catalogs() then
      woke := woke || 'quick'::text;
    end if;
  end if;

  -- The index probe first; the listing (permissions, the Launch's configuration) only after it.
  if not ('updater' = any (woke))
     and exists (
       select 1 from public.team_launch_generations g
        where g.state in ('accepted', 'running', 'interrupted')
          and (g.lease_expires_at is null or g.lease_expires_at <= pg_catalog.now())
          and coalesce(g.next_attempt_at, g.created_at)
              <= pg_catalog.now() - interval '10 seconds'
          and coalesce(g.next_attempt_at, g.created_at)
              > pg_catalog.now() - interval '10 minutes'
     ) then
    if (
      select pg_catalog.count(*) from public.team_launch_generations g
       where g.state in ('accepted', 'running', 'interrupted')
         and g.lease_expires_at > pg_catalog.now()
    ) < 6 then
      if pg_catalog.jsonb_array_length(public.service_list_launch_catalog_recovery(1)) > 0 then
        perform private.wake_launch_recovery();
        woke := woke || 'launch'::text;
      end if;
    end if;
  end if;

  return pg_catalog.array_to_string(woke, ' ');
end;
$$;
revoke all on function private.recovery_safety_net() from public, anon, authenticated, service_role;

select cron.schedule(
  'soty-recovery-safety-net',
  '10 seconds',
  $cron$select private.recovery_safety_net()$cron$
);

commit;
