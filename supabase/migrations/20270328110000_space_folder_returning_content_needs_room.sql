-- A file that comes back from a folder within the week of 20270328100000 needs room in the plan.
--
-- The bytes of an erased file wait a week in storage and take no room meanwhile. Put back from the
-- trash of a Mac, such a file was let into a full space unasked. Now it is refused as any other file is
-- (QUOTA with `need` and `free`), stays on the computer and says why.
--
-- As in 20270320140000, except where 20270328110000 is named.
create or replace function public.service_space_folder_upload(
  p_token_hash text, p_host_hash text, p_op text, p_parent uuid, p_name text, p_bytes bigint,
  p_content_v text, p_content_type text, p_saved_at timestamp, p_file jsonb,
  p_item uuid default null, p_base_v text default null, p_may_exist boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c_max constant bigint := 107374182400;
  started record;
  opened record;
  m private.space_folder_mounts%rowtype;
  w private.space_folder_uploads%rowtype;
  spot private.space_folder_spot;
  o public.space_objects%rowtype;
  u public.space_uploads%rowtype;
  v_free bigint;
  v_part integer := case when p_bytes > 53687091200 then 67108864 else 16777216 end;
begin
  select * into started from private.space_folder_begin(p_token_hash, p_host_hash, p_op,
    jsonb_build_object('do', 'upload', 'parent', p_parent, 'name', normalize(p_name, NFC), 'bytes', p_bytes,
      'content', p_content_v, 'item', p_item, 'base', p_base_v, 'mayExist', p_may_exist));
  if started.answer is not null then
    return started.answer || case when started.answer ->> 'kind' = 'ok'
      then jsonb_build_object('done', true) else '{}'::jsonb end;
  end if;
  m := started.mount;

  select * into w from private.space_folder_uploads x
   where x.team_id = m.team_id and x.device = m.device and x.op = p_op;
  if found then
    if w.request_hash <> started.fingerprint then return private.space_folder_refused('OP_REUSED'); end if;
    if w.done_at is not null then return private.space_folder_upload_done(w); end if;
    select * into opened from private.space_folder_upload_open(w.id);
    return coalesce(opened.refusal, private.space_folder_upload_waits(m.id, opened.u));
  end if;

  if p_bytes > c_max then
    return private.space_folder_refused('TOO_LARGE') || jsonb_build_object('max', c_max);
  end if;
  w := row(gen_random_uuid(), m.team_id, m.device, p_op, started.fingerprint, p_parent,
    private.space_folder_new_name(p_name), p_content_v, p_item, p_base_v, p_may_exist, p_saved_at,
    0, now(), null, null, null, null);
  if w.name is null then return private.space_folder_refused('BAD_NAME'); end if;
  spot := private.space_folder_place(m, w);
  if spot.refusal is not null then return private.space_folder_refused(spot.refusal); end if;
  if spot.how = 'same' then return private.space_folder_land(m, w, spot, null, p_file); end if;

  -- The space has this content, under any name and in the trash too: no byte has to move.
  select * into o from public.space_objects x
   where x.team_id = m.team_id and x.content_id = p_content_v and x.kind = 'original' and x.state <> 'purged'
   for update;
  if o.byte_size <> p_bytes then return private.space_folder_refused('BAD_UPLOAD'); end if;
  -- 20270328110000: content that waits to be erased has given its room back, and needs it again.
  if o.id is null or o.state <> 'committed' then
    v_free := greatest(0, private.space_capacity_bytes(m.team_id) - private.space_used_bytes(m.team_id)
      - private.space_reserved_bytes(m.team_id)
      + case when spot.how = 'replace' then private.space_replacement_credit(m.team_id, spot.item, spot.current_v)
        else 0 end);
    if p_bytes > v_free then
      return private.space_folder_refused('QUOTA') || jsonb_build_object('need', p_bytes, 'free', v_free);
    end if;
  end if;
  if o.id is not null then
    -- It is being deleted from R2 this very moment, and nothing may be written under its key until then.
    if not private.space_object_revive(o.id) then return jsonb_build_object('kind', 'busy'); end if;
    return private.space_folder_land(m, w, spot, o.id, p_file);
  end if;

  insert into private.space_folder_uploads values (w.*);
  with room as (
    insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at, created_by)
    values (m.team_id, w.id, p_bytes, 'upload', now() + interval '24 hours', m.user_id)
    returning id, expires_at
  )
  insert into public.space_uploads (
    id, team_id, reservation_id, declared_content_id, declared_bytes, part_bytes, part_count, name,
    content_type, parent_material_id, staging_key, ingress, actor_id, idempotency_key, expires_at)
  select w.id, m.team_id, room.id, p_content_v, p_bytes, v_part,
    greatest(1, pg_catalog.ceil(p_bytes::numeric / v_part)::integer), w.name, p_content_type, spot.parent,
    't/' || m.team_id::text || '/u/' || w.id::text, 'folder', m.user_id, 'folder:' || w.id::text, room.expires_at
    from room
  returning * into u;
  return private.space_folder_upload_waits(m.id, u);
end;
$$;
