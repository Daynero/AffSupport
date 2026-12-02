-- 079 US4: a catalog keeps its previous name only where that name is used.
--
-- Before: every confirmed rename stored the old name as an alias, and the
-- result always printed it, even when no link, sub or campaign carried it.
-- An R2 rename (service_mutate_space_materials) stored nothing at all, so a
-- name that live links did carry was lost.
--
-- Now:
-- * Usage is proven per name and per place: link, sub, campaign. Campaign
--   names (team_launch_campaigns and edited result overrides) are new
--   evidence: the "catalog name" template block can put the name there.
-- * An alias is admitted only for a name in use. Intermediate names that
--   nothing used are never kept, whichever path renamed the catalog.
-- * Any rename of a catalog material (Drive settle, R2 mutation, sync)
--   offers the old name as an alias; the admission rule above decides.
-- * Readers (catalog list, launch result, rename context) see only names in
--   use, with the places, so a full rename leaves no visible trace.

alter table private.catalog_name_aliases alter column operation_id drop not null;

create function private.catalog_name_usage(p_team uuid, p_material uuid, p_name text)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  with evidence(place, value) as (
    select 'link', c.source_link
      from public.team_product_catalogs c
      where c.team_id = p_team and c.material_id = p_material
    union all
    select 'link', r.generated_url
      from public.team_launch_revision_catalogs c
      join public.team_launch_revisions r on r.id = c.revision_id and r.team_id = c.team_id
      where c.team_id = p_team and c.material_id = p_material
    union all
    select 'sub', v.value #>> '{}'
      from public.team_launch_revision_catalogs c
      join public.team_launch_revisions r on r.id = c.revision_id and r.team_id = c.team_id
      cross join lateral jsonb_each(coalesce(r.sub_values, '{}'::jsonb)) v
      where c.team_id = p_team and c.material_id = p_material and jsonb_typeof(v.value) = 'string'
    union all
    select 'sub', v.value #>> '{}'
      from public.team_launch_revision_catalogs c
      join public.team_launch_revisions r on r.id = c.revision_id and r.team_id = c.team_id
      cross join lateral jsonb_each(
        case when jsonb_typeof(r.result_overrides -> 'subValues') = 'object'
          then r.result_overrides -> 'subValues' else '{}'::jsonb end) v
      where c.team_id = p_team and c.material_id = p_material and jsonb_typeof(v.value) = 'string'
    union all
    select 'sub', i.checkpoint #>> '{launchSubBinding,name}'
      from private.catalog_generation_intents i
      join public.team_launch_generations g
        on g.team_id = i.team_id and g.actor_id = i.actor_id
       and i.request_key = 'launch:' || g.id::text || ':catalog'
      join public.team_launch_revisions r on r.id = g.revision_id and r.team_id = g.team_id
      where i.team_id = p_team and i.state = 'registered'
        and i.result #>> '{catalog,materialId}' = p_material::text
        and i.checkpoint #>> '{launchSubBinding,advertisingUrl}' = r.generated_url
        and i.checkpoint #> '{launchSubBinding,subValues}' = r.sub_values
    union all
    select 'campaign', k.name
      from public.team_launch_revision_catalogs c
      join public.team_launch_campaigns k on k.revision_id = c.revision_id and k.team_id = c.team_id
      where c.team_id = p_team and c.material_id = p_material
    union all
    select 'campaign', o.value ->> 'name'
      from public.team_launch_revision_catalogs c
      join public.team_launch_revisions r on r.id = c.revision_id and r.team_id = c.team_id
      cross join lateral jsonb_each(
        case when jsonb_typeof(r.result_overrides -> 'campaigns') = 'object'
          then r.result_overrides -> 'campaigns' else '{}'::jsonb end) o
      where c.team_id = p_team and c.material_id = p_material
        and jsonb_typeof(o.value) = 'object' and jsonb_typeof(o.value -> 'name') = 'string'
  )
  select coalesce(array_agg(distinct place order by place), '{}'::text[])
    from evidence
    where private.catalog_name_is_bound(p_name, value)
$$;

