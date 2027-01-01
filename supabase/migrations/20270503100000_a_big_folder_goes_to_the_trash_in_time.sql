-- A big folder of an open space goes to the trash, comes back and leaves the trash within the 8 s a
-- call has. Before it the call of a folder of some thousands of files did not, and its COMMIT, which no
-- limit stops, took 2 ms and more for each file, and more with every material of every space.
--
-- Nothing a person sees changes, and no signature, grant of an old function, table, index or row does:
--   1. `track_catalog_settings_observation` finds the catalogues of a material through the indexes;
--   2. what a folder hides is found through the index of `folder_trash_root`, not with «or»;
--   3. the room of the files of one folder is counted once, not once for each file.
begin;
set local lock_timeout = '1900ms';

-- 1. What a material says to the journal of catalogue settings. The same question as before, asked
-- from the material to its catalogues through the indexes of 20270128100000, where it used to read
-- every material there is for each row that changed.
create or replace function private.track_catalog_settings_observation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare id uuid; material uuid;
begin
  if tg_table_name = 'team_materials' then
    material := case when tg_op = 'DELETE' then old.id else new.id end;
    -- The sheet itself and catalogs whose original/current companion is this video.
    for id in
      select candidate from (
        select material as candidate
        union select catalog.material_id from public.team_product_catalogs as catalog
          where catalog.video_material_id = material
        union select catalog.material_id from public.team_materials as sheet
          join public.team_product_catalogs as catalog on catalog.material_id = sheet.id
          where sheet.companion_of = material
      ) as affected
      -- `offset 0`: asked of this one catalog, never of a hash of every catalog there is.
      where exists(select 1 from public.team_catalog_update_profiles where catalog_material_id = candidate offset 0)
         or exists(select 1 from private.catalog_settings_journal where catalog_material_id = candidate offset 0)
      order by candidate
    loop perform private.record_catalog_settings_observation(id); end loop;
  elsif tg_table_name = 'team_product_catalogs' then
    perform private.record_catalog_settings_observation(case when tg_op = 'DELETE' then old.material_id else new.material_id end);
  else
    perform private.record_catalog_settings_observation(case when tg_op = 'DELETE' then old.catalog_material_id else new.catalog_material_id end);
  end if;
  return null;
end;
$$;

-- 2. What comes back with a folder and what leaves for good with it: one branch for each index. With
-- «or» between them the planner has no index to use and compares every file with every other one.
-- «offset 0» keeps the team and the state out of a branch: right after a big folder went to the trash
-- the statistics still say the trash is empty, and the planner would read all of it for every file.
create or replace function private.space_restore_weighs(p_team uuid, p_ids uuid[])
returns table(payer uuid, bytes bigint) language sql stable security definer set search_path = '' as $$
  with recursive back as (
    select material.id, material.companion_kind, material.companion_of, material.space_object_id
      from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
       and material.id = any(p_ids)
    union
    select other.id, other.companion_kind, other.companion_of, other.space_object_id
      from back cross join lateral (
        (select hidden.* from public.team_materials hidden where hidden.folder_trash_root = back.id offset 0)
        union all
        (select video.* from public.team_materials video
          where back.companion_kind = 'product_catalog' and video.id = back.companion_of offset 0)
      ) other
     where other.team_id = p_team and other.connection_id is null and other.lifecycle = 'trashed'
  ), catalogs as (
    select record.material_id, record.feed_bytes, record.created_by from back cross join lateral (
      select catalog.material_id, catalog.feed_bytes, catalog.created_by from public.team_product_catalogs catalog
       where catalog.material_id = back.id and exists (
         select 1 from private.space_catalog_uncounted gone where gone.catalog_id = catalog.material_id offset 0) offset 0) record
  )
  -- Each thing by its own key: the planner does not know how much waits without a place, and a guess
  -- of one row walks the whole folder for every file of it.
  select object.charged_to, object.byte_size
    from (select distinct back.space_object_id as id from back) held cross join lateral (
      select file.charged_to, file.byte_size from public.space_objects file
       where file.id = held.id and file.usage_category is null offset 0) object
  union all
  select catalogs.created_by, catalogs.feed_bytes from catalogs
  union all
  select copy.charged_to, copy.size_bytes
    from (select distinct link.copy_id as id from catalogs cross join lateral (
      select uses.copy_id from private.catalog_video_r2_uses uses
       where uses.catalog_material_id = catalogs.material_id offset 0) link) held cross join lateral (
      select made.charged_to, made.size_bytes from private.catalog_video_r2_copies made
       where made.id = held.id and made.state = 'ready' and not made.space_counted offset 0) copy
  union all
  select image.charged_to, image.size_bytes
    from (select distinct link.image_id as id from catalogs cross join lateral (
      select uses.image_id from private.launch_creative_image_uses uses
       where uses.catalog_material_id = catalogs.material_id offset 0) link) held cross join lateral (
      select made.charged_to, made.size_bytes from private.launch_creative_images made
       where made.id = held.id and made.state = 'ready' and not made.space_counted offset 0) image;
