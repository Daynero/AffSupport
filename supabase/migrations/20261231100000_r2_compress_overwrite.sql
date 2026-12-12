-- «Перезаписати оригінал» in an R2 space (owner, 2026-12-07): a compression whose result takes
-- the place of its source, as it already does on Drive (013 B4).
--
-- On Drive the result is uploaded as a new revision of the same file: the material keeps its id,
-- transcripts stay attached, the modified date moves. Here the material keeps its id too, and its
-- `space_object_id` is pointed at the result's object in the same transaction that commits the
-- upload. Nothing else names the bytes by anything but the material id or the content id, so:
--
-- * everything that names the material (task attachments, launches, catalogs, transcript
--   companions, tags) now sees the compressed file under the same id and path;
-- * everything that pins a version (a catalog's published copy, `source_version` = content id;
--   a Launch's `space-v1:<content id>`) sees a new version, as after a Drive overwrite;
-- * the old object loses its last reference and is queued for deletion the usual way: an
--   `orphan` purge, due after a day (20261226380000), so a page or an agent still reading it
--   finishes first; the space's usage drops at once (the reference triggers of 20261226110000).
--
-- Atomicity: until that commit the original is untouched. A compression that fails, is stopped or
-- uploads nothing leaves it as it was. The commit refuses — and replaces nothing — when the
-- source is no longer the file the run read: trashed, gone, or already replaced by another run
-- (the content id bound at start, `team_operation_intents.expected_source_version`). The output
-- bytes then belong to nobody and are queued for deletion like any orphan.
--
-- What changes (all R2-only; every function below refuses a Drive space through
-- private.require_space_actor, or is reached only from one that does):
--
-- 1. service_space_process_source answers the source's own folder (`parentFolderId`) too.
-- 2. service_bind_space_process_source (new): an overwrite run remembers the content it reads.
-- 3. private.space_upload_replacement (new): the overwrite an agent output stands for, found
--    through the output's binding to its run (`process_output_<operation>`, 20261226190000).
-- 4. private.space_replacement_refusal, private.space_replace_material_object,
--    private.space_replacement_credit (new): the check, the swap, and the bytes the swap frees.
-- 5. service_admit_space_upload: an overwrite whose content the space already holds is
--    committed here, as any upload of known content is; the quota counts the bytes the original
--    gives back, so a full space can still be made smaller.
-- 6. service_complete_space_upload: an overwrite commits by the swap instead of a new material,
--    or is rejected with SOURCE_CHANGED / CATALOG_PUBLICATION_PENDING (an answer, not an
--    exception: the rejection and the released reservation must stick).
-- 7. service_finalize_space_process_output: an overwrite run's result is its source.
--
-- No new table and no new column: nothing here needs the cleanup fence.

-- 1. The source, with its own folder ------------------------------------------------------------

create or replace function public.service_space_process_source(
  p_team uuid, p_material uuid, p_destination uuid, p_actor uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_source record;
  v_destination uuid;
begin
  perform private.require_space_actor(p_team, p_actor, 'process');
  select material.id, material.name, material.category, material.mime_type, material.parent_folder_id,
         object.byte_size, object.content_id
    into v_source
  from public.team_materials material
  join public.space_objects object on object.id = material.space_object_id and object.team_id = material.team_id
  where material.id = p_material and material.team_id = p_team and material.connection_id is null
    and material.kind = 'file' and material.lifecycle = 'active' and object.state = 'committed';
  if v_source.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  v_destination := private.space_live_folder(p_team, p_destination);
  if v_destination is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'materialId', v_source.id,
    'name', v_source.name,
    'category', v_source.category,
    'mimeType', v_source.mime_type,
    'sizeBytes', v_source.byte_size::text,
    'contentId', v_source.content_id,
    'parentFolderId', v_source.parent_folder_id,
    'destinationFolderId', v_destination,
    'childNames', coalesce((
      select jsonb_agg(child.name order by child.name)
      from public.team_materials child
      where child.team_id = p_team and child.connection_id is null
        and child.parent_folder_id = v_destination::text and child.lifecycle = 'active'), '[]'::jsonb));
end;
$$;

-- 2. An overwrite run remembers what it read ----------------------------------------------------

-- The content id of the source when the run opened; the commit replaces only that content.
-- Repeatable for the same content; another content is SOURCE_CHANGED.
create function public.service_bind_space_process_source(p_operation uuid, p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.team_operations%rowtype;
  i private.team_operation_intents%rowtype;
  v_content text;
begin
  select * into o from public.team_operations where id = p_operation and actor_id = p_actor for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if o.kind <> 'process' or o.state not in ('pending', 'running') or o.source_material_id is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  perform private.require_space_actor(o.team_id, p_actor, 'process');
  select * into i from private.team_operation_intents where operation_id = o.id for update;
  if not found or i.version_of_material_id is distinct from o.source_material_id then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  select object.content_id into v_content
  from public.team_materials material
  join public.space_objects object on object.id = material.space_object_id and object.team_id = material.team_id
  where material.id = o.source_material_id and material.team_id = o.team_id and material.connection_id is null
    and material.kind = 'file' and material.lifecycle = 'active'
    and object.kind = 'original' and object.state = 'committed';
  if v_content is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if i.expected_source_version is not null and i.expected_source_version <> v_content then
    raise exception 'SOURCE_CHANGED' using errcode = '55000';
  end if;
  update private.team_operation_intents
     set expected_source_version = v_content, updated_at = pg_catalog.clock_timestamp()
   where operation_id = o.id and expected_source_version is null;
  return v_content;
end;
$$;

-- 3. Which upload is an overwrite ----------------------------------------------------------------

-- An agent output is bound to its run by its key (20261226190000); the run's intent says whether
-- it replaces its source. Every other upload answers no row.
create function private.space_upload_replacement(p_team uuid, p_ingress text, p_key text)
returns table (material_id uuid, expected_content_id text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_ingress is distinct from 'agent_output'
     or p_key !~ '^process_output_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return;
  end if;
  return query
    select intent.version_of_material_id, intent.expected_source_version
    from public.team_operations operation
    join private.team_operation_intents intent on intent.operation_id = operation.id
    where operation.id = substr(p_key, 16)::uuid and operation.team_id = p_team
      and operation.kind = 'process' and intent.version_of_material_id is not null;
end;
$$;

-- 4. The check, the swap, the credit ------------------------------------------------------------

-- Why the source cannot take the output now, or null when it can. Locks the source row.
create function private.space_replacement_refusal(p_team uuid, p_material uuid, p_expected text) returns text
language plpgsql security definer set search_path = '' as $$
declare m public.team_materials%rowtype;
begin
  -- An overwrite run always binds its source at start; one that did not is not an overwrite.
  if p_expected is null then return 'WRONG_STATE'; end if;
  select * into m from public.team_materials
   where id = p_material and team_id = p_team and connection_id is null for update;
  if not found or m.kind <> 'file' or m.lifecycle <> 'active' or m.space_object_id is null
     or not exists (
       select 1 from public.space_objects object
        where object.id = m.space_object_id and object.content_id = p_expected) then
    return 'SOURCE_CHANGED';
  end if;
  -- A catalog video being swapped in or out holds its source still (20261208110000).
  if exists (
    select 1 from private.catalog_video_replacements replacement
     where replacement.team_id = p_team and replacement.state <> 'confirmed'
       and p_material in (replacement.catalog_material_id, replacement.source_material_id)) then
    return 'CATALOG_PUBLICATION_PENDING';
  end if;
  return null;
end;
$$;

-- The source takes the output's object: same id, same folder, the output's size and type, the
-- planned name. Its task attachments follow it to the new bytes, so the old object keeps no
-- reference and goes to the purge queue (an orphan, due after a day). Call after the refusal
-- check, in the same transaction.
create function private.space_replace_material_object(
  p_team uuid, p_material uuid, p_object uuid, p_name text, p_input jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.team_materials%rowtype;
  o public.space_objects%rowtype;
  v_category text := nullif(p_input ->> 'category', '');
  v_source text := coalesce(nullif(p_input ->> 'classificationSource', ''), 'fallback');
  v_extension text := nullif(p_input ->> 'fileExtension', '');
  v_name text := btrim(coalesce(p_name, ''));
begin
  select * into m from public.team_materials
   where id = p_material and team_id = p_team and connection_id is null for update;
  select * into o from public.space_objects
   where id = p_object and team_id = p_team and kind = 'original' and state = 'committed';
  if m.id is null or o.id is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  if v_category is not null and v_category not in ('video', 'image', 'archive', 'transcript', 'landing', 'other')
     or v_source not in ('mime', 'extension', 'fallback')
     or v_extension is not null and v_extension !~ '^[a-z0-9][a-z0-9._+-]{0,31}$'
     or char_length(v_name) > 1024 or v_name ~ '[[:cntrl:]/]' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.team_materials set
    space_object_id = o.id,
    name = case when v_name = '' then m.name else v_name end,
    mime_type = o.content_type,
    file_extension = v_extension,
    category = coalesce(v_category, m.category),
    classification_source = v_source,
    size_bytes = o.byte_size,
    modified_at = now()
  where id = p_material;
  if m.space_object_id is distinct from o.id then
    delete from public.space_object_refs ref
     using public.team_task_attachments attachment
     where ref.owner_kind = 'task_attachment' and ref.owner_id = attachment.id
       and ref.object_id = m.space_object_id
       and attachment.material_id = p_material and attachment.team_id = p_team;
    insert into public.space_object_refs (object_id, owner_kind, owner_id, team_id, category, counted)
    select o.id, 'task_attachment', attachment.id, attachment.team_id, 'attachments', true
      from public.team_task_attachments attachment
     where attachment.material_id = p_material and attachment.team_id = p_team
    on conflict (object_id, owner_kind, owner_id) do nothing;
  end if;
  -- Previews follow the object: the new one's are made (or found), the old one's go with it.
  perform private.space_object_preview_sync(o.id, 'client_skipped');
  perform private.space_content_changed(p_team,
    case when m.parent_folder_id is null then null else m.parent_folder_id::uuid end, true);
end;
$$;

-- The bytes the swap gives back: the original's, when nothing but this material and its task
-- attachments counts them.
create function private.space_replacement_credit(p_team uuid, p_material uuid, p_expected text) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select object.byte_size
    from public.team_materials material
    join public.space_objects object on object.id = material.space_object_id and object.team_id = material.team_id
    where material.id = p_material and material.team_id = p_team and material.connection_id is null
      and object.content_id = p_expected and object.usage_category is not null
      and not exists (
        select 1 from public.space_object_refs ref
         where ref.object_id = object.id and ref.counted
           and not (ref.owner_kind = 'material' and ref.owner_id = p_material)
           and not (ref.owner_kind = 'task_attachment' and ref.owner_id in (
             select attachment.id from public.team_task_attachments attachment
              where attachment.material_id = p_material and attachment.team_id = p_team)))), 0)::bigint;
$$;

-- 5. Admit ---------------------------------------------------------------------------------------

-- 20261226150000 with the overwrite: known content replaces the source here, and the quota
-- counts what the source gives back. Every other upload takes the previous body unchanged.
create or replace function public.service_admit_space_upload(p_actor uuid, p_input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
  v_parent uuid;
  v_name text := btrim(coalesce(p_input ->> 'name', ''));
  v_type text := lower(coalesce(p_input ->> 'contentType', ''));
  v_bytes bigint;
  v_content text := p_input ->> 'contentId';
  v_sha text := nullif(p_input ->> 'sha256', '');
  v_ingress text := coalesce(p_input ->> 'ingress', '');
  v_key text := p_input ->> 'idempotencyKey';
  v_part bigint;
  v_parts integer;
  v_existing public.space_uploads%rowtype;
  v_object public.space_objects%rowtype;
  v_material uuid;
  v_reservation uuid;
  v_upload uuid := gen_random_uuid();
  v_capacity bigint;
  v_free bigint;
  v_replace record;
  v_refusal text;
  u public.space_uploads%rowtype;
begin
  begin
    v_team := (p_input ->> 'teamId')::uuid;
    v_parent := (p_input ->> 'parentMaterialId')::uuid;
    v_bytes := (p_input ->> 'bytes')::bigint;
  exception when others then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end;
  if v_team is null or v_bytes is null or v_bytes < 0
     or char_length(v_name) not between 1 and 1024 or v_name ~ '[[:cntrl:]/]'
     or v_type !~ '^[a-z0-9][a-z0-9.+-]{0,63}/[a-z0-9][a-z0-9.+-]{0,127}$'
     or v_content is null or v_content !~ '^[0-9a-f]{64}$'
     or (v_sha is not null and v_sha !~ '^[0-9a-f]{64}$')
     or v_ingress not in ('explorer', 'agent_output', 'inbox', 'mobile', 'share_target')
     or v_key is null or v_key !~ '^[A-Za-z0-9_:-]{16,200}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if v_bytes > 107374182400 then
    raise exception 'STORAGE_OBJECT_TOO_LARGE' using errcode = '22023';
  end if;
  v_part := case when v_bytes > 53687091200 then 67108864 else 16777216 end;
  v_parts := greatest(1, ceil(v_bytes::numeric / v_part)::integer);

  -- Lock order: the space, then the folder (team → material).
  perform 1 from public.teams where id = v_team for no key update;
  perform private.require_space_actor(v_team, p_actor, 'upload');
  -- No parent named: the root of the space.
  v_parent := coalesce(v_parent, (select team.storage_root_material_id from public.teams team where team.id = v_team));

  select * into v_existing from public.space_uploads
   where team_id = v_team and actor_id = p_actor and idempotency_key = v_key for update;
  if found then
    return private.space_upload_answer(v_existing);
  end if;

  perform 1 from public.team_materials where id = v_parent and team_id = v_team for share;
  if private.space_live_folder(v_team, v_parent) is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  -- An overwrite run's output (none for every other upload).
  select * into v_replace from private.space_upload_replacement(v_team, v_ingress, v_key);
  if v_replace.material_id is not null then
    v_refusal := private.space_replacement_refusal(v_team, v_replace.material_id, v_replace.expected_content_id);
    if v_refusal is not null then
      raise exception '%', v_refusal using errcode = '55000';
    end if;
  end if;

  -- The same content in this space: no bytes move.
  select * into v_object from public.space_objects
   where team_id = v_team and content_id = v_content and kind = 'original' and state <> 'purged'
   for update;
  if found and not private.space_object_revive(v_object.id) then
    -- Its deletion is in flight: no new multipart may target that key until it finished.
    raise exception 'STORAGE_UNAVAILABLE' using errcode = '55000';
  end if;
  if found and v_object.byte_size = v_bytes then
    if v_replace.material_id is not null then
      perform private.space_replace_material_object(v_team, v_replace.material_id, v_object.id, v_name, p_input);
      v_material := v_replace.material_id;
    else
      select material.id into v_material from public.team_materials material
       where material.team_id = v_team and material.connection_id is null
         and material.parent_folder_id = v_parent::text and material.space_object_id = v_object.id
         and material.lifecycle = 'active'
       order by material.created_at limit 1;
      if v_material is null then
        v_material := private.space_insert_file(v_team, v_parent, v_object.id, v_name, p_input);
        perform private.space_content_changed(v_team, v_parent);
      end if;
    end if;
    insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, state, expires_at, created_by, settled_at)
    values (v_team, v_upload, 0, 'upload', 'committed', now(), p_actor, now())
    returning id into v_reservation;
    insert into public.space_uploads (
      id, team_id, reservation_id, declared_content_id, declared_sha256, declared_bytes, part_bytes,
      part_count, name, content_type, parent_material_id, staging_key, ingress, actor_id,
      idempotency_key, state, result_material_id, object_id, expires_at)
    values (
      v_upload, v_team, v_reservation, v_content, v_sha, v_bytes, v_part, v_parts, v_name, v_type,
      v_parent, 't/' || v_team::text || '/u/' || v_upload::text, v_ingress, p_actor, v_key,
      'committed', v_material, v_object.id, now());
    return jsonb_build_object('kind', 'exists', 'materialId', v_material);
  end if;

  v_capacity := private.space_capacity_bytes(v_team);
  -- An overwrite gives the original's bytes back when it commits: a full space can still be made
  -- smaller.
  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
    + case when v_replace.material_id is null then 0
           else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
  if v_bytes > v_free then
    return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_free::text);
  end if;

  insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at, created_by)
  values (v_team, v_upload, v_bytes, 'upload', now() + interval '24 hours', p_actor)
  returning id into v_reservation;
  insert into public.space_uploads (
    id, team_id, reservation_id, declared_content_id, declared_sha256, declared_bytes, part_bytes,
    part_count, name, content_type, parent_material_id, staging_key, ingress, actor_id,
    idempotency_key, expires_at)
  values (
    v_upload, v_team, v_reservation, v_content, v_sha, v_bytes, v_part, v_parts, v_name, v_type,
    v_parent, 't/' || v_team::text || '/u/' || v_upload::text, v_ingress, p_actor, v_key,
    now() + interval '24 hours')
  returning * into u;
  return private.space_upload_session(u);
