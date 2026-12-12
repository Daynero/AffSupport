-- Material tags (2026-12-11, owner): the colour dots on files give way to named tags that go on
-- folders and on any file, so one video is not launched on another product by mistake.
--
-- The tags are the 018/019 dictionary with a third set in it (`scope = 'material'`): the same
-- name length, colours and sixty-per-set limit. Seeing them takes view access, writing them
-- takes edit access, and every write goes through an RPC. Additive; ROLLBACK.md names the
-- reverse steps.
begin;

-- 1. The third set ---------------------------------------------------------------------------

alter table public.team_labels drop constraint team_labels_scope;
alter table public.team_labels
  add constraint team_labels_scope check (scope in ('task', 'agent', 'material'));

-- 2. What carries a tag ----------------------------------------------------------------------

create table public.team_material_label_links (
  team_id uuid not null references public.teams(id) on delete cascade,
  material_id uuid not null,
  label_id uuid not null,
  attached_by uuid not null references auth.users(id) on delete restrict,
  attached_at timestamptz not null default now(),
  -- The key is the pair, so a realtime DELETE (which carries the key only) names both sides.
  primary key (material_id, label_id),
  foreign key (material_id, team_id)
    references public.team_materials(id, team_id) on delete cascade,
  foreign key (label_id, team_id)
    references public.team_labels(id, team_id) on delete cascade
);

create index team_material_label_links_label_idx
  on public.team_material_label_links (label_id, material_id);
create index team_material_label_links_team_idx
  on public.team_material_label_links (team_id, material_id);

alter table public.team_material_label_links enable row level security;
alter table public.team_material_label_links force row level security;

create policy team_material_label_links_select_team
on public.team_material_label_links for select to authenticated
using (private.can(team_id, 'view', auth.uid()));

revoke all on table public.team_material_label_links from public, anon, authenticated;
grant select (team_id, material_id, label_id, attached_at)
on table public.team_material_label_links to authenticated;

-- A file under automatic task cleanup keeps its fence: a tag on it is a reference to it.
create trigger task_cleanup_reference_fence
before insert or update on public.team_material_label_links
for each row execute function private.guard_task_cleanup_reference();

alter publication supabase_realtime add table public.team_material_label_links (
  team_id, material_id, label_id, attached_at
);

-- The tags of one file or folder, in the order the chips are drawn.
create function private.team_material_label_ids(p_material uuid)
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select coalesce(
    pg_catalog.array_agg(label.id order by pg_catalog.lower(label.name), label.id),
    '{}'::uuid[]
  )
  from public.team_material_label_links as link
  join public.team_labels as label on label.id = link.label_id
  where link.material_id = p_material;
$$;

revoke all on function private.team_material_label_ids(uuid)
from public, anon, authenticated, service_role;

-- 3. The dictionary's functions learn the third set -------------------------------------------

create or replace function public.list_team_labels(p_team uuid, p_scope text default 'task')
returns table (
  id uuid,
  team_id uuid,
  scope text,
  name text,
  color text,
  usage_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_scope not in ('task', 'agent', 'material') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return query
  select label.id, label.team_id, label.scope, label.name, label.color,
         case label.scope
           when 'task' then (
             select count(*) from public.team_task_label_links as link
             where link.label_id = label.id
           )
           when 'agent' then (
             select count(*) from public.team_agent_labels as link
             where link.label_id = label.id
           )
           -- Files in the trash are not counted: the number is what a person can see.
           else (
             select count(*) from public.team_material_label_links as link
             join public.team_materials as material on material.id = link.material_id
             where link.label_id = label.id and material.lifecycle = 'active'
           )
         end as usage_count,
         label.created_at, label.updated_at
  from public.team_labels as label
  where label.team_id = p_team and label.scope = p_scope
  order by lower(label.name), label.id;
end;
$$;

create or replace function public.create_team_label(
  p_team uuid,
  p_name text,
  p_color text default 'purple',
  p_scope text default 'task'
)
returns public.team_labels
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  clean_name text := private.team_label_name(p_name);
  clean_color text := coalesce(nullif(btrim(coalesce(p_color, '')), ''), 'purple');
  created public.team_labels%rowtype;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if clean_name is null or char_length(clean_name) > 24
     or clean_color not in
        ('purple', 'blue', 'teal', 'green', 'honey', 'orange', 'red', 'pink', 'slate')
     or p_scope not in ('task', 'agent', 'material') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- Sixty per set, not sixty in total: the sets are read in different places and none should
  -- be able to crowd the others out.
  if (select count(*) from public.team_labels as existing
      where existing.team_id = p_team and existing.scope = p_scope) >= 60 then
    raise exception 'WRONG_STATE' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.team_labels as existing
    where existing.team_id = p_team
      and existing.scope = p_scope
      and lower(existing.name) = lower(clean_name)
  ) then
    raise exception 'NAME_CONFLICT' using errcode = '23505';
  end if;

  insert into public.team_labels (team_id, created_by, name, color, scope)
  values (p_team, actor, clean_name, clean_color, p_scope)
  returning * into created;
  return created;
end;
$$;

-- 4. Tagging many at once ---------------------------------------------------------------------

-- Adds and removes tags on up to 500 files and folders in one statement each. A material that
-- is gone (trashed or deleted meanwhile) is named in `skipped`; when none is left it is
-- NOT_FOUND. A tag named in both lists ends up on.
create function public.set_team_material_labels(
  p_team uuid,
  p_materials uuid[],
  p_add uuid[] default '{}',
  p_remove uuid[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  adding uuid[] := coalesce(p_add, '{}'::uuid[]);
  removing uuid[] := coalesce(p_remove, '{}'::uuid[]);
  targets uuid[];
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_materials is null or cardinality(p_materials) not between 1 and 500
     or array_position(p_materials, null) is not null
     or cardinality(adding) > 60 or cardinality(removing) > 60
     or array_position(adding, null) is not null or array_position(removing, null) is not null
     or cardinality(adding) + cardinality(removing) = 0 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(adding) as wanted(id)
    where not exists (
      select 1 from public.team_labels as label
      where label.id = wanted.id and label.team_id = p_team and label.scope = 'material'
    )
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  select array_agg(material.id order by material.id) into targets
  from public.team_materials as material
  where material.team_id = p_team and material.id = any(p_materials)
    and material.lifecycle = 'active';
  if targets is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  delete from public.team_material_label_links as link
  where link.team_id = p_team and link.material_id = any(targets)
    and link.label_id = any(removing);

  insert into public.team_material_label_links (team_id, material_id, label_id, attached_by)
  select p_team, target.id, wanted.id, actor
  from unnest(targets) as target(id)
  cross join (select distinct unnest(adding) as id) as wanted
  order by target.id, wanted.id
  on conflict (material_id, label_id) do nothing;

  return jsonb_build_object(
    'materials', (
      select jsonb_agg(
        jsonb_build_object('id', target.id, 'labels', private.team_material_label_ids(target.id))
        order by target.id
      )
      from unnest(targets) as target(id)
    ),
    'skipped', to_jsonb(array(
      select distinct wanted.id from unnest(p_materials) as wanted(id)
      where not wanted.id = any(targets)
    ))
  );
end;
$$;

revoke all on function public.set_team_material_labels(uuid, uuid[], uuid[], uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.set_team_material_labels(uuid, uuid[], uuid[], uuid[])
to authenticated;

comment on table public.team_labels is
  'Features 018/019: the tags a space keeps, in three sets — task, agent and material tags.';
comment on table public.team_material_label_links is
  'Material tags: which files and folders carry which tag of the material set.';

commit;
