-- Re-stitch pictures and preparation in an R2 space (owner, 2026-12-04: «простір на R2 не
-- згадує і не залежить від Google Drive»).
--
-- 1. The md5 of an R2 object. The agent keys its picture cache on the md5 the server hands out
--    and refuses bytes that disagree (screen-cache.ts), so a picture without one can never be
--    drawn. An R2 file had none: the content id is a SHA-256 over the part ETags, not the md5
--    of the file. The md5 now lives on `space_objects` — it describes the bytes, and every
--    material on the same object shares them — and not on `team_materials.checksum`, which
--    several readers take as "a Drive checksum" for an R2 row's version (the video text
--    variants of 20261226430000 fall back to the content id only when it is null; the launch
--    identity carries it as `materialChecksum`). Filled:
--      - by a space copy (the copier hashes every file it uploads): from now on when a file is
--        bound, and once here for every file already copied (`private.space_copy_map`);
--      - by an upload of one part (≤ 16 MiB, every picture but the largest): that part's ETag is
--        the md5 R2 computed over the stored bytes, and the content id the edge function already
--        recomputed from it matched, so the edge function passes it with the commit (`md5`).
--    A file uploaded directly in several parts has no md5 the server can know without reading
--    its bytes; it stays unknown and such a picture is not drawn (counted as skipped by size).
-- 2. The pools of an R2 space. `restitch_pool_images` and `restitch_pool_json` required a
--    connected Drive, matched folders by Drive id and judged pictures by the material checksum,
--    so every source of an R2 space read «Простір не підключено до Google Drive» and the pool
--    was always empty. The two functions are now dispatchers: a Drive space takes its function
--    exactly as it was (renamed `*_drive`, body untouched), an R2 space takes a new `*_r2` one
--    that needs no connection, finds a folder's children by its own id (an R2 folder's key, as
--    `space_list_folder_tree` says) and judges a picture by its object's md5. An R2 pool never
--    answers `disconnected`, `out_of_root` or `pending`. A source chosen by Drive id is refused in
--    an R2 space (nothing would ever resolve it).
-- 3. Preparation in an R2 space. A record is keyed by the version of the bytes it describes: the
--    Drive version on Drive, the content id in R2 (the same choice 20261226220000 made for the
--    background recorder). `get_material_restitch_prep` compares the record with
--    coalesce(Drive version, content id); `set_material_restitch_prep` keeps an R2 record only for
--    the file's current content id. `service_space_restitch_prep` hands space-storage the record
--    of a catalog variation's source, so the background re-stitch of an R2 catalog skips the
--    reading as a Drive one does.
--
-- A Drive space takes every path it took before: its pool functions are the old ones, the prep
-- read compares the Drive version first (a Drive material has no space object), and the prep
-- write adds a check only for an R2 space. Forward-only; reverse steps in ROLLBACK.md.

-- ---------------------------------------------------------------------------------------------
-- 1. md5 of an R2 object
-- ---------------------------------------------------------------------------------------------

alter table public.space_objects
  add column if not exists md5 text
    constraint space_objects_md5_check check (md5 is null or md5 ~ '^[0-9a-f]{32}$');

-- Every file a space copy already made: the copier's md5, for the object the copy still holds.
-- Several rows of one run may name the same object (dedup within a space); they name the same
-- bytes, so they carry the same md5.
update public.space_objects as object
   set md5 = map.checksum
  from private.space_copy_map as map
  join public.team_materials as material on material.id = map.new_id
 where map.kind = 'material' and map.state = 'copied' and map.checksum is not null
   and material.space_object_id = object.id and material.team_id = object.team_id
   and object.kind = 'original' and object.md5 is null
   and map.content_id = object.content_id;

-- A space copy keeps the md5 it computed on the object it bound, from now on.
do $bind$
declare
  d text;
  needle text := $n$  select o.content_id into v_content from public.team_materials x join public.space_objects o on o.id = x.space_object_id
  where x.id = v_material;$n$;
begin
  select pg_get_functiondef('public.service_space_copy_bind_file(uuid,uuid,uuid,jsonb)'::regprocedure) into d;
  if strpos(d, 'r2_restitch_md5') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'R2_RESTITCH_BIND_PATCH_MISSING';
    end if;
    d := replace(d, needle, needle || $r$
  -- r2_restitch_md5 (20261226950000): the md5 the copier computed is the md5 of these bytes.
  update public.space_objects as o set md5 = v_md5
    from public.team_materials as x
   where x.id = v_material and o.id = x.space_object_id and o.team_id = x.team_id
     and o.kind = 'original' and o.md5 is null and o.content_id = v_content;$r$);
    execute d;
  end if;
end $bind$;

