-- What a person puts into the folder: a new file, or a new version of one. And what leaves it: the bytes.
--
-- The bytes go from the computer straight to R2, part by part; the edge function `space-folder` signs
-- the parts, asks R2 what has come and puts the whole together. Here is what the space knows about it:
--
--   1. service_space_folder_upload         may it come at all, and is it here already? Otherwise the room is
--                                          kept for it (public.space_uploads and its reservation);
--   2. service_space_folder_upload_session where it stands: every new part gives it another day, seven at most;
--   3. service_space_folder_upload_finish  R2 has it all: the row of the file, in one transaction;
--      service_space_folder_upload_drop    or the person changed their mind.
--
-- The rows of public.space_uploads are the ones the web writes, so the room, the sweeper, the reconciliation
-- and the numbers of the space know nothing new. The web's own admit and complete are left as they are, for
-- three differences: a copy of a file is always another file, a place is looked for again at the end and never
-- lost, and an answer has the numbers of the journal.
--
-- Nothing a person saved is ever thrown away. What cannot go where it was meant goes beside it under a name
-- of its own: private.space_folder_place is the only place that decides that, at the first step and again at
-- the last one. The version that is replaced is not kept.
--
-- An upload ends with the folder it came from: whoever closes a computer calls private.space_folder_stop_uploads.
--
-- The order of the locks: teams, the material, the upload, the object, and the stream row last. A request that
-- leaves an upload open takes the row of its computer at the very end and no lock after it.

set local lock_timeout = '1900ms';
alter table public.space_uploads drop constraint space_uploads_ingress_check;
alter table public.space_uploads add constraint space_uploads_ingress_check
  check (ingress in ('explorer', 'agent_output', 'inbox', 'mobile', 'share_target', 'folder'));
set local lock_timeout = default;

-- 1. The name of a copy ------------------------------------------------------------------------

-- `Plan (Olha, 23 Dec 15.04).txt`: whose content this is and when they saved it, in the language they use
-- Soty in. A dot and not a colon, which Finder shows as a slash.
create function private.space_folder_copy_name(p_name text, p_user uuid, p_saved_at timestamp) returns text
language sql stable security definer set search_path = '' as $$
  select private.space_folder_suffixed(p_name, ' ('
      || case when who.name = '' then '' else who.name || ', ' end
      || extract(day from p_saved_at)::integer || ' '
      || (case when who.language = 'en'
          then array['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
          else array['січ.', 'лют.', 'бер.', 'квіт.', 'трав.', 'черв.', 'лип.', 'серп.', 'вер.', 'жовт.', 'лист.', 'груд.']
          end)[extract(month from p_saved_at)::integer]
      || pg_catalog.to_char(p_saved_at, ' HH24.MI') || ')')
    from (select (select p.language from public.profiles p where p.id = p_user) as language,
                 pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(
                   normalize(coalesce((select p.display_name from public.profiles p where p.id = p_user), ''), NFC),
                   '[[:cntrl:][:space:]/\\:*?"<>|]+', ' ', 'g')), 30)) as name) who;
$$;

-- 2. Where it goes -----------------------------------------------------------------------------

