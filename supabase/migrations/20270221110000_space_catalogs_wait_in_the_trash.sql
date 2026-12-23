-- A catalog of an R2 space waits seven days in the trash, together with its video.
--
-- Owner, 2026-12-23: a deleted catalog lies in the trash for seven days with its video, and
-- coming back brings the same address. This replaces the decision of 2026-12-05 (20261227220000):
-- a catalog was erased at once because trashing it retired its public videos, so nothing could
-- bring it back to work. Now trashing keeps them.
--
-- * A trashed catalog of an R2 space keeps its public videos and its feed until it is erased, so
--   the address Facebook reads is alive all the time it lies in the trash. Erasing it retires them.
-- * A video takes its catalogs and its transcript to the trash, wherever they lie and whoever
--   deleted it (the explorer, the storage list, a folder, the assistant): one row in the trash,
--   which brings everything back. A catalog that comes back brings its video.
-- * «Видалити назавжди» erases a catalog only when the person was told its name: a catalog that
--   would be erased with what was chosen and is not in `withCatalogs` sends the lot to the trash.
--   One that has been lying in the trash by itself counts too: its seven days are its own.
-- * `space_deletion_effect` tells the question before a deletion what it would take along, which
--   catalogs already in the trash erasing for good would take, and which ones go on standing on a
--   chosen file.
--
-- Drive spaces see no change: every step looks only at rows without a connection.
-- Additive; reverse steps in ROLLBACK.md.

set lock_timeout = '5s';

-- 1. A trashed catalog keeps what its address is made of ------------------------------------------

create function private.patch_body_0221110000(p_function regprocedure, p_from text, p_to text) returns void
language plpgsql set search_path = '' as $$
declare v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if position(p_to in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, p_from, ''))) <> length(p_from) then
    raise exception 'TRASH_CATALOG_BODY_MOVED %', p_function using errcode = '55000';
  end if;
  execute replace(v_body, p_from, p_to);
end;
$$;

select private.patch_body_0221110000('private.catalog_video_r2_release_removed(uuid)'::regprocedure,
  $a$or m.lifecycle='trashed')$a$, $a$or (m.lifecycle='trashed' and m.connection_id is not null))$a$);
select private.patch_body_0221110000('public.service_catalog_video_r2_retire_orphans()'::regprocedure,
  $a$or m.lifecycle='trashed')$a$, $a$or (m.lifecycle='trashed' and m.connection_id is not null))$a$);

