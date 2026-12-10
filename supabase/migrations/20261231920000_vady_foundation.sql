-- Vady («Вади»), phase 1: a detector of silent failures that lives in the database.
--
-- Production, 2026-12-09/10: nine catalogs of R2 spaces stayed «Результат ще не підтверджено» for
-- eighteen hours and nobody was told; a user wrote to the owner. Background work fails quietly in
-- more places than that one, and each was found the same way. This migration is the frame those
-- places are watched from: a registry of classes, one SQL check per class, findings that are told
-- apart from their repeats, and a journal. It calls no edge function, no model and no network, so
-- it keeps working while they do not.
--
-- A new check is one SQL function and one row:
--   create function private.vady_check_<name>()
--     returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
--   insert into private.vady_classes(class, area, title_uk, check_fn, severity) values (…);
-- The function returns every subject (a catalog, a round, a space) that is wrong NOW. A finding is
-- class + cause_key, never one per subject. `evidence` must not hold values that change from run to
-- run (now(), an age, a retry time being pushed on): it is hashed, and a changed hash asks for the
-- finding's report to be written again. A healer, if a class has one, is
--   private.vady_heal_<name>(p_cause_key text, p_subject_key text, p_team_id uuid) returns boolean
-- and runs only while the owner keeps `auto_heal` on for the class.
--
-- Functions are named in the registry as text and resolved when called (private.vady_check_* and
-- private.vady_heal_* only, by constraint). A regproc column would stop pg_upgrade — the way
-- Supabase moves a project to a new major version — which refuses reg* types in user tables.
--
-- Rules the detector keeps (ARCHITECTURE.md §2, §5):
-- * a repeat of a known finding moves last_seen_at, occurrences and its subjects, nothing else;
-- * a finding nothing reports any more is cleared (cleared_at), its subjects with it;
-- * one that comes back after `fixed` — or after `ignored`, if it had ever been fixed — is a
--   regression: status `new`, reopened_count + 1. One that comes back in `new` after an hour or
--   more away is told again; a shorter gap is the same episode (a check on a threshold flickers).
--   `approved`, `in_progress` and `later` keep their status when it comes back: the owner has
--   already decided, and an agent at work is not thrown off because the stuck rows were released
--   by hand. `ignored` that was never fixed stays silent;
-- * who must be told is private.vady_pending_notifications: new, grown (twice the size last told
--   and three or more over it), regression, `later` that ran out. Delivery (phase 3) marks it
--   with private.vady_mark_notified;
-- * a status changes from any to any by the owner; an agent may only take an approved finding and
--   close the one in progress (private.vady_set_status);
-- * healing: twice per subject in 24 hours, half an hour apart, twenty subjects a pass; a finding
--   whose subjects can still be healed is not announced until one of them has used both attempts.
--
-- Additive: six tables, their functions, five SELECT-only views. Rollback: ROLLBACK.md.
begin;

