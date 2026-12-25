-- What the trash gives up is erased from storage a week later.
--
-- Why. A folder of a space on a Mac (File Provider) may hold the last copy of a file that was erased
-- in Soty: the file lies in the trash of the Mac, or the Mac was offline when it was erased. macOS
-- may take such a copy away when it needs room, and then nothing is left to give back. For a week
-- the bytes stay in storage, out of sight, and the same content sent again takes them back
-- (private.space_object_revive).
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