end;
$$;

-- 6. Complete ------------------------------------------------------------------------------------

-- 20261226350000 (with the md5 of 20261226950000) and the overwrite: the commit swaps the
-- source's object instead of inserting a material, or rejects the upload when the source moved
-- on. Every other upload takes the previous body unchanged.
create or replace function public.service_complete_space_upload(p_upload uuid, p_team uuid, p_actor uuid, p_input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u public.space_uploads%rowtype;
  v_object uuid;
  v_parent uuid;
  v_material uuid;
  v_checked jsonb := coalesce(p_input -> 'derivatives', '[]'::jsonb);
  v_accepted jsonb;
  v_reason text;
  v_replace record;
  v_refusal text;
begin
  perform 1 from public.teams where id = p_team for no key update;
  perform private.require_space_actor(p_team, p_actor, 'upload');
  select * into u from public.space_uploads where id = p_upload and team_id = p_team and actor_id = p_actor for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if u.state = 'committed' then
    return private.space_material_snapshot(u.result_material_id);
  end if;
  if u.state <> 'completing' or u.verified_content_id is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  if jsonb_typeof(v_checked) <> 'array' or jsonb_array_length(v_checked) > 5 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  -- A folder that went away meanwhile: the file lands in the root rather than nowhere.
  perform 1 from public.team_materials where id = u.parent_material_id for share;
  v_parent := coalesce(private.space_live_folder(p_team, u.parent_material_id), private.space_live_folder(p_team, null));

  -- An overwrite whose source moved on replaces nothing. The rejection and the released
  -- reservation stay (an exception would leave the upload `completing` for good); bytes nobody
  -- holds are queued for deletion as an orphan. Checked before anything is revived, so content
  -- already on its way out stays on its way out.
  select * into v_replace from private.space_upload_replacement(p_team, u.ingress, u.idempotency_key);
  if v_replace.material_id is not null then
    v_refusal := private.space_replacement_refusal(p_team, v_replace.material_id, v_replace.expected_content_id);
    if v_refusal is not null then
      update public.space_uploads set state = 'rejected', reject_code = v_refusal, updated_at = now() where id = u.id;
      update public.space_storage_reservations set state = 'released', settled_at = now()
       where id = u.reservation_id and state in ('reserved', 'uncertain');
      if not exists (
        select 1 from public.space_objects
         where team_id = p_team and content_id = u.verified_content_id and kind = 'original' and state <> 'purged') then
        insert into public.space_objects (team_id, kind, content_id, sha256, byte_size, content_type, r2_key, state)
        values (p_team, 'original', u.verified_content_id, u.declared_sha256, u.declared_bytes, u.content_type,
          't/' || p_team::text || '/o/' || u.verified_content_id, 'purge_pending')
        returning id into v_object;
        insert into public.space_object_purges (object_id, team_id, r2_key, due_at, reason)
        values (v_object, p_team, 't/' || p_team::text || '/o/' || u.verified_content_id,
          private.space_purge_due_at('orphan'), 'orphan');
      end if;
      return jsonb_build_object('kind', 'rejected', 'code', v_refusal);
    end if;
  end if;

  select id into v_object from public.space_objects
   where team_id = p_team and content_id = u.verified_content_id and kind = 'original' and state <> 'purged'
   for update;
  if v_object is not null and not private.space_object_revive(v_object) then
    -- The sweeper is deleting these bytes right now; the same key cannot be committed until it
    -- has finished. Retryable: the next attempt finds the object purged and commits anew.
    raise exception 'STORAGE_UNAVAILABLE' using errcode = '55000';
  end if;

  if v_object is null then
    insert into public.space_objects (team_id, kind, content_id, sha256, byte_size, content_type, r2_key)
    values (p_team, 'original', u.verified_content_id, u.declared_sha256, u.declared_bytes, u.content_type,
      't/' || p_team::text || '/o/' || u.verified_content_id)
    returning id into v_object;
  end if;
  -- r2_restitch_md5 (20261226950000): a one-part upload's ETag is the md5 of the whole file.
  if coalesce(p_input ->> 'md5', '') ~ '^[0-9a-f]{32}$' then
    update public.space_objects set md5 = p_input ->> 'md5' where id = v_object and md5 is null;
  end if;

  -- Only what the edge function checked and was declared for this upload becomes a derivative.
  select coalesce(jsonb_agg(item), '[]'::jsonb) into v_accepted
    from jsonb_array_elements(v_checked) as item
   where (item ->> 'accepted')::boolean is true
     and exists (select 1 from public.space_upload_derivatives d
                  where d.upload_id = u.id and d.variant = item ->> 'variant');
  perform private.space_put_derivatives(v_object, v_accepted);
  update public.space_upload_derivatives d set
    state = case when exists (select 1 from jsonb_array_elements(v_accepted) a where a ->> 'variant' = d.variant)
                 then 'accepted' else 'rejected' end,
    reject_reason = (select nullif(c ->> 'reason', '') from jsonb_array_elements(v_checked) c
                      where c ->> 'variant' = d.variant and (c ->> 'accepted')::boolean is not true limit 1)
  where d.upload_id = u.id and d.state = 'declared';
  perform private.space_put_media_facts(v_object, jsonb_build_object(
    'durationMs', u.media_duration_ms, 'width', u.media_width, 'height', u.media_height), false);

  v_reason := case when u.derivatives_unsupported then 'browser_unsupported' else 'client_skipped' end;
  if v_replace.material_id is not null then
    perform private.space_replace_material_object(p_team, v_replace.material_id, v_object, u.name,
      coalesce(p_input, '{}'::jsonb) - 'derivatives');
    v_material := v_replace.material_id;
  else
    v_material := private.space_insert_file(p_team, v_parent, v_object, u.name,
      coalesce(p_input, '{}'::jsonb) - 'derivatives' || jsonb_build_object('derivativeReason', v_reason));
  end if;
  update public.space_storage_reservations set state = 'committed', settled_at = now()
   where id = u.reservation_id and state in ('reserved', 'uncertain');
  update public.space_uploads set state = 'committed', result_material_id = v_material, object_id = v_object,
    parent_material_id = v_parent, updated_at = now()
   where id = u.id;

  -- The swap signalled its own folder.
  if v_replace.material_id is null then
    perform private.space_content_changed(p_team, v_parent);
  end if;
  return private.space_material_snapshot(v_material);
end;
$$;

-- 7. Finalize ------------------------------------------------------------------------------------

-- 20261226250000 (with the spare of 20261227200000) and the overwrite: its result is its source,
-- which already holds the output's bytes (the commit swapped them in); no processed_from link to
-- itself.
create or replace function public.service_finalize_space_process_output(
  p_operation uuid, p_actor uuid, p_upload uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.team_operations%rowtype;
  i private.team_operation_intents%rowtype;
  u public.space_uploads%rowtype;
  v_source_name text;
  v_parent uuid;
begin
  select * into o from public.team_operations where id = p_operation and actor_id = p_actor for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if o.kind <> 'process' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  if o.state = 'succeeded' then
    return jsonb_build_object('operationId', o.id, 'state', 'succeeded',
      'materialId', o.result_material_id, 'reused', true);
  end if;
  if o.state <> 'running' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  perform 1 from public.teams where id = o.team_id for no key update;
  perform private.require_space_actor(o.team_id, p_actor, 'process');

  select * into i from private.team_operation_intents where operation_id = o.id;
  if not found or i.tool_id is null or o.source_material_id is null
     or (i.version_of_material_id is not null and i.version_of_material_id <> o.source_material_id) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  select * into u from public.space_uploads
   where id = p_upload and team_id = o.team_id and actor_id = p_actor and ingress = 'agent_output'
     and idempotency_key = 'process_output_' || o.id::text
   for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if u.state <> 'committed' or u.result_material_id is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  if i.version_of_material_id is not null then
    if u.result_material_id <> i.version_of_material_id then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
    perform public.service_transition_team_operation(
      o.id, 'succeeded', 'completed', 100, u.result_material_id, null, false);
    select (material.parent_folder_id)::uuid into v_parent from public.team_materials material
     where material.id = u.result_material_id;
    perform private.space_content_changed(o.team_id, v_parent, true);
    return jsonb_build_object('operationId', o.id, 'state', 'succeeded',
      'materialId', u.result_material_id, 'reused', false);
  end if;

  select material.name into v_source_name from public.team_materials material
   where material.id = o.source_material_id and material.team_id = o.team_id;
  insert into public.team_material_links (
    team_id, source_material_id, derivative_material_id, relation, source_name_snapshot,
    tool_id, tool_contract_version, created_by)
  values (
    o.team_id, o.source_material_id, u.result_material_id, 'processed_from',
    coalesce(v_source_name, u.name), i.tool_id, i.tool_contract_version, p_actor)
  on conflict (team_id, source_material_id, derivative_material_id, relation) do nothing;
  perform private.space_material_ref_sync(u.result_material_id);

  perform public.service_transition_team_operation(
    o.id, 'succeeded', 'completed', 100, u.result_material_id, null, false);
  -- 057 T092: a catalog variation's output belongs to its catalog from now on.
  perform private.space_catalog_variant_finalized(o.id, u.result_material_id);
  -- 20261227200000: the catalog updater's spare copy belongs to its catalog too.
  perform private.space_catalog_spare_finalized(o.id, p_actor, u.result_material_id);

  select (material.parent_folder_id)::uuid into v_parent from public.team_materials material
   where material.id = u.result_material_id;
  perform private.space_content_changed(o.team_id, v_parent, true);
  return jsonb_build_object('operationId', o.id, 'state', 'succeeded',
    'materialId', u.result_material_id, 'reused', false);
end;
$$;

revoke all on function private.space_upload_replacement(uuid, text, text),
  private.space_replacement_refusal(uuid, uuid, text),
  private.space_replace_material_object(uuid, uuid, uuid, text, jsonb),
  private.space_replacement_credit(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.service_bind_space_process_source(uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_bind_space_process_source(uuid, uuid) to service_role;