create table private.vady_classes (
  class text primary key,
  area text not null,
  title_uk text not null,
  -- Null for the classes the detector writes itself (vady.check_broken, vady.detector_stale).
  check_fn text,
  heal_fn text,
  auto_heal boolean not null default false,
  severity smallint not null,
  escalate_model boolean not null default false,
  enabled boolean not null default true,
  constraint vady_classes_class_check check (class ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' and length(class) <= 80),
  constraint vady_classes_area_check
    check (area in ('catalogs', 'launches', 'restitch', 'storage', 'agent', 'vady')),
  constraint vady_classes_title_check check (length(title_uk) between 1 and 200),
  constraint vady_classes_check_fn_check check (check_fn is null or check_fn ~ '^vady_check_[a-z0-9_]{1,48}$'),
  constraint vady_classes_heal_fn_check check (heal_fn is null or heal_fn ~ '^vady_heal_[a-z0-9_]{1,48}$'),
  constraint vady_classes_severity_check check (severity between 1 and 3)
);

create table public.vady_findings (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,
  class text not null references private.vady_classes(class),
  cause_key text not null,
  status text not null default 'new',
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  cleared_at timestamptz,
  occurrences integer not null default 1,
  open_subjects integer not null default 0,
  teams integer not null default 0,
  peak_subjects integer not null default 0,
  evidence jsonb not null default '{}'::jsonb,
  evidence_hash text,
  owner_line text,
  report_md text,
  report_json jsonb,
  report_model text,
  report_hash text,
  report_at timestamptz,
  notified_at timestamptz,
  notified_subjects integer,
  tg_message_id bigint,
  later_until timestamptz,
  status_by text,
  status_at timestamptz,
  -- Kept after the status moves on: «ever fixed» is what makes an ignored finding a regression.
  fixed_at timestamptz,
  fix_sha text,
  fix_note text,
  reopened_count integer not null default 0,
  reopened_at timestamptz,
  constraint vady_findings_status_check
    check (status in ('new', 'approved', 'later', 'in_progress', 'fixed', 'ignored')),
  constraint vady_findings_cause_check check (cause_key ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$'),
  constraint vady_findings_counts_check
    check (occurrences >= 1 and open_subjects >= 0 and teams >= 0 and peak_subjects >= open_subjects
      and reopened_count >= 0)
);
create index vady_findings_class_open_idx on public.vady_findings (class) where cleared_at is null;
create index vady_findings_status_idx on public.vady_findings (status, last_seen_at desc);

create table public.vady_finding_subjects (
  finding_id uuid not null references public.vady_findings(id) on delete cascade,
  subject_key text not null,
  team_id uuid,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  cleared_at timestamptz,
  -- Since when it has been wrong, by the check's own account, and what the check saw.
  since timestamptz,
  evidence jsonb,
  heal_attempts smallint not null default 0,
  last_heal_at timestamptz,
  primary key (finding_id, subject_key),
  constraint vady_finding_subjects_key_check check (length(subject_key) between 1 and 200),
  constraint vady_finding_subjects_heal_check check (heal_attempts >= 0)
);
create index vady_finding_subjects_open_idx
  on public.vady_finding_subjects (finding_id) where cleared_at is null;

create table private.vady_events (
  id bigserial primary key,
  at timestamptz not null default clock_timestamp(),
  -- The journal outlives a finding: the month's model spend is summed from it.
  finding_id uuid references public.vady_findings(id) on delete set null,
  kind text not null,
  detail jsonb not null default '{}'::jsonb,
  cost_usd numeric(10,6),
  constraint vady_events_kind_check check (kind ~ '^[a-z][a-z_]{1,39}$'),
  constraint vady_events_cost_check check (cost_usd is null or cost_usd >= 0)
);
create index vady_events_finding_idx on private.vady_events (finding_id, at desc);
create index vady_events_at_idx on private.vady_events (at desc);

create table private.vady_runs (
  id bigserial primary key,
  at timestamptz not null,
  duration_ms integer not null,
  checks_ok integer not null,
  -- [{class, sqlstate, message}], and [{class, stage: 'heal', …}] for a healer that failed.
  checks_failed jsonb not null default '[]'::jsonb,
  -- {class: milliseconds}: which check is slow is read from here.
  check_ms jsonb not null default '{}'::jsonb
);
create index vady_runs_at_idx on private.vady_runs (at desc);

create table private.vady_settings (
  id boolean primary key default true,
  tg_chat_id bigint,
  connect_code_hash text,
  connect_expires_at timestamptz,
  monthly_claude_cap_usd numeric(8,2) not null default 15,
  digest_hour smallint not null default 8,
  -- The agent's token is not kept anywhere in the database, only what it hashes to (phase 3).
  agent_token_sha256 text,
  updated_at timestamptz not null default clock_timestamp(),
  constraint vady_settings_singleton check (id),
  constraint vady_settings_cap_check check (monthly_claude_cap_usd >= 0),
  constraint vady_settings_digest_hour_check check (digest_hour between 0 and 23),
  constraint vady_settings_agent_token_check
    check (agent_token_sha256 is null or agent_token_sha256 ~ '^[0-9a-f]{64}$')
);
insert into private.vady_settings (id) values (true);

alter table private.vady_classes enable row level security;
alter table private.vady_classes force row level security;
alter table public.vady_findings enable row level security;
alter table public.vady_findings force row level security;
alter table public.vady_finding_subjects enable row level security;
alter table public.vady_finding_subjects force row level security;
alter table private.vady_events enable row level security;
alter table private.vady_events force row level security;
alter table private.vady_runs enable row level security;
alter table private.vady_runs force row level security;
alter table private.vady_settings enable row level security;
alter table private.vady_settings force row level security;
-- No policy on any of them: the admin screen and the edge function come through functions.
revoke all on private.vady_classes, public.vady_findings, public.vady_finding_subjects,
  private.vady_events, private.vady_runs, private.vady_settings
  from public, anon, authenticated, service_role;
revoke all on sequence private.vady_events_id_seq, private.vady_runs_id_seq
  from public, anon, authenticated, service_role;

-- Tables with json are in the attachment-cleanup inventory (20261205122000) and carry its guard.
create trigger task_cleanup_reference_fence before insert or update on public.vady_findings
  for each row execute function private.guard_task_cleanup_reference();
create trigger task_cleanup_reference_fence before insert or update on public.vady_finding_subjects
  for each row execute function private.guard_task_cleanup_reference();
create trigger task_cleanup_reference_fence before insert or update on private.vady_events
  for each row execute function private.guard_task_cleanup_reference();
create trigger task_cleanup_reference_fence before insert or update on private.vady_runs
  for each row execute function private.guard_task_cleanup_reference();

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('vady.check_broken', 'vady', 'Перевірка Вад не працює', null, 2),
  ('vady.detector_stale', 'vady', 'Детектор Вад мовчить', null, 3);
insert into private.vady_events (kind, detail) values ('installed', jsonb_build_object('phase', 1));

create function private.vady_fingerprint(p_class text, p_cause text) returns text
language sql immutable set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.convert_to(p_class || pg_catalog.chr(31) || p_cause, 'UTF8')), 'hex')
$$;

