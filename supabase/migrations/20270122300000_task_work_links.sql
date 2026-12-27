-- 089: the work started from a task is written down against it.
--
-- A brief says «launch through catalogs»; the person it is given to opens a video of the task,
-- presses «Quick launch», and the catalog that comes out lived only in «Launches». The author
-- asked for the catalog's address in a messenger, and the task stayed «to do» until somebody
-- remembered to move it (production, thirty days to 2026-12-20: «in progress» is set by the
-- author in 316 of 370 cases — as a way to say «this is yours now»).
--
-- 1. `team_task_quick_catalogs` — a quick-catalog attempt started from a task's file.
--    `team_task_launches` — a launch started the same way. (The second table was first written
--    for 074, which never shipped; beta carries it, production does not, so it is created here
--    `if not exists`. The functions 074 left on beta are not touched and nothing calls them.)
-- 2. `link_team_task_work` writes the link and moves a task that is «to do» to «in progress».
--    «Done» stays a person's word: the launch in Facebook happens outside Soty.
-- 3. `list_team_task_work` — what a task has produced: its catalogs with state and address, its
--    launches. `list_team_work_tasks` — the other way: the task a catalog attempt or a launch
--    belongs to, for «Launches».
--
-- Additive: two tables, four functions. Rollback: ROLLBACK.md.

set local lock_timeout = '350ms';

create table if not exists public.team_task_quick_catalogs (
  team_id uuid not null references public.teams(id) on delete cascade,
  task_id uuid not null,
  attempt_id uuid not null,
  attached_by uuid references auth.users(id) on delete set null,
  attached_at timestamptz not null default clock_timestamp(),
  primary key (task_id, attempt_id),
  foreign key (task_id, team_id) references public.team_tasks(id, team_id) on delete cascade,
  foreign key (attempt_id, team_id)
    references private.quick_catalog_attempts(id, team_id) on delete cascade
);

create index if not exists team_task_quick_catalogs_attempt_idx
  on public.team_task_quick_catalogs (team_id, attempt_id);

alter table public.team_task_quick_catalogs enable row level security;
alter table public.team_task_quick_catalogs force row level security;
revoke all on public.team_task_quick_catalogs from public, anon, authenticated;

-- Named team_*: it is in the cleanup inventory, and an unfenced table there switches the
-- cleanup of task attachments off for the whole database.
create or replace trigger task_cleanup_reference_fence
  before insert or update on public.team_task_quick_catalogs
  for each row execute function private.guard_task_cleanup_reference();

create table if not exists public.team_task_launches (
  team_id uuid not null references public.teams(id) on delete cascade,
  task_id uuid not null,
  launch_id uuid not null,
  attached_by uuid references auth.users(id) on delete set null,
  attached_at timestamptz not null default now(),
  primary key (task_id, launch_id),
  foreign key (task_id, team_id) references public.team_tasks(id, team_id) on delete cascade,
  foreign key (launch_id, team_id) references public.team_launches(id, team_id) on delete cascade
);

create index if not exists team_task_launches_launch_idx
  on public.team_task_launches (team_id, launch_id);

alter table public.team_task_launches enable row level security;
alter table public.team_task_launches force row level security;
revoke all on public.team_task_launches from public, anon, authenticated;

create or replace trigger task_cleanup_reference_fence
  before insert or update on public.team_task_launches
  for each row execute function private.guard_task_cleanup_reference();

