-- Vady, phase 2: the written report. The edge function `vady` (/tick) asks Claude for a line and a
-- report on a finding; this migration is everything it needs from the database and nothing more.
--
-- * private.vady_tick_candidates   which findings need a report: still open, not ignored, and
--                                  report_hash <> evidence_hash, with fewer than three failed
--                                  attempts at this very evidence. At most the limit asked for.
-- * private.vady_budget            the month's model spend (private.vady_events.cost_usd of kind
--                                  report_attempt) against vady_settings.monthly_claude_cap_usd.
-- * private.vady_packet            what Claude is shown: the finding, up to 30 subjects (the rest
--                                  as a number) by space id and space name, and the class's drill.
--                                  No email, no person's name: a space's own name is the only name.
-- * private.vady_drill[_<class>]   the last attempts of the subjects, for the three classes where
--                                  that is the first thing a reader asks for; a general one (the
--                                  finding's own journal) for the rest.
-- * private.vady_save_report       writes line and report; report_hash follows only a final report,
--                                  so a template written after a failed call is retried next tick.
-- * private.vady_record_attempt    one row of the ledger per model call, billed or not.
-- * private.vady_invoke_tick       pg_net to /vady/tick with the catalog-sync worker secret, as
--                                  tariff letters do; nothing is called where the settings are absent.
-- * private.vady_run_pass          vady_run_checks and then, once, vady_invoke_tick; the cron job
--                                  now runs this. A failing invoke never undoes the checks.
-- The public.service_vady_* functions are the same, reachable by the service key alone.
--
-- Additive. Rollback: ROLLBACK.md.
begin;

create function private.vady_tick_candidates(p_limit integer default 5)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select finding.id
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.cleared_at is null and class.enabled and finding.status <> 'ignored'
    and finding.report_hash is distinct from finding.evidence_hash
    and (
      select pg_catalog.count(*) from private.vady_events as attempt
      where attempt.finding_id = finding.id and attempt.kind = 'report_attempt'
        and attempt.detail ->> 'outcome' <> 'completed'
        and attempt.detail ->> 'evidence_hash' is not distinct from finding.evidence_hash
    ) < 3
  order by class.severity desc, finding.last_seen_at desc, finding.id
  limit greatest(0, least(coalesce(p_limit, 5), 20))
$$;

create function private.vady_budget()
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'cap_usd', settings.monthly_claude_cap_usd,
    'spent_usd', spent.total,
    'exhausted', spent.total >= settings.monthly_claude_cap_usd)
  from private.vady_settings as settings
  cross join lateral (
    select coalesce(pg_catalog.sum(event.cost_usd), 0)::numeric(12,6) as total
    from private.vady_events as event
    where event.kind = 'report_attempt'
      and event.at >= pg_catalog.date_trunc('month', pg_catalog.clock_timestamp() at time zone 'UTC') at time zone 'UTC'
  ) as spent
$$;

-- Last attempts of the catalog subjects of a finding; the shared part of two drills.
create function private.vady_drill_catalog_attempts(p_finding uuid, p_each integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'catalog', subject.id, 'space_id', subject.team_id, 'space_name', subject.space_name,
      'attempts', subject.attempts) order by subject.id), '[]'::jsonb)
  from (
    select s.subject_key, (pg_catalog.regexp_match(s.subject_key, '^catalog:(.*)$'))[1] as id, s.team_id,
           team.name as space_name,
           (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'result', a.result, 'failure_code', a.failure_code, 'trigger', a.trigger_kind,
                     'started_at', a.started_at, 'ended_at', a.ended_at,
                     'last_stage', a.stage_history -> -1 ->> 'stage') order by a.started_at desc), '[]'::jsonb)
            from (select x.* from public.team_catalog_update_attempts as x
                  where x.catalog_material_id::text = (pg_catalog.regexp_match(s.subject_key, '^catalog:(.*)$'))[1]
                  order by x.started_at desc limit greatest(1, least(p_each, 10))) as a) as attempts
    from public.vady_finding_subjects as s
    left join public.teams as team on team.id = s.team_id
    where s.finding_id = p_finding and s.cleared_at is null and s.subject_key like 'catalog:%'
    order by s.subject_key
    limit 30
  ) as subject