-- What one class reported in one run, written down. p_rows is the check's whole answer:
-- [{cause_key, subject_key, team_id, evidence, since}]; a finding of the class that is not in it
-- is cleared. Rows of one cause are handled set-based; causes are few and go one by one.
create function private.vady_apply(p_class text, p_rows jsonb, p_now timestamptz)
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

-- Healing for one class, after its findings are written. Returns the attempts made.
create function private.vady_heal_class(p_class text, p_now timestamptz)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  k private.vady_classes%rowtype;
  s record;
  healed boolean;
  failure jsonb;
  attempt smallint;
  made integer := 0;
  max_attempts constant smallint := 2;
  attempts_window constant interval := interval '24 hours';
  between_attempts constant interval := interval '30 minutes';
  per_pass constant integer := 20;
begin
  select * into k from private.vady_classes where class = p_class;
  if not found or not k.auto_heal or k.heal_fn is null then return 0; end if;
  if pg_catalog.to_regprocedure(
       'private.' || pg_catalog.quote_ident(k.heal_fn) || '(text,text,uuid)') is null then
    raise exception 'VADY_HEAL_FN_MISSING' using errcode = '42883';
  end if;
  for s in
    select finding.id as finding_id, finding.cause_key, subject.subject_key, subject.team_id
    from public.vady_findings as finding
    join public.vady_finding_subjects as subject on subject.finding_id = finding.id
    where finding.class = p_class and finding.cleared_at is null and finding.status <> 'ignored'
      and subject.cleared_at is null
      and (subject.last_heal_at is null
        or subject.last_heal_at <= p_now - attempts_window
        or (subject.heal_attempts < max_attempts and subject.last_heal_at <= p_now - between_attempts))
    order by subject.last_heal_at nulls first, subject.first_seen_at, subject.subject_key
    limit per_pass
  loop
    healed := null;
    failure := null;
    begin
      execute pg_catalog.format('select %I.%I($1, $2, $3)', 'private', k.heal_fn)
        into healed using s.cause_key, s.subject_key, s.team_id;
    exception when others then
      -- One subject's healer failing is that subject's attempt, not the pass.
      failure := jsonb_build_object('sqlstate', sqlstate, 'message', pg_catalog.left(sqlerrm, 300));
    end;
    update public.vady_finding_subjects set
        heal_attempts = case when last_heal_at is null or last_heal_at <= p_now - attempts_window
                             then 1 else heal_attempts + 1 end,
        last_heal_at = p_now
      where finding_id = s.finding_id and subject_key = s.subject_key
      returning heal_attempts into attempt;
    insert into private.vady_events (at, finding_id, kind, detail)
      values (p_now, s.finding_id, 'heal', jsonb_build_object(
        'subject_key', s.subject_key, 'attempt', attempt, 'acted', coalesce(healed, false), 'error', failure));
    made := made + 1;
  end loop;
  return made;
end;
$$;

-- One pass over every enabled class. A class that fails — its check, the contract of what it
-- returned, or writing it down — is rolled back alone, named in vady_runs.checks_failed and
-- becomes a finding of vady.check_broken; the rest go on.
create function private.vady_run_checks()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  started constant timestamptz := pg_catalog.clock_timestamp();
  k private.vady_classes%rowtype;
  answer jsonb;
  passed integer := 0;
  failed jsonb := '[]'::jsonb;
  broken jsonb := '[]'::jsonb;
  skipped text[] := '{}';
  timing jsonb := '{}'::jsonb;
  check_started timestamptz;
  written boolean;
  run_id bigint;
  max_rows constant integer := 5000;
  -- Past this the remaining classes wait for the next pass; the cron command's statement_timeout
  -- is the hard stop above it.
  budget constant interval := interval '20 seconds';
