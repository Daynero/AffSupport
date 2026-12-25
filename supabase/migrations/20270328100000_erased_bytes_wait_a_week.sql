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

-- An upload of content that waits: it has given its room back, and coming back it needs room like any other
-- file. Only this piece goes into the function. What other migrations have changed there stays, and the
-- piece leans on no variable of the function but the space, the content and the overwrite.
do $patch$
declare
  c_function constant regprocedure := 'public.service_admit_space_upload(uuid,jsonb)'::regprocedure;
  c_before constant text := '  if found and not private.space_object_revive(v_object.id) then';
  v_body constant text := pg_catalog.pg_get_functiondef(c_function);
begin
  -- Run once more, it changes nothing.
  if pg_catalog.strpos(v_body, '-- 20270328100000:') > 0 then return; end if;
  if length(v_body) - length(replace(v_body, c_before, '')) <> length(c_before) then
    raise exception 'ERASED_BYTES_PATCH_MISSING %', c_function using errcode = '55000';
  end if;
  execute replace(v_body, c_before, $piece$  -- 20270328100000: asked before it is woken. (An assignment leaves FOUND as it is.)
  if found and v_object.state <> 'committed' then
    declare
      -- An overwrite gives the original's bytes back when it commits.
      v_room constant bigint := greatest(0, private.space_capacity_bytes(v_team)
        - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
        + case when v_replace.material_id is null
                    or private.space_material_in_live_catalog(v_team, v_replace.material_id) then 0
               else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
    begin
      if v_bytes > v_room then
        return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_room::text);
      end if;
    end;
  end if;
$piece$ || c_before);
end;
$patch$;
