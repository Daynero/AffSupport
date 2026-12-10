-- Vady, phase 1: who watches the detector, and the two schedules.
--
-- private.vady_run_checks (20261231920000) notices a check that fails. Nothing in it can notice
-- that it does not run at all — the job gone from cron, every pass ending in an error or in the
-- statement timeout, which rolls the pass back with its own record of itself. That is a second,
-- small job with nothing in common with the first but the tables:
--
-- private.vady_heartbeat (every 15 minutes) writes a finding of the class vady.detector_stale when
-- * no pass has been recorded for 20 minutes ('no_recent_run'; before the first pass ever, counted
--   from the installation), or
-- * the last three finished runs of the cron job 'soty-vady-checks' all failed ('runs_failing',
--   read from cron.job_run_details where pg_cron keeps it),
-- and clears it when neither holds. It does not call vady_run_checks or vady_apply, so a fault in
-- them does not silence it; it keeps the same rules for a finding that returns. The edge function
-- checks the same from outside in phase 3.
--
-- The passes: 'soty-vady-checks' every 5 minutes under a 30 s statement timeout (set in the job's
-- own command: a function's SET does not re-arm the timer of the statement that called it), and
-- 'soty-vady-heartbeat' every 15. Rollback: ROLLBACK.md.
begin;

create function private.vady_heartbeat()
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
  silent_after constant interval := interval '20 minutes';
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
revoke all on function private.vady_heartbeat() from public, anon, authenticated, service_role;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-vady-checks') then
      perform cron.unschedule('soty-vady-checks');
    end if;
    perform cron.schedule('soty-vady-checks', '*/5 * * * *',
      $job$set statement_timeout = '30s'; select private.vady_run_checks()$job$);
    if exists (select 1 from cron.job where jobname = 'soty-vady-heartbeat') then
      perform cron.unschedule('soty-vady-heartbeat');
    end if;
    perform cron.schedule('soty-vady-heartbeat', '*/15 * * * *',
      $job$set statement_timeout = '15s'; select private.vady_heartbeat()$job$);
  end if;
end $cron$;

commit;
