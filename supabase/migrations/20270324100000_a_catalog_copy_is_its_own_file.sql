-- What a catalog's re-stitch makes is a file of that catalog alone (beta, 2026-12-24).
--
-- An upload whose bytes already lie in the folder is answered with the file that holds them. A
-- re-stitch can make the same bytes twice: two catalogs of one video, or a video swapped away and
-- back. The second run was answered with the first catalog's working copy. A file has one receipt
-- (`team_catalog_restitch_copies.material_id` is the key), so the second was dropped by
-- `on conflict do nothing`, and every later re-stitch of that catalog was refused
-- (`output_receipt_missing`): «Swap video» stood at «Replacing…».
--
-- 1. The output of a catalog's run is always a new file. The bytes stay one object of the space:
--    nothing is uploaded, stored or counted twice. Every other upload is answered as before.
-- 2. Its public copy is found by the bytes, as everywhere else in an R2 space: there is one live copy
--    of them (`catalog_video_r2_live_copy`), planned for whichever file asked first. Looked up by the
--    file, the second catalog's spare counted as gone and was made again and again.
--    Ready, it is told to every catalog that waits for it.
-- 3. The file that copy was planned for can leave with its catalog: the copy passes to the file of a
--    catalog that still links it. Refused by the guard of copies, the file stayed for good with no
--    owner. Only for what a catalog leaves behind; a person's delete is answered as before.
-- 4. A receipt that still cannot be written is a failed try of the job, not a silent loss.
-- 5. The runs already left so are settled, once.
--
-- The five functions are otherwise as 20261231400000, 20261227200000 (two of them), 20261206120000 and
-- 20270221103000 left them.

set local lock_timeout = '1950ms';

