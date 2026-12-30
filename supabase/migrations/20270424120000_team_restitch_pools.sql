-- The pictures and end videos a re-stitch draws from, on three levels (owner, 2026-12-30): the team's,
-- the space's, a person's own. The nearest level that has files is taken; whoever has files of their own
-- says whether the shared ones go with them. Nobody but its keepers takes a shared file out: a person
-- switches it off, for themself alone.
--
-- * One function says what is drawn and from where, private.restitch_pool. The settings, the draws, the
--   overview and the catalog's basis all ask it, for a PERSON, never for a «pool user».
-- * The team's files lie in the space of its head and are read there, by a ticket for one file, as the
--   team's inserts are (20270422120000). A level is there while both spaces are on the team.
-- * Nothing moves with this migration. Where nobody has chosen, the old reading stands: a person with
--   settings of their own draws strictly from their own files, everyone else from the space's. The first
--   thing a person does in the new window writes that down for them (private.restitch_pool_freeze).
-- * What a catalog is made from follows its author from now on; a catalog made before keeps the person
--   it had (private.catalog_restitch_person).
-- * Spaces on Google Drive keep what they had: no team level, no choice.
--
-- Forward-only: existing rows are not changed. Reverse step in ROLLBACK.md.

set local lock_timeout = '250ms';

-- The foreign keys lock both tables.
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.teams, public.team_materials in share row exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

-- 1. Tables ---------------------------------------------------------------------------------------

create table private.crew_restitch_sources (
  home_id uuid not null references public.teams (id) on delete cascade,
  slot text not null check (slot in ('start', 'end')),
  material_id uuid not null references public.team_materials (id) on delete cascade,
  kind text not null check (kind in ('file', 'folder')),
  sort_order integer not null default 0,
  added_by uuid,
  added_at timestamptz not null default now(),
  primary key (home_id, slot, material_id)
);
create index crew_restitch_sources_material_idx on private.crew_restitch_sources (material_id);
create trigger task_cleanup_reference_fence before insert or update on private.crew_restitch_sources
  for each row execute function private.guard_task_cleanup_reference();