-- An upload of one part: the edge function passes that part's ETag (R2's md5 of the stored bytes)
-- as `md5`. Only the service calls this function.
do $complete$
declare
  d text;
  needle text := $n$    returning id into v_object;
  end if;$n$;
begin
  select pg_get_functiondef('public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure) into d;
  if strpos(d, 'r2_restitch_md5') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'R2_RESTITCH_COMPLETE_PATCH_MISSING';
    end if;
    d := replace(d, needle, needle || $r$
  -- r2_restitch_md5 (20261226950000): a one-part upload's ETag is the md5 of the whole file.
  if coalesce(p_input ->> 'md5', '') ~ '^[0-9a-f]{32}$' then
    update public.space_objects set md5 = p_input ->> 'md5' where id = v_object and md5 is null;
  end if;$r$);
    execute d;
  end if;
end $complete$;

-- ---------------------------------------------------------------------------------------------
-- 2. The pools of an R2 space
-- ---------------------------------------------------------------------------------------------

alter function private.restitch_pool_images(uuid, uuid, text) rename to restitch_pool_images_drive;
alter function private.restitch_pool_json(uuid, uuid, text) rename to restitch_pool_json_drive;

-- The effective set of one R2 pool, in the shape and order of the Drive one: folders unfolded by
-- their own id, pictures judged by their object's md5, one row per distinct md5.
create function private.restitch_pool_images_r2(p_team uuid, p_user uuid, p_slot text)
returns table (
  material_id uuid, drive_file_id text, resource_key text, name text,
  checksum text, mime_type text, size_bytes bigint, drive_version text
)
language sql stable security definer set search_path = '' as $$
  with recursive folders as (
    select folder.id::text as folder_key
    from public.team_restitch_sources as source
    join public.team_materials as folder
      on folder.id = source.material_id and folder.team_id = source.team_id
    where source.team_id = p_team and source.slot = p_slot and source.kind = 'folder'
      and source.user_id is not distinct from p_user
      and folder.kind = 'folder' and folder.lifecycle = 'active' and folder.connection_id is null
    union
    select child.id::text
    from public.team_materials as child
    join folders on child.parent_folder_id = folders.folder_key
    where child.team_id = p_team and child.kind = 'folder' and child.lifecycle = 'active'
      and child.connection_id is null
  ), candidates as (
    select image.id, image.drive_file_id, image.resource_key, image.name, object.md5 as checksum,
           image.mime_type, image.size_bytes, image.drive_version
    from public.team_materials as image
    join public.space_objects as object
      on object.id = image.space_object_id and object.team_id = image.team_id
     and object.kind = 'original' and object.state = 'committed'
    where image.team_id = p_team and image.lifecycle = 'active' and image.kind = 'file'
      and image.category = 'image' and image.connection_id is null
      and private.restitch_image_ok(image.mime_type, image.size_bytes, image.name, object.md5)
      and (
        image.parent_folder_id in (select folder_key from folders)
        or exists (
          select 1 from public.team_restitch_sources as source
          where source.team_id = p_team and source.slot = p_slot and source.kind = 'file'
            and source.material_id = image.id and source.user_id is not distinct from p_user
        )
      )
  ), unique_bytes as (
    select distinct on (checksum) *
    from candidates
    order by checksum, lower(name), id
  )
  select id, drive_file_id, resource_key, name, checksum, mime_type, size_bytes, drive_version
  from unique_bytes
  order by lower(name), id;
$$;
revoke all on function private.restitch_pool_images_r2(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create function private.restitch_pool_images(p_team uuid, p_user uuid, p_slot text)
returns table (
  material_id uuid, drive_file_id text, resource_key text, name text,
  checksum text, mime_type text, size_bytes bigint, drive_version text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.space_is_r2(p_team) then
    return query select * from private.restitch_pool_images_r2(p_team, p_user, p_slot);
  else
    return query select * from private.restitch_pool_images_drive(p_team, p_user, p_slot);
  end if;
end;
$$;
revoke all on function private.restitch_pool_images(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- One R2 pool as the panel shows it, in the Drive shape. A source is available, in the bin,
-- gone (`missing`) or not a picture the agent stitches (`unsupported`); nothing else. A picture
-- whose md5 is unknown (a direct upload in several parts) is skipped and counted by size: in
-- practice only a picture over one upload part (16 MiB) has none.
create function private.restitch_pool_json_r2(p_team uuid, p_user uuid, p_slot text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_sources jsonb;
  v_eligible integer;
  v_total integer;
  v_all_available boolean;
begin
  select count(*) into v_total from private.restitch_pool_images_r2(p_team, p_user, p_slot);
  v_eligible := least(v_total, 500);

  select coalesce(jsonb_agg(entry.item order by entry.sort_order, entry.added_at), '[]'::jsonb),
         coalesce(bool_and(entry.item ->> 'availability' = 'available'), true)
    into v_sources, v_all_available
  from (
    select source.sort_order, source.added_at, jsonb_build_object(
      'materialId', source.material_id,
      'driveFileId', source.drive_file_id,
      'kind', source.kind,
      'name', coalesce(material.name, ''),
      'availability', case
        when material.id is null then 'missing'
        when material.lifecycle = 'trashed' then 'trashed'
        when material.lifecycle <> 'active' then 'missing'
        when source.kind = 'file' and not private.restitch_image_ok(
          material.mime_type, material.size_bytes, material.name, object.md5) then 'unsupported'
        else 'available' end,
      'imageCount', case
        when material.id is null or material.lifecycle <> 'active' then 0
        when source.kind = 'file' then case when private.restitch_image_ok(
          material.mime_type, material.size_bytes, material.name, object.md5) then 1 else 0 end
        else (
          with recursive folders as (
            select material.id::text as folder_key
            union
            select child.id::text from public.team_materials as child
            join folders on child.parent_folder_id = folders.folder_key
            where child.team_id = p_team and child.kind = 'folder' and child.lifecycle = 'active'
          )
          select count(*) from public.team_materials as image
          join public.space_objects as image_object
            on image_object.id = image.space_object_id and image_object.team_id = image.team_id
           and image_object.kind = 'original' and image_object.state = 'committed'
          where image.team_id = p_team and image.lifecycle = 'active' and image.kind = 'file'
            and image.category = 'image' and image.parent_folder_id in (select folder_key from folders)
            and private.restitch_image_ok(image.mime_type, image.size_bytes, image.name, image_object.md5)
        ) end,
      'skipped', case
        when material.id is null or material.lifecycle <> 'active'
          then jsonb_build_object('format', 0, 'size', 0, 'animated', 0)
        when source.kind = 'file' then jsonb_build_object(
          'format', case when material.mime_type not in ('image/png', 'image/jpeg', 'image/webp')
            or lower(material.name) !~ '\.(png|jpe?g|webp)$' then 1 else 0 end,
          'size', case when material.mime_type in ('image/png', 'image/jpeg', 'image/webp')
            and lower(material.name) ~ '\.(png|jpe?g|webp)$'
            and (material.size_bytes is null or material.size_bytes not between 1 and 52428800
              or object.md5 is null) then 1 else 0 end,
          'animated', case when material.mime_type in ('image/gif', 'image/apng') then 1 else 0 end)
        else (
          with recursive folders as (
            select material.id::text as folder_key
            union
            select child.id::text from public.team_materials as child
            join folders on child.parent_folder_id = folders.folder_key
            where child.team_id = p_team and child.kind = 'folder' and child.lifecycle = 'active'
          ), images as (
            select image.mime_type, image.name, image.size_bytes, image_object.md5
            from public.team_materials as image
            left join public.space_objects as image_object
              on image_object.id = image.space_object_id and image_object.team_id = image.team_id
             and image_object.kind = 'original' and image_object.state = 'committed'
            where image.team_id = p_team and image.lifecycle = 'active' and image.kind = 'file'
              and image.category = 'image' and image.parent_folder_id in (select folder_key from folders)
          )
          select jsonb_build_object(
            'format', count(*) filter (where mime_type not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/apng')
              or (mime_type in ('image/png', 'image/jpeg', 'image/webp') and lower(name) !~ '\.(png|jpe?g|webp)$')),
            'size', count(*) filter (where mime_type in ('image/png', 'image/jpeg', 'image/webp')
              and lower(name) ~ '\.(png|jpe?g|webp)$'
              and (size_bytes is null or size_bytes not between 1 and 52428800 or md5 is null)),
            'animated', count(*) filter (where mime_type in ('image/gif', 'image/apng')))
          from images
        ) end
    ) as item
    from public.team_restitch_sources as source
    left join public.team_materials as material
      on material.id = source.material_id and material.team_id = source.team_id
     and material.connection_id is null
    left join public.space_objects as object
      on object.id = material.space_object_id and object.team_id = material.team_id
     and object.kind = 'original' and object.state = 'committed'
    where source.team_id = p_team and source.slot = p_slot
      and source.user_id is not distinct from p_user
  ) as entry;

  return jsonb_build_object(
    'state', case
      when v_eligible = 0 then 'empty'
      when v_all_available then 'ready'
      else 'partial' end,
    'overLimit', v_total > 500,
    'eligibleCount', v_eligible,
    'sources', v_sources
  );
end;
$$;
revoke all on function private.restitch_pool_json_r2(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create function private.restitch_pool_json(p_team uuid, p_user uuid, p_slot text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if private.space_is_r2(p_team) then
    return private.restitch_pool_json_r2(p_team, p_user, p_slot);
  end if;
  return private.restitch_pool_json_drive(p_team, p_user, p_slot);
end;
$$;
revoke all on function private.restitch_pool_json(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- A source named by Drive id is a folder the catalog has not indexed yet; an R2 space has no
-- Drive to index, so such a source would stay pending for good. It is refused there instead.
do $sources$
declare
  d text;
  needle text := $n$elsif jsonb_typeof(item -> 'driveFileId') = 'string' and (item ->> 'kind') = 'folder' then$n$;
begin
  select pg_get_functiondef('private.replace_restitch_sources(uuid,uuid,text,jsonb)'::regprocedure) into d;
  if strpos(d, 'r2_restitch_sources') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'R2_RESTITCH_SOURCES_PATCH_MISSING';
    end if;
    d := replace(d, needle, $r$elsif jsonb_typeof(item -> 'driveFileId') = 'string' and (item ->> 'kind') = 'folder'
          and not private.space_is_r2(p_team) /* r2_restitch_sources (20261226950000) */ then$r$);
    execute d;
  end if;
end $sources$;

-- ---------------------------------------------------------------------------------------------
-- 3. Preparation in an R2 space
-- ---------------------------------------------------------------------------------------------

-- The version a preparation record of this material must carry: the Drive version on Drive, the
-- content id of the committed object in R2, null when neither is known.
create function private.material_restitch_prep_version(p_material uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(material.drive_version, object.content_id)
  from public.team_materials as material
  left join public.space_objects as object
    on object.id = material.space_object_id and object.team_id = material.team_id
   and object.kind = 'original' and object.state = 'committed'
  where material.id = p_material;
$$;
revoke all on function private.material_restitch_prep_version(uuid)
  from public, anon, authenticated, service_role;

do $get$
declare
  d text;
  needle text := $n$and prep.drive_version is not distinct from material.drive_version;$n$;
begin
  select pg_get_functiondef('public.get_material_restitch_prep(uuid,uuid[])'::regprocedure) into d;
  if strpos(d, 'material_restitch_prep_version') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'R2_RESTITCH_PREP_GET_PATCH_MISSING';
    end if;
    -- A Drive material has no space object, so for it this is its Drive version, as before.
    d := replace(d, needle,
      $r$and prep.drive_version is not distinct from private.material_restitch_prep_version(material.id);$r$);
    execute d;
  end if;
end $get$;

do $set$
declare
  d text;
  needle text := $n$  insert into public.team_material_restitch_prep as prep ($n$;
begin
  select pg_get_functiondef('public.set_material_restitch_prep(uuid,text,jsonb)'::regprocedure) into d;
  if strpos(d, 'r2_restitch_prep') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'R2_RESTITCH_PREP_SET_PATCH_MISSING';
    end if;
    d := replace(d, needle, $r$  -- r2_restitch_prep (20261226950000): in an R2 space a record describes the bytes the file
  -- holds now, named by their content id; one about other bytes is not kept.
  if private.space_is_r2(v_team)
     and p_drive_version is distinct from private.material_restitch_prep_version(p_material) then
    return false;
  end if;
$r$ || needle);
    execute d;
  end if;
end $set$;

-- What space-storage hands the agent with an R2 catalog variation: the source's content id and
-- its preparation record when one describes those bytes (the shape the Drive claim builds).
create function public.service_space_restitch_prep(p_team uuid, p_material uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'contentId', object.content_id,
    'prepared', (
      select jsonb_build_object(
        'materialId', prep.material_id,
        'driveVersion', prep.drive_version,
        'detectorVersion', prep.detector_version,
        'detectedStartSeconds', prep.detected_start_seconds,
        'detectedEndSeconds', prep.detected_end_seconds,
        'profile', prep.source_profile,
        'unsupportedReason', prep.unsupported_reason,
        'preparedAt', prep.prepared_at
      )
      from public.team_material_restitch_prep as prep
      where prep.material_id = material.id and prep.team_id = material.team_id
        and prep.drive_version = object.content_id
    )
  )
  from public.team_materials as material
  join public.space_objects as object
    on object.id = material.space_object_id and object.team_id = material.team_id
   and object.kind = 'original' and object.state = 'committed'
  where material.id = p_material and material.team_id = p_team
    and material.lifecycle = 'active' and material.connection_id is null
    and private.space_is_r2(p_team);
$$;
revoke all on function public.service_space_restitch_prep(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.service_space_restitch_prep(uuid, uuid) to service_role;
