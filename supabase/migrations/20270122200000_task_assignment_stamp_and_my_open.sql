-- 089: a task says who gave it and when, and a person can ask what is on them.
--
-- The person the work is given to had no way to learn a task had arrived but to open the board
-- and look (production, thirty days to 2026-12-20: the author marks «in progress» as «yours now»
-- and tells the other in a messenger). A task carried only who created it — not who handed it
-- over, nor when, so nothing could tell a task given a minute ago from one given last month.
--
-- 1. `assigned_at` / `assigned_by`, stamped by a trigger whenever the assignee changes. A trigger
--    and not a line in `create_team_task` / `update_team_task`: bulk assignment, a copy and any
--    later writer are covered without knowing the rule. Rows from before stay null — «given before
--    anyone kept track» — and are never announced.
-- 2. `my_open_team_tasks`: how many tasks are mine and not done (the figure on the Tasks tab), and
--    the one most recently given to me by somebody else (what the web announces once).

set local lock_timeout = '950ms';

alter table public.team_tasks
  add column if not exists assigned_at timestamptz,
  add column if not exists assigned_by uuid;

create function private.stamp_team_task_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.assignee_id is null then
    new.assigned_at := null;
    new.assigned_by := null;
  elsif tg_op = 'INSERT' then
    new.assigned_at := clock_timestamp();
    new.assigned_by := auth.uid();
  elsif new.assignee_id is distinct from old.assignee_id then
    new.assigned_at := clock_timestamp();
    new.assigned_by := auth.uid();
  else
    -- The stamp is the trigger's alone: a patch cannot back-date it or sign it for someone else.
    new.assigned_at := old.assigned_at;
    new.assigned_by := old.assigned_by;
  end if;
  return new;
end;
$$;

revoke all on function private.stamp_team_task_assignment() from public, anon, authenticated;

create trigger stamp_team_task_assignment
  before insert or update on public.team_tasks
  for each row execute function private.stamp_team_task_assignment();

create function public.my_open_team_tasks(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null or not private.can(p_team, 'view', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'count', (
      select count(*)
      from public.team_tasks as task
      where task.team_id = p_team
        and task.assignee_id = actor
        and task.status <> 'done'
    ),
    'latest', (
      select jsonb_build_object(
        'id', task.id,
        'title', task.title,
        'assignedAt', task.assigned_at,
        'assignedBy', task.assigned_by,
        'assignedByLabel', private.team_task_assignee_label(task.assigned_by)
      )
      from public.team_tasks as task
      where task.team_id = p_team
        and task.assignee_id = actor
        and task.status <> 'done'
        and task.assigned_at is not null
        and task.assigned_by is distinct from actor
      order by task.assigned_at desc, task.id
      limit 1
    )
  );
end;
$$;

revoke all on function public.my_open_team_tasks(uuid) from public, anon;
grant execute on function public.my_open_team_tasks(uuid) to authenticated;

-- Read through team_tasks_assignee_idx (team_id, assignee_id), which 018 added for the same question.