$$;

create function private.vady_drill_catalog_r2_reconciliation_stuck(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('kind', 'attempts', 'catalogs', private.vady_drill_catalog_attempts(p_finding, 3))
$$;

create function private.vady_drill_catalog_consecutive_failures(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('kind', 'attempts', 'catalogs', private.vady_drill_catalog_attempts(p_finding, 5))
$$;

-- An attempt that hangs: where it stopped, stage by stage.
create function private.vady_drill_catalog_attempt_stuck(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('kind', 'stages', 'attempts', coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'attempt', (pg_catalog.regexp_match(s.subject_key, '^attempt:(.*)$'))[1], 'space_id', s.team_id,
      'space_name', team.name, 'result', a.result, 'trigger', a.trigger_kind,
      'started_at', a.started_at, 'ended_at', a.ended_at,
      'stages', (select coalesce(pg_catalog.jsonb_agg(stage.value ->> 'stage'), '[]'::jsonb)
                 from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(a.stage_history) = 'array'
                   then a.stage_history else '[]'::jsonb end) as stage(value))) order by s.subject_key), '[]'::jsonb))
  from (select * from public.vady_finding_subjects
        where finding_id = p_finding and cleared_at is null and subject_key like 'attempt:%'
        order by subject_key limit 30) as s
  left join public.teams as team on team.id = s.team_id
  left join public.team_catalog_update_attempts as a
    on a.attempt_id::text = (pg_catalog.regexp_match(s.subject_key, '^attempt:(.*)$'))[1]
$$;

-- Dispatches on the class: private.vady_drill_<class with dots as underscores>, else the journal.
create function private.vady_drill(p_finding uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  klass text;
  fn text;
  answer jsonb;
begin
  select class into klass from public.vady_findings where id = p_finding;
  if klass is null then return null; end if;
  fn := 'vady_drill_' || pg_catalog.replace(klass, '.', '_');
  if pg_catalog.to_regprocedure('private.' || pg_catalog.quote_ident(fn) || '(uuid)') is not null then
    execute pg_catalog.format('select private.%I($1)', fn) into answer using p_finding;
    return answer;
  end if;
  return pg_catalog.jsonb_build_object('kind', 'journal', 'events', (
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'at', e.at, 'kind', e.kind, 'detail', e.detail) order by e.at desc), '[]'::jsonb)
    from (select * from private.vady_events
          where finding_id = p_finding and kind in ('opened', 'cleared', 'regression', 'status', 'heal')
          order by at desc limit 10) as e));
end;
$$;

create function private.vady_packet(p_finding uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  f public.vady_findings%rowtype;
  k private.vady_classes%rowtype;
  total integer;
begin
  select * into f from public.vady_findings where id = p_finding;
  if not found then return null; end if;
  select * into k from private.vady_classes where class = f.class;
  select pg_catalog.count(*)::integer into total from public.vady_finding_subjects
    where finding_id = f.id and cleared_at is null;
  return pg_catalog.jsonb_build_object(
    'finding', pg_catalog.jsonb_build_object(
      'id', f.id, 'class', f.class, 'area', k.area, 'title_uk', k.title_uk, 'severity', k.severity,
      'escalate_model', k.escalate_model, 'cause_key', f.cause_key, 'status', f.status,
      'first_seen_at', f.first_seen_at, 'last_seen_at', f.last_seen_at, 'occurrences', f.occurrences,
      'open_subjects', f.open_subjects, 'teams', f.teams, 'peak_subjects', f.peak_subjects,
      'reopened_count', f.reopened_count, 'fix_sha', f.fix_sha, 'evidence_hash', f.evidence_hash,
      -- Failed model calls at this very evidence: the third one makes the template final.
      'failed_attempts', (
        select pg_catalog.count(*)::integer from private.vady_events as attempt
        where attempt.finding_id = f.id and attempt.kind = 'report_attempt'
          and attempt.detail ->> 'outcome' <> 'completed'
          and attempt.detail ->> 'evidence_hash' is not distinct from f.evidence_hash)),
    'subjects', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'subject_key', s.subject_key, 'space_id', s.team_id, 'space_name', team.name,
          'since', s.since, 'evidence', s.evidence) order by s.subject_key), '[]'::jsonb)
      from (select * from public.vady_finding_subjects
            where finding_id = f.id and cleared_at is null order by subject_key limit 30) as s
      left join public.teams as team on team.id = s.team_id),
    'subjects_more', greatest(total - 30, 0),
    'drill', private.vady_drill(f.id));
