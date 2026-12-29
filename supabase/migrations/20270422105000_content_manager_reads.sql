-- What a content manager is answered about accounts, their spending and launches: nothing
-- (20270422100000 refuses the writing of it).
--
-- * A list is empty in the shape an empty space has, so a page of an older site opens and shows its
--   empty state instead of an error. A launch asked for by its number is not found.
-- * Direct reads are closed by a policy of its own beside the one there is. It is asked once a query,
--   not once a row. The signal tables stay open: they say that something changed, not what.
-- * A task still says which cabinet it is about: that is the work a designer is given.
--
-- Forward-only: no row is changed. Reverse: supabase/rollback/20270422105000_content_manager_reads.sql.

set local lock_timeout = '250ms';

create function private.my_content_teams() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.team_id), '{}'::uuid[]) from public.team_members as m
  where m.user_id = auth.uid() and m.status = 'active' and m.duty is not null;
$$;
revoke all on function private.my_content_teams() from public, anon, authenticated, service_role;
-- As private.can: a policy runs it as the person who reads.
grant execute on function private.my_content_teams() to authenticated;

do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.team_accounts, public.team_account_agents, public.team_agent_finance_values,
        public.team_agent_finance_events, public.team_agent_finance_legacy,
        public.team_agent_transfer_events, public.team_agent_placements,
        public.team_account_parent_history, public.team_account_lifecycle_events
        in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

do $policies$
declare t text;
begin
  foreach t in array array['team_accounts', 'team_account_agents', 'team_agent_finance_values',
    'team_agent_finance_events', 'team_agent_finance_legacy', 'team_agent_transfer_events',
    'team_agent_placements', 'team_account_parent_history', 'team_account_lifecycle_events'] loop
    execute format('create policy content_manager_does_not_read on public.%I as restrictive
      for select to authenticated
      using (team_id <> all ((select private.my_content_teams())::uuid[]))', t);
  end loop;
end
$policies$;

create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'CONTENT_MANAGER_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $reads$
declare
  finance constant text := 'perform private.finance_access(p_team,''view'');';
  launch constant text := 'perform private.launch_access(p_team,''view'');';
  launch_spaced constant text := 'perform private.launch_access(p_team, ''view'');';
  out_of constant text := 'if private.is_content_manager(p_team, auth.uid()) then ';
  missing constant text := 'raise exception ''NOT_FOUND'' using errcode = ''P0002''; end if;';
  item record;
begin
  -- After the access is checked: the answer an empty space gives.
  for item in select * from (values
    ('public.list_team_accounts(uuid)', finance, 'return;'),
    ('public.list_team_account_archive(uuid,text,integer,text)', finance,
      'return ''{"items": [], "next": null}''::jsonb;'),
    ('public.list_team_agent_finance_legacy(uuid,uuid)', finance, 'return ''[]''::jsonb;'),
    ('public.list_team_agent_finance_history(uuid,uuid,jsonb,integer)', finance,
      'return ''{"events": [], "transfers": [], "nextCursor": null}''::jsonb;'),
    ('public.list_launch_dictionaries(uuid)', launch,
      'return ''{"offers": [], "buyers": []}''::jsonb;'),
    ('public.get_launch_defaults(uuid)', launch, 'return null;'),
    ('public.list_launch_batches(uuid,integer,timestamptz,uuid)', launch,
      'return ''{"items": [], "hasMore": false, "nextCursor": null}''::jsonb;'),
    ('public.get_launch_batch(uuid,uuid)', launch, 'return null;'),
    ('private.list_launches_pre_assignment(uuid,jsonb,integer)', launch_spaced,
      'return ''{"items": [], "nextCursor": null}''::jsonb;')
  ) as v(signature, access, answer) loop
    perform pg_temp.edit(item.signature::regprocedure, item.access,
      item.access || E'\n  ' || out_of || item.answer || ' end if;');
  end loop;

  -- By its number.
  for item in select * from (values
    ('private.get_launch_pre_assignment(uuid,uuid,uuid)', launch),
    ('public.get_launch_offer_defaults(uuid,uuid)', launch),
    ('public.list_launch_draft_snapshots(uuid,uuid)', launch_spaced),
    ('public.list_launch_revisions(uuid,uuid,integer)', launch),
    ('public.get_launch_assignment(uuid,uuid)', launch),
    ('public.get_launch_draft_other_writers(uuid,uuid,text)', launch_spaced),
    ('public.get_launch_sources(uuid,uuid)', 'perform private.launch_access(p_team,''edit'');')
  ) as v(signature, access) loop
    perform pg_temp.edit(item.signature::regprocedure, item.access,
      item.access || E'\n  ' || out_of || missing);
  end loop;
end
$reads$;

select pg_temp.edit('public.list_team_account_two_factor_accounts(uuid)'::regprocedure,
  $a$where account.team_id = p_team$a$,
  $b$where account.team_id = p_team and not private.is_content_manager(p_team, auth.uid())$b$);

-- The two that are put together from other answers. They have checked the access by then.
select pg_temp.edit('public.get_team_accounts_overview(uuid,date,date,text)'::regprocedure,
  $a$result:=private.get_team_accounts_overview_pre_assignment(p_team,p_from,p_to,p_timezone);$a$,
  $b$if private.is_content_manager(p_team, auth.uid()) then
  return '{"schemaVersion": 1, "coverage": "complete", "accounts": [], "launchCoverage": "complete",
    "launchSummaries": [], "launchAssignments": [], "assignmentCoverage": "complete",
    "agentOrderVersions": {}, "socialOrderVersion": "0"}'::jsonb;
 end if;
 result:=private.get_team_accounts_overview_pre_assignment(p_team,p_from,p_to,p_timezone);$b$);
select pg_temp.edit('public.get_team_agent_finance_v2(uuid,date,date,text)'::regprocedure,
  $a$result:=private.account_finance_snapshot_pre_birth_038(p_team,p_from,p_to,p_timezone);$a$,
  $b$if private.is_content_manager(p_team, auth.uid()) then
  return private.no_agent_finance(p_team, p_from, p_to) || jsonb_build_object('schemaVersion', 2,
    'timezone', p_timezone,
    'lifecycle', '{"accounts": [], "agents": [], "events": [], "parents": []}'::jsonb);
 end if;
 result:=private.account_finance_snapshot_pre_birth_038(p_team,p_from,p_to,p_timezone);$b$);
select pg_temp.edit('public.get_team_agent_finance(uuid,date,date,text)'::regprocedure,
  $a$perform private.finance_access(p_team,'view');$a$,
  $b$perform private.finance_access(p_team,'view');
  if private.is_content_manager(p_team, auth.uid()) then
    return private.no_agent_finance(p_team, p_from, p_to);
  end if;$b$);

create function private.no_agent_finance(p_team uuid, p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('schemaVersion', 1, 'teamId', t.id, 'teamName', t.name, 'from', p_from,
    'to', p_to, 'currency', 'USD', 'accounts', '[]'::jsonb, 'agents', '[]'::jsonb,
    'fields', '[]'::jsonb, 'placements', '[]'::jsonb, 'generatedAt', clock_timestamp())
  from public.teams as t where t.id = p_team;
$$;
revoke all on function private.no_agent_finance(uuid, date, date)
  from public, anon, authenticated, service_role;
