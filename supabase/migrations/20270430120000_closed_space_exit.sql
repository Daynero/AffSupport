-- The way out of a space no plan opens, for its owner.
--
-- A space without a plan is closed to everybody, and until now to its owner too: the files could not be
-- taken, and the space could not be deleted (NOT_FOUND). private.can and everything that asks it stay as
-- they are. What an owner may do here is a right of its own, `private.closed_space_owner`, asked in six
-- places and nowhere else:
--
--   public.closed_space_files          the files, folder by folder
--   public.service_closed_space_reader the read grant of space-storage: a download
--   public.closed_space_delete_files   files deleted for good
--   public.get_space_removal_preview   what goes with the space, told before it is deleted
--   public.delete_space                the space deleted, with the week to bring it back
--   public.get_my_space_access         `exit`, so the page knows to offer the above
--
-- A space Soty closed on purpose has no way out: the owner's account is blocked, the storage pilot was
-- taken from them, or an administrator ended its plan at once. private.crew_back says beforehand, as `exit`,
-- whether a space that closes off a team will have the way out: the page promises the files only then.
--
-- Functions only. Reverse: supabase/rollback/20270430120000_closed_space_exit.sql.

set local lock_timeout = '250ms';

-- What stopped opening the space last was a person's decision, not the end of the days. The event is
-- matched by the moment it wrote: a plan brought back and ended otherwise since is not that decision.
-- The plan a deletion gave back to the owner counts too, if it was ended while it waited and the space took
-- no other since: else a space deleted, its plan ended and the space brought back would have a way out.
create function private.space_closed_on_purpose(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select t.storage_pilot from public.teams as t where t.id = p_team), true)
    or coalesce((
      select exists (
        select 1 from public.space_tariff_events as e
         where e.tariff_id = last.id and e.kind = 'ended_now'
           and (e.after ->> 'revokedAt')::timestamptz = last.revoked_at)
        from public.space_tariffs as last
       where last.team_id = p_team
          or (last.team_id is null and last.id = (
            select r.tariff_ref from private.space_removals as r
             where r.team_ref = p_team and not exists (
               select 1 from public.space_tariffs as later
                where later.team_id = p_team and later.bound_at > r.removed_at)))
       order by least(coalesce(last.revoked_at, 'infinity'), private.kyiv_day_end(last.ends_on + 3)) desc,
                last.created_at desc
       limit 1), false);
$$;