-- The folder itself while it is there, or the nearest one above it that is, or the root. The journal knows
-- where a folder was also when it is deleted for good.
create function private.space_folder_nearest_live(p_team uuid, p_folder uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  with recursive up as (
    select p_folder as id, 0 as depth where p_folder is not null
    union all
    select e.parent_id, up.depth + 1 from up
      join private.space_folder_entries e on e.team_id = p_team and e.material_id = up.id
     where up.depth < 1000 and private.space_live_folder(p_team, up.id) is null
  )
  select coalesce(
    (select up.id from up where private.space_live_folder(p_team, up.id) is not null order by up.depth limit 1),
    private.space_live_folder(p_team, null));
$$;

-- Is what the file has now, p_now, made by this very computer from p_base, step after step? A person who
-- saves three times has one line of work: the second save must not lie beside the first one only because its
-- answer was late. But an upload that started before the last of those steps carries an older text.
create function private.space_folder_own_line(
  p_team uuid, p_device text, p_item uuid, p_now text, p_base text, p_started_at timestamptz
) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  step private.space_folder_uploads%rowtype;
  v_content text := p_now;
  v_before timestamptz := 'infinity';
begin
  loop
    select * into step from private.space_folder_uploads x
     where x.team_id = p_team and x.device = p_device and x.material_id = p_item and x.content_v = v_content
       and x.replaced_v is not null and x.done_at < v_before
     order by x.done_at desc limit 1;
    if not found or (v_before = 'infinity' and step.started_at > p_started_at) then return false; end if;
    if step.replaced_v = p_base then return true; end if;
    v_content := step.replaced_v;
    v_before := step.done_at;
  end loop;
end;
$$;

-- `how`:
--   new      a new row in `parent` under `name`
--   same     `item` has exactly this content: nothing to do
--   replace  `item` gets this content instead of `current_v`
--   beside   a new row in `parent` under `name`, and `item` stays as it is
create type private.space_folder_spot as (
  refusal text, how text, item uuid, parent uuid, name text, current_v text
);

-- Asked twice, under the lock of the space both times: before the bytes come and when they are there. Between
-- the two somebody else may have saved the file, moved it, or thrown its folder away.
create function private.space_folder_place(
  m private.space_folder_mounts, w private.space_folder_uploads
) returns private.space_folder_spot
language plpgsql volatile security definer set search_path = '' as $$
declare
  spot private.space_folder_spot;
  e private.space_folder_entries%rowtype;
  v_live boolean;
begin
  if w.item_id is not null then
    perform 1 from public.team_materials x where x.id = w.item_id and x.team_id = m.team_id for update;
    select x.lifecycle = 'active' into v_live from public.team_materials x
     where x.id = w.item_id and x.team_id = m.team_id;
    select * into e from private.space_folder_entries x
     where x.team_id = m.team_id and x.material_id = w.item_id;
    if e.kind in ('folder', 'catalog') then
      spot.refusal := 'BAD_UPLOAD';
      return spot;
    end if;
    spot.item := w.item_id;
    spot.current_v := e.content_v;
    if e.content_v = w.content_v then
      spot.how := 'same';
      spot.parent := e.parent_id;
    elsif v_live
       and (e.content_v = w.base_v
         or private.space_folder_own_line(m.team_id, m.device, w.item_id, e.content_v, w.base_v, w.started_at))
       and private.space_replacement_refusal(m.team_id, w.item_id, e.content_v) is null
       -- The videos of a catalog are swapped by the catalog, with its feed. The first question knows of a
       -- catalog that is being made this moment, the second one of a catalog that only lies beside its video.
       and not private.space_material_in_live_catalog(m.team_id, w.item_id)
       and not exists (select 1 from private.space_catalog_holds(m.team_id, array[w.item_id])) then
      spot.how := 'replace';
      spot.parent := e.parent_id;
    else
      -- TRASH (3b): a file this very computer threw away takes the new version where it lies, in the trash.
      -- Until a folder can throw something away, only somebody else did, and the work of a person comes back
      -- into sight.
      spot.how := 'beside';
      spot.parent := private.space_folder_nearest_live(m.team_id, coalesce(e.parent_id, w.parent_id));
      spot.name := private.space_folder_copy_name(coalesce(e.name, w.name), m.user_id, w.saved_at);
    end if;
    return spot;
  end if;

  perform 1 from public.team_materials x where x.id = w.parent_id and x.team_id = m.team_id for share;
  if private.space_live_folder(m.team_id, w.parent_id) is null then
    spot.refusal := 'PARENT_GONE';
    return spot;
  end if;
  spot.parent := w.parent_id;
  spot.name := w.name;
  if w.may_exist then
    select x.* into e from private.space_folder_entries x
     where x.team_id = m.team_id and x.parent_id = w.parent_id and x.kind = 'file' and x.state = 'active'
       and private.space_folder_key(w.name) in (x.alias_key, x.name_key)
     order by x.content_v is distinct from w.content_v,
       x.alias_key is distinct from private.space_folder_key(w.name), x.born_at, x.material_id
     limit 1;
    if found then
      spot.item := e.material_id;
      spot.current_v := e.content_v;
      spot.how := case when e.content_v = w.content_v then 'same' else 'beside' end;
      spot.name := private.space_folder_copy_name(w.name, m.user_id, w.saved_at);
      return spot;
    end if;
  end if;
  if not private.space_folder_fits(m.team_id, w.parent_id, null) then
    spot.refusal := 'TOO_DEEP';
    return spot;
  end if;
  spot.how := 'new';
  return spot;
end;
$$;

-- 3. The file itself ---------------------------------------------------------------------------

-- The content is an object of the space: the row of the file, the end of the upload, the answer. The last
-- statement of a request but for its own row, which comes after the lock of the stream: the daily cleaning
-- takes the two in that order.
create function private.space_folder_land(
  m private.space_folder_mounts, w private.space_folder_uploads, p_spot private.space_folder_spot,
  p_object uuid, p_file jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_new uuid;
  v_answer jsonb;
begin
  if p_spot.how = 'replace' then
    perform private.space_replace_material_object(m.team_id, p_spot.item, p_object, '', p_file);
    w.replaced_v := p_spot.current_v;
  elsif p_spot.how <> 'same' then
    v_new := private.space_insert_file(m.team_id, p_spot.parent, p_object, p_spot.name, p_file);
    perform private.space_content_changed(m.team_id, p_spot.parent, false);
  end if;
  w.material_id := coalesce(p_spot.item, v_new);
  w.conflict_id := case when p_spot.how = 'beside' then v_new end;

  with landed as (
    update public.space_uploads u set state = 'committed', object_id = p_object,
      result_material_id = coalesce(v_new, p_spot.item), updated_at = now()
     where u.id = w.id returning u.reservation_id
  )
  update public.space_storage_reservations r set state = 'committed', settled_at = now()
    from landed where r.id = landed.reservation_id and r.state in ('reserved', 'uncertain');

  v_answer := private.space_folder_end(m, w.op, w.request_hash, w.material_id, w.conflict_id);
  w.done_at := pg_catalog.clock_timestamp();
  insert into private.space_folder_uploads values (w.*)
  on conflict (id) do update set done_at = excluded.done_at, material_id = excluded.material_id,
    conflict_id = excluded.conflict_id, replaced_v = excluded.replaced_v;
  return v_answer || jsonb_build_object('done', true)
    || case when p_spot.how = 'same' and w.item_id is null then jsonb_build_object('existing', true)
       else '{}'::jsonb end;
end;
$$;

-- 4. An upload that waits for its bytes --------------------------------------------------------

-- The upload of this computer, by the pass that asks. Empty for anybody else's.
create function private.space_folder_upload_of(p_token_hash text, p_id uuid) returns private.space_folder_uploads
language sql stable security definer set search_path = '' as $$
  select w from private.space_folder_uploads w
    join private.space_folder_mounts m on m.team_id = w.team_id and m.device = w.device
   where w.id = p_id and p_token_hash in (m.token_hash, m.old_token_hash);
$$;

-- What was done under this upload, once more.
create function private.space_folder_upload_done(w private.space_folder_uploads) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select private.space_folder_answer(w.team_id, w.material_id, null, null, w.conflict_id)
    || jsonb_build_object('repeat', true, 'done', true);
$$;

-- The upload is over without a file. While R2 may still hold its parts the room is not free: `close` asks
-- the edge function to abort them and to say so (service_settle_space_uncertain_upload). If it never does,
-- the sweeper will. Asked again, it answers the same until the room is free.
create function private.space_folder_upload_close(u public.space_uploads, p_state text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reason text := case p_state when 'expired' then 'UPLOAD_EXPIRED' else 'UPLOAD_GONE' end;
begin
  update public.space_uploads x set state = p_state, updated_at = now() where x.id = u.id and x.state = 'open';
  if found then
    update public.space_storage_reservations r set
      state = case when u.r2_upload_id is null then 'released' else 'uncertain' end,
      settled_at = case when u.r2_upload_id is null then now() end
     where r.id = u.reservation_id and r.state = 'reserved';
  end if;
  if u.r2_upload_id is not null and exists (
    select 1 from public.space_storage_reservations r where r.id = u.reservation_id and r.state = 'uncertain') then
    return private.space_upload_session(u) || jsonb_build_object('kind', 'close', 'reason', v_reason);
  end if;
  return private.space_folder_refused(v_reason);
end;
$$;

-- The row under its lock, and `refusal` when no more bytes may come. A day without a new part closes it.
create function private.space_folder_upload_open(p_id uuid, out refusal jsonb, out u public.space_uploads)
language plpgsql volatile security definer set search_path = '' as $$
begin
  select * into u from public.space_uploads x where x.id = p_id for update;
  if u.id is null then
    refusal := private.space_folder_refused('UPLOAD_GONE');
  elsif u.state <> 'open' then
    refusal := private.space_folder_upload_close(u, u.state);
  elsif u.expires_at <= now() then
    refusal := private.space_folder_upload_close(u, 'expired');
  end if;
end;
$$;

-- The computer has no folder any more, so nobody will send the rest: its uploads are over now, and not a day
-- later. Called under the lock of the stream row by whoever has just closed a computer. Only the clock of the
-- upload is moved. The sweeper of the spaces, which comes every minute, does the rest as for any upload past its
-- term: R2 lets go of the parts and then the room is free. To free it here would lock the row of the space after
-- the stream row, and close a ring with a writer that holds the first and waits for the second.
-- `skip locked`: a request holds its upload while it waits for this stream row or for this computer. The first is
-- the end of an upload and the second is asked in private.space_folder_upload_waits, so neither stays open.
create function private.space_folder_stop_uploads(p_team uuid) returns void
language sql volatile security definer set search_path = '' as $$
  with left_alone as (
    select u.id from public.space_uploads u
      join private.space_folder_uploads w on w.id = u.id
     where u.team_id = p_team and u.state = 'open' and u.expires_at > now()
       and not exists (
         select 1 from private.space_folder_mounts m
          where m.team_id = p_team and m.device = w.device and m.state = 'active')
     for update of u skip locked
  )
  update public.space_uploads u set expires_at = now(), updated_at = now() from left_alone where u.id = left_alone.id;
$$;

-- The last statement of a request that leaves an upload open. Whoever closes this computer at this moment either
-- waits here and then sees the upload, or was first, and then it is over: a room nobody will fill is not kept.
create function private.space_folder_upload_waits(p_mount uuid, u public.space_uploads) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform 1 from private.space_folder_mounts m where m.id = p_mount and m.state = 'active' for share;
  if found then return private.space_upload_session(u); end if;
  perform private.space_folder_upload_close(u, 'aborted');
  return private.space_folder_closed_meanwhile(p_mount);
end;
$$;

-- 5. What the edge function calls --------------------------------------------------------------

-- The first request of a new file or a new version. Answers:
--   ok {done}            it is in the space: the content was there already, or this was done before
--   session              the bytes are awaited, or still awaited
--   close {reason}       it waited too long or was dropped; R2 has to let go of its parts first
--   refused, busy        QUOTA brings `need` and `free`, TOO_LARGE brings `max`. Neither is remembered: the
--                        same request may pass tomorrow
-- p_file is what the edge function makes of the name and the type (category, extension). It is no part of
-- the request, and neither are the type and the clock: a repeat may see another one on the wall.
create function public.service_space_folder_upload(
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
  if found then
    if o.byte_size <> p_bytes then return private.space_folder_refused('BAD_UPLOAD'); end if;
    -- It is being deleted from R2 this very moment, and nothing may be written under its key until then.
    if not private.space_object_revive(o.id) then return jsonb_build_object('kind', 'busy'); end if;
    return private.space_folder_land(m, w, spot, o.id, p_file);
  end if;

  v_free := greatest(0, private.space_capacity_bytes(m.team_id) - private.space_used_bytes(m.team_id)
    - private.space_reserved_bytes(m.team_id)
    + case when spot.how = 'replace' then private.space_replacement_credit(m.team_id, spot.item, spot.current_v)
      else 0 end);
  if p_bytes > v_free then
    return private.space_folder_refused('QUOTA') || jsonb_build_object('need', p_bytes, 'free', v_free);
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

-- Where an upload stands, for the edge function before it talks to R2. `session`, `close` or refused:
-- UPLOAD_DONE when the file is there, UPLOAD_GONE for an id this computer has never been given.
--   p_have       how many parts R2 has. More than ever before: another day, up to seven days in all.
--   p_r2_upload  the upload just opened in R2, in place of p_r2_before. It is taken only if nobody has put
--                another one there meanwhile; the answer says which one counts, and the other is to be aborted.
--   p_lost       the upload that R2 knows no more: its bucket throws old parts away by itself. If it is still the
--                one that counts, this upload is over, and with nothing left to abort its room is free at once.
create function public.service_space_folder_upload_session(
  p_token_hash text, p_host_hash text, p_id uuid,
  p_have integer default null, p_r2_upload text default null, p_r2_before text default null,
  p_lost text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  opened record;
  w private.space_folder_uploads%rowtype;
  u public.space_uploads%rowtype;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is not null then return entered.refusal; end if;
  w := private.space_folder_upload_of(p_token_hash, p_id);
  if w.id is null then return private.space_folder_refused('UPLOAD_GONE'); end if;
  select * into opened from private.space_folder_upload_open(w.id);
  -- Read again under the lock of the upload: it may have just been finished on another connection.
  select * into w from private.space_folder_uploads x where x.id = p_id;
  if w.done_at is not null then return private.space_folder_refused('UPLOAD_DONE'); end if;
  if opened.refusal is not null then return opened.refusal; end if;
  u := opened.u;

  if u.r2_upload_id = p_lost then
    update public.space_uploads x set r2_upload_id = null where x.id = u.id returning * into u;
    return private.space_folder_upload_close(u, 'expired');
  end if;
  if p_r2_upload is not null and u.r2_upload_id is not distinct from p_r2_before then
    update public.space_uploads x set r2_upload_id = p_r2_upload, updated_at = now()
     where x.id = u.id returning * into u;
    -- It starts from nothing, so its first part is news again.
    update private.space_folder_uploads x set parts_have = 0 where x.id = u.id;
  end if;
  if p_have > w.parts_have then
    update private.space_folder_uploads x set parts_have = p_have where x.id = u.id;
    update public.space_uploads x set updated_at = now(),
      expires_at = least(now() + interval '24 hours', x.created_at + interval '7 days')
     where x.id = u.id returning * into u;
    update public.space_storage_reservations r set expires_at = u.expires_at where r.id = u.reservation_id;
  end if;
  return private.space_folder_upload_waits((entered.mount).id, u);
end;
$$;

-- R2 has the whole object and the edge function has compared it with what was declared. The right, the
-- folder and the version are judged once more. PARENT_GONE leaves everything as it is: the same request
-- with another p_parent needs no byte again.
create function public.service_space_folder_upload_finish(
  p_token_hash text, p_host_hash text, p_id uuid, p_file jsonb, p_parent uuid default null, p_md5 text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  started record;
  opened record;
  m private.space_folder_mounts%rowtype;
  w private.space_folder_uploads%rowtype := private.space_folder_upload_of(p_token_hash, p_id);
  spot private.space_folder_spot;
  v_object uuid;
  v_waits jsonb;
begin
  select * into started from private.space_folder_begin(
    p_token_hash, p_host_hash, w.op, null, coalesce(w.request_hash, ''));
  if started.answer is not null then
    return started.answer || case when started.answer ->> 'kind' = 'ok'
      then jsonb_build_object('done', true) else '{}'::jsonb end;
  end if;
  if w.id is null then return private.space_folder_refused('UPLOAD_GONE'); end if;
  m := started.mount;
  select * into w from private.space_folder_uploads x where x.id = p_id;
  if w.done_at is not null then return private.space_folder_upload_done(w); end if;

  w.parent_id := coalesce(p_parent, w.parent_id);
  spot := private.space_folder_place(m, w);
  if spot.refusal is not null then return private.space_folder_refused(spot.refusal); end if;
  select * into opened from private.space_folder_upload_open(w.id);
  if opened.refusal is not null then return opened.refusal; end if;

  -- Another computer may have brought the same content meanwhile.
  select x.id into v_object from public.space_objects x
   where x.team_id = m.team_id and x.content_id = w.content_v and x.kind = 'original' and x.state <> 'purged'
   for update;
  if not found then
    insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key)
    values (m.team_id, 'original', w.content_v, (opened.u).declared_bytes, (opened.u).content_type,
      't/' || m.team_id::text || '/o/' || w.content_v)
    returning id into v_object;
  elsif not private.space_object_revive(v_object) then
    v_waits := private.space_folder_upload_waits(m.id, opened.u);
    return case when v_waits ->> 'kind' = 'session' then jsonb_build_object('kind', 'busy') else v_waits end;
  end if;
  update public.space_objects x set md5 = p_md5 where x.id = v_object and x.md5 is null and p_md5 is not null;
  return private.space_folder_land(m, w, spot, v_object, p_file);
end;
$$;

-- The person changed their mind before it was done. The second time is a success too.
create function public.service_space_folder_upload_drop(p_token_hash text, p_host_hash text, p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  w private.space_folder_uploads%rowtype;
  u public.space_uploads%rowtype;
  v_answer jsonb;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is not null then return entered.refusal; end if;
  w := private.space_folder_upload_of(p_token_hash, p_id);
  if w.id is null then return private.space_folder_refused('UPLOAD_GONE'); end if;
  select * into u from public.space_uploads x where x.id = p_id for update;
  if w.done_at is not null or u.state = 'committed' then return private.space_folder_refused('UPLOAD_DONE'); end if;
  v_answer := private.space_folder_upload_close(u, case when u.state = 'open' then 'aborted' else u.state end);
  return case when v_answer ->> 'kind' = 'close' then v_answer else jsonb_build_object('kind', 'ok') end;
end;
$$;

-- The bytes of a file for this computer: which content, and for whom the edge function signs the address.
-- p_content_v is the version it has a name for; another one by now is VERSION_CHANGED with the row as it is.
-- A file in the trash still has its bytes: whoever looks at it there may open it.
create function public.service_space_folder_download(
  p_token_hash text, p_host_hash text, p_id uuid, p_content_v text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  m private.space_folder_mounts%rowtype;
  e private.space_folder_entries%rowtype;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is not null then return entered.refusal; end if;
  m := entered.mount;
  select * into e from private.space_folder_entries x where x.team_id = m.team_id and x.material_id = p_id;
  if not found and not exists (
    select 1 from private.space_folder_streams s where s.team_id = m.team_id and s.opened_at is not null) then
    -- The list went with the last computer. To say that the file is gone would delete it.
    return private.space_folder_closed_meanwhile(m.id);
  end if;
  if e.content_v is null then return private.space_folder_refused('GONE'); end if;
  if p_content_v <> e.content_v then
    return private.space_folder_refused('VERSION_CHANGED')
      || jsonb_build_object('item', private.space_folder_item(e));
  end if;
  return jsonb_build_object('kind', 'ok', 'item', private.space_folder_item(e), 'grant', jsonb_build_object(
    'team', m.team_id, 'person', m.user_id,
    'accessEpoch', (select t.access_epoch::text from public.teams t where t.id = m.team_id)));
end;
$$;

revoke all on function
  private.space_folder_copy_name(text, uuid, timestamp),
  private.space_folder_nearest_live(uuid, uuid),
  private.space_folder_own_line(uuid, text, uuid, text, text, timestamptz),
  private.space_folder_place(private.space_folder_mounts, private.space_folder_uploads),
  private.space_folder_land(
    private.space_folder_mounts, private.space_folder_uploads, private.space_folder_spot, uuid, jsonb),
  private.space_folder_upload_of(text, uuid),
  private.space_folder_upload_done(private.space_folder_uploads),
  private.space_folder_upload_close(public.space_uploads, text),
  private.space_folder_upload_open(uuid),
  private.space_folder_stop_uploads(uuid),
  private.space_folder_upload_waits(uuid, public.space_uploads),
  public.service_space_folder_upload(
    text, text, text, uuid, text, bigint, text, text, timestamp, jsonb, uuid, text, boolean),
  public.service_space_folder_upload_session(text, text, uuid, integer, text, text, text),
  public.service_space_folder_upload_finish(text, text, uuid, jsonb, uuid, text),
  public.service_space_folder_upload_drop(text, text, uuid),
  public.service_space_folder_download(text, text, uuid, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.service_space_folder_upload(
    text, text, text, uuid, text, bigint, text, text, timestamp, jsonb, uuid, text, boolean),
  public.service_space_folder_upload_session(text, text, uuid, integer, text, text, text),
  public.service_space_folder_upload_finish(text, text, uuid, jsonb, uuid, text),
  public.service_space_folder_upload_drop(text, text, uuid),
  public.service_space_folder_download(text, text, uuid, text)
to service_role;
