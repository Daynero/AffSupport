-- Vady: the detector now passes every 10 minutes, the heartbeat every 30.
--
-- Owner decision 2026-12-12: the detector's own load (a pass every 5 minutes reads a dozen
-- analytics projections) is more than the findings need. Nothing a person acts on is faster than
-- ten minutes: the most sensitive thresholds of the checks are 10-15 minutes.
--
--   soty-vady-checks     */5  -> */10   private.vady_run_pass(), 30 s statement timeout as before
--   soty-vady-heartbeat  */15 -> */30   private.vady_heartbeat_pass(), 15 s statement timeout
--   vady.detector_stale  silent after 20 -> 30 minutes without a recorded pass: three missed
--                        passes (it was four). One missed pass (20 minutes between two) is not an
--                        alarm; two missed in a row, at the next heartbeat, is. A silent detector
--                        is told within 30 + 30 = 60 minutes at the latest (it was 20 + 15 = 35).
--                        The CLI (`npm run analytics -- vady`, scripts/analytics/vady.ts) reads
--                        the same 30 minutes. `runs_failing` (the last three finished runs of the
--                        job failed) is unchanged: three runs are now 30 minutes of failing.
--
-- What does not change, and what it means at the new rate:
--   * `same_episode` (a finding back within the hour is the same episode): 6 passes instead of 12.
--   * the waiting graces of private.vady_waiting (C07 one hour, C15 ten minutes) are counted from
--     the first pass that saw the subject, so at a 10-minute rate ten minutes is the second pass,
--     in practice sometimes the third.
--   * healing (twice per subject in 24 hours, half an hour apart, twenty subjects a pass) has half
--     as many passes, which is still more than it needs; the classes' healers are off by default.
--   * the report writer's wake (vady_run_pass -> /vady/tick), the delivery claims (5 minutes), the
--     tick lock (3 minutes) and the digest slots are measured in minutes of their own and do not
--     wait for the pass; only the wake itself comes twice as seldom.
--   * a subject that was wrong and mended itself between two passes (now ten minutes) leaves no
--     trace; before it was five.
--
-- The body of the heartbeat is the last definition (20261231921000) with the one constant
-- changed. Both jobs are rescheduled by name, idempotently, with the commands they already had.
-- Rollback: ROLLBACK.md.
begin;