create function private.closed_space_owner(p_team uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and private.team_profile_active(p_user) and exists (
    select 1 from public.teams as t
     where t.id = p_team and t.owner_id = p_user and t.status = 'active'
       and not private.team_workspace_allowed(t.id) and not private.space_closed_on_purpose(t.id));
$$;

-- A space on Google Drive says where its folder is: the files are the owner's there already.
create function public.closed_space_files(p_team uuid, p_folder uuid default null,
  p_after_sort_key text default null, p_after_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.closed_space_owner(p_team, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if (p_after_sort_key is null) <> (p_after_id is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    return jsonb_build_object('backend', 'drive', 'rows', '[]'::jsonb, 'total', 0, 'next', null,
      'driveFolderId', (select c.root_folder_id from public.team_drive_connections as c
        where c.team_id = p_team and c.root_folder_id is not null order by c.connected_at desc nulls last limit 1));
  end if;
  return private.space_list_folder_page(p_team, p_folder::text, null, p_after_sort_key, p_after_id, 100)
    || jsonb_build_object('backend', 'r2', 'driveFolderId', null);
end;
$$;

create function public.service_closed_space_reader(p_user uuid, p_team uuid) returns text
language sql stable security definer set search_path = '' as $$
  select t.access_epoch::text from public.teams as t
   where t.id = p_team and t.storage_backend = 'r2' and private.closed_space_owner(t.id, p_user);
$$;

-- For good at once: nobody can open the trash of a closed space. What was chosen and all that lies in it goes
-- a hundred at a time, files first, then folders from the deepest, until three seconds of the call are gone;
-- `remaining` asks for the same ids again. A folder goes last and empty: put in the trash whole, one of 12 000
-- files took longer than a request may, and nothing of it was ever deleted. What was tried is over: it is
-- gone, or a task or a catalog holds it (`held`) and it waits in the trash, to go with the space.
create function public.closed_space_delete_files(p_team uuid, p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  root uuid;
  chosen uuid[];
  portion uuid[];
  tried integer := 0;
  gone integer := 0;
  kept integer := 0;
  outcome record;
begin
  if coalesce(cardinality(p_ids), 0) not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select t.storage_root_material_id into root from public.teams as t
   where t.id = p_team and t.owner_id = me for no key update;
  if me is null or not private.closed_space_owner(p_team, me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  if root = any(p_ids) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- What is gone already was deleted by an answer that got lost.
  with recursive inside as (
    select m.id, m.kind, m.lifecycle, 0 as depth from public.team_materials as m
     where m.team_id = p_team and m.connection_id is null and m.id = any(p_ids)
    union
    select m.id, m.kind, m.lifecycle, inside.depth + 1 from inside
      join public.team_materials as m on m.team_id = p_team and m.connection_id is null
       and m.parent_folder_id = inside.id::text
     where inside.kind = 'folder' and inside.depth < 1000
  ), each as (
    select inside.id, inside.kind = 'folder' as folder, max(inside.depth) as depth from inside
     where inside.lifecycle = 'active' group by 1, 2
  )
  select coalesce(array_agg(each.id order by each.folder, each.depth desc, each.id), '{}') into chosen from each;
  while tried < cardinality(chosen)
    and (tried = 0 or clock_timestamp() < statement_timestamp() + interval '3 seconds') loop
    portion := chosen[tried + 1 : tried + 100];
    update public.team_materials as m set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready'
     where m.team_id = p_team and m.id = any(portion) and m.lifecycle = 'active';
    perform private.space_trash_companions(p_team, portion);
    select * into outcome from private.space_trash_delete_until(p_team, portion, 'trash_emptied', null);
    gone := gone + outcome.deleted;
    kept := kept + cardinality(outcome.held);
    tried := tried + cardinality(portion);
  end loop;
  if tried > 0 then
    perform private.space_content_changed(p_team, null, true);
    perform private.record_team_audit(p_team, me, 'closed_space.files_deleted',
      jsonb_build_object('note', gone::text), 'succeeded', null);
  end if;
  return jsonb_build_object('deleted', gone, 'held', kept, 'remaining', cardinality(chosen) - tried);
end;
$$;

-- Four functions others have written before: only the lines named here change.
do $rewrite$
declare
  d text;
  edit record;
begin
  for edit in
    select * from (values
      ('public.get_space_removal_preview(uuid)',
       $a$actor_role := private.team_role(p_team, actor);$a$,
       $b$actor_role := private.team_role(p_team, actor);
  if actor_role is null and private.closed_space_owner(p_team, actor) then actor_role := 'owner'; end if;$b$),
      ('public.delete_space(uuid)',
       $a$if private.team_role(p_team, actor) is null then$a$,
       $b$if private.team_role(p_team, actor) is null and not private.closed_space_owner(p_team, actor) then$b$),
      -- Nobody in a closed space can take it over, and its owner cannot let them go: they hold nothing.
      ('public.delete_space(uuid)',
       $a$if exists (
    select 1 from public.team_members as member
    where member.team_id = p_team and member.status = 'active' and member.user_id <> actor$a$,
       $b$if private.team_workspace_allowed(p_team) and exists (
    select 1 from public.team_members as member
    where member.team_id = p_team and member.status = 'active' and member.user_id <> actor$b$),
      ('public.get_my_space_access()',
       $a$'accessState', case when described.allowed then 'allowed' else 'blocked' end,$a$,
       $b$'accessState', case when described.allowed then 'allowed' else 'blocked' end,
           'exit', not described.allowed and described.owner_id = actor
             and private.closed_space_owner(described.id, actor),$b$),
      ('private.crew_back(uuid)',
       $a$      else 'closes' end)$a$,
       $b$      else 'closes' end,
      'exit', private.team_profile_active(t.owner_id) and not private.space_closed_on_purpose(t.id))$b$)
    ) as e(target, was, becomes)
  loop
    d := pg_get_functiondef(edit.target::regprocedure);
    if array_length(string_to_array(d, edit.was), 1) <> 2 then
      raise exception '% is not the body 20270430120000 expects', edit.target;
    end if;
    execute replace(d, edit.was, edit.becomes);
  end loop;
end
$rewrite$;

revoke all on function private.space_closed_on_purpose(uuid), private.closed_space_owner(uuid, uuid),
  public.closed_space_files(uuid, uuid, text, uuid), public.service_closed_space_reader(uuid, uuid),
  public.closed_space_delete_files(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.closed_space_files(uuid, uuid, text, uuid),
  public.closed_space_delete_files(uuid, uuid[]) to authenticated;
grant execute on function public.service_closed_space_reader(uuid, uuid) to service_role;