end;
$$;

-- One ledger row per model call, billed or not. The month's spend is summed from these.
create function private.vady_record_attempt(
  p_finding uuid, p_evidence_hash text, p_model text, p_outcome text, p_cost_usd numeric,
  p_usage jsonb default null, p_reason text default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome is null or p_outcome not in ('completed', 'refused', 'failed')
     or p_model is null or p_model !~ '^[a-z0-9.-]{1,40}$'
     or p_cost_usd is null or p_cost_usd < 0 or p_cost_usd >= 10000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.vady_events (finding_id, kind, detail, cost_usd)
    values (p_finding, 'report_attempt', pg_catalog.jsonb_build_object(
      'model', p_model, 'outcome', p_outcome, 'evidence_hash', p_evidence_hash,
      'reason', pg_catalog.left(p_reason, 60), 'usage', p_usage), p_cost_usd);
end;
$$;

create function private.vady_save_report(
  p_finding uuid, p_evidence_hash text, p_owner_line text, p_report_md text, p_report_json jsonb,
  p_model text, p_final boolean default true
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  line text;
begin
  line := pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_owner_line, ''), '\s+', ' ', 'g')), 110);
  if line = '' or p_report_md is null or pg_catalog.btrim(p_report_md) = ''
     or p_model is null or p_model not in ('claude-haiku-5-5', 'claude-sonnet-5-5', 'template', 'fake') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The fingerprint, status and counters are not this function's: it writes the text alone.
  update public.vady_findings set
      owner_line = line,
      report_md = pg_catalog.left(p_report_md, 20000),
      report_json = p_report_json,
      report_model = p_model,
      report_at = pg_catalog.clock_timestamp(),
      -- A report written for evidence that has since moved on stays stale and is written again.
      report_hash = case when coalesce(p_final, true) then p_evidence_hash else report_hash end
    where id = p_finding;
  if not found then return false; end if;
  insert into private.vady_events (finding_id, kind, detail)
    values (p_finding, 'report', pg_catalog.jsonb_build_object(
      'model', p_model, 'final', coalesce(p_final, true), 'evidence_hash', p_evidence_hash));
  return true;
end;
$$;

-- Begin a tick: what to write, how much may still be spent. Two ticks never overlap: a tick
-- that began less than three minutes ago and has not ended makes this one answer busy.
create function private.vady_tick_begin(p_limit integer default 5)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  last_kind text;
  last_at timestamptz;
  budget jsonb;
  ids uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('soty-vady-tick', 0));
  select kind, at into last_kind, last_at from private.vady_events
    where kind in ('tick_begin', 'tick_end') order by id desc limit 1;
  if last_kind = 'tick_begin' and last_at > pg_catalog.clock_timestamp() - interval '3 minutes' then
    return pg_catalog.jsonb_build_object('busy', true);
  end if;
  budget := private.vady_budget();
  select coalesce(pg_catalog.array_agg(c), '{}') into ids from private.vady_tick_candidates(p_limit) as c;
  if pg_catalog.cardinality(ids) > 0 then
    insert into private.vady_events (kind, detail)
      values ('tick_begin', pg_catalog.jsonb_build_object('findings', pg_catalog.cardinality(ids)));
  end if;
  -- Once a month the owner is told the budget is gone; the notification itself is phase 3's.
  if (budget ->> 'exhausted')::boolean and pg_catalog.cardinality(ids) > 0 and not exists (
    select 1 from private.vady_events where kind = 'budget_exhausted'
      and at >= pg_catalog.date_trunc('month', pg_catalog.clock_timestamp() at time zone 'UTC') at time zone 'UTC') then
    insert into private.vady_events (kind, detail) values ('budget_exhausted', budget);
  end if;
  return pg_catalog.jsonb_build_object('busy', false, 'finding_ids', pg_catalog.to_jsonb(ids),
    'cap_usd', budget -> 'cap_usd', 'spent_usd', budget -> 'spent_usd', 'exhausted', budget -> 'exhausted');