-- What goes with one's own files. Without a person: the space's choice, made by its owner.
create table private.restitch_pool_choices (
  team_id uuid not null references public.teams (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  slot text not null check (slot in ('start', 'end')),
  mode text not null check (mode in ('own', 'both', 'shared')),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (team_id, user_id, slot)
);
create index restitch_pool_choices_user_idx on private.restitch_pool_choices (user_id);

-- A shared file a person switched off, by what is in it: the md5 of a picture, the content id of a video.
create table private.restitch_pool_offs (
  user_id uuid not null references auth.users (id) on delete cascade,
  content text not null check (content ~ '^([0-9a-f]{32}|[0-9a-f]{64})$'),
  off_at timestamptz not null default now(),
  primary key (user_id, content)
);

do $tables$
declare t text;
begin
  foreach t in array array['crew_restitch_sources', 'restitch_pool_choices', 'restitch_pool_offs'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on table private.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$tables$;

-- 2. The levels -----------------------------------------------------------------------------------

-- Whose name the team's sources stand under where a space's and a person's are read.
create function private.crew_pool_user() returns uuid
language sql immutable set search_path = '' as $$ select '00000000-0000-0000-0000-000000000000'::uuid $$;

create view private.restitch_sources_all as
  select source.team_id, source.user_id, source.slot, source.material_id, source.drive_file_id,
         source.kind, source.sort_order, source.added_at
    from public.team_restitch_sources as source
  union all
  select source.home_id, private.crew_pool_user(), source.slot, source.material_id, null::text,
         source.kind, source.sort_order, source.added_at
    from private.crew_restitch_sources as source;
revoke all on table private.restitch_sources_all from public, anon, authenticated, service_role;

create or replace function pg_temp.pools_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'POOLS_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

select pg_temp.pools_edit('private.restitch_pool_images_r2(uuid,uuid,text)'::regprocedure,
  'public.team_restitch_sources as source', 'private.restitch_sources_all as source', 2);
select pg_temp.pools_edit('private.restitch_pool_videos_r2(uuid,uuid)'::regprocedure,
  'public.team_restitch_sources as source', 'private.restitch_sources_all as source', 2);
select pg_temp.pools_edit('private.restitch_pool_json_r2(uuid,uuid,text)'::regprocedure,
  'public.team_restitch_sources as source', 'private.restitch_sources_all as source');

-- The space of the head whose files this space draws from: both on the team and on Soty's storage, and
-- something picked there. Null: there is no team level here. One rule for the draw, the window and the door.
create function private.restitch_crew(p_team uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  home uuid := private.space_home(p_team);
begin
  if home is null or not exists (select 1 from private.crew_restitch_sources as s where s.home_id = home) then
    return null;
  end if;
  if private.space_is_r2(p_team) and private.space_is_r2(home)
     and private.space_on_team(p_team) and private.space_on_team(home) then
    return home;
  end if;
  return null;
end;
$$;

-- The files of one level, each content once. p_user: null is the space's own.
create function private.restitch_level(p_team uuid, p_user uuid, p_pool text)
returns table (material_id uuid, drive_file_id text, resource_key text, name text, checksum text,
               mime_type text, size_bytes bigint, drive_version text)
language plpgsql stable security definer rows 100 set search_path = '' as $$
begin
  if p_pool = 'video' then
    return query select v.material_id, null::text, null::text, v.name, v.content_id, null::text,
                        v.size_bytes, null::text
                   from private.restitch_pool_videos_r2(p_team, p_user) as v;
  else
    return query select * from private.restitch_pool_images(p_team, p_user, p_pool);
  end if;
end;
$$;

-- By what rule a person draws for a slot.
--   person      whose own files count; null: nobody's (the owner's own are the space's)
--   mine_mode   'strict' is the old reading of settings of one's own: never anything shared
--   viewer      whose switches count; space_is_own: the space's files are theirs, no switch on them
create function private.restitch_pool_rule(p_team uuid, p_person uuid, p_slot text)
returns table (person uuid, mine_mode text, mine_set boolean, space_mode text, space_set boolean,
               crew uuid, viewer uuid, space_is_own boolean)
language sql stable security definer rows 1 set search_path = '' as $$
  select case when mine.mode is not null or alone.user_id is not null then who.member end,
         coalesce(mine.mode, case when alone.user_id is not null then 'strict' end),
         mine.mode is not null,
         coalesce(whole.mode, 'own'), whole.mode is not null,
         private.restitch_crew(p_team),
         coalesce(who.member, team.owner_id), who.member is null
    from public.teams as team
    cross join lateral (select nullif(p_person, team.owner_id) as member) as who
    left join private.restitch_pool_choices as mine
      on mine.team_id = team.id and mine.user_id = who.member and mine.slot = p_slot
    left join private.restitch_pool_choices as whole
      on whole.team_id = team.id and whole.user_id is null and whole.slot = p_slot
    left join public.team_member_restitch_preferences as alone
      on alone.team_id = team.id and alone.user_id = who.member and not alone.use_owner
   where team.id = p_team;
$$;

-- What a person draws from, p_pool being 'start', 'end' (pictures) or 'video' (the end's videos), with
-- what they switched off marked. A level counts as having files before the switches: whoever switched off
-- everything shared has Soty's standard ending, not somebody else's files. `place` is the place in the
-- level among what is on; a draw of pictures takes the first 500 of each.
create function private.restitch_pool_all(p_team uuid, p_person uuid, p_pool text)
returns table (level text, team_id uuid, material_id uuid, drive_file_id text, resource_key text, name text,
               checksum text, mime_type text, size_bytes bigint, drive_version text, is_off boolean, place bigint)
language plpgsql stable security definer rows 100 set search_path = '' as $$
#variable_conflict use_column
declare
  r record;
  v_user uuid;
begin
  if p_pool is null or p_pool not in ('start', 'end', 'video') then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    if p_pool = 'video' then return; end if;
    v_user := private.restitch_pool_user(p_team, p_person);
    return query
      select case when v_user is null then 'space' else 'mine' end, p_team, d.material_id, d.drive_file_id,
             d.resource_key, d.name, d.checksum, d.mime_type, d.size_bytes, d.drive_version, false,
             row_number() over (order by lower(d.name), d.material_id)
        from private.restitch_pool_images_drive(p_team, v_user, p_pool) as d;
    return;
  end if;
  select * into r from private.restitch_pool_rule(p_team, p_person,
    case when p_pool = 'start' then 'start' else 'end' end);
  if r.viewer is null then return; end if;
  return query
    with mine as materialized (
      select f.* from private.restitch_level(p_team, r.person, p_pool) as f where r.person is not null
    ), space as materialized (
      select f.* from private.restitch_level(p_team, null, p_pool) as f
       where r.person is null or r.mine_mode in ('both', 'shared')
          or (r.mine_mode = 'own' and not exists (select 1 from mine))
    ), crew as materialized (
      select f.* from private.restitch_level(r.crew, private.crew_pool_user(), p_pool) as f
       where r.crew is not null
         and (r.person is null or r.mine_mode in ('both', 'shared')
              or (r.mine_mode = 'own' and not exists (select 1 from mine)))
         and (r.space_mode <> 'own' or not exists (select 1 from space))
    ), taken as (
      select 1 as near, 'mine' as level, p_team as team_id, f.* from mine as f
       where r.mine_mode <> 'shared'
          or not (exists (select 1 from space) or exists (select 1 from crew))
      union all
      select 2, 'space', p_team, f.* from space as f
       where r.space_mode <> 'shared' or not exists (select 1 from crew)
      union all
      select 3, 'crew', r.crew, f.* from crew as f
    ), once as (
      select distinct on (t.checksum) t.*,
             offs.user_id is not null as is_off
        from taken as t
        left join private.restitch_pool_offs as offs
          on offs.user_id = r.viewer and offs.content = t.checksum
         and t.near > case when r.space_is_own then 2 else 1 end
       order by t.checksum, t.near, lower(t.name), t.material_id
    )
    select o.level, o.team_id, o.material_id, o.drive_file_id, o.resource_key, o.name, o.checksum,
           o.mime_type, o.size_bytes, o.drive_version, o.is_off,
           case when not o.is_off
             then row_number() over (partition by o.level, o.is_off order by lower(o.name), o.material_id) end
      from once as o
     order by o.near, lower(o.name), o.material_id;
end;
$$;

create function private.restitch_pool(p_team uuid, p_person uuid, p_pool text)
returns table (level text, team_id uuid, material_id uuid, drive_file_id text, resource_key text, name text,
               checksum text, mime_type text, size_bytes bigint, drive_version text, place bigint)
language sql stable security definer rows 100 set search_path = '' as $$
  select a.level, a.team_id, a.material_id, a.drive_file_id, a.resource_key, a.name, a.checksum,
         a.mime_type, a.size_bytes, a.drive_version, a.place
    from private.restitch_pool_all(p_team, p_person, p_pool) as a
   where not a.is_off;
$$;

-- 3. What asks it ---------------------------------------------------------------------------------

-- The settings: which ends have files to draw. A space whose old library is empty draws from the levels too.
select pg_temp.pools_edit('private.effective_restitch_defaults_json(uuid,uuid,text)'::regprocedure,
$a$  if base->>'sourceMode' = 'drive' then
    own_start := start_on and exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'start'));
    -- end_pool_videos_086: a pool of videos is the end's own pool when the end is a video.
    own_end := end_on and (
      exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'end'))
      or (coalesce(base ->> 'endKind', '') = 'video'
          and exists(select 1 from private.restitch_pool_videos_r2(p_team, pool_user))));
$a$,
$b$  -- team_pools_102: the files of the space's team and what a person switched off count too.
  if base->>'sourceMode' is distinct from 'drive' and private.restitch_crew(p_team) is not null
     and jsonb_array_length(coalesce(base->'startImageIds', '[]'::jsonb)) = 0
     and jsonb_array_length(coalesce(base->'endImageIds', '[]'::jsonb)) = 0 then
    base := base || jsonb_build_object('sourceMode', 'drive');
  end if;
  if base->>'sourceMode' = 'drive' then
    own_start := start_on and exists(select 1 from private.restitch_pool(p_team, p_actor, 'start'));
    -- end_pool_videos_086: a pool of videos is the end's own pool when the end is a video.
    own_end := end_on and (
      exists(select 1 from private.restitch_pool(p_team, p_actor, 'end'))
      or (coalesce(base ->> 'endKind', '') = 'video'
          and exists(select 1 from private.restitch_pool(p_team, p_actor, 'video'))));
$b$);