create function private.space_upload_is_catalog_copy(p_team uuid, p_ingress text, p_key text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if p_ingress is distinct from 'agent_output'
     or p_key !~ '^process_output_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  -- The updater's spare, or a variation of a creation or of a round.
  return exists (select 1 from private.catalog_restitch_operations run
                  where run.operation_id = substr(p_key, 16)::uuid and run.team_id = p_team)
      or exists (select 1 from private.space_catalog_variants variant
                  where variant.operation_id = substr(p_key, 16)::uuid and variant.team_id = p_team);
end;
$$;
revoke all on function private.space_upload_is_catalog_copy(uuid, text, text) from public, anon, authenticated;

create or replace function public.service_admit_space_upload(p_actor uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- r2_overwrite_catalog (20261231400000): kept beside a source a live catalog needs.
    if v_replace.material_id is not null
       and private.space_material_in_live_catalog(v_team, v_replace.material_id) then
      select null::uuid as material_id, null::text as expected_content_id into v_replace;
      v_name := private.space_free_material_name(v_team, v_parent, v_name);
    end if;
    if v_replace.material_id is not null then
      perform private.space_replace_material_object(v_team, v_replace.material_id, v_object.id, v_name, p_input);
      v_material := v_replace.material_id;
    else
      select material.id into v_material from public.team_materials material
       where material.team_id = v_team and material.connection_id is null
         and material.parent_folder_id = v_parent::text and material.space_object_id = v_object.id
         and material.lifecycle = 'active'
         -- 20270324100000: what a catalog's re-stitch made is a file of its own.
         and not private.space_upload_is_catalog_copy(v_team, v_ingress, v_key)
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
    + case when v_replace.material_id is null
                or private.space_material_in_live_catalog(v_team, v_replace.material_id) then 0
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
$function$;

create or replace function private.catalog_spare_public_state(p_material uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when material.connection_id is not null then 'ready'
    else coalesce((
      select case when copy.state = 'ready' then 'ready' else 'pending' end
      from private.catalog_video_r2_copies as copy
      join public.space_objects as object
        on object.id = material.space_object_id and object.team_id = material.team_id
      where copy.team_id = material.team_id
        -- 20270324100000: a space has one live public copy of the same bytes, whichever file asked first.
        and copy.source_version = object.content_id
        and copy.state in ('planned', 'uploading', 'verifying', 'ready')
      limit 1
    ), 'gone')
  end
  from public.team_materials as material
  where material.id = p_material;
$function$;

create or replace function private.space_catalog_spare_copy_ready()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  begin
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select spare.team_id, spare.catalog_material_id, 'upserted'
    from public.team_catalog_restitch_copies as spare
    -- 20270324100000: whichever file the copy was planned for.
    where spare.team_id = new.team_id
      and (spare.material_id = new.source_material_id or exists (
        select 1 from private.catalog_video_r2_uses as link
         where link.copy_id = new.id and link.source_material_id = spare.material_id
           and link.catalog_material_id = spare.catalog_material_id))
      and spare.role = 'spare' and spare.catalog_material_id is not null;
  exception when others then
    -- Never let a notice fail the copy that caused it.
    null;
  end;
  return null;
end;
$function$;

create or replace function private.space_catalog_file_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- A space that is being erased takes everything with it.
  if not exists (select 1 from public.teams team where team.id = old.team_id) then return old; end if;
  -- A catalog in the trash counts too: it is erased first, and then lets its files go.
  if exists (
      select 1 from public.team_materials companion
       where companion.companion_of = old.id and companion.companion_kind = 'product_catalog')
    or exists (
      select 1 from public.team_product_catalogs catalog where catalog.video_material_id = old.id)
    or exists (
      select 1 from private.catalog_video_r2_uses link
      join public.team_materials record on record.id = link.catalog_material_id
       where link.source_material_id = old.id and record.lifecycle in ('active', 'trashed')
         and not exists (
           select 1 from public.team_catalog_restitch_copies given_up
           join private.catalog_video_r2_copies copy on copy.id = link.copy_id
           join public.team_product_catalogs catalog on catalog.material_id = link.catalog_material_id
            where given_up.material_id = old.id and given_up.role = 'retired'
              and given_up.catalog_material_id = link.catalog_material_id
              and strpos(coalesce(catalog.current_video_link, ''), copy.object_key) = 0
              and strpos(coalesce(catalog.video_link, ''), copy.object_key) = 0
              and strpos(coalesce(catalog.settings_snapshot::text, ''), copy.object_key) = 0
              and (copy.state = 'failed' or not (
                exists (
                  select 1 from public.team_catalog_updater_items item
                   where item.catalog_material_id = catalog.material_id
                     and (item.reconciliation_required or item.lease_expires_at > pg_catalog.clock_timestamp()))
                or exists (
                  select 1 from private.catalog_update_reconciliations pending
                   where pending.catalog_material_id = catalog.material_id)))))
  then
    raise exception 'IN_USE' using errcode = '23503',
      detail = 'A catalog stands on this file.';
  end if;
  -- 20270324100000: a catalog's own file leaves; the public copy planned for it serves another
  -- catalog's file of the same bytes and passes to that file. Undone with a refused delete.
  if old.connection_id is null
     and coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '') = 'catalog_deleted' then
    update private.catalog_video_r2_copies as copy set source_material_id = heir.id
      from (select distinct on (link.copy_id) link.copy_id, file.id
              from private.catalog_video_r2_uses as link
              join private.catalog_video_r2_copies as shared on shared.id = link.copy_id
              join public.team_materials as record on record.id = link.catalog_material_id
               and record.lifecycle in ('active', 'trashed')
              join public.team_materials as file on file.id = link.source_material_id
               and file.team_id = shared.team_id and file.connection_id is null
              join public.space_objects as object on object.id = file.space_object_id
               and object.team_id = file.team_id and object.content_id = shared.source_version
             where shared.source_material_id = old.id and link.source_material_id <> old.id
             order by link.copy_id, (file.lifecycle = 'active') desc, file.created_at, file.id) as heir
     where copy.id = heir.copy_id and copy.state <> 'deleted';
    -- What its own catalog gave up links nothing any more: left behind, it would hold a copy that
    -- stands on another file for as long as that catalog lives.
    delete from private.catalog_video_r2_uses as link using private.catalog_video_r2_copies as shared
     where link.source_material_id = old.id and shared.id = link.copy_id
       and shared.source_material_id <> old.id;
  end if;
  return old;
end;
$function$;

create or replace function public.service_record_restitch_output(p_operation uuid, p_material uuid, p_drive_file_id text, p_shared_link text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  started private.catalog_restitch_operations;
  job private.catalog_restitch_jobs;
begin
  select * into started from private.catalog_restitch_operations as candidate
  where candidate.operation_id = p_operation;
  if started.operation_id is null then return 'none'; end if;

  select * into job from private.catalog_restitch_jobs as candidate
  where candidate.catalog_material_id = started.catalog_material_id
    and candidate.operation_id = p_operation
    and candidate.state = 'leased'
  for update;

  if job.catalog_material_id is not null
     -- A completed upload is still recorded below when its authority has expired,
     -- but must never become an eligible replacement for a catalog.
     and job.lease_expires_at > clock_timestamp()
     and private.team_workspace_allowed(job.team_id)
     and private.can(job.team_id, 'process', job.lease_owner)
     and not exists (
       select 1 from public.team_operations operation
       where operation.id = p_operation and operation.state in ('canceled', 'failed')
     )
     and exists (
       select 1 from public.team_catalog_updater_items item
       join public.team_materials sheet on sheet.id=item.catalog_material_id
       join public.team_materials video on video.id=sheet.companion_of
       where item.catalog_material_id=job.catalog_material_id
         and item.config_generation=started.config_generation
         and video.id=started.source_material_id and video.lifecycle='active'
         and video.drive_version is not distinct from started.source_version
     )
     and p_shared_link is not null
     and exists (
       select 1 from public.team_catalog_updaters as updater
       join public.team_catalog_updater_items as item on item.team_id = updater.team_id
       where updater.team_id = job.team_id and updater.state = 'running'
    and private.catalog_wants_restitch(job.catalog_material_id)
         and item.catalog_material_id = job.catalog_material_id
     )
     and not exists (
       select 1 from public.team_catalog_restitch_copies as copy
       where copy.catalog_material_id = job.catalog_material_id and copy.role = 'spare'
     ) then
    insert into public.team_catalog_restitch_copies (
      material_id, catalog_material_id, team_id, role, drive_file_id, shared_link, operation_id
    )
    values (
      p_material, job.catalog_material_id, job.team_id, 'spare', p_drive_file_id, p_shared_link,
      p_operation
    )
    on conflict (material_id) do nothing;
    -- 20270324100000: a file another run's receipt names is no spare of this catalog. The try
    -- failed and says so: the job is made again, up to its limit of tries.
    if not found then
      update private.catalog_restitch_operations set output_recorded_at = clock_timestamp()
       where operation_id = p_operation and output_recorded_at is null;
      update private.catalog_restitch_jobs as candidate
         set state = 'queued', lease_owner = null, operation_id = null, lease_token_hash = null,
             lease_expires_at = null, last_error_code = 'OUTPUT_SHARED',
             next_attempt_at = clock_timestamp() + interval '1 minute'
       where candidate.catalog_material_id = job.catalog_material_id;
      return 'shared';
    end if;
    delete from private.catalog_restitch_jobs as candidate
    where candidate.catalog_material_id = job.catalog_material_id;
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    values (job.team_id, job.catalog_material_id, 'upserted');
    begin
      -- The worker can only see this copy once the transaction has committed it.
      perform private.invoke_catalog_updater_worker();
    exception when others then
      -- A failed wake-up must not discard a prepared video; cron will retry dispatch.
      null;
    end;
    return 'spare';
  end if;

  insert into public.team_catalog_restitch_copies (
    material_id, catalog_material_id, team_id, role, drive_file_id, shared_link, operation_id,
    retired_at, next_delete_at
  )
  select p_material, started.catalog_material_id, started.team_id, 'retired', p_drive_file_id,
         p_shared_link, p_operation, clock_timestamp(), clock_timestamp()
  where exists (
    select 1 from public.team_product_catalogs as record
    where record.material_id = started.catalog_material_id
  )
  on conflict (material_id) do nothing;
  -- 20270324100000: named by another run's receipt, it is that run's to keep or to remove.
  if not found and exists (
    select 1 from public.team_catalog_restitch_copies as copy
    where copy.material_id = p_material and copy.operation_id is distinct from p_operation
  ) then
    update private.catalog_restitch_operations set output_recorded_at = clock_timestamp()
     where operation_id = p_operation and output_recorded_at is null;
    return 'shared';
  end if;
  return 'retired';
end;
$function$;

-- A run that succeeded with a file another run made: that file is accounted for by its owner. A run
-- whose job is still held is somebody's work and is left alone.
create function private.settle_shared_restitch_outputs()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_settled integer;
begin
  update private.catalog_restitch_operations as run set output_recorded_at = clock_timestamp()
    from public.team_operations as operation
   where operation.id = run.operation_id and operation.state = 'succeeded'
     and operation.result_material_id is not null and run.output_recorded_at is null
     and not exists (select 1 from public.team_catalog_restitch_copies copy
                      where copy.operation_id = run.operation_id)
     and exists (select 1 from public.team_operations made
                  where made.team_id = operation.team_id and made.id <> operation.id
                    and made.state = 'succeeded'
                    and made.result_material_id = operation.result_material_id)
     and not exists (select 1 from private.catalog_restitch_jobs job
                      where job.catalog_material_id = run.catalog_material_id and job.state = 'leased'
                        and job.lease_expires_at > clock_timestamp());
  get diagnostics v_settled = row_count;
  return v_settled;
end;
$$;
revoke all on function private.settle_shared_restitch_outputs() from public, anon, authenticated;
select private.settle_shared_restitch_outputs();
