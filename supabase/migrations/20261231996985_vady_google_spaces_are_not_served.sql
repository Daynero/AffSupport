-- Vady: Google (Drive) spaces are not served by any check.
--
-- Owner order 2026-12-12 ("Google-простори не обслуговуємо"): a space whose
-- `public.teams.storage_backend` is 'drive' is frozen (decision 2026-12-05), so nothing in it is
-- ours to fix and nothing in it may reach Telegram. 20261231996950/996980 already took Drive out
-- of five classes one by one; this migration does it for every check at once, in the single
-- place where the rows of a check become findings and subjects, `private.vady_apply`.
--
-- Before it reads a check's answer, `vady_apply` drops every row whose `team_id` is a Drive
-- space (a row without team_id, and a team_id that is not a space, are kept). What is left is
-- written down as before. A finding or subject that existed only for Drive rows is simply "not
-- reported now" and is cleared by the ordinary rule on the next pass; nothing is deleted.
--
-- Classes without a space link are not touched, because they have no team_id to judge by:
-- catalog.new_error_fingerprint (subject is a user), catalog.updater_tick_degraded and
-- catalog.updater_tick_drive_down (subject is the updater tick; the last one is about Drive as a
-- service, not about a space), vady.check_broken, vady.detector_stale.
--
-- The per-check filters of 996950, 996970 and 996980 stay: they keep Drive rows out of the
-- check's own work early, and the central filter is the guarantee for the rest.
--
-- Additive: one `create or replace function` with the same signature as in
-- 20261231920000_vady_foundation.sql; the body is that one plus the filter marked below.
-- Rollback: ROLLBACK.md.
begin;