-- One picture for each enabled end, for a person. A picture of the team says in which space it lies.
-- p_crew false: whoever asks does not know of the team's files (a page opened before them).
create function private.draw_restitch_pool(p_team uuid, p_person uuid, p_settings jsonb, p_exclude uuid[], p_crew boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_operation text := coalesce(p_settings ->> 'operation', 'restitch');
  v_screens jsonb := '[]'::jsonb;
  v_pool jsonb := '{}'::jsonb;
  v_slot text;
  v_enabled boolean;
  v_level text;
  v_pick record;
  v_state text;
begin
  if p_settings is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if coalesce(p_settings ->> 'sourceMode', 'legacy') <> 'drive' then
    return jsonb_build_object(
      'sourceMode', 'legacy',
      'pool', jsonb_build_object('start', 'empty', 'end', 'empty'),
      'screens', '[]'::jsonb);
  end if;
  perform private.resolve_restitch_pending(p_team);
  foreach v_slot in array array['start', 'end'] loop
    v_enabled := coalesce((p_settings ->> (v_slot || 'Enabled'))::boolean, true);
    select pool.level into v_level from private.restitch_pool(p_team, p_person, v_slot) as pool
     order by pool.level = 'crew' limit 1;
    v_state := case
      when v_level is null then 'empty'
      when v_level = 'crew' then 'ready'
      -- 'partial': a source of theirs is gone. Never 'empty' here: there is something to draw.
      when (private.restitch_pool_json(p_team, case when v_level = 'mine' then p_person end, v_slot))
             ->> 'state' = 'partial' then 'partial'
      else 'ready' end;
    v_pool := v_pool || jsonb_build_object(v_slot, v_state);
    if v_operation = 'unstitch' or not v_enabled or v_state = 'empty' then
      continue;
    end if;
    select * into v_pick from private.restitch_pool(p_team, p_person, v_slot) as pool
     where pool.place <= 500 and (p_crew or pool.level <> 'crew')
       and not (pool.material_id = any (coalesce(p_exclude, '{}')))
     order by random() limit 1;
    if v_pick.material_id is not null then
      v_screens := v_screens || jsonb_build_array(jsonb_build_object(
        'slot', v_slot,
        'materialId', v_pick.material_id,
        'checksum', v_pick.checksum,
        'name', v_pick.name,
        'fileName', v_pick.name,
        'mimeType', v_pick.mime_type,
        'sizeBytes', v_pick.size_bytes,
        'driveVersion', v_pick.drive_version
      ) || case when v_pick.level = 'crew' then jsonb_build_object('teamId', v_pick.team_id) else '{}'::jsonb end);
    elsif not p_crew and exists (
        select 1 from private.restitch_pool(p_team, p_person, v_slot) as pool where pool.level = 'crew') then
      raise exception 'RESTITCH_CLIENT_OUTDATED' using errcode = 'PT409';
    end if;
  end loop;
  -- end_video_draw_086: with a video end the tail's candidates come with the claim, so a
  -- pool with no picture in it is not a refusal.
  if v_operation <> 'unstitch' and jsonb_array_length(v_screens) = 0
     and coalesce(p_settings ->> 'endKind', 'image') <> 'video'
     and (coalesce((p_settings ->> 'startEnabled')::boolean, true)
          or coalesce((p_settings ->> 'endEnabled')::boolean, true)) then
    raise exception 'RESTITCH_POOL_EMPTY' using errcode = '22023';
  end if;
  return jsonb_build_object('sourceMode', 'drive', 'pool', v_pool, 'screens', v_screens);
end;
$$;

-- p_user is the person now, not whose pool it is: which files are theirs is asked of restitch_pool.
create or replace function private.draw_restitch_screens_for(p_team uuid, p_user uuid, p_settings jsonb, p_exclude uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return private.draw_restitch_pool(p_team, p_user, p_settings, p_exclude, true);
end;
$$;

create or replace function public.draw_restitch_screens(p_team uuid, p_exclude uuid[] default '{}'::uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  return private.draw_restitch_pool(p_team, auth.uid(),
    private.effective_restitch_defaults_json(p_team, auth.uid()), p_exclude, false);
end;
$$;

select pg_temp.pools_edit('public.draw_restitch_screens_for_end(uuid,text,uuid[])'::regprocedure,
$a$  return private.draw_restitch_screens_for(p_team, private.restitch_pool_user(p_team, auth.uid()),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude);$a$,
$b$  return private.draw_restitch_pool(p_team, auth.uid(),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude, false);$b$);

-- As the two above, for a page that knows a picture may lie in the head's space (`teamId`).
create function public.draw_restitch_pool_screens(p_team uuid, p_end text default null, p_exclude uuid[] default '{}')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if p_end not in ('image', 'video') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return private.draw_restitch_pool(p_team, auth.uid(),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude, true);
end;
$$;

-- What an open form is held to: the person's own files and the space's, as before. The team's are in it
-- by the settings alone: whoever keeps them must not turn away the open forms of every space.
create or replace function private.launch_restitch_settings_version(p_team uuid, p_actor uuid)
returns text language sql stable security definer set search_path = '' as $$
 select encode(extensions.digest(jsonb_build_object(
 'defaults',private.effective_restitch_defaults_json(p_team,p_actor)-'updatedBy',
 'start',(select coalesce(jsonb_agg(jsonb_build_array(material_id,drive_file_id,resource_key,coalesce(checksum,drive_version)) order by material_id),'[]') from private.restitch_pool(p_team,p_actor,'start') where level<>'crew'),
 'end',(select coalesce(jsonb_agg(jsonb_build_array(material_id,drive_file_id,resource_key,coalesce(checksum,drive_version)) order by material_id),'[]') from private.restitch_pool(p_team,p_actor,'end') where level<>'crew')
 )::text,'sha256'),'hex');
$$;

select pg_temp.pools_edit('public.prepare_launch_restitch_unchecked(uuid,uuid,uuid[])'::regprocedure,
  'pool_user:=private.launch_restitch_pool_user(p_team,g.actor_id);', 'pool_user:=g.actor_id;');

select pg_temp.pools_edit('public.restitch_pool_refused(uuid,text,text,jsonb)'::regprocedure,
$a$  from (select * from private.restitch_pool_images(
          p_team, case when p_scope = 'self' then auth.uid() else null end, p_slot) limit 500) as pool;$a$,
$b$  from private.restitch_pool(
          p_team, case when p_scope = 'self' then auth.uid() else null end, p_slot) as pool
  where pool.place <= 500;$b$);

select pg_temp.pools_edit('public.service_draw_restitch_screens(uuid,uuid,uuid[])'::regprocedure,
  'p_team, null, private.effective_restitch_defaults_json(p_team, v_owner), p_exclude);',
  'p_team, v_owner, private.effective_restitch_defaults_json(p_team, v_owner), p_exclude);');
select pg_temp.pools_edit('public.service_draw_restitch_screens_for_settings(uuid,uuid,jsonb,uuid[])'::regprocedure,
  'p_team, private.restitch_pool_user(p_team, p_actor), p_settings, p_exclude);',
  'p_team, p_actor, p_settings, p_exclude);');

-- 4. Whose choice a catalog is made with ----------------------------------------------------------

-- When this was applied: what was made before keeps the person it had.
do $since$
begin
  execute format($make$
    create function private.restitch_pools_since() returns timestamptz
    language sql immutable set search_path = '' as $body$ select %L::timestamptz $body$
  $make$, to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00');
end
$since$;

-- The author, while they can work in the space; then its owner. Not whoever's computer is at work: a
-- catalog would be made over each time another one took its round. Not by private.can: it answers a
-- person about themself alone, and the author would change with whoever asks.
create function private.catalog_restitch_person(p_catalog uuid, p_old uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
             when catalog.created_at < private.restitch_pools_since()
               or not private.space_is_r2(catalog.team_id) then p_old
             when coalesce((private.effective_permissions(catalog.team_id, catalog.created_by) ->> 'process')::boolean, false)
               then catalog.created_by
             else team.owner_id end
      from public.team_product_catalogs as catalog
      join public.teams as team on team.id = catalog.team_id
     where catalog.material_id = p_catalog), p_old);
$$;

-- Of a set of variations: who asked for it, or the catalog's person when a round of it did.
create function private.space_variant_set_person(p_set uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select case when made.round_catalog_id is null then made.actor_id
              else private.catalog_restitch_person(made.round_catalog_id, made.actor_id) end
    from private.space_catalog_variant_sets as made where made.id = p_set;
$$;

-- What the levels add to a catalog's basis; null while nothing of them is in use, and the basis is then
-- the text it always was. The team's sources are named, not what their folders hold: a file dropped into
-- a folder re-stitches nothing, as with a folder of the space.
create function private.restitch_pools_basis(p_team uuid, p_person uuid, p_settings jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  basis jsonb := '{}'::jsonb;
  r record;
  v_slot text;
  v_levels jsonb;
  v_offs jsonb;
  v_crew boolean;
begin
  if p_settings is null or not private.space_is_r2(p_team) then return null; end if;
  foreach v_slot in array array['start', 'end'] loop
    if coalesce((p_settings ->> (v_slot || 'Enabled'))::boolean, true) is not true
       and coalesce((p_settings #>> array['builtin', v_slot])::boolean, false) is not true then
      continue;
    end if;
    select * into r from private.restitch_pool_rule(p_team, p_person, v_slot);
    -- Nothing of the levels can be in use: the files need no counting.
    if not (r.mine_set or r.space_set or r.crew is not null
            or exists (select 1 from private.restitch_pool_offs as o where o.user_id = r.viewer)) then
      continue;
    end if;
    select coalesce(jsonb_agg(distinct jsonb_build_array(f.pool, f.level)), '[]'::jsonb),
           coalesce(jsonb_agg(distinct f.checksum) filter (where f.is_off), '[]'::jsonb),
           coalesce(bool_or(f.level = 'crew'), false)
      into v_levels, v_offs, v_crew
      from (
        select 'image' as pool, a.level, a.checksum, a.is_off
          from private.restitch_pool_all(p_team, p_person, v_slot) as a
        union all
        select 'video', a.level, a.checksum, a.is_off
          from private.restitch_pool_all(p_team, p_person, 'video') as a
         where v_slot = 'end' and p_settings ->> 'endKind' = 'video'
      ) as f;
    if not (r.mine_set or r.space_set or v_crew or jsonb_array_length(v_offs) > 0) then continue; end if;
    basis := basis || jsonb_build_object(v_slot, jsonb_build_object(
      'levels', v_levels, 'offs', v_offs, 'mine', r.mine_mode, 'space', r.space_mode,
      'own', case when r.mine_set then (
        select coalesce(jsonb_agg(s.material_id order by s.material_id), '[]'::jsonb)
          from public.team_restitch_sources as s
         where s.team_id = p_team and s.user_id = r.person and s.slot = v_slot) end,
      'crew', case when v_crew then (
        select coalesce(jsonb_agg(s.material_id order by s.material_id), '[]'::jsonb)
          from private.crew_restitch_sources as s
         where s.home_id = r.crew and s.slot = v_slot) end));
  end loop;
  return nullif(basis, '{}'::jsonb);
end;
$$;

create or replace function private.catalog_restitch_basis(p_catalog uuid) returns text
language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to((jsonb_build_object(
      'creatives', coalesce((
        select jsonb_agg(jsonb_build_array(segment.material_id, object.content_id, segment.variant_count)
                         order by segment.segment)
        from private.catalog_r2_round_segments(p_catalog) as segment
        left join public.team_materials as material
          on material.id = segment.material_id and material.team_id = catalog.team_id
        left join public.space_objects as object
          on object.id = material.space_object_id and object.team_id = material.team_id), '[]'::jsonb),
      'settings', chosen.settings
    ) || case when chosen.pools is null then '{}'::jsonb
              else jsonb_build_object('pools', chosen.pools) end)::text, 'UTF8')), 'hex')
  from public.team_product_catalogs as catalog
  join public.teams as team on team.id = catalog.team_id
  cross join lateral (
    select private.catalog_restitch_person(
      p_catalog, coalesce(private.catalog_r2_round_actor(p_catalog), team.owner_id)) as person
  ) as made
  cross join lateral (
    -- offset 0: each is worked out once, not once for every place that reads it.
    select private.catalog_restitch_settings(catalog.team_id, made.person, p_catalog) as settings offset 0
  ) as asked
  cross join lateral (
    select asked.settings, private.restitch_pools_basis(catalog.team_id, made.person, asked.settings) as pools offset 0
  ) as chosen
  where catalog.material_id = p_catalog;
$$;

select pg_temp.pools_edit('private.queue_catalog_r2_round_sets(uuid)'::regprocedure,
  'v_defaults := private.catalog_restitch_settings(v_team, v_actor, p_catalog);',
  'v_defaults := private.catalog_restitch_settings(v_team, private.catalog_restitch_person(p_catalog, v_actor), p_catalog);');
select pg_temp.pools_edit('public.service_claim_restitch_job(uuid,uuid,bytea,integer)'::regprocedure,
  'private.catalog_restitch_settings(claimed.team_id, team.owner_id, claimed.catalog_material_id)',
  'private.catalog_restitch_settings(claimed.team_id, private.catalog_restitch_person(claimed.catalog_material_id, team.owner_id), claimed.catalog_material_id)');
select pg_temp.pools_edit('public.service_draw_catalog_restitch_screens(uuid,uuid,uuid[])'::regprocedure,
$a$  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  return private.draw_restitch_screens_for(
    p_team, null, $a$,
$b$  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  v_owner := private.catalog_restitch_person(p_catalog, v_owner);
  return private.draw_restitch_screens_for(
    p_team, v_owner, $b$);

-- 5. The draws of the servers ---------------------------------------------------------------------

-- A pool that ran dry after the work was settled: Soty's standard ending, and the settings that say so.
-- With pictures left out it is a refusal still: a computer that cannot read them must be heard.
create function private.draw_restitch_or_standard(p_team uuid, p_person uuid, p_settings jsonb, p_exclude uuid[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if cardinality(coalesce(p_exclude, '{}')) = 0 then
    return private.launch_restitch_draw(p_team, p_person, p_settings, '{}');
  end if;
  return jsonb_build_object('defaults', p_settings,
    'draw', private.draw_restitch_screens_for(p_team, p_person, p_settings, p_exclude));
end;
$$;

create function public.service_draw_space_variant_restitch(p_team uuid, p_set uuid, p_exclude uuid[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  frozen jsonb;
begin
  select made.settings into frozen from private.space_catalog_variant_sets as made
   where made.id = p_set and made.team_id = p_team;
  if frozen is null then raise exception 'RESTITCH_INVALID' using errcode = '22023'; end if;
  return private.draw_restitch_or_standard(p_team, private.space_variant_set_person(p_set), frozen, p_exclude);
end;
$$;

create function public.service_draw_catalog_restitch(p_team uuid, p_catalog uuid, p_exclude uuid[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  person uuid;
begin
  select private.catalog_restitch_person(p_catalog, team.owner_id) into person
    from public.teams as team
    join public.team_product_catalogs as catalog on catalog.team_id = team.id and catalog.material_id = p_catalog
   where team.id = p_team;
  if person is null then raise exception 'RESTITCH_INVALID' using errcode = '22023'; end if;
  return private.draw_restitch_or_standard(
    p_team, person, private.catalog_restitch_settings(p_team, person, p_catalog), p_exclude);
end;
$$;

-- The videos of an end, for a person: as service_draw_restitch_tail_videos, which asks it now.
create function private.draw_restitch_tails(p_team uuid, p_person uuid, p_exclude uuid[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_own jsonb;
  v_global jsonb;
begin
  if not exists (select 1 from public.teams as team where team.id = p_team) then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    return jsonb_build_object('own', '[]'::jsonb, 'global', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'materialId', pick.material_id, 'contentId', pick.checksum,
           'sizeBytes', pick.size_bytes, 'name', pick.name)
           || case when pick.level = 'crew' then jsonb_build_object('teamId', pick.team_id) else '{}'::jsonb end),
         '[]'::jsonb)
    into v_own
  from (
    select * from private.restitch_pool(p_team, p_person, 'video') as pool
    where not (pool.material_id = any (coalesce(p_exclude, '{}')))
    order by random() limit 6
  ) as pick;
  select coalesce(jsonb_agg(jsonb_build_object(
           'videoId', pick.id, 'contentId', pick.checksum,
           'sizeBytes', pick.size_bytes, 'durationSeconds', pick.duration_seconds,
           /* tail_copies_0119 */ 'copies', private.restitch_tail_copies_json(pick.id))), '[]'::jsonb)
    into v_global
  from (
    select video.id, video.checksum, video.size_bytes, video.duration_seconds
    from private.restitch_global_videos as video
    where video.state = 'ready' and not (video.id = any (coalesce(p_exclude, '{}')))
    order by random() limit 3
  ) as pick;
  return jsonb_build_object('own', v_own, 'global', v_global);
end;
$$;

create or replace function public.service_draw_restitch_tail_videos(p_team uuid, p_actor uuid, p_exclude uuid[] default '{}'::uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return private.draw_restitch_tails(p_team, p_actor, p_exclude);
end;
$$;

create function public.service_draw_space_variant_tails(p_team uuid, p_set uuid, p_exclude uuid[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.space_catalog_variant_sets as made
                  where made.id = p_set and made.team_id = p_team) then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  return private.draw_restitch_tails(p_team, private.space_variant_set_person(p_set), p_exclude);
end;
$$;

create function public.service_draw_catalog_tails(p_team uuid, p_catalog uuid, p_exclude uuid[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  person uuid;
begin
  select private.catalog_restitch_person(p_catalog, team.owner_id) into person
    from public.teams as team
    join public.team_product_catalogs as catalog on catalog.team_id = team.id and catalog.material_id = p_catalog
   where team.id = p_team;
  if person is null then raise exception 'RESTITCH_INVALID' using errcode = '22023'; end if;
  return private.draw_restitch_tails(p_team, person, p_exclude);
end;
$$;

-- 6. The files of the head's space, for the people of the team --------------------------------------

-- Somebody of a space that draws from this one. Not private.insert_reader: that one asks for inserts given.
create function private.pool_reader(p_user uuid, p_source uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and exists (
    select 1 from public.team_members as m
      join private.crew_spaces as c on c.team_id = m.team_id and c.home_id = p_source
     where m.user_id = p_user and m.status = 'active' and m.team_id <> p_source
       and private.can(m.team_id, 'view', p_user)
       and private.restitch_crew(m.team_id) = p_source);
$$;

create function private.reads_pool(p_user uuid, p_source uuid, p_material uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user is null or p_material is null or not coalesce(private.pool_reader(p_user, p_source), false) then
    return false;
  end if;
  return exists (
    select 1 from unnest(array['start', 'end', 'video']) as pool(name),
                  lateral private.restitch_level(p_source, private.crew_pool_user(), pool.name) as f
     where f.material_id = p_material);
end;
$$;

select pg_temp.pools_edit('private.consume_team_transfer_grant(bytea,text)'::regprocedure,
$a$     and not (grant_row.purpose = 'download_range'
       and private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)) then$a$,
$b$     and not (grant_row.purpose = 'download_range'
       and (private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)
         or private.reads_pool(grant_row.actor_id, grant_row.team_id, grant_row.material_id))) then$b$);
select pg_temp.pools_edit('public.service_space_insert_reader(uuid,uuid)'::regprocedure,
  'and private.insert_reader(p_user, p_source);',
  'and (private.insert_reader(p_user, p_source) or private.pool_reader(p_user, p_source));');
select pg_temp.pools_edit('public.service_space_insert_file(uuid,uuid,uuid)'::regprocedure,
  'and private.reads_insert(p_user, p_source, p_material);',
  'and (private.reads_insert(p_user, p_source, p_material) or private.reads_pool(p_user, p_source, p_material));');

-- 7. The window -----------------------------------------------------------------------------------

-- Whoever may be here; null for the owner of the space, whose own files are the space's.
create function private.restitch_pool_member(p_team uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  return (select nullif(auth.uid(), team.owner_id) from public.teams as team where team.id = p_team);
end;
$$;

-- What stands for a person today, written down before they change anything: after it their settings no
-- longer say whose files go. Files that lie unused stay unused until they are asked for. Settings of one's
-- own with no file at an end mean Soty's standard one there, and no word of the three says that: such an
-- end is left unwritten, and stays as it is, until the person comes to it (p_slot; null: to neither).
create function private.restitch_pool_freeze(p_team uuid, p_member uuid, p_slot text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('restitch_pool:' || p_team || ':' || coalesce(p_member::text, ''), 0));
  if p_member is null then return; end if;
  insert into private.restitch_pool_choices (team_id, user_id, slot, mode)
  select p_team, p_member, slots.name, case when stands.files and not stands.strict then 'shared' else 'own' end
    from unnest(array['start', 'end']) as slots(name)
    cross join lateral (
      select exists (select 1 from public.team_member_restitch_preferences as p
                      where p.team_id = p_team and p.user_id = p_member and not p.use_owner) as strict,
             exists (select 1 from public.team_restitch_sources as s
                      where s.team_id = p_team and s.user_id = p_member and s.slot = slots.name) as files
    ) as stands
   where stands.files or not stands.strict or slots.name = p_slot
  on conflict do nothing;
end;
$$;

-- One end of the window: each level with its files, what of them is drawn, and by whose word.
create function private.restitch_pool_slot(p_team uuid, p_person uuid, p_slot text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  r record;
  v_user uuid;
  v_groups jsonb := '[]'::jsonb;
  v_level text;
  v_shared boolean := false;
  v_mine integer := 0;
  n record;
begin
  select * into r from private.restitch_pool_rule(p_team, p_person, p_slot);
  foreach v_level in array array['mine', 'space', 'crew'] loop
    -- The owner has no level of their own above the space's; the team's is there only when it is.
    if (v_level = 'mine' and r.space_is_own) or (v_level = 'crew' and r.crew is null) then continue; end if;
    v_user := case v_level when 'mine' then r.viewer when 'crew' then private.crew_pool_user() end;
    select count(*) filter (where f.pool <> 'video')::integer as images,
           count(*) filter (where f.pool = 'video')::integer as videos,
           count(*) filter (where f.pool <> 'video' and offs.content is not null)::integer as images_off,
           count(*) filter (where f.pool = 'video' and offs.content is not null)::integer as videos_off
      into n
      from (
        select p_slot as pool, l.checksum
          from private.restitch_level(case when v_level = 'crew' then r.crew else p_team end, v_user, p_slot) as l
        union all
        select 'video', l.checksum
          from private.restitch_level(case when v_level = 'crew' then r.crew else p_team end, v_user, 'video') as l
         where p_slot = 'end'
      ) as f
      left join private.restitch_pool_offs as offs
        on offs.user_id = r.viewer and offs.content = f.checksum
       and (v_level = 'crew' or (v_level = 'space' and not r.space_is_own));
    if v_level = (case when r.space_is_own then 'space' else 'mine' end) then
      v_mine := n.images + n.videos;
    else
      v_shared := v_shared or n.images + n.videos > 0;
    end if;
    v_groups := v_groups || jsonb_build_array(jsonb_build_object(
      'level', v_level, 'images', n.images, 'videos', n.videos,
      'imagesOff', n.images_off, 'videosOff', n.videos_off,
      'takenImages', (select count(*) from private.restitch_pool(p_team, p_person, p_slot) as a
                       where a.level = v_level and a.place <= 500),
      'takenVideos', case when p_slot = 'end' then
        (select count(*) from private.restitch_pool(p_team, p_person, 'video') as a where a.level = v_level) else 0 end));
  end loop;
  return jsonb_build_object(
    'groups', v_groups,
    'mode', case
      when r.space_is_own then r.space_mode
      when r.mine_mode = 'strict' then 'own'
      when r.mine_mode is not null then r.mine_mode
      when v_mine > 0 then 'shared'
      else 'own' end,
    -- Strictly one's own with nothing in it: the switch is the way out of it.
    'canChoose', v_shared and (v_mine > 0 or r.mine_mode is not distinct from 'strict'));
end;
$$;

-- What a person's videos end and begin with here: the levels, what is drawn, whose settings say so.
create function public.restitch_pools(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
  own public.team_member_restitch_preferences;
  whole public.team_restitch_defaults;
  mine boolean;
begin
  select * into own from public.team_member_restitch_preferences as p
   where p.team_id = p_team and p.user_id = member and not p.use_owner;
  select * into whole from public.team_restitch_defaults as d where d.team_id = p_team;
  mine := own.user_id is not null;
  return jsonb_build_object(
    'owner', member is null,
    -- Whose lengths, looks and switches of the ends stand: one's own or the space's.
    'settings', case when mine then 'mine' else 'space' end,
    'startOn', coalesce(case when mine then own.start_enabled else whole.start_enabled end, true),
    'endOn', coalesce(case when mine then own.end_enabled else whole.end_enabled end, true),
    'endKind', coalesce(case when mine then own.end_kind else whole.end_kind end, 'image'),
    'home', private.restitch_crew(p_team),
    'manages', coalesce(private.inserts_manage(private.space_home(p_team), auth.uid()), false),
    'start', private.restitch_pool_slot(p_team, auth.uid(), 'start'),
    'end', private.restitch_pool_slot(p_team, auth.uid(), 'end'));
end;
$$;

-- The files of a level one by one, folders opened: to look at, and to switch off when they are shared. In
-- the order whoever keeps them put the files and the folders in.
create function public.restitch_pool_files(p_team uuid, p_level text, p_slot text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
  source uuid;
  whose uuid;
begin
  if p_level is null or p_level not in ('mine', 'space', 'crew') or p_slot is null or p_slot not in ('start', 'end')
     or (p_level = 'mine' and member is null) then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  source := case when p_level = 'crew' then private.restitch_crew(p_team) else p_team end;
  whose := case p_level when 'mine' then member when 'crew' then private.crew_pool_user() end;
  if source is null then return jsonb_build_object('files', '[]'::jsonb, 'total', 0); end if;
  return (
    with recursive placed (id, place) as (
      select s.material_id::text, s.sort_order from private.restitch_sources_all as s
       where s.team_id = source and s.user_id is not distinct from whose and s.slot = p_slot
      union
      select child.id::text, placed.place from public.team_materials as child
        join placed on child.parent_folder_id = placed.id
       where child.team_id = source and child.kind = 'folder' and child.lifecycle = 'active'
    ), files as materialized (
      select f.*, (select min(placed.place) from placed
                    where placed.id in (f.material_id::text, m.parent_folder_id)) as place
        from (
          select 'image' as kind, l.* from private.restitch_level(source, whose, p_slot) as l
          union all
          select 'video', l.* from private.restitch_level(source, whose, 'video') as l where p_slot = 'end'
        ) as f join public.team_materials as m on m.id = f.material_id
    )
    select jsonb_build_object('total', (select count(*) from files), 'files', coalesce(jsonb_agg(jsonb_build_object(
        'id', shown.material_id, 'teamId', source, 'kind', shown.kind, 'name', shown.name,
        'content', shown.checksum, 'contentId', o.content_id, 'mimeType', m.mime_type, 'sizeBytes', shown.size_bytes,
        'width', o.width, 'height', o.height, 'durationMs', o.duration_ms, 'spriteSpanMs', o.sprite_span_ms,
        'off', offs.content is not null)
        order by shown.kind, shown.place, lower(shown.name), shown.material_id), '[]'::jsonb))
      from (select f.* from files as f order by f.kind, f.place, lower(f.name), f.material_id limit 1000) as shown
      join public.team_materials as m on m.id = shown.material_id
      join public.space_objects as o on o.id = m.space_object_id
      left join private.restitch_pool_offs as offs
        on offs.user_id = auth.uid() and offs.content = shown.checksum
       and (p_level = 'crew' or (p_level = 'space' and member is not null)));
end;
$$;

create function public.set_restitch_pool_choice(p_team uuid, p_slot text, p_mode text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
begin
  if p_slot is null or p_slot not in ('start', 'end') or p_mode is null or p_mode not in ('own', 'both', 'shared') then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  perform private.restitch_pool_freeze(p_team, member, p_slot);
  insert into private.restitch_pool_choices as c (team_id, user_id, slot, mode) values (p_team, member, p_slot, p_mode)
  on conflict (team_id, user_id, slot) do update set mode = excluded.mode, updated_at = clock_timestamp()
    where c.mode is distinct from excluded.mode;
  return public.restitch_pools(p_team);
end;
$$;

-- Shared files off or on again, for whoever asks and for nobody else. Only what they are shown.
create function public.set_restitch_pool_off(p_team uuid, p_contents text[], p_off boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
  home uuid := private.restitch_crew(p_team);
begin
  if p_off is null or p_contents is null or cardinality(p_contents) not between 1 and 1000
     or array_position(p_contents, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_off then
    if exists (
      select 1 from unnest(p_contents) as asked(content)
       where asked.content not in (
         select l.checksum from unnest(array['start', 'end', 'video']) as pool(name),
                               lateral private.restitch_level(p_team, null, pool.name) as l where member is not null
         union all
         select l.checksum from unnest(array['start', 'end', 'video']) as pool(name),
                               lateral private.restitch_level(home, private.crew_pool_user(), pool.name) as l
          where home is not null)) then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
    insert into private.restitch_pool_offs (user_id, content)
    select distinct auth.uid(), asked.content from unnest(p_contents) as asked(content)
    on conflict do nothing;
  else
    delete from private.restitch_pool_offs as o where o.user_id = auth.uid() and o.content = any (p_contents);
  end if;
  return public.restitch_pools(p_team);
end;
$$;

-- One's own files. Unlike set_member_restitch_sources it leaves the person's settings alone.
create function public.save_my_restitch_sources(p_team uuid, p_slot text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
begin
  perform private.restitch_pool_freeze(p_team, member, p_slot);
  if member is null then
    perform public.set_restitch_sources(p_team, p_slot, p_items);
  else
    perform private.replace_restitch_sources(p_team, member, p_slot, p_items);
  end if;
  return private.restitch_listing_json(p_team, member);
end;
$$;

create function public.set_my_restitch_use_owner(p_team uuid, p_use_owner boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  member uuid := private.restitch_pool_member(p_team);
begin
  if member is null then raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501'; end if;
  perform private.restitch_pool_freeze(p_team, member, null);
  return public.set_member_restitch_use_owner(p_team, p_use_owner);
end;
$$;

-- Whose files the videos of a catalog are made with, for its row «what goes in»: 'me', 'space', a person's
-- name, or null where it follows whoever's computer is at work (a catalog of before).
create function public.catalog_restitch_author(p_team uuid, p_catalog uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  person uuid;
  owner uuid;
begin
  perform private.restitch_pool_member(p_team);
  select private.catalog_restitch_person(catalog.material_id, null), team.owner_id into person, owner
    from public.team_product_catalogs as catalog join public.teams as team on team.id = catalog.team_id
   where catalog.material_id = p_catalog and catalog.team_id = p_team;
  if owner is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'who', case when person is null then null when person = auth.uid() then 'me'
                when person = owner then 'space' else 'person' end,
    'name', case when person <> auth.uid() and person <> owner then private.person_label(person) end,
    -- The end this catalog was given when it was made; null: the settings' own.
    'end', private.catalog_restitch_choice(p_team, p_catalog) ->> 'end');
end;
$$;

-- 8. The team's files, for those who keep them ------------------------------------------------------

-- As private.inserts_manager, but the files can be picked before anybody joins.
create function private.crew_pool_manager(p_home uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.inserts_manage(p_home, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.space_is_r2(p_home) or coalesce(private.space_home(p_home), p_home) <> p_home then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
end;
$$;

create function public.crew_restitch_sources(p_home uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.crew_pool_manager(p_home);
  return jsonb_build_object(
    'pools', jsonb_build_object(
      'start', private.restitch_pool_json_r2(p_home, private.crew_pool_user(), 'start'),
      'end', private.restitch_pool_json_r2(p_home, private.crew_pool_user(), 'end')),
    'videos', (select count(*) from private.restitch_pool_videos_r2(p_home, private.crew_pool_user())),
    -- The videos of each source: a file is 0 or 1, a folder all below it.
    'sourceVideos', (
      select coalesce(jsonb_object_agg(s.material_id, (
          with recursive below as (
            select s.material_id::text as id where s.kind = 'folder'
            union
            select child.id::text from public.team_materials as child join below on child.parent_folder_id = below.id
             where child.team_id = p_home and child.kind = 'folder' and child.lifecycle = 'active'
          )
          select count(*) from public.team_materials as v
            join public.space_objects as o on o.id = v.space_object_id and o.team_id = v.team_id
             and o.kind = 'original' and o.state = 'committed'
           where v.team_id = p_home and v.lifecycle = 'active' and v.kind = 'file' and v.category = 'video'
             and v.connection_id is null and private.restitch_video_ok(v.name, o.byte_size, o.content_id)
             and (v.id = s.material_id or v.parent_folder_id in (select id from below)))), '{}'::jsonb)
        from private.crew_restitch_sources as s where s.home_id = p_home and s.slot = 'end'),
    -- How many spaces of the team the files reach: not whose, nor who switched what off.
    'spaces', (select count(*) from private.crew_spaces as c where c.home_id = p_home),
    'taking', (
      select count(*) from private.crew_spaces as c
       where c.home_id = p_home and exists (
         select 1 from public.teams as t, unnest(array['start', 'end', 'video']) as pool(name),
                       lateral private.restitch_pool(c.team_id, t.owner_id, pool.name) as f
          where t.id = c.team_id and f.level = 'crew')));
end;
$$;

create function public.set_crew_restitch_sources(p_home uuid, p_slot text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  asked uuid[];
begin
  perform private.crew_pool_manager(p_home);
  if p_slot is null or p_slot not in ('start', 'end') then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'RESTITCH_SOURCES_INVALID' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'RESTITCH_SOURCES_TOO_MANY' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) as item
              where jsonb_typeof(item -> 'materialId') is distinct from 'string'
                 or item ->> 'materialId' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then
    raise exception 'RESTITCH_SOURCES_INVALID' using errcode = '22023';
  end if;
  select coalesce(array_agg((item.value ->> 'materialId')::uuid order by item.ordinality), '{}') into asked
    from jsonb_array_elements(p_items) with ordinality as item;
  if exists (
    select 1 from unnest(asked) as wanted(id)
      left join public.team_materials as m
        on m.id = wanted.id and m.team_id = p_home and m.lifecycle = 'active' and m.connection_id is null
       and (m.kind = 'folder' or (m.kind = 'file'
            and (m.category = 'image' or (m.category = 'video' and p_slot = 'end'))))
     where m.id is null) then
    raise exception 'RESTITCH_SOURCES_INVALID' using errcode = '22023';
  end if;
  -- Two who keep the files, at once: one list after the other, never a mix of both.
  perform pg_advisory_xact_lock(hashtextextended('restitch_pool:' || p_home || ':crew:' || p_slot, 0));
  delete from private.crew_restitch_sources as s
   where s.home_id = p_home and s.slot = p_slot and not (s.material_id = any (asked));
  insert into private.crew_restitch_sources as s (home_id, slot, material_id, kind, sort_order, added_by)
  select p_home, p_slot, m.id, case when m.kind = 'folder' then 'folder' else 'file' end, min(wanted.place), auth.uid()
    from unnest(asked) with ordinality as wanted(id, place) join public.team_materials as m on m.id = wanted.id
   group by m.id, m.kind
  on conflict (home_id, slot, material_id) do update set sort_order = excluded.sort_order
    where s.sort_order <> excluded.sort_order;
  return public.crew_restitch_sources(p_home);
end;
$$;

-- 9. Kept in step -----------------------------------------------------------------------------------

select pg_temp.pools_edit('private.task_cleanup_exempt_tables()'::regprocedure,
$a$    ('private', 'restitch_released_executor_claims',$a$,
$b$    ('private', 'restitch_pool_choices', 'team_id,user_id,slot,mode', 'which files a person draws from, not the files'),
    ('private', 'restitch_pool_offs', 'user_id,content', 'what a picture shows, by its content'),
    ('private', 'restitch_released_executor_claims',$b$);

do $grants$
declare
  made regprocedure;
begin
  foreach made in array array[
    'private.crew_pool_user()', 'private.restitch_crew(uuid)', 'private.restitch_level(uuid, uuid, text)',
    'private.restitch_pool_rule(uuid, uuid, text)', 'private.restitch_pool_all(uuid, uuid, text)',
    'private.restitch_pool(uuid, uuid, text)', 'private.draw_restitch_pool(uuid, uuid, jsonb, uuid[], boolean)',
    'private.restitch_pools_since()', 'private.catalog_restitch_person(uuid, uuid)',
    'private.space_variant_set_person(uuid)', 'private.restitch_pools_basis(uuid, uuid, jsonb)',
    'private.draw_restitch_or_standard(uuid, uuid, jsonb, uuid[])', 'private.draw_restitch_tails(uuid, uuid, uuid[])',
    'private.pool_reader(uuid, uuid)', 'private.reads_pool(uuid, uuid, uuid)',
    'private.restitch_pool_member(uuid)', 'private.restitch_pool_freeze(uuid, uuid, text)',
    'private.restitch_pool_slot(uuid, uuid, text)', 'private.crew_pool_manager(uuid)',
    'public.draw_restitch_pool_screens(uuid, text, uuid[])', 'public.restitch_pools(uuid)',
    'public.restitch_pool_files(uuid, text, text)', 'public.set_restitch_pool_choice(uuid, text, text)',
    'public.set_restitch_pool_off(uuid, text[], boolean)', 'public.save_my_restitch_sources(uuid, text, jsonb)',
    'public.set_my_restitch_use_owner(uuid, boolean)', 'public.catalog_restitch_author(uuid, uuid)',
    'public.crew_restitch_sources(uuid)', 'public.set_crew_restitch_sources(uuid, text, jsonb)',
    'public.service_draw_space_variant_restitch(uuid, uuid, uuid[])',
    'public.service_draw_catalog_restitch(uuid, uuid, uuid[])',
    'public.service_draw_space_variant_tails(uuid, uuid, uuid[])',
    'public.service_draw_catalog_tails(uuid, uuid, uuid[])'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', made);
    if (select p.pronamespace = 'public'::regnamespace from pg_proc as p where p.oid = made) then
      execute format('grant execute on function %s to %s', made,
        case when (select p.proname like 'service\_%' from pg_proc as p where p.oid = made)
             then 'service_role' else 'authenticated' end);
    end if;
  end loop;
end
$grants$;
