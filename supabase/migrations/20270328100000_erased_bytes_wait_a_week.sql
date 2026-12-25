-- What the trash gives up is erased from storage a week later.
--
-- Why. A folder of a space on a Mac (File Provider) may hold the last copy of a file that was erased
-- in Soty: the file lies in the trash of the Mac, or the Mac was offline when it was erased. macOS
-- may take such a copy away when it needs room, and then nothing is left to give back. For a week
-- the bytes stay in storage, out of sight, and the same content sent again takes them back
-- (private.space_object_revive).
--
-- What a week adds to a rare moment. Until now the bytes were gone within a minute or so, so almost
-- nothing came back this way. Two things have to hold now:
-- * its pictures come back with a file. Only the original did, and a video whose pictures were ready
--   said «no picture for this type» for good: its job was done, so nobody was asked again;
-- * a file that comes back needs room in the plan like any other. It was let in unasked, so a full
--   space could hold as much again as it had thrown away.
--
-- What does not change. The room in the plan is free at once: the usage follows the references, not
-- the bytes. A deleted catalog and an unnamed removal keep their time. A deleted space, and with it
-- a deleted account, does not come here at all: everything under its prefix goes
-- (service_claim_space_removed_space). Rows that already wait keep the time they were given.

create or replace function private.space_purge_due_at(p_reason text) returns timestamptz
language sql stable set search_path = '' as $$
  select case
    when p_reason in ('trash_emptied', 'trash_expired') then now() + interval '7 days'
    when p_reason = 'orphan' then now() + interval '24 hours'
    else now() end;
$$;

-- As in 20261226380000, except that the sweeper is woken only for what is due now.
create or replace function private.space_object_refs_released() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := coalesce(nullif(pg_catalog.current_setting('soty.space_purge_reason', true), ''), 'orphan');
  v_due timestamptz;
begin
  if v_reason not in ('trash_expired', 'trash_emptied', 'catalog_deleted', 'space_deleted', 'orphan') then
    v_reason := 'orphan';
  end if;
  if exists (select 1 from public.space_object_refs where object_id = old.object_id) then
    return null;
  end if;
  v_due := private.space_purge_due_at(v_reason);
  with released as (
    update public.space_objects set state = 'purge_pending'
    where (id = old.object_id or derivative_of = old.object_id) and state = 'committed'
    returning id, team_id, r2_key
  )
  insert into public.space_object_purges (object_id, team_id, r2_key, due_at, reason)
  select id, team_id, r2_key, v_due, v_reason from released
  on conflict (object_id) do update set due_at = excluded.due_at, reason = excluded.reason,
    state = 'due', deleted_at = null, next_attempt_at = now()
  where public.space_object_purges.state <> 'deleted';
  -- What is due now is wanted gone now: wake the sweeper (after commit; best effort).
  if v_due <= now() then
    begin
      perform private.invoke_space_storage_sweeper('sweep');
    exception when others then null;
    end;
  end if;
  return null;
end;
$$;

-- As in 20261226150000, and the pictures made from the content come back with it. A public link's
-- clean copy does not: whoever asks for it takes it back (private.space_share_ask).
create or replace function private.space_object_revive(p_object uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_state text;
begin
  select state into v_state from public.space_objects where id = p_object for update;
  if v_state = 'committed' then return true; end if;
  if v_state <> 'purge_pending' then return false; end if;
  delete from public.space_object_purges where object_id = p_object and state = 'due' and attempts = 0;
  if not found then return false; end if;
  update public.space_objects set state = 'committed' where id = p_object;
  -- Only those whose deletion nobody began, as with the original itself.
  with back as (
    delete from public.space_object_purges purge using public.space_objects picture
     where picture.id = purge.object_id and picture.derivative_of = p_object
       and picture.state = 'purge_pending' and picture.variant <> 'clean'
       and purge.state = 'due' and purge.attempts = 0
    returning purge.object_id
  )
  update public.space_objects object set state = 'committed' from back where object.id = back.object_id;
  return true;
end;
$$;

-- As in 20270324100000, except where 20270328100000 is named.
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
  -- 20270328100000: content that waits to be erased has given its room back. Coming back, it needs
  -- room like any other file.
  if v_object.id is null or v_object.state <> 'committed' or v_object.byte_size <> v_bytes then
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
  end if;
  if v_object.id is not null and not private.space_object_revive(v_object.id) then
    -- Its deletion is in flight: no new multipart may target that key until it finished.
    raise exception 'STORAGE_UNAVAILABLE' using errcode = '55000';
  end if;
  if v_object.id is not null and v_object.byte_size = v_bytes then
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
