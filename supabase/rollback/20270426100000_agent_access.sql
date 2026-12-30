-- Takes 20270426100000 back. Every key stops working at once and is lost with the journal of the
-- agents; what the agents made in the spaces stays, and its lines in the history keep their mark.
-- Take the edge function `mcp` out first, or it answers that Soty is unavailable.
begin;
set local lock_timeout = '5s';

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron')
     and exists (select 1 from pg_class where oid = to_regclass('cron.job')) then
    perform cron.unschedule(jobid) from cron.job where jobname = 'soty-agent-access-sweep';
  end if;
end
$cron$;

drop view public.analytics_agent_access_calls;
drop view public.analytics_agent_accesses;
drop trigger team_audit_events_agent on public.team_audit_events;
drop function private.mark_agent_audit();
drop function public.service_agent_access_finish(text, uuid, text, text, jsonb);
drop function public.service_agent_access_call(text, uuid, text, jsonb);
drop function public.service_agent_access_begin(text, text, text, uuid, text, text, text);
drop function public.service_agent_access_open(text);
drop function public.revoke_agent_access(uuid);
drop function public.list_agent_accesses();
drop function public.create_agent_access(text, text, uuid[], integer);
drop function private.agent_access_sweep();
drop function private.agent_access_by_key(text);
drop function private.agent_access_refusal(private.agent_access_keys, text, uuid);
drop function private.agent_access_json(uuid);
drop table private.agent_access_functions;
drop table private.agent_access_calls;
drop table private.agent_access_spaces;
drop table private.agent_access_keys;

do $exempt$
begin
  execute regexp_replace(pg_get_functiondef('private.task_cleanup_exempt_tables()'::regprocedure),
    '    \(''private'', ''agent_access_[a-z]+'', [^\n]*\n', '', 'g');
end
$exempt$;
commit;
