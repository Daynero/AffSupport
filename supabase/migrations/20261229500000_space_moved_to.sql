-- Where an old Google Drive space was moved (owner, 2026-12-05): «Старі залиш як є, тільки зроби
-- в них банер постійний зверху що простір перенесений в простір р2 і пораду продовжувати там».
--
-- A Drive space copied to Soty storage has a copy run (20261226860000, scripts/space-copy.mjs):
-- its source and its target. A member of the source asks where it went; the answer names the
-- newest run's target, whether that run is still copying or done, and whether the asker is a
-- member there (only then does the page offer the way in). No run: null.
--
-- Read-only; nothing in the copy runs changes. Reverse: drop the function.

create function public.space_moved_to(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_target uuid;
  v_name text;
begin
  if p_team is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if v_actor is null or not private.can(p_team, 'view', v_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select run.target_team_id, target.name
    into v_target, v_name
    from private.space_copy_runs as run
    join public.teams as target on target.id = run.target_team_id and target.status = 'active'
   where run.source_team_id = p_team
   order by run.created_at desc
   limit 1;
  if v_target is null then
    return null;
  end if;
  return jsonb_build_object(
    'targetTeamId', v_target,
    'targetName', v_name,
    'member', private.can(v_target, 'view', v_actor)
  );
end;
$$;

revoke all on function public.space_moved_to(uuid) from public, anon;
grant execute on function public.space_moved_to(uuid) to authenticated;