begin
  -- Two passes never overlap: the second one leaves, it does not queue.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('soty-vady-run', 0)) then
    return jsonb_build_object('skipped', true, 'reason', 'another_run');
  end if;
  -- A check waits for nobody's lock for long.
  perform pg_catalog.set_config('lock_timeout', '3s', true);

  for k in select * from private.vady_classes where enabled and check_fn is not null order by class loop
    if pg_catalog.clock_timestamp() - started > budget then
      skipped := skipped || k.class;
      failed := failed || jsonb_build_object('class', k.class, 'sqlstate', 'VADY0', 'message', 'VADY_RUN_BUDGET');
      continue;
    end if;
    check_started := pg_catalog.clock_timestamp();
    written := false;
    begin
      if pg_catalog.to_regprocedure('private.' || pg_catalog.quote_ident(k.check_fn) || '()') is null then
        raise exception 'VADY_CHECK_FN_MISSING' using errcode = '42883';
      end if;
      execute pg_catalog.format(
        'select coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) from ('
        || 'select cause_key, subject_key, team_id, evidence, since from %I.%I() limit %s) as r',
        'private', k.check_fn, max_rows + 1) into answer;
      if pg_catalog.jsonb_array_length(answer) > max_rows then
        raise exception 'VADY_CHECK_TOO_MANY_ROWS' using errcode = '54000';
      end if;
      perform private.vady_apply(k.class, answer, started);
      passed := passed + 1;
      written := true;
    exception when others then
      failed := failed || jsonb_build_object(
        'class', k.class, 'sqlstate', sqlstate, 'message', pg_catalog.left(sqlerrm, 300));
      broken := broken || jsonb_build_object(
        'cause_key', k.class, 'subject_key', 'class:' || k.class,
        'evidence', jsonb_build_object('sqlstate', sqlstate, 'message', pg_catalog.left(sqlerrm, 300)));
    end;
    -- Healing follows what this pass saw; after a check that failed, what is open is not known.
    if written and k.auto_heal and k.heal_fn is not null then
      begin
        perform private.vady_heal_class(k.class, started);
      exception when others then
        failed := failed || jsonb_build_object(
          'class', k.class, 'stage', 'heal', 'sqlstate', sqlstate, 'message', pg_catalog.left(sqlerrm, 300));
      end;
    end if;
    timing := timing || jsonb_build_object(
      k.class, pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp() - check_started) * 1000)::integer);
  end loop;

  if exists (select 1 from private.vady_classes where class = 'vady.check_broken' and enabled) then
    begin
      -- A class this pass did not reach keeps the broken finding it had: unknown is not mended.
      select broken || coalesce(jsonb_agg(jsonb_build_object(
          'cause_key', finding.cause_key, 'subject_key', subject.subject_key, 'evidence', subject.evidence)), '[]'::jsonb)
        into broken
        from public.vady_findings as finding
        join public.vady_finding_subjects as subject on subject.finding_id = finding.id
        where finding.class = 'vady.check_broken' and finding.cleared_at is null
          and subject.cleared_at is null and finding.cause_key = any (skipped);
      perform private.vady_apply('vady.check_broken', broken, started);
    exception when others then
      failed := failed || jsonb_build_object(
        'class', 'vady.check_broken', 'sqlstate', sqlstate, 'message', pg_catalog.left(sqlerrm, 300));
    end;
  end if;

  insert into private.vady_runs (at, duration_ms, checks_ok, checks_failed, check_ms)
    values (started,
      pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp() - started) * 1000)::integer,
      passed, failed, timing)
    returning id into run_id;
  delete from private.vady_runs where at < started - interval '30 days';
  return jsonb_build_object('skipped', false, 'run_id', run_id, 'checks_ok', passed, 'checks_failed', failed);
end;
$$;

