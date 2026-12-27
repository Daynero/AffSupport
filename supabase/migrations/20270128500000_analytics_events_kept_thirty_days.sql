-- analytics_events is kept 30 days, not 90, and the nightly clean-up works in bounded portions.
--
-- Owner's decision 2026-12-21 (after the 16:50–17:40 Kyiv incident, when the analytics reads were the
-- heaviest on the prod disk). The table is 2.2 million rows, 1.2 GB with 0.65 GB of indexes, and grows
-- by about 25 000 rows a day; 574 000 of them (a quarter) are older than 30 days. The daily totals of
-- every day removed are kept (`public.analytics_daily_events`, `public.analytics_daily_tool_outcomes`;
-- `private.analytics_daily_materialized` records which days are written) as before; only the events go.
--
-- `private.purge_analytics_events` is 20261124100000 with three changes, nothing else:
--   * the default is 30 days (the job passes it explicitly);
--   * one call counts at most 10 days and deletes at most 20 000 events (`soty.analytics_purge_batch`
--     lowers it for a test), so the first nights work through the 574 000 in portions instead of one
--     transaction, and a failing portion costs one portion;
--   * the days to count are found from the oldest event on, one index read each, instead of a
--     `distinct` over every old event on each call.
-- The agent journal stays at 30 days as it was. Its delete runs in every call, and nothing indexed
-- `recorded_at` alone, so each of the 36 calls a night would read all of the 264 MB table: this adds
-- that index (about 30 MB), and the delete becomes a range read.
--
-- The job runs every five minutes from 02:00 to 04:55 Kyiv (00:00–02:55 UTC): 36 portions, 720 000
-- events, then it finds nothing and costs a few index reads. A second job vacuums the table at 05:10
-- Kyiv so the space is reused; the files on the disk do not shrink, the growth stops.
-- Forward-only; ROLLBACK.md names the reverse steps.
create index if not exists agent_journal_records_recorded_at_ix
  on public.agent_journal_records (recorded_at);

create or replace function private.purge_analytics_events(p_keep_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep integer := coalesce(p_keep_days, 30);
  v_batch integer := least(greatest(coalesce(
    nullif(pg_catalog.current_setting('soty.analytics_purge_batch', true), '')::integer, 20000), 1), 100000);
  v_max_days constant integer := 10;
  v_cutoff_day date;
  v_cutoff timestamptz;
  v_from timestamptz;
  v_day date;
  v_days integer := 0;
  v_deleted bigint := 0;
  v_deleted_journal bigint := 0;
begin
  if v_keep < 1 then
    raise exception 'keep_days must be at least 1' using errcode = '22023';
  end if;

  -- Whole UTC days: the day the cutoff falls in is still kept in full.
  v_cutoff_day := ((pg_catalog.now() - pg_catalog.make_interval(days => v_keep))
    at time zone 'UTC')::date;
  v_cutoff := (v_cutoff_day::timestamp) at time zone 'UTC';

  -- The oldest day that has events and is not yet final, and the next ones, up to v_max_days.
  v_from := '-infinity'::timestamptz;
  while v_days < v_max_days loop
    select (pg_catalog.min(e.created_at) at time zone 'UTC')::date into v_day
    from public.analytics_events as e
    where e.created_at >= v_from and e.created_at < v_cutoff;
    exit when v_day is null;
    v_from := ((v_day + 1)::timestamp) at time zone 'UTC';
    continue when exists (select 1 from private.analytics_daily_materialized m where m.day = v_day);
    perform private.materialize_analytics_daily(v_day);
    v_days := v_days + 1;
  end loop;

  -- Delete only what has been counted, oldest first, one portion. If a materialization above failed
  -- the whole call rolls back and nothing is lost.
  -- `= any (array (...))` fixes the order of work: the portion is picked first, then each row is
  -- found by its key, never a hash over the whole table.
  delete from public.analytics_events as d
  where d.id = any (array (
    select e.id from public.analytics_events as e
    where e.created_at < v_cutoff
      and exists (
        select 1 from private.analytics_daily_materialized m
        where m.day = (e.created_at at time zone 'UTC')::date
      )
    order by e.created_at
    limit v_batch));
  get diagnostics v_deleted = row_count;

  -- 033 FR-004: the agent journal lives 30 days, independent of keep_days,
  -- and has no aggregate to keep.
  delete from public.agent_journal_records as j
  where j.recorded_at < pg_catalog.now() - interval '30 days';
  get diagnostics v_deleted_journal = row_count;

  return pg_catalog.jsonb_build_object(
    'keep_days', v_keep,
    'cutoff', v_cutoff,
    'materialized_days', v_days,
    'deleted_events', v_deleted,
    'deleted_journal_records', v_deleted_journal);
end;
$$;

revoke all on function private.purge_analytics_events(integer)
  from public, anon, authenticated, service_role;

comment on function private.purge_analytics_events(integer) is
  'Materializes up to 10 complete days older than keep_days (default 30) that are not yet final, then deletes up to 20 000 events of final days, oldest first; also deletes agent journal records older than 30 days. Returns counts.';

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'analytics-retention',
      '*/5 0-2 * * *',
      $cron$select private.purge_analytics_events(30)$cron$
    );
    perform cron.schedule(
      'analytics-retention-vacuum',
      '10 3 * * *',
      $cron$vacuum (analyze) public.analytics_events$cron$
    );
  end if;
end
$$;

notify pgrst, 'reload schema';
