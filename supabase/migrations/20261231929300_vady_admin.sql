-- Vady, phase 3: the admin screen's calls. Each asks public.is_admin() itself and is executable by
-- `authenticated` alone; the tables stay closed.
--
-- Additive. Rollback: ROLLBACK.md.
begin;

create function private.vady_admin_row(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'id', finding.id, 'class', finding.class, 'class_title', class.title_uk, 'area', class.area,
    'severity', class.severity, 'status', finding.status, 'status_by', finding.status_by,
    'status_at', finding.status_at, 'owner_line', finding.owner_line,
    'open_subjects', finding.open_subjects, 'teams', finding.teams,
    'first_seen_at', finding.first_seen_at, 'last_seen_at', finding.last_seen_at,
    'cleared_at', finding.cleared_at, 'reopened_count', finding.reopened_count)
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.id = p_finding
$$;
revoke all on function private.vady_admin_row(uuid) from public, anon, authenticated, service_role;

-- Every finding (filtering by status is the screen's), or those of one status.
create function public.admin_vady_findings(p_status text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('new', 'approved', 'later', 'in_progress', 'fixed', 'ignored') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select coalesce(pg_catalog.jsonb_agg(private.vady_admin_row(listed.id) order by listed.place), '[]'::jsonb)
    into answer
    from (
      select finding.id, pg_catalog.row_number() over (
          order by (finding.cleared_at is null) desc, class.severity desc, finding.last_seen_at desc,
            finding.id) as place
      from public.vady_findings as finding
      join private.vady_classes as class on class.class = finding.class
      where p_status is null or finding.status = p_status
      order by place
      limit 500
    ) as listed;
  return answer;
end;
$$;

create function public.admin_vady_finding(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  answer := private.vady_admin_row(p_id);
  if answer is null then return null; end if;
  return answer || (
    select pg_catalog.jsonb_build_object(
      'report_md', finding.report_md, 'report_model', finding.report_model, 'report_at', finding.report_at,
      'subjects', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'subject_key', s.subject_key, 'team_id', s.team_id, 'space_name', team.name,
            'first_seen_at', s.first_seen_at, 'cleared_at', s.cleared_at)
            order by (s.cleared_at is null) desc, s.subject_key), '[]'::jsonb)
        from (select * from public.vady_finding_subjects
              where finding_id = finding.id
              order by (cleared_at is null) desc, subject_key limit 50) as s
        left join public.teams as team on team.id = s.team_id),
      'events', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'at', e.at, 'kind', e.kind, 'detail', e.detail) order by e.id desc), '[]'::jsonb)
        from (select * from private.vady_events
              where finding_id = finding.id order by id desc limit 30) as e))
    from public.vady_findings as finding where finding.id = p_id);
end;
$$;

-- The owner, from any status to any other.
create function public.admin_vady_set_status(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return private.vady_set_status(p_id, p_status, 'owner:admin');
end;
$$;

create function public.admin_vady_state()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return pg_catalog.jsonb_build_object(
    'telegram_connected', exists (select 1 from private.vady_settings where tg_chat_id is not null),
    -- Null before the first pass. `checks_failed` is how many, as `checks_ok` is.
    'last_run', (
      select pg_catalog.jsonb_build_object('at', run.at, 'checks_ok', run.checks_ok,
        'checks_failed', pg_catalog.jsonb_array_length(run.checks_failed))
      from private.vady_runs as run order by run.at desc, run.id desc limit 1),
    'budget', private.vady_budget());
end;
$$;

-- Queues the test message with its buttons and wakes the function. With no chat bound: ok false.
create function public.admin_vady_send_test()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  update private.vady_settings set test_requested_at = pg_catalog.clock_timestamp(), test_claimed_at = null,
      updated_at = pg_catalog.clock_timestamp()
    where id and tg_chat_id is not null;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
  perform private.vady_invoke_tick();
  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_vady_findings(text), public.admin_vady_finding(uuid),
  public.admin_vady_set_status(uuid, text), public.admin_vady_state(), public.admin_vady_send_test()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_vady_findings(text), public.admin_vady_finding(uuid),
  public.admin_vady_set_status(uuid, text), public.admin_vady_state(), public.admin_vady_send_test()
  to authenticated;

commit;