-- Who must be told, and why. Nothing is stored for it: it follows from the finding, so it cannot
-- disagree with it. Delivery calls private.vady_mark_notified, and the row leaves.
create view private.vady_pending_notifications as
select finding.id as finding_id, finding.class, finding.cause_key, class.severity, why.reason,
       -- Quiet hours, 23:00–08:00 Kyiv: only the sharpest is sent at once, the rest at 08:00.
       (class.severity >= 3
         or extract(hour from pg_catalog.now() at time zone 'Europe/Kyiv') between 8 and 22) as deliver_now,
       finding.open_subjects, finding.teams, finding.reopened_count, finding.fix_sha
from public.vady_findings as finding
join private.vady_classes as class on class.class = finding.class
cross join lateral (
  select case
    when finding.status = 'ignored' or finding.cleared_at is not null then null
    when finding.status = 'new' and finding.reopened_at is not null
      and (finding.notified_at is null or finding.notified_at < finding.reopened_at)
      and (finding.notified_at is not null or finding.fixed_at is not null) then 'regression'
    when finding.status = 'new' and finding.notified_at is null then 'new'
    when finding.status = 'later' and finding.later_until <= pg_catalog.now()
      and (finding.notified_at is null or finding.notified_at < finding.later_until) then 'later_expired'
    when finding.notified_at is not null and finding.notified_subjects is not null
      and finding.open_subjects >= 2 * finding.notified_subjects
      and finding.open_subjects - finding.notified_subjects >= 3 then 'growth'
  end as reason
) as why
where why.reason is not null
  -- While healing may still mend every subject, the owner is not disturbed; once one subject has
  -- used both attempts and is still here half an hour later, it is an ordinary finding.
  and not (class.auto_heal and class.heal_fn is not null and not exists (
    select 1 from public.vady_finding_subjects as subject
    where subject.finding_id = finding.id and subject.cleared_at is null
      and subject.heal_attempts >= 2
      and subject.last_heal_at <= pg_catalog.now() - interval '30 minutes'));