$$;

-- Weighs what comes back once, not once for the space and once more for its people.
create or replace function private.space_restore_fits(p_team uuid, p_ids uuid[])
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_bytes bigint;
  v_payers uuid[];
  v_weights bigint[];
begin
  if not private.space_is_r2(p_team) then return; end if;
  select coalesce(sum(back.bytes), 0), array_agg(back.payer), array_agg(back.bytes)
    into v_bytes, v_payers, v_weights
    from (select weighs.payer, sum(weighs.bytes) as bytes
            from private.space_restore_weighs(p_team, p_ids) weighs group by weighs.payer) back;
  if v_bytes = 0 then return; end if;
  if private.space_used_bytes(p_team) + private.space_reserved_bytes(p_team) + v_bytes > private.space_capacity_bytes(p_team)
     or exists (
       select 1 from (
         select private.pool_head(p_team, back.payer) as head, sum(back.bytes) as bytes
           from unnest(v_payers, v_weights) as back(payer, bytes) where back.payer is not null group by 1) whose
        where whose.head is not null and private.pool_room(p_team, whose.head) < whose.bytes) then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000';
  end if;
end;
$$;

create or replace function private.space_trash_catalogs_along(p_team uuid, p_ids uuid[])
returns setof uuid language sql stable security definer set search_path = '' as $$
  with recursive reached as (
    select material.id from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.id = any(p_ids)
    union
    select child.id from reached cross join lateral (
        (select hidden.* from public.team_materials hidden where hidden.folder_trash_root = reached.id offset 0)
        union all
        (select companion.* from public.team_materials companion where companion.companion_of = reached.id offset 0)
      ) child
     where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'trashed'
  )
  select material.id from reached join public.team_materials material on material.id = reached.id
   where material.lifecycle = 'trashed' and material.companion_kind = 'product_catalog';
$$;

do $edit$
declare
  body text;
  changed text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.space_trash_delete_until(uuid, uuid[], text, timestamptz)'::regprocedure;
  if pg_catalog.md5(body) = '44715401e09a801c36b1cacd0be2dc67' then return; end if;
  if pg_catalog.md5(body) <> '32082db5d3d2f79d7fc2a150c7261e02' then
    raise exception 'SPACE_TRASH_DELETE_BODY_MOVED';
  end if;
  changed := pg_catalog.replace(
    pg_catalog.pg_get_functiondef('private.space_trash_delete_until(uuid, uuid[], text, timestamptz)'::regprocedure),
$old$    select child.id, chosen.depth + 1 from public.team_materials child
    join chosen on child.folder_trash_root = chosen.id
      or (p_reason = 'trash_emptied' and child.companion_of = chosen.id)
    where$old$,
$new$    select child.id, chosen.depth + 1 from chosen cross join lateral (
      (select hidden.* from public.team_materials hidden where hidden.folder_trash_root = chosen.id offset 0)
      union all
      (select companion.* from public.team_materials companion
        where p_reason = 'trash_emptied' and companion.companion_of = chosen.id offset 0)
    ) child
    where$new$);
  execute changed;
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.space_trash_delete_until(uuid, uuid[], text, timestamptz)'::regprocedure;
  if pg_catalog.md5(body) <> '44715401e09a801c36b1cacd0be2dc67' then
    raise exception 'SPACE_TRASH_DELETE_PATCH_MISSING';
  end if;
end;
$edit$;

