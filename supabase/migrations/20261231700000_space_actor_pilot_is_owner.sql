-- A pilot R2 space lets every member act on its storage while its OWNER is a pilot.
--
-- 20261229710000 opened a pilot space to all its members in private.team_workspace_allowed, but
-- private.require_space_actor (uploads, quick catalogs and every other space-storage action) still
-- asked whether the ACTOR is a pilot. Production 2026-12-08: «NikiJuice Team (R2)», a member who is
-- not a pilot got R2_PILOT_REQUIRED creating a quick catalog; 13 members of 8 pilot spaces were
-- refused the same way. The pilot is now judged by the space's owner, as the workspace gate does;
-- private.can (team_workspace_allowed) still decides membership and permission.

begin;

create or replace function private.require_space_actor(p_team uuid, p_actor uuid, p_permission text)
 returns void
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_backend text;
  v_pilot boolean;
  v_owner uuid;
begin
  select team.storage_backend, team.storage_pilot, team.owner_id into v_backend, v_pilot, v_owner
  from public.teams team where team.id = p_team and team.status = 'active';
  if v_backend is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if v_backend <> 'r2' then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  -- 20261231700000: the space's owner, not the acting member, must be a pilot.
  if v_pilot and not private.is_storage_r2_pilot_user(v_owner) then
    raise exception 'R2_PILOT_REQUIRED' using errcode = '42501';
  end if;
  if p_actor is null or not private.team_profile_active(p_actor) or not private.can(p_team, p_permission, p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
end;
$function$;

commit;