create or replace function private.vady_apply(p_class text, p_rows jsonb, p_now timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c record;
  f public.vady_findings%rowtype;
  returned boolean;
  was_fixed boolean;
  reopen boolean;
  -- A gap shorter than this is the same episode, not a return.
  same_episode constant interval := interval '1 hour';
begin
  if p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'VADY_CHECK_CONTRACT' using errcode = '22023';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(p_rows) as r(cause_key text, subject_key text)
    where r.cause_key is null or r.cause_key !~ '^[a-z0-9][a-z0-9_.:-]{0,79}$'
       or r.subject_key is null or pg_catalog.length(r.subject_key) not between 1 and 200
  ) then
    raise exception 'VADY_CHECK_CONTRACT' using errcode = '22023';
  end if;

  -- Google (Drive) spaces are not served: rows of a frozen space are not findings. A row without
  -- team_id, or with one that is not a space, stays. (20261231996985)
  select coalesce(pg_catalog.jsonb_agg(r.value order by r.ord), '[]'::jsonb) into p_rows
    from pg_catalog.jsonb_array_elements(p_rows) with ordinality as r(value, ord)
    left join public.teams as space
      on space.id = nullif(r.value ->> 'team_id', '')::uuid and space.storage_backend = 'drive'
    where space.id is null;

  for c in
    select k.cause_key,
           exists (select 1 from pg_catalog.jsonb_to_recordset(p_rows) as r(cause_key text)
                   where r.cause_key = k.cause_key) as present
    from (
      select r.cause_key from pg_catalog.jsonb_to_recordset(p_rows) as r(cause_key text)
      union
      select o.cause_key from public.vady_findings as o where o.class = p_class and o.cleared_at is null
    ) as k
    order by k.cause_key
  loop
    select * into f from public.vady_findings
      where fingerprint = private.vady_fingerprint(p_class, c.cause_key) for update;

    if not c.present then
      -- Reported before, not now.
      update public.vady_finding_subjects set cleared_at = p_now
        where finding_id = f.id and cleared_at is null;
      update public.vady_findings set cleared_at = p_now, open_subjects = 0, teams = 0 where id = f.id;
      insert into private.vady_events (at, finding_id, kind, detail)
        values (p_now, f.id, 'cleared', jsonb_build_object('open_subjects', f.open_subjects, 'status', f.status));
      continue;
    end if;

    if f.id is null then
      insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at, last_seen_at)
        values (private.vady_fingerprint(p_class, c.cause_key), p_class, c.cause_key, 'new', p_now, p_now)
        returning * into f;
      insert into private.vady_events (at, finding_id, kind, detail)
        values (p_now, f.id, 'opened', jsonb_build_object('class', p_class, 'cause_key', c.cause_key));
    else
      returned := f.cleared_at is not null;
      was_fixed := f.status = 'fixed' or (f.status = 'ignored' and f.fixed_at is not null);
      reopen := returned
        and (was_fixed or (f.status <> 'ignored' and p_now - f.cleared_at >= same_episode));
      update public.vady_findings set
          last_seen_at = p_now,
          occurrences = occurrences + 1,
          cleared_at = null,
          status = case when returned and was_fixed then 'new' else status end,
          status_by = case when returned and was_fixed then 'detector' else status_by end,
          status_at = case when returned and was_fixed then p_now else status_at end,
          later_until = case when returned and was_fixed then null else later_until end,
          reopened_count = reopened_count + case when reopen then 1 else 0 end,
          reopened_at = case when reopen then p_now else reopened_at end
        where id = f.id;
      if returned and was_fixed then
        insert into private.vady_events (at, finding_id, kind, detail)
          values (p_now, f.id, 'status', jsonb_build_object(
            'from', f.status, 'to', 'new', 'actor', 'detector', 'sha', null, 'note', null));
      end if;
      if reopen then
        insert into private.vady_events (at, finding_id, kind, detail)
          values (p_now, f.id, 'regression', jsonb_build_object(
            'after_status', f.status, 'fix_sha', f.fix_sha,
            'away_s', pg_catalog.floor(extract(epoch from p_now - f.cleared_at))::bigint));
      end if;
    end if;

    insert into public.vady_finding_subjects
        (finding_id, subject_key, team_id, first_seen_at, last_seen_at, since, evidence)
      select distinct on (r.subject_key) f.id, r.subject_key, r.team_id, p_now, p_now, r.since, r.evidence
      from pg_catalog.jsonb_to_recordset(p_rows)
        as r(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
      where r.cause_key = c.cause_key
      order by r.subject_key
    on conflict (finding_id, subject_key) do update set
      last_seen_at = excluded.last_seen_at, cleared_at = null, team_id = excluded.team_id,
      since = excluded.since, evidence = excluded.evidence;
    -- Every subject this run reported now carries p_now; the rest of the open ones are gone.
    update public.vady_finding_subjects set cleared_at = p_now
      where finding_id = f.id and cleared_at is null and last_seen_at <> p_now;

    update public.vady_findings as finding set
        open_subjects = now_open.subjects,
        teams = now_open.teams,
        peak_subjects = greatest(finding.peak_subjects, now_open.subjects),
        evidence = jsonb_build_object(
          'subjects', now_open.subjects, 'teams', now_open.teams, 'since', now_open.since,
          'sample', (
            select coalesce(jsonb_agg(jsonb_build_object(
                'subject_key', s.subject_key, 'team_id', s.team_id, 'since', s.since,
                'evidence', s.evidence) order by s.subject_key), '[]'::jsonb)
            from (select * from public.vady_finding_subjects as x
                  where x.finding_id = f.id and x.cleared_at is null
                  order by x.subject_key limit 20) as s)),
        evidence_hash = now_open.hash
      from (
        select count(*)::integer as subjects,
               count(distinct s.team_id)::integer as teams,
               min(s.since) as since,
               pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(string_agg(
                 s.subject_key || pg_catalog.chr(31) || coalesce(s.evidence::text, ''),
                 pg_catalog.chr(30) order by s.subject_key), ''), 'UTF8')), 'hex') as hash
        from public.vady_finding_subjects as s
        where s.finding_id = f.id and s.cleared_at is null
      ) as now_open
      where finding.id = f.id;
  end loop;
end;
$$;

commit;