create or replace function private.vady_heartbeat()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  at_now constant timestamptz := pg_catalog.clock_timestamp();
  last_run timestamptz;
  counted_from timestamptz;
  finished integer := 0;
  failures integer := 0;
  last_message text;
  cause record;
  f public.vady_findings%rowtype;
  returned boolean;
  was_fixed boolean;
  reopen boolean;
  seen jsonb;
  seen_hash text;
  silent_after constant interval := interval '30 minutes';
  same_episode constant interval := interval '1 hour';
  subject constant text := 'detector:run_checks';
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('soty-vady-heartbeat', 0)) then
    return jsonb_build_object('skipped', true, 'reason', 'another_run');
  end if;
  if not exists (select 1 from private.vady_classes where class = 'vady.detector_stale' and enabled) then
    return jsonb_build_object('skipped', true, 'reason', 'disabled');
  end if;
  perform pg_catalog.set_config('lock_timeout', '3s', true);

  select max(at) into last_run from private.vady_runs;
  counted_from := coalesce(last_run, (select min(at) from private.vady_events where kind = 'installed'));

  -- pg_cron's history is the second witness, not a condition of the first: where it is absent or
  -- cannot be read, the heartbeat still says that no pass was recorded.
  begin
    if pg_catalog.to_regclass('cron.job_run_details') is not null then
      select count(*)::integer, (count(*) filter (where recent.status = 'failed'))::integer,
             (array_agg(pg_catalog.left(recent.return_message, 200) order by recent.start_time desc))[1]
        into finished, failures, last_message
        from (
          select detail.status, detail.return_message, detail.start_time
          from cron.job_run_details as detail
          join cron.job as job on job.jobid = detail.jobid
          where job.jobname = 'soty-vady-checks' and detail.status in ('succeeded', 'failed')
          order by detail.start_time desc
          limit 3
        ) as recent;
    end if;
  exception when others then
    finished := 0;
    failures := 0;
    last_message := null;
  end;

  for cause in
    select 'no_recent_run' as cause_key,
           (counted_from is null or counted_from < at_now - silent_after) as present,
           jsonb_build_object('last_run_at', last_run) as evidence,
           coalesce(counted_from, at_now) as since
    union all
    select 'runs_failing', (finished = 3 and failures = 3),
           jsonb_build_object('message', last_message), at_now
  loop
    select * into f from public.vady_findings
      where fingerprint = private.vady_fingerprint('vady.detector_stale', cause.cause_key) for update;

    if not cause.present then
      if f.id is not null and f.cleared_at is null then
        update public.vady_finding_subjects set cleared_at = at_now
          where finding_id = f.id and cleared_at is null;
        update public.vady_findings set cleared_at = at_now, open_subjects = 0, teams = 0 where id = f.id;
        insert into private.vady_events (at, finding_id, kind, detail)
          values (at_now, f.id, 'cleared', jsonb_build_object('open_subjects', f.open_subjects, 'status', f.status));
      end if;
      continue;
    end if;

    -- The same shape private.vady_apply gives a finding's evidence.
    seen := jsonb_build_object('subjects', 1, 'teams', 0, 'since', cause.since,
      'sample', jsonb_build_array(jsonb_build_object(
        'subject_key', subject, 'team_id', null, 'since', cause.since, 'evidence', cause.evidence)));
    seen_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      subject || pg_catalog.chr(31) || cause.evidence::text, 'UTF8')), 'hex');

    if f.id is null then
      insert into public.vady_findings
          (fingerprint, class, cause_key, status, first_seen_at, last_seen_at, open_subjects, peak_subjects,
           evidence, evidence_hash)
        values (private.vady_fingerprint('vady.detector_stale', cause.cause_key), 'vady.detector_stale',
          cause.cause_key, 'new', at_now, at_now, 1, 1, seen, seen_hash)
        returning * into f;
      insert into private.vady_events (at, finding_id, kind, detail)
        values (at_now, f.id, 'opened', jsonb_build_object('class', 'vady.detector_stale', 'cause_key', cause.cause_key));
    else
      -- As private.vady_apply: back after `fixed` is a regression, a short gap is the same episode.
      returned := f.cleared_at is not null;
      was_fixed := f.status = 'fixed' or (f.status = 'ignored' and f.fixed_at is not null);
      reopen := returned
        and (was_fixed or (f.status <> 'ignored' and at_now - f.cleared_at >= same_episode));
      update public.vady_findings set
          last_seen_at = at_now, occurrences = occurrences + 1, cleared_at = null,
          open_subjects = 1, peak_subjects = greatest(peak_subjects, 1),
          evidence = seen, evidence_hash = seen_hash,
          status = case when returned and was_fixed then 'new' else status end,
          status_by = case when returned and was_fixed then 'detector' else status_by end,
          status_at = case when returned and was_fixed then at_now else status_at end,
          later_until = case when returned and was_fixed then null else later_until end,
          reopened_count = reopened_count + case when reopen then 1 else 0 end,
          reopened_at = case when reopen then at_now else reopened_at end
        where id = f.id;
      if returned and was_fixed then
        insert into private.vady_events (at, finding_id, kind, detail)
          values (at_now, f.id, 'status', jsonb_build_object(
            'from', f.status, 'to', 'new', 'actor', 'detector', 'sha', null, 'note', null));
      end if;
      if reopen then
        insert into private.vady_events (at, finding_id, kind, detail)
          values (at_now, f.id, 'regression', jsonb_build_object('after_status', f.status, 'fix_sha', f.fix_sha));
      end if;
    end if;
    insert into public.vady_finding_subjects (finding_id, subject_key, first_seen_at, last_seen_at, since, evidence)
      values (f.id, subject, at_now, at_now, cause.since, cause.evidence)
      on conflict (finding_id, subject_key) do update set
        last_seen_at = excluded.last_seen_at, cleared_at = null, since = excluded.since,
        evidence = excluded.evidence;
  end loop;

  return jsonb_build_object('skipped', false, 'last_run_at', last_run,
    'stale', (counted_from is null or counted_from < at_now - silent_after),
    'runs_failing', (finished = 3 and failures = 3));
end;
$$;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-vady-checks') then
      perform cron.unschedule('soty-vady-checks');
    end if;
    perform cron.schedule('soty-vady-checks', '*/10 * * * *',
      $job$set statement_timeout = '30s'; select private.vady_run_pass()$job$);
    if exists (select 1 from cron.job where jobname = 'soty-vady-heartbeat') then
      perform cron.unschedule('soty-vady-heartbeat');
    end if;
    perform cron.schedule('soty-vady-heartbeat', '*/30 * * * *',
      $job$set statement_timeout = '15s'; select private.vady_heartbeat_pass()$job$);
  end if;
end $cron$;

commit;
