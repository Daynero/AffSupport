-- 089: a task's brief may be 10 000 characters, and a person's open tasks can be counted.
--
-- Production, thirty days to 2026-12-20: a brief is a launch order — the campaign's name, its
-- settings, the ad's text and a tracking address of 600–800 characters. Two creatives' worth did not
-- fit 2 000, and what was pasted over it was cut without a word. The limit moves to 10 000 in the
-- table and in the two functions that check it before the table does; nothing else in them changes
-- (both bodies are the ones production runs, read back with pg_get_functiondef).
--
-- `count_my_open_team_tasks` is what the Tasks tab shows the person the work is given to: tasks
-- that are theirs and not done. They had no way to learn a task had arrived but to open the board
-- and look.

alter table public.team_tasks
  drop constraint team_tasks_note_check,
  add constraint team_tasks_note_check check (note is null or char_length(note) <= 10000);

CREATE OR REPLACE FUNCTION public.create_team_task(p_team uuid, p_title text, p_note text DEFAULT NULL::text, p_assignee uuid DEFAULT NULL::uuid, p_initial_material uuid DEFAULT NULL::uuid)
 RETURNS team_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  created public.team_tasks%rowtype;
  default_max integer;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 160
     or (p_note is not null and char_length(p_note) > 10000) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_assignee is not null and not private.team_task_assignee_is_active(p_team, p_assignee) then
    raise exception 'INVALID_ASSIGNEE' using errcode = '22023';
  end if;
  if p_initial_material is not null and not exists (
    select 1 from public.team_materials as material
    where material.id = p_initial_material
      and material.team_id = p_team
      and material.lifecycle = 'active'
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(
    (select team.task_progress_max_default from public.teams as team where team.id = p_team),
    100
  ) into default_max;

  insert into public.team_tasks (
    team_id, created_by, title, note, assignee_id, assignee_label_snapshot, progress_max
  ) values (
    p_team, actor, p_title, p_note, p_assignee,
    private.team_task_assignee_label(p_assignee), default_max
  ) returning * into created;

  if p_initial_material is not null then
    insert into public.team_task_attachments (
      team_id, task_id, material_id, position, attached_by
    ) values (p_team, created.id, p_initial_material, 0, actor);
  end if;

  perform private.append_library_contribution(
    p_team, actor, 'human_activity', 'task_created', 'success', null
  );
  return created;
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_team_task(p_team uuid, p_task uuid, p_patch jsonb)
 RETURNS team_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  current_task public.team_tasks%rowtype;
  updated_task public.team_tasks%rowtype;
  next_title text;
  next_note text;
  next_assignee uuid;
  next_status text;
  next_max integer;
  next_value integer;
  next_manual boolean;
  next_date date;
  explicit_value boolean;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb
     or exists (
       select 1 from jsonb_object_keys(p_patch) as key
       where key not in (
         'title','note','assigneeId','status','progressMax','progressValue',
         'dateOn','expectedUpdatedAt'
       )
     ) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  select * into current_task
  from public.team_tasks as task
  where task.id = p_task and task.team_id = p_team
  for update;
  if current_task.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if p_patch ? 'expectedUpdatedAt'
     and (p_patch ->> 'expectedUpdatedAt')::timestamptz is distinct from current_task.updated_at then
    raise exception 'SOURCE_CHANGED' using errcode = 'P0001';
  end if;

  next_title := current_task.title;
  if p_patch ? 'title' then
    if jsonb_typeof(p_patch -> 'title') <> 'string'
       or char_length(btrim(p_patch ->> 'title')) not between 1 and 160 then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    next_title := btrim(p_patch ->> 'title');
  end if;

  next_note := current_task.note;
  if p_patch ? 'note' then
    if jsonb_typeof(p_patch -> 'note') = 'null' then
      next_note := null;
    elsif jsonb_typeof(p_patch -> 'note') = 'string'
          and char_length(p_patch ->> 'note') <= 10000 then
      next_note := nullif(btrim(p_patch ->> 'note'), '');
    else
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  next_assignee := current_task.assignee_id;
  if p_patch ? 'assigneeId' then
    if jsonb_typeof(p_patch -> 'assigneeId') = 'null' then
      next_assignee := null;
    elsif jsonb_typeof(p_patch -> 'assigneeId') = 'string'
          and (p_patch ->> 'assigneeId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      next_assignee := (p_patch ->> 'assigneeId')::uuid;
    else
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
  end if;
  if next_assignee is not null and not private.team_task_assignee_is_active(p_team, next_assignee) then
    raise exception 'INVALID_ASSIGNEE' using errcode = '22023';
  end if;

  next_status := current_task.status;
  if p_patch ? 'status' then
    next_status := p_patch ->> 'status';
    if jsonb_typeof(p_patch -> 'status') <> 'string'
       or next_status not in ('todo','in_progress','done') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  -- The date the task is for. `null` puts it back to the day it was created.
  next_date := current_task.task_date;
  if p_patch ? 'dateOn' then
    if jsonb_typeof(p_patch -> 'dateOn') = 'null' then
      next_date := null;
    elsif jsonb_typeof(p_patch -> 'dateOn') = 'string'
          and (p_patch ->> 'dateOn') ~ '^\d{4}-\d{2}-\d{2}$' then
      next_date := (p_patch ->> 'dateOn')::date;
      -- A date outside this range is a typo, not a plan.
      if next_date < date '2000-01-01' or next_date > date '2100-01-01' then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
    else
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  next_max := current_task.progress_max;
  if p_patch ? 'progressMax' then
    if jsonb_typeof(p_patch -> 'progressMax') <> 'number'
       or (p_patch ->> 'progressMax') !~ '^[0-9]+$' then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    next_max := (p_patch ->> 'progressMax')::integer;
  end if;

  explicit_value := p_patch ? 'progressValue';
  next_value := current_task.progress_value;
  next_manual := current_task.progress_manually_set;
  if explicit_value then
    if jsonb_typeof(p_patch -> 'progressValue') <> 'number'
       or (p_patch ->> 'progressValue') !~ '^[0-9]+$' then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    next_value := (p_patch ->> 'progressValue')::integer;
    next_manual := true;
  end if;
  if next_max not between 1 and 10000 or next_value not between 0 and next_max then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  update public.team_tasks as task
     set title = next_title,
         note = next_note,
         assignee_id = next_assignee,
         assignee_label_snapshot = case
           when next_assignee is null then task.assignee_label_snapshot
           else private.team_task_assignee_label(next_assignee) end,
         status = next_status,
         task_date = next_date,
         progress_max = next_max,
         progress_value = next_value,
         progress_manually_set = next_manual,
         completed_at = case
           when next_status = 'done' then coalesce(task.completed_at, clock_timestamp())
           else null end
   where task.id = p_task and task.team_id = p_team
   returning * into updated_task;

  if current_task.status <> 'done' and updated_task.status = 'done' then
    perform private.append_library_contribution(
      p_team, actor, 'human_activity', 'task_completed', 'success', null
    );
  end if;
  return updated_task;
exception
  when invalid_text_representation or datetime_field_overflow then
    raise exception 'INVALID_INPUT' using errcode = '22023';
end;
$function$;

create function public.count_my_open_team_tasks(p_team uuid)
returns integer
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
  return (
    select count(*)::integer
    from public.team_tasks as task
    where task.team_id = p_team
      and task.assignee_id = actor
      and task.status <> 'done'
  );
end;
$$;

revoke all on function public.count_my_open_team_tasks(uuid) from public, anon;
grant execute on function public.count_my_open_team_tasks(uuid) to authenticated;

-- Read through team_tasks_assignee_idx (team_id, assignee_id), which 018 added for the same question.
