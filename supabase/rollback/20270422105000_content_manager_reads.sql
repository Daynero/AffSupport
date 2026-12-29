-- Takes 20270422105000 back: a content manager reads accounts and launches like any editor (what they
-- write stays refused by 20270422100000). Goes before the rollback of 20270422100000.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270422105000_content_manager_reads.sql
begin;
set local lock_timeout = '1900ms';

do $policies$
declare t text;
begin
  for t in select tablename from pg_policies
    where schemaname = 'public' and policyname = 'content_manager_does_not_read' loop
    execute format('drop policy content_manager_does_not_read on public.%I', t);
  end loop;
end
$policies$;

do $reads$
declare
  f regprocedure;
  body text;
begin
  foreach f in array array[
    'public.list_team_accounts(uuid)', 'public.list_team_account_archive(uuid,text,integer,text)',
    'public.list_team_agent_finance_legacy(uuid,uuid)',
    'public.list_team_agent_finance_history(uuid,uuid,jsonb,integer)',
    'public.list_launch_dictionaries(uuid)', 'public.get_launch_defaults(uuid)',
    'public.list_launch_batches(uuid,integer,timestamptz,uuid)', 'public.get_launch_batch(uuid,uuid)',
    'private.list_launches_pre_assignment(uuid,jsonb,integer)',
    'private.get_launch_pre_assignment(uuid,uuid,uuid)', 'public.get_launch_offer_defaults(uuid,uuid)',
    'public.list_launch_draft_snapshots(uuid,uuid)', 'public.list_launch_revisions(uuid,uuid,integer)',
    'public.get_launch_assignment(uuid,uuid)', 'public.get_launch_draft_other_writers(uuid,uuid,text)',
    'public.get_launch_sources(uuid,uuid)', 'public.get_team_accounts_overview(uuid,date,date,text)',
    'public.get_team_agent_finance_v2(uuid,date,date,text)',
    'public.get_team_agent_finance(uuid,date,date,text)',
    'public.list_team_account_two_factor_accounts(uuid)']::regprocedure[] loop
    body := pg_get_functiondef(f);
    -- The two that are put together had it before what they ask, the rest after the access check.
    body := regexp_replace(body,
      'if private\.is_content_manager\(p_team, auth\.uid\(\)\) then.*?end if;\s+result:=', 'result:=');
    body := regexp_replace(body,
      '\n  if private\.is_content_manager\(p_team, auth\.uid\(\)\) then.*?end if;', '');
    body := replace(body, ' and not private.is_content_manager(p_team, auth.uid())', '');
    if body like '%is_content_manager%' then
      raise exception 'CONTENT_MANAGER_READ_LEFT: %', f;
    end if;
    execute body;
  end loop;
end
$reads$;

drop function private.no_agent_finance(uuid, date, date);
drop function private.my_content_teams();
commit;