-- Older space-storage functions still ask for this right after a trash: nothing is erased.
create or replace function public.service_purge_trashed_space_catalogs(p_actor uuid, p_team uuid, p_ids uuid[])
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('deleted', 0, 'kept', coalesce(cardinality(p_ids), 0));
$$;
revoke all on function public.service_purge_trashed_space_catalogs(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.service_purge_trashed_space_catalogs(uuid, uuid, uuid[]) to service_role;

-- 2. A video and what belongs to it go together ---------------------------------------------------

-- After a trash: what belongs to a video that has just gone, inside a folder or by itself, goes
-- under the same root.
create or replace function private.space_trash_companions(p_team uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  with went as (
    select video.id, coalesce(video.folder_trash_root, video.id) as root, video.trashed_at
      from public.team_materials video
     where video.team_id = p_team and video.connection_id is null and video.lifecycle = 'trashed'
       and (video.id = any(p_ids) or video.folder_trash_root = any(p_ids))
  ), taken as (
    update public.team_materials companion
       set lifecycle = 'trashed', trashed_at = went.trashed_at, folder_trash_root = went.root, placement_state = 'ready'
      from went
     where companion.team_id = p_team and companion.connection_id is null and companion.lifecycle = 'active'
       and companion.companion_of = went.id
    returning companion.id
  )
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  select p_team, taken.id, 'tombstoned' from taken;
  -- Chosen together with its video, in this very request: one row in the trash, not two.
  update public.team_materials companion set folder_trash_root = video.id
    from public.team_materials video
   where companion.team_id = p_team and companion.id = any(p_ids) and companion.lifecycle = 'trashed'
     and companion.folder_trash_root is null and companion.trashed_at = now()
     and video.id = companion.companion_of and video.id = any(p_ids) and video.team_id = p_team
     and video.lifecycle = 'trashed' and video.folder_trash_root is null;
end;
$$;
revoke all on function private.space_trash_companions(uuid, uuid[]) from public, anon, authenticated, service_role;

-- After a restore: the video of a catalog that came back, then everything that went with it.
create or replace function private.space_restore_companions(p_team uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_root text := (select storage_root_material_id::text from public.teams where id = p_team);
  v_videos uuid[];
begin
  with came as (
    update public.team_materials video
       set lifecycle = 'active', trashed_at = null, folder_trash_root = null, missing_at = null, placement_state = 'ready'
     where video.team_id = p_team and video.connection_id is null and video.lifecycle = 'trashed'
       and video.id in (select catalog.companion_of from public.team_materials catalog
                         where catalog.team_id = p_team and catalog.id = any(p_ids)
                           and catalog.companion_kind = 'product_catalog' and catalog.lifecycle = 'active')
    returning video.id
  ), told as (
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select p_team, came.id, 'upserted' from came returning material_id
  )
  select coalesce(array_agg(told.material_id), '{}') into v_videos from told;
  with came as (
    update public.team_materials material
       set lifecycle = 'active', trashed_at = null, folder_trash_root = null, missing_at = null, placement_state = 'ready'
     where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
       and material.folder_trash_root = any(p_ids || v_videos)
    returning material.id
  )
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  select p_team, came.id, 'upserted' from came;
  -- What lay in a folder that is gone or still in the trash comes back in the root.
  update public.team_materials material set parent_folder_id = v_root
   where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'active'
     and (material.companion_of is not null or material.id = any(v_videos))
     and material.parent_folder_id is not null and material.parent_folder_id <> v_root
     and not exists (select 1 from public.team_materials folder
                      where folder.id = material.parent_folder_id::uuid and folder.lifecycle = 'active');
end;
$$;
revoke all on function private.space_restore_companions(uuid, uuid[]) from public, anon, authenticated, service_role;

select private.patch_body_0221110000('public.service_mutate_space_materials(uuid,uuid,jsonb)'::regprocedure,
$a$     where id = v_id and lifecycle = 'active';
    end loop;
    v_out := v_ids;
  else$a$,
$a$     where id = v_id and lifecycle = 'active';
    end loop;
    perform private.space_trash_companions(p_team, v_ids);
    v_out := v_ids;
  else$a$);
select private.patch_body_0221110000('public.service_mutate_space_materials(uuid,uuid,jsonb)'::regprocedure,
$a$         where id = v_id;
      end if;
    end loop;
    v_out := v_ids;$a$,
$a$         where id = v_id;
      end if;
    end loop;
    perform private.space_restore_companions(p_team, v_ids);
    v_out := v_ids;$a$);

drop function private.patch_body_0221110000(regprocedure, text, text);

-- 3. For good, only what the person was told about ------------------------------------------------

-- The catalogs in the trash that erasing these would erase: the same reach as
-- `private.space_trash_delete_until` has when a person asks (20270221105000).
create or replace function private.space_trash_catalogs_along(p_team uuid, p_ids uuid[]) returns setof uuid
language sql stable security definer set search_path = '' as $$
  with recursive reached as (
    select material.id from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.id = any(p_ids)
    union
    select child.id from public.team_materials child
      join reached on child.folder_trash_root = reached.id or child.companion_of = reached.id
     where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'trashed'
  )
  select material.id from reached join public.team_materials material on material.id = reached.id
   where material.lifecycle = 'trashed' and material.companion_kind = 'product_catalog';
$$;
revoke all on function private.space_trash_catalogs_along(uuid, uuid[]) from public, anon, authenticated, service_role;

create or replace function public.service_delete_space_materials_for_good(p_actor uuid, p_team uuid, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_ids uuid[];
  v_told uuid[];
  v_untold integer;
  v_outcome record;
  v_revision bigint;
begin
  if p_input is null or p_input ->> 'action' is distinct from 'trash' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  begin
    select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_told
      from jsonb_array_elements_text(coalesce(p_input -> 'withCatalogs', '[]'::jsonb));
  exception when others then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end;
  -- The ordinary deletion first: the actor check, the revisions, the lock on the space.
  v_result := public.service_mutate_space_materials(p_actor, p_team, p_input - 'withCatalogs');
  if v_result ->> 'kind' is distinct from 'ok' then
    return v_result;
  end if;
  select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_ids
  from jsonb_array_elements_text(coalesce(p_input -> 'materialIds', '[]'::jsonb));
  select count(*) into v_untold from private.space_trash_catalogs_along(p_team, v_ids) along(id)
   where not along.id = any(v_ids) and not along.id = any(v_told);
  if v_untold > 0 then
    return v_result || jsonb_build_object('deleted', 0, 'untoldCatalogs', v_untold);
  end if;
  select * into v_outcome from private.space_trash_delete_until(p_team, v_ids, 'trash_emptied',
    pg_catalog.clock_timestamp() + interval '4 seconds');
  if v_outcome.deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
    v_result := v_result || jsonb_build_object('contentRevision', v_revision::text);
  end if;
  return v_result || jsonb_build_object('deleted', v_outcome.deleted,
    'held', cardinality(v_outcome.held), 'remaining', v_outcome.remaining);
end;
$$;
revoke all on function public.service_delete_space_materials_for_good(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_delete_space_materials_for_good(uuid, uuid, jsonb) to service_role;

-- 4. What a deletion would take along -------------------------------------------------------------

-- `leaving`: catalogs that would go to the trash with the chosen files and folders.
-- `waiting`: catalogs already in the trash that erasing the chosen for good would erase with them.
-- `standing`: catalogs that stay and go on using one of them; the file is then not erased.
-- What is chosen may lie in the trash itself: its catalogs there are `waiting`.
create or replace function public.space_deletion_effect(p_team uuid, p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_scope uuid[];
begin
  if p_ids is null or cardinality(p_ids) not between 1 and 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, auth.uid(), 'view');
  with recursive inside as (
    select material.id, material.kind from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'active'
       and material.id = any(p_ids)
    union
    select child.id, child.kind from public.team_materials child
      join inside on inside.kind = 'folder' and child.parent_folder_id = inside.id::text
     where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'active'
  )
  select coalesce(array_agg(inside.id), '{}') into v_scope from inside;
  return (
    with leaving as (
      select material.id, material.name from public.team_materials material
       where material.team_id = p_team and material.lifecycle = 'active'
         and material.companion_kind = 'product_catalog'
         and (material.id = any(v_scope) or material.companion_of = any(v_scope))
    ), standing as (
      select distinct hold.catalog_id as id, hold.catalog_name as name
        from private.space_catalog_holds(p_team, v_scope) hold
       where not exists (select 1 from leaving where leaving.id = hold.catalog_id)
    ), waiting as (
      select material.id, material.name from private.space_trash_catalogs_along(p_team, v_scope || p_ids) along(id)
        join public.team_materials material on material.id = along.id
    )
    select jsonb_build_object(
      'leaving', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from leaving), '[]'::jsonb),
      'waiting', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from waiting), '[]'::jsonb),
      'standing', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from standing), '[]'::jsonb)));
end;
$$;
revoke all on function public.space_deletion_effect(uuid, uuid[]) from public, anon;
grant execute on function public.space_deletion_effect(uuid, uuid[]) to authenticated;

reset lock_timeout;