-- [{name, places}] for every known name of the catalog that is in use.
create function private.catalog_bound_usages(p_team uuid, p_material uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with names as (
    select name from public.team_materials where team_id = p_team and id = p_material
    union select name from private.catalog_name_aliases where team_id = p_team and material_id = p_material
    union select name_snapshot from public.team_launch_revision_catalogs
      where team_id = p_team and material_id = p_material
  ), used as (
    select n.name, private.catalog_name_usage(p_team, p_material, n.name) places from names n
  )
  select coalesce(
    jsonb_agg(jsonb_build_object('name', name, 'places', to_jsonb(places)) order by name), '[]')
    from used
    where cardinality(places) > 0
$$;

create or replace function private.catalog_bound_names(p_team uuid, p_material uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(u -> 'name' order by u ->> 'name'), '[]')
    from jsonb_array_elements(private.catalog_bound_usages(p_team, p_material)) u
$$;

-- Admission rule for aliases: a name nothing uses is dropped silently.
create function private.catalog_alias_only_when_bound()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if cardinality(private.catalog_name_usage(new.team_id, new.material_id, new.name)) = 0 then
    return null;
  end if;
  return new;
end
$$;

-- Named to fire after task_cleanup_reference_fence (alphabetical order), so
-- a material under cleanup still refuses loudly before usage is considered.
create trigger unused_catalog_alias_skipped
  before insert on private.catalog_name_aliases
  for each row execute function private.catalog_alias_only_when_bound();

-- Any rename path offers the outgoing name. Runs before the search refresh
-- trigger team_materials_refresh_search (alphabetical order), so a kept alias is
-- searchable in the same statement.
create function private.catalog_keep_used_name_on_rename()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if char_length(old.name) between 1 and 1024
     and exists (
       select 1 from public.team_product_catalogs c
        where c.team_id = new.team_id and c.material_id = new.id
     ) then
    insert into private.catalog_name_aliases(team_id, material_id, name, operation_id)
      values (new.team_id, new.id, old.name, null)
      on conflict do nothing;
  end if;
  return new;
end
$$;

create trigger catalog_keep_used_name_on_rename
  before update of name on public.team_materials
  for each row when (old.name is distinct from new.name)
  execute function private.catalog_keep_used_name_on_rename();

create or replace function private.catalog_rename_context(p_team uuid, p_material uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.team_materials%rowtype;
  usages jsonb;
  names jsonb;
  version text;
  impact text;
begin
  select * into m from public.team_materials
    where team_id = p_team and id = p_material and lifecycle = 'active';
  if m.id is null or not exists (
    select 1 from public.team_product_catalogs where team_id = p_team and material_id = p_material
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  usages := private.catalog_bound_usages(p_team, p_material);
  names := (select coalesce(jsonb_agg(u -> 'name' order by u ->> 'name'), '[]')
              from jsonb_array_elements(usages) u);
  version := m.updated_at::text;
  -- Same digest input as before: the proof a client acknowledged stays valid.
  impact := encode(extensions.digest(
    jsonb_build_object('name', m.name, 'boundNames', names)::text, 'sha256'), 'hex');
  return jsonb_build_object(
    'teamId', p_team, 'materialId', p_material, 'currentName', m.name,
    'materialVersion', version, 'impactVersion', impact, 'boundNames', names,
    'boundUsages', usages, 'requiresAcknowledgement', jsonb_array_length(names) > 0);
end
$$;

create or replace function private.launch_revision_json(p_team uuid, p_revision uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when jsonb_typeof(value -> 'catalog') = 'object' then
      value || jsonb_build_object('catalog', value -> 'catalog' || jsonb_build_object(
        'currentName', coalesce(m.name, value #>> '{catalog,name}'),
        'boundNames', private.catalog_bound_names(p_team, m.id),
        'boundUsages', private.catalog_bound_usages(p_team, m.id)))
    else value end
  from (select private.launch_revision_json_before_canonical_rename(p_team, p_revision) value) v
  left join public.team_materials m
    on m.team_id = p_team and m.id::text = value #>> '{catalog,materialId}'
$$;

create or replace function public.list_team_product_catalogs(p_team uuid)
returns table(
  catalog_id uuid, name text, sheet_url text, video_id uuid, video_name text, folder_name text,
  product_count smallint, created_at timestamptz, last_updated_at timestamptz,
  update_count integer, in_updater boolean, last_update_error text, update_interval text,
  next_run_at timestamptz, update_pending boolean, folder_drive_id text, update_stage text,
  restitch_progress smallint, restitch_stage text, name_aliases text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.*, array(
      select a.name from private.catalog_name_aliases a
        where a.team_id = p_team and a.material_id = c.catalog_id
          and cardinality(private.catalog_name_usage(p_team, c.catalog_id, a.name)) > 0
        order by a.name)
    from private.list_team_product_catalogs_before_canonical_rename(p_team) c
$$;

revoke all on function
  private.catalog_name_usage(uuid, uuid, text),
  private.catalog_bound_usages(uuid, uuid),
  private.catalog_alias_only_when_bound(),
  private.catalog_keep_used_name_on_rename()
  from public, anon, authenticated, service_role;
