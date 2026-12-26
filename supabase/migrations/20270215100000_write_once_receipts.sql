-- A task, and a launch written on an ad account's agent, are made once per request.
--
-- When the answer to `create_team_task` or `add_team_agent_run` was lost on the way back, the page
-- could only say that it failed. The person pressed again and the space had two. The page now sends
-- its own id with the request; a repeat of the same id answers with what the first one made.
--
-- The two functions the pages in use call today stay as they are: these stand beside them.
begin;
set local lock_timeout = '950ms';

-- Not named `team_*` and with no jsonb: it holds no reference to a material, so it is not part of
-- the attachment-cleanup inventory (`private.task_cleanup_reference_tables`).
create table private.write_once_receipts (
  team_id uuid not null references public.teams(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  -- What was asked for, so that one id is never the answer to two different requests.
  request_digest text not null,
  -- The row that was made. No foreign key: a row deleted since is looked for and not found.
  result_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (team_id, actor_id, request_id)
);
alter table private.write_once_receipts enable row level security;
alter table private.write_once_receipts force row level security;
revoke all on private.write_once_receipts from public, anon, authenticated;

-- Holds the request id until the transaction ends, and says what it made before, if anything.
-- Two copies of one request that arrive together take turns here: the second finds the receipt.
create function private.write_once_begin(p_team uuid, p_actor uuid, p_request uuid, p_digest text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt private.write_once_receipts%rowtype;
begin
  if p_request is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('write-once:' || p_team::text || p_actor::text || p_request::text, 0)
  );
  select * into receipt
  from private.write_once_receipts as r
  where r.team_id = p_team and r.actor_id = p_actor and r.request_id = p_request;
  if found and receipt.request_digest <> p_digest then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return receipt.result_id;
end;
$$;

create function private.write_once_end(
  p_team uuid, p_actor uuid, p_request uuid, p_digest text, p_result uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.write_once_receipts (team_id, actor_id, request_id, request_digest, result_id)
  values (p_team, p_actor, p_request, p_digest, p_result)
  on conflict (team_id, actor_id, request_id)
    do update set result_id = excluded.result_id, created_at = now();
  -- A page repeats a request within minutes. A person's own old receipts leave with the next write.
  delete from private.write_once_receipts as r
  where r.team_id = p_team and r.actor_id = p_actor and r.created_at < now() - interval '1 day';
end;
$$;

create function public.create_team_task_once(
  p_team uuid,
  p_request uuid,
  p_title text,
  p_note text default null,
  p_assignee uuid default null,
  p_initial_material uuid default null
)
returns public.team_tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  digest text := pg_catalog.md5(
    pg_catalog.jsonb_build_array('task', p_title, p_note, p_assignee, p_initial_material)::text
  );
  made uuid;
  task public.team_tasks%rowtype;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  made := private.write_once_begin(p_team, actor, p_request, digest);
  if made is not null then
    select * into task from public.team_tasks as t where t.id = made and t.team_id = p_team;
    if found then
      return task;
    end if;
    -- Made, and deleted since: this is a wish for a new one.
  end if;
  task := public.create_team_task(p_team, p_title, p_note, p_assignee, p_initial_material);
  perform private.write_once_end(p_team, actor, p_request, digest, task.id);
  return task;
end;
$$;

create function public.add_team_agent_run_once(
  p_team uuid, p_request uuid, p_agent uuid, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  digest text := pg_catalog.md5(
    pg_catalog.jsonb_build_array('agent_run', p_agent, p_note)::text
  );
  made uuid;
  before_ids uuid[];
  answer jsonb;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  made := private.write_once_begin(p_team, actor, p_request, digest);
  if made is not null and exists (
    select 1 from public.team_agent_runs as run
    where run.id = made and run.team_id = p_team and run.agent_row_id = p_agent
  ) then
    return private.team_agent_json(p_agent);
  end if;

  -- `add_team_agent_run` answers with the whole agent and does not name the run it made. The
  -- workspace lock it takes is taken here first, so the run that is new after it is its own.
  perform private.account_workspace_lock(p_team, actor);
  select coalesce(pg_catalog.array_agg(run.id), '{}'::uuid[]) into before_ids
  from public.team_agent_runs as run
  where run.agent_row_id = p_agent and run.team_id = p_team;

  answer := public.add_team_agent_run(p_team, p_agent, p_note);

  select run.id into strict made
  from public.team_agent_runs as run
  where run.agent_row_id = p_agent and run.team_id = p_team and run.id <> all (before_ids);
  perform private.write_once_end(p_team, actor, p_request, digest, made);
  return answer;
end;
$$;

revoke all on function private.write_once_begin(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function private.write_once_end(uuid, uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.create_team_task_once(uuid, uuid, text, text, uuid, uuid)
  from public, anon;
grant execute on function public.create_team_task_once(uuid, uuid, text, text, uuid, uuid)
  to authenticated;
revoke all on function public.add_team_agent_run_once(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.add_team_agent_run_once(uuid, uuid, uuid, text) to authenticated;

commit;