-- To the trash and out of it in one call: both have to fit into it.
CREATE OR REPLACE FUNCTION public.service_delete_space_materials_for_good(p_actor uuid, p_team uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- A catalog chosen by itself must be named too: an open tab of the older web sends the catalogs of
  -- a video on its own, without a word to the person.
  select count(*) into v_untold from private.space_trash_catalogs_along(p_team, v_ids) along(id)
   where not along.id = any(v_told);
  if v_untold > 0 then
    return v_result || jsonb_build_object('deleted', 0, 'untoldCatalogs', v_untold);
  end if;
  select * into v_outcome from private.space_trash_delete_until(p_team, v_ids, 'trash_emptied',
    -- What the trash took of this call is not there for the deletion: the rest is asked for again.
    least(pg_catalog.clock_timestamp() + interval '4 seconds', pg_catalog.statement_timestamp() + interval '5 seconds'));
  if v_outcome.deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
    v_result := v_result || jsonb_build_object('contentRevision', v_revision::text);
  end if;
  return v_result || jsonb_build_object('deleted', v_outcome.deleted,
    'held', cardinality(v_outcome.held), 'remaining', v_outcome.remaining);
end;
$function$;

-- 3. The room of a folder is counted once for the folder. File by file, one row of
-- `space_storage_usage` was written as many times as there are files, and every next time walked past
-- all its earlier versions. `soty.space_ledger_at_once` names the step in hand: the trigger of that
-- step stays silent, and its work is done for all the rows after it.
create function private.space_ledger_step(p_step text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_before constant text := coalesce(pg_catalog.current_setting('soty.space_ledger_at_once', true), '');
begin
  perform pg_catalog.set_config('soty.space_ledger_at_once', p_step, true);
  return v_before;
end;
$$;

-- `private.space_object_account` for many objects.
create function private.space_objects_account_all(p_objects uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_usage jsonb;
  v_authors jsonb;
  v_line record;
  v_before text;
begin
  perform 1 from public.space_objects o where o.id = any(p_objects) order by o.id for update;
  v_before := private.space_ledger_step('objects');
  with stands as (
    select o.id, o.team_id, o.byte_size, o.kind, o.charged_to, o.usage_category as was, o.usage_shared as was_shared,
           held.category as becomes, held.category is not null and held.refs > 1 as shared
      from public.space_objects o cross join lateral (
        select (array_agg(r.category order by array_position(
                 array['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'], r.category)))[1] as category,
               count(*) as refs
          from public.space_object_refs r where r.object_id = o.id and r.counted) held
     where o.id = any(p_objects)
  ), moved as materialized (
    select * from stands where stands.was is distinct from stands.becomes or stands.was_shared <> stands.shared
  ), written as (
    update public.space_objects o set usage_category = moved.becomes, usage_shared = moved.shared
      from moved where o.id = moved.id
  ), turns as (
    select team_id, was as category, -byte_size as bytes, -1 as objects,
           case when was_shared then -byte_size else 0 end as shared from moved where was is not null
    union all
    select team_id, becomes, byte_size, 1, case when shared then byte_size else 0 end from moved where becomes is not null
  ), owed as (
    select team_id, charged_to, was as category, -byte_size as bytes, -1 as objects from moved
     where kind = 'original' and charged_to is not null and was is not null and was is distinct from becomes
    union all
    select team_id, charged_to, becomes, byte_size, 1 from moved
     where kind = 'original' and charged_to is not null and becomes is not null and was is distinct from becomes
  )
  select (select jsonb_agg(line) from (
            select team_id, category, sum(bytes)::bigint as bytes, sum(objects)::integer as objects, sum(shared)::bigint as shared
              from turns group by team_id, category) line),
         (select jsonb_agg(line) from (
            select team_id, charged_to, category, sum(bytes)::bigint as bytes, sum(objects)::integer as objects
              from owed group by team_id, charged_to, category, objects > 0) line)
    into v_usage, v_authors;
  perform private.space_ledger_step(v_before);
  for v_line in
    select * from jsonb_to_recordset(v_usage) as line(team_id uuid, category text, bytes bigint, objects integer, shared bigint)
     order by line.team_id, line.category
  loop
    perform private.space_usage_add(v_line.team_id, v_line.category, v_line.bytes, v_line.objects, v_line.shared);
  end loop;
  -- What leaves first, then what comes: the ledger of a person does not go below nothing.
  for v_line in
    select * from jsonb_to_recordset(v_authors) as line(team_id uuid, charged_to uuid, category text, bytes bigint, objects integer)
     order by line.objects > 0, line.team_id, line.charged_to, line.category
  loop
    perform private.space_author_add(v_line.team_id, v_line.charged_to, v_line.category, v_line.bytes, v_line.objects);
  end loop;
end;
$$;

-- `private.space_material_ref_sync` for the files of a folder that went to the trash or came back.
create function private.space_material_refs_sync_all(p_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_apart uuid[];
  v_objects uuid[];
  v_id uuid;
  v_before text;
begin
  -- A file whose payer may change, or that holds another object as well, goes by itself below: whose
  -- room it takes is decided file by file.
  select coalesce(array_agg(m.id order by m.id), '{}') into v_apart
    from public.team_materials m join public.space_objects o on o.id = m.space_object_id
   where m.id = any(p_ids) and m.connection_id is null
     and (exists (
         select 1 from public.space_uploads u
           left join public.space_storage_reservations r on r.id = u.reservation_id
          where u.object_id = o.id and u.state = 'committed' and u.actor_id is not null
            and coalesce(r.charged_to, private.space_upload_payer(u.team_id, u.actor_id, u.ingress, u.idempotency_key))
              is distinct from o.charged_to)
       or exists (
         select 1 from public.space_object_refs held
          where held.owner_kind = 'material' and held.owner_id = m.id and held.object_id <> m.space_object_id));
  v_before := private.space_ledger_step('refs');
  with files as materialized (
    select m.id, m.team_id, m.space_object_id, private.space_material_category(m.id) as category
      from public.team_materials m
     where m.id = any(p_ids) and m.connection_id is null and m.space_object_id is not null and not m.id = any(v_apart)
  ), written as (
    insert into public.space_object_refs (object_id, owner_kind, owner_id, team_id, category, counted)
    -- 20270411110000: a file in the trash takes no room.
    select files.space_object_id, 'material', files.id, files.team_id, files.category, files.category <> 'trash' from files
    on conflict (object_id, owner_kind, owner_id) do update set category = excluded.category, counted = excluded.counted
    where public.space_object_refs.category is distinct from excluded.category
       or public.space_object_refs.counted is distinct from excluded.counted
    returning object_id
  )
  select array_agg(distinct written.object_id) into v_objects from written;
  perform private.space_ledger_step(v_before);
  if v_objects is not null then perform private.space_objects_account_all(v_objects); end if;
  foreach v_id in array v_apart loop
    perform private.space_material_ref_sync(v_id);
  end loop;
end;
$$;

-- The same question in plpgsql: a plan kept for the session, where sql made a new one for every file.
create or replace function private.space_catalog_variant_output(p_material uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return exists (
    select 1 from private.space_catalog_variants v
    join private.space_catalog_variant_sets s on s.id = v.set_id
    where v.output_material_id = p_material and s.state <> 'canceled');
end;
$$;

revoke all on function private.space_ledger_step(text), private.space_objects_account_all(uuid[]),
  private.space_material_refs_sync_all(uuid[]) from public, anon, authenticated, service_role;

create or replace function private.space_material_refs_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.connection_id is null and old.space_object_id is not null then
      delete from public.space_object_refs where owner_kind = 'material' and owner_id = old.id;
    end if;
    return old;
  end if;
  -- The step names its own depth: what another trigger changes meanwhile is counted as ever.
  if current_setting('soty.space_ledger_at_once', true) = 'materials:' || pg_trigger_depth() then return null; end if;
  if new.connection_id is null then
    perform private.space_material_ref_sync(new.id);
  end if;
  return null;
end;
$$;

create or replace function private.space_object_refs_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('soty.space_ledger_at_once', true) = 'refs' then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then perform private.space_object_account(old.object_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.object_id is distinct from old.object_id) then
    perform private.space_object_account(new.object_id);
  end if;
  return null;
end;
$$;

create or replace function private.space_payer_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'space_object_refs' then
    if current_setting('soty.space_ledger_at_once', true) = 'refs' then return null; end if;
    perform private.space_object_recharge(old.object_id, true);
  else
    perform private.space_object_recharge(new.object_id, exists (
      select 1 from public.space_object_refs as r
      where r.object_id = new.object_id and r.counted
        and not (r.owner_kind = 'material' and r.owner_id is not distinct from new.result_material_id)));
  end if;
  return null;
end;
$$;

create or replace function private.space_object_author_ledger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.usage_category is not distinct from new.usage_category
     and old.charged_to is not distinct from new.charged_to and old.byte_size = new.byte_size then
    return null;
  end if;
  if current_setting('soty.space_ledger_at_once', true) = 'objects' then return null; end if;
  if tg_op <> 'INSERT' and old.kind = 'original' and old.usage_category is not null and old.charged_to is not null then
    perform private.space_author_add(old.team_id, old.charged_to, old.usage_category, -old.byte_size, -1);
  end if;
  if tg_op <> 'DELETE' and new.kind = 'original' and new.usage_category is not null and new.charged_to is not null then
    perform private.space_author_add(new.team_id, new.charged_to, new.usage_category, new.byte_size, 1);
  end if;
  return null;
end;
$$;

create or replace function private.cascade_space_folder_trash()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_went uuid[];
  v_before text;
begin
  if pg_trigger_depth() > 1 or new.kind <> 'folder' or new.lifecycle = old.lifecycle
     or new.lifecycle <> 'trashed' then
    return new;
  end if;
  v_before := private.space_ledger_step('materials:' || (pg_trigger_depth() + 1));
  with recursive descendants as (
    select child.id from public.team_materials child
    where child.team_id = new.team_id and child.connection_id is null and child.parent_folder_id = new.id::text
    union
    select child.id from public.team_materials child
    join descendants parent on child.parent_folder_id = parent.id::text
    where child.team_id = new.team_id and child.connection_id is null
  ), changed as (
    update public.team_materials material
       set lifecycle = 'trashed', trashed_at = new.trashed_at, folder_trash_root = new.id, placement_state = 'ready'
     where material.team_id = new.team_id and material.id = any(array(select id from descendants))
       and material.lifecycle = 'active'
    returning material.id
  ), told as (
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select new.team_id, id, 'tombstoned' from changed
    returning material_id
  )
  select array_agg(told.material_id) into v_went from told;
  perform private.space_ledger_step(v_before);
  if v_went is not null then perform private.space_material_refs_sync_all(v_went); end if;
  return new;
end;
$$;

create or replace function private.cascade_team_folder_trash()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_came uuid[];
  v_before text;
begin
  if pg_trigger_depth() > 1 or new.kind <> 'folder'
     or new.lifecycle = old.lifecycle then
    return new;
  end if;

  if new.lifecycle = 'trashed' then
    with recursive descendants as (
      select child.id, child.drive_file_id
      from public.team_materials as child
      where child.team_id = new.team_id
        and child.parent_folder_id = new.drive_file_id
      union all
      select child.id, child.drive_file_id
      from public.team_materials as child
      join descendants as parent on child.parent_folder_id = parent.drive_file_id
      where child.team_id = new.team_id
    ), changed as (
      update public.team_materials as material
         set lifecycle = 'trashed', trashed_at = new.trashed_at,
             folder_trash_root = new.id, placement_state = 'ready'
       where material.team_id = new.team_id
         and material.id = any(array(select id from descendants))
         and material.lifecycle = 'active'
      returning material.id
    )
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select new.team_id, id, 'tombstoned' from changed;
  elsif new.lifecycle = 'active' then
    v_before := private.space_ledger_step('materials:' || (pg_trigger_depth() + 1));
    with changed as (
      update public.team_materials as material
         set lifecycle = 'active', trashed_at = null,
             folder_trash_root = null, missing_at = null,
             placement_state = 'ready'
       where material.team_id = new.team_id
         and material.folder_trash_root = new.id
      returning material.id
    ), told as (
      insert into public.team_catalog_events (team_id, material_id, event_kind)
      select new.team_id, id, 'upserted' from changed
      returning material_id
    )
    select array_agg(told.material_id) into v_came from told;
    perform private.space_ledger_step(v_before);
    if v_came is not null and new.connection_id is null then
      perform private.space_material_refs_sync_all(v_came);
    end if;
  end if;
  return new;
end;
$$;

commit;