create or replace function public.link_team_task_work(
  p_team uuid,
  p_task uuid,
  p_attempt_key uuid default null,
  p_launch uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  task public.team_tasks%rowtype;
  attempt uuid;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if (p_attempt_key is null) = (p_launch is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into task from public.team_tasks
   where team_id = p_team and id = p_task for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_attempt_key is not null then
    -- Only the attempt of the one asking: an attempt key is not a secret worth guessing, and
    -- nobody links somebody else's work to a task.
    select a.id into attempt from private.quick_catalog_attempts a
     where a.team_id = p_team and a.actor_id = actor and a.attempt_key = p_attempt_key;
    if attempt is null then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
    insert into public.team_task_quick_catalogs (team_id, task_id, attempt_id, attached_by)
    values (p_team, p_task, attempt, actor)
    on conflict (task_id, attempt_id) do nothing;
  else
    perform 1 from public.team_launches
     where team_id = p_team and id = p_launch and archived_at is null;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
    insert into public.team_task_launches (team_id, task_id, launch_id, attached_by)
    values (p_team, p_task, p_launch, actor)
    on conflict (task_id, launch_id) do nothing;
  end if;

  if task.status = 'todo' then
    update public.team_tasks set status = 'in_progress', updated_at = clock_timestamp()
     where team_id = p_team and id = p_task;
    return jsonb_build_object('status', 'in_progress', 'moved', true);
  end if;
  update public.team_tasks set updated_at = clock_timestamp()
   where team_id = p_team and id = p_task;
  return jsonb_build_object('status', task.status, 'moved', false);
end $$;

revoke all on function public.link_team_task_work(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.link_team_task_work(uuid, uuid, uuid, uuid) to authenticated;

create or replace function public.list_team_task_work(p_team uuid, p_task uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null or not private.can(p_team, 'view', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'catalogs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'attemptId', link.attempt_id,
          'ordinal', r.ordinal,
          'state', r.state,
          'catalogId', case when m.id is not null then r.catalog_id end,
          'name', m.name,
          'url', case when m.id is not null and r.state = 'ready' then c.sheet_url end,
          'startedAt', a.created_at,
          'startedBy', a.actor_id,
          'startedByLabel', private.team_task_assignee_label(a.actor_id)
        ) order by a.created_at, a.id, r.ordinal)
      from public.team_task_quick_catalogs link
      join private.quick_catalog_attempts a on a.id = link.attempt_id and a.team_id = link.team_id
      join private.quick_catalog_rows r on r.attempt_id = a.id
      left join public.team_product_catalogs c
        on c.team_id = r.team_id and c.material_id = r.catalog_id
      left join public.team_materials m
        on m.team_id = r.team_id and m.id = c.material_id and m.lifecycle = 'active'
      where link.team_id = p_team and link.task_id = p_task
        and a.canceled_at is null and r.state <> 'canceled'
        -- A catalog that was made and later deleted is no longer a result of the task.
        and not (r.state = 'ready' and m.id is null)
    ), '[]'::jsonb),
    'launches', coalesce((
      select jsonb_agg(link.launch_id order by link.attached_at, link.launch_id)
      from public.team_task_launches link
      join public.team_launches launch
        on launch.id = link.launch_id and launch.team_id = link.team_id
      where link.team_id = p_team and link.task_id = p_task and launch.archived_at is null
    ), '[]'::jsonb)
  );
end $$;

revoke all on function public.list_team_task_work(uuid, uuid) from public, anon;
grant execute on function public.list_team_task_work(uuid, uuid) to authenticated;

create or replace function public.list_team_work_tasks(
  p_team uuid,
  p_attempts uuid[] default '{}',
  p_launches uuid[] default '{}'
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null or not private.can(p_team, 'view', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_attempts), 0) > 200 or coalesce(cardinality(p_launches), 0) > 200 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(found.item order by found.at, found.task_id)
    from (
      select link.attached_at as at, task.id as task_id, jsonb_build_object(
          'attemptId', link.attempt_id, 'launchId', null,
          'taskId', task.id, 'title', task.title, 'status', task.status) as item
      from public.team_task_quick_catalogs link
      join public.team_tasks task on task.id = link.task_id and task.team_id = link.team_id
      where link.team_id = p_team and link.attempt_id = any(coalesce(p_attempts, '{}'))
      union all
      select link.attached_at, task.id, jsonb_build_object(
          'attemptId', null, 'launchId', link.launch_id,
          'taskId', task.id, 'title', task.title, 'status', task.status)
      from public.team_task_launches link
      join public.team_tasks task on task.id = link.task_id and task.team_id = link.team_id
      where link.team_id = p_team and link.launch_id = any(coalesce(p_launches, '{}'))
    ) found
  ), '[]'::jsonb);
end $$;

revoke all on function public.list_team_work_tasks(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.list_team_work_tasks(uuid, uuid[], uuid[]) to authenticated;