create function private.vady_mark_notified(p_finding uuid, p_tg_message_id bigint default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare f public.vady_findings%rowtype; why text;
begin
  select * into f from public.vady_findings where id = p_finding for update;
  if not found then return false; end if;
  select reason into why from private.vady_pending_notifications where finding_id = p_finding;
  update public.vady_findings set notified_at = pg_catalog.clock_timestamp(),
      notified_subjects = open_subjects, tg_message_id = coalesce(p_tg_message_id, tg_message_id)
    where id = p_finding;
  insert into private.vady_events (finding_id, kind, detail)
    values (p_finding, 'notified', jsonb_build_object('reason', why, 'open_subjects', f.open_subjects));
  return true;
end;
$$;

-- The one way a status changes. The owner ('owner:tg', 'owner:admin') and the detector move a
-- finding from any status to any other. An agent ('agent:<label>') may only take an approved
-- finding (approved → in_progress) and close the one in progress (in_progress → fixed, with the
-- commit); when the finding is somewhere else by then, the answer is VADY_STATUS_CHANGED with
-- where it is — that is how an agent learns the owner changed his mind. Every change is a row in
-- the journal; asking for the status a finding already has changes and records nothing.
create function private.vady_set_status(
  p_finding uuid, p_to text, p_actor text, p_sha text default null, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f public.vady_findings%rowtype;
  by_owner boolean;
  at_now constant timestamptz := pg_catalog.clock_timestamp();
begin
  if p_finding is null
     or p_to is null or p_to not in ('new', 'approved', 'later', 'in_progress', 'fixed', 'ignored')
     or p_actor is null
     or p_actor !~ '^(owner:tg|owner:admin|detector|agent:[A-Za-z0-9][A-Za-z0-9._-]{0,63})$'
     or (p_sha is not null and p_sha !~ '^[0-9a-f]{7,40}$')
     or pg_catalog.length(p_note) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into f from public.vady_findings where id = p_finding for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'VADY_FINDING_NOT_FOUND');
  end if;

  if p_actor like 'agent:%' then
    if p_to not in ('in_progress', 'fixed') then
      return jsonb_build_object('ok', false, 'code', 'VADY_TRANSITION_FORBIDDEN', 'status', f.status);
    end if;
    -- The same agent asking again (a lost reply) is answered as done.
    if f.status = p_to and f.status_by = p_actor then
      return jsonb_build_object('ok', true, 'changed', false, 'status', f.status);
    end if;
    if (p_to = 'in_progress' and f.status <> 'approved') or (p_to = 'fixed' and f.status <> 'in_progress') then
      return jsonb_build_object('ok', false, 'code', 'VADY_STATUS_CHANGED', 'status', f.status,
        'status_by', f.status_by, 'status_at', f.status_at);
    end if;
    if p_to = 'fixed' and p_sha is null then
      return jsonb_build_object('ok', false, 'code', 'VADY_SHA_REQUIRED', 'status', f.status);
    end if;
  elsif f.status = p_to then
    return jsonb_build_object('ok', true, 'changed', false, 'status', f.status);
  end if;

  by_owner := p_actor like 'owner:%';
  update public.vady_findings set
      status = p_to, status_by = p_actor, status_at = at_now,
      later_until = case when p_to = 'later' then at_now + interval '3 days' end,
      fixed_at = case when p_to = 'fixed' then at_now else fixed_at end,
      fix_sha = case when p_to = 'fixed' then p_sha else fix_sha end,
      fix_note = case when p_to = 'fixed' then p_note else fix_note end,
      -- The owner acting on a finding has seen it at the size it has now: growth is counted
      -- from here, and it is not announced to him as new.
      notified_at = case when by_owner then coalesce(notified_at, at_now) else notified_at end,
      notified_subjects = case when by_owner then open_subjects else notified_subjects end
    where id = f.id;
  insert into private.vady_events (at, finding_id, kind, detail)
    values (at_now, f.id, 'status', jsonb_build_object(
      'from', f.status, 'to', p_to, 'actor', p_actor, 'sha', p_sha, 'note', p_note));
  return jsonb_build_object('ok', true, 'changed', true, 'status', p_to, 'from', f.status);
end;
$$;

revoke all on function private.vady_fingerprint(text, text), private.vady_apply(text, jsonb, timestamptz),
  private.vady_heal_class(text, timestamptz), private.vady_run_checks(),
  private.vady_mark_notified(uuid, bigint), private.vady_set_status(uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on private.vady_pending_notifications from public, anon, authenticated, service_role;

-- What the read-only analytics CLI may see (`npm run analytics -- vady`): findings with their
-- class, subjects, the journal's closed kinds and the detector's runs. Not vady_settings, and no
-- journal kind a later phase may add with a chat or a token in it.
create view public.analytics_vady_findings with (security_invoker = false) as
select finding.id, finding.fingerprint, finding.class, class.area, class.title_uk, class.severity,
       class.auto_heal, class.heal_fn is not null as has_healer, class.enabled as class_enabled,
       finding.cause_key, finding.status, finding.first_seen_at, finding.last_seen_at, finding.cleared_at,
       finding.occurrences, finding.open_subjects, finding.teams, finding.peak_subjects,
       finding.evidence, finding.evidence_hash, finding.owner_line, finding.report_md, finding.report_json,
       finding.report_model, finding.report_hash, finding.report_at,
       finding.notified_at, finding.notified_subjects, finding.later_until,
       finding.status_by, finding.status_at, finding.fixed_at, finding.fix_sha, finding.fix_note,
       finding.reopened_count, finding.reopened_at, pending.reason as notify_reason
from public.vady_findings as finding
join private.vady_classes as class on class.class = finding.class
left join private.vady_pending_notifications as pending on pending.finding_id = finding.id;

create view public.analytics_vady_finding_subjects with (security_invoker = false) as
select subject.finding_id, subject.subject_key, subject.team_id, subject.first_seen_at,
       subject.last_seen_at, subject.cleared_at, subject.since, subject.evidence,
       subject.heal_attempts, subject.last_heal_at
from public.vady_finding_subjects as subject;

create view public.analytics_vady_events with (security_invoker = false) as
select event.id, event.at, event.finding_id, event.kind, event.detail
from private.vady_events as event
where event.kind in ('installed', 'opened', 'cleared', 'regression', 'status', 'heal', 'notified');

create view public.analytics_vady_runs with (security_invoker = false) as
select run.id, run.at, run.duration_ms, run.checks_ok, run.checks_failed, run.check_ms
from private.vady_runs as run;

create view public.analytics_vady_classes with (security_invoker = false) as
select class.class, class.area, class.title_uk, class.severity, class.auto_heal,
       class.check_fn is not null as has_check, class.heal_fn is not null as has_healer,
       class.escalate_model, class.enabled
from private.vady_classes as class;

revoke all on public.analytics_vady_findings, public.analytics_vady_finding_subjects,
  public.analytics_vady_events, public.analytics_vady_runs, public.analytics_vady_classes
  from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_vady_findings, public.analytics_vady_finding_subjects,
      public.analytics_vady_events, public.analytics_vady_runs, public.analytics_vady_classes
      to wishly_analytics_ro;
  end if;
end $$;

commit;
