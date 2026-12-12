-- Vady: the detector's own data is kept 14 days, not forever.
--
-- Owner decision 2026-12-12. Findings, subjects, the journal, the pass records and the digests
-- only grow; a pass every ten minutes writes a row and a journal line of its own. One daily job,
-- `soty-vady-retention` (03:17 UTC, the quiet hour of this database), calls
-- private.vady_retention(), which removes, in small batches:
--
--   private.vady_runs         the pass records older than 14 days (the pass itself still trims
--                             at 30 days; that line is now only a backstop and removes nothing)
--   public.vady_findings      findings the detector no longer sees (cleared_at set) for more than
--                             14 days, whatever their status: new, fixed, ignored alike. Their
--                             subjects go with them (on delete cascade)
--   private.vady_events       lines of the journal older than 14 days whose finding is gone (the
--                             foreign key had set it to null, also by the step above)
--   private.vady_digests      summaries of periods older than 14 days
--
-- Never removed: a finding that is open (cleared_at is null); one whose status is `later` while
-- the postponement has not run out; one an agent owes (`approved`, `in_progress`: the CLI lists them
-- even after they cleared, until the agent says `fixed`); the events the product
-- still reads without a finding: 'installed' and 'telegram_connected' for good, and every line
-- that carries a cost or a budget notice until the month before the current one begins, because
-- the month's model spend and the once-a-month budget notice are summed from them.
--
-- A finding that comes back after its row was removed (more than 14 days after it cleared) is a
-- new finding: first seen now, `new`, announced as new, with no reopened_count and no memory of
-- having been fixed or ignored. That is the price of the short memory.
--
-- Batches: 1 000 rows a statement taken by ctid with `for update skip locked`, at most 50
-- statements per table in a run (50 000 rows), so a backlog is eaten over several days and no
-- statement holds locks for long. Each table is its own subtransaction: one that fails (a lock
-- not obtained in 3 seconds) is told in the summary and does not stop the others. One journal line
-- of kind 'retention' with the counts is written per run; it is an event without a finding, so the
-- retention removes it after 14 days like the rest.
--
-- Additive: a function and a cron job. Rollback: ROLLBACK.md.
begin;

create function private.vady_retention(
  p_batch integer default 1000, p_max_batches integer default 50, p_now timestamptz default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  at_now constant timestamptz := coalesce(p_now, pg_catalog.clock_timestamp());
  keep constant interval := interval '14 days';
  batch constant integer := greatest(1, least(coalesce(p_batch, 1000), 5000));
  cap constant integer := greatest(1, least(coalesce(p_max_batches, 50), 500));
  month_before constant timestamptz :=
    (pg_catalog.date_trunc('month', at_now at time zone 'UTC') - interval '1 month') at time zone 'UTC';
  removed integer;
  total integer;
  runs_removed integer := 0;
  findings_removed integer := 0;
  events_removed integer := 0;
  digests_removed integer := 0;
  problems jsonb := '[]'::jsonb;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('soty-vady-retention', 0)) then
    return jsonb_build_object('skipped', true, 'reason', 'another_run');
  end if;
  perform pg_catalog.set_config('lock_timeout', '3s', true);

  begin
    total := 0;
    for i in 1..cap loop
      delete from private.vady_runs as r where r.ctid in (
        select o.ctid from private.vady_runs as o where o.at < at_now - keep
        limit batch for update skip locked);
      get diagnostics removed = row_count;
      total := total + removed;
      exit when removed < batch;
    end loop;
    runs_removed := total;
  exception when others then
    problems := problems || jsonb_build_object('table', 'vady_runs', 'sqlstate', sqlstate);
  end;

  begin
    total := 0;
    for i in 1..cap loop
      delete from public.vady_findings as f where f.ctid in (
        select o.ctid from public.vady_findings as o
        where o.cleared_at is not null and o.cleared_at < at_now - keep
          and o.status not in ('approved', 'in_progress')
          and not (o.status = 'later' and (o.later_until is null or o.later_until > at_now))
        limit batch for update skip locked);
      get diagnostics removed = row_count;
      total := total + removed;
      exit when removed < batch;
    end loop;
    findings_removed := total;
  exception when others then
    problems := problems || jsonb_build_object('table', 'vady_findings', 'sqlstate', sqlstate);
  end;

  begin
    total := 0;
    for i in 1..cap loop
      delete from private.vady_events as e where e.ctid in (
        select o.ctid from private.vady_events as o
        where o.finding_id is null and o.at < at_now - keep
          and o.kind not in ('installed', 'telegram_connected')
          and (o.at < month_before or (o.cost_usd is null and o.kind not like 'budget\_%'))
        limit batch for update skip locked);
      get diagnostics removed = row_count;
      total := total + removed;
      exit when removed < batch;
    end loop;
    events_removed := total;
  exception when others then
    problems := problems || jsonb_build_object('table', 'vady_events', 'sqlstate', sqlstate);
  end;

  begin
    total := 0;
    for i in 1..cap loop
      delete from private.vady_digests as d where d.ctid in (
        select o.ctid from private.vady_digests as o
        where o.period < ((at_now at time zone 'Europe/Kyiv')::date - 14)
        limit batch for update skip locked);
      get diagnostics removed = row_count;
      total := total + removed;
      exit when removed < batch;
    end loop;
    digests_removed := total;
  exception when others then
    problems := problems || jsonb_build_object('table', 'vady_digests', 'sqlstate', sqlstate);
  end;

  insert into private.vady_events (at, kind, detail)
    values (at_now, 'retention', jsonb_build_object(
      'runs', runs_removed, 'findings', findings_removed, 'events', events_removed,
      'digests', digests_removed, 'problems', problems));
  return jsonb_build_object('skipped', false, 'runs', runs_removed, 'findings', findings_removed,
    'events', events_removed, 'digests', digests_removed, 'problems', problems);
end;
$$;
revoke all on function private.vady_retention(integer, integer, timestamptz)
  from public, anon, authenticated, service_role;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-vady-retention') then
      perform cron.unschedule('soty-vady-retention');
    end if;
    perform cron.schedule('soty-vady-retention', '17 3 * * *',
      $job$set statement_timeout = '60s'; select private.vady_retention()$job$);
  end if;
end $cron$;

commit;