end;
$$;

create function private.vady_tick_end(p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into private.vady_events (kind, detail) values ('tick_end', coalesce(p_detail, '{}'::jsonb))
$$;

-- The edge function's URL sits beside catalog-sync, as tariff-notices' does.
create function private.vady_endpoint(p_catalog_sync_url text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_catalog_sync_url ~ '^https?://[^[:space:]]+/catalog-sync$'
      then regexp_replace(p_catalog_sync_url, '/catalog-sync$', '/vady/tick')
  end
$$;

create function private.vady_invoke_tick()
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
begin
  if not exists (select 1 from private.vady_tick_candidates(1)) then return null; end if;
  select private.vady_endpoint(secret.decrypted_secret) into endpoint
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
    order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
    order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then return null; end if;
  select net.http_post(
    url := endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json',
      'x-catalog-sync-secret', worker_secret),
    body := '{"scheduled":true}'::jsonb, timeout_milliseconds := 150000
  ) into request_id;
  return request_id;
exception when others then
  -- The detector's pass is not undone by a wake that did not go out.
  return null;
end;
$$;

create function private.vady_run_pass()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  answer := private.vady_run_checks();
  if not coalesce((answer ->> 'skipped')::boolean, false) then
    perform private.vady_invoke_tick();
  end if;
  return answer;
end;
$$;

-- Service-key doors to the same.
create function public.service_vady_tick_begin(p_limit integer default 5)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_tick_begin(p_limit)
$$;
create function public.service_vady_tick_end(p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  select private.vady_tick_end(p_detail)
$$;
create function public.service_vady_packet(p_finding uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_packet(p_finding)
$$;
create function public.service_vady_record_attempt(
  p_finding uuid, p_evidence_hash text, p_model text, p_outcome text, p_cost_usd numeric,
  p_usage jsonb default null, p_reason text default null
) returns void language sql security definer set search_path = '' as $$
  select private.vady_record_attempt(p_finding, p_evidence_hash, p_model, p_outcome, p_cost_usd, p_usage, p_reason)
$$;
create function public.service_vady_save_report(
  p_finding uuid, p_evidence_hash text, p_owner_line text, p_report_md text, p_report_json jsonb,
  p_model text, p_final boolean default true
) returns boolean language sql security definer set search_path = '' as $$
  select private.vady_save_report(p_finding, p_evidence_hash, p_owner_line, p_report_md, p_report_json, p_model, p_final)
$$;

revoke all on function
  private.vady_tick_candidates(integer), private.vady_budget(), private.vady_drill_catalog_attempts(uuid, integer),
  private.vady_drill_catalog_r2_reconciliation_stuck(uuid), private.vady_drill_catalog_consecutive_failures(uuid),
  private.vady_drill_catalog_attempt_stuck(uuid), private.vady_drill(uuid), private.vady_packet(uuid),
  private.vady_record_attempt(uuid, text, text, text, numeric, jsonb, text),
  private.vady_save_report(uuid, text, text, text, jsonb, text, boolean),
  private.vady_tick_begin(integer), private.vady_tick_end(jsonb), private.vady_endpoint(text),
  private.vady_invoke_tick(), private.vady_run_pass()
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_vady_tick_begin(integer), public.service_vady_tick_end(jsonb), public.service_vady_packet(uuid),
  public.service_vady_record_attempt(uuid, text, text, text, numeric, jsonb, text),
  public.service_vady_save_report(uuid, text, text, text, jsonb, text, boolean)
  from public, anon, authenticated;
grant execute on function
  public.service_vady_tick_begin(integer), public.service_vady_tick_end(jsonb), public.service_vady_packet(uuid),
  public.service_vady_record_attempt(uuid, text, text, text, numeric, jsonb, text),
  public.service_vady_save_report(uuid, text, text, text, jsonb, text, boolean)
  to service_role;

-- The pass now wakes the report writer after the checks. Same job name, same schedule.
do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-vady-checks') then
      perform cron.unschedule('soty-vady-checks');
    end if;
    perform cron.schedule('soty-vady-checks', '*/5 * * * *',
      $job$set statement_timeout = '30s'; select private.vady_run_pass()$job$);
  end if;
end $cron$;

commit;
