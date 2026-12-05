-- The videos a space's preparation must not read: what re-stitching itself has made.
--
-- Owner, 2026-12-05: «тут наче обробляються відоси з хеша ще й. не треба так» — the card
-- «Перезашиті відео — за секунди» was reading «TR_33 restitched 1.mp4» and counted the copies in
-- «Готово 24 з 114 відео». The run lists every video of the space; a catalog's variations, its
-- spare copies and a launch's re-stitched creatives are videos of the space too, and nobody ever
-- re-stitches one of them — only their originals.
--
-- The web cannot tell them apart by itself: `team_material_links` is not readable by members.
-- This answers the ids for a member who may view the space; the web drops them from the list and
-- from the count (together with everything inside the space's «Restitched» folder, which it sees).
--
-- Forward-only; reverse steps in ROLLBACK.md.

create function public.list_team_restitch_outputs(p_team uuid) returns uuid[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  return coalesce((
    select array_agg(made.id)
    from (
      -- Every run of the re-stitch tool records what it made from what.
      select link.derivative_material_id as id
      from public.team_material_links link
      where link.team_id = p_team and link.relation = 'processed_from' and link.tool_id = 'restitch'
      union
      -- A catalog's copies, whatever their provenance row says by now.
      select copy.material_id
      from public.team_catalog_restitch_copies copy
      where copy.team_id = p_team
      union
      -- The variations of a catalog in an R2 space.
      select variant.output_material_id
      from private.space_catalog_variants variant
      where variant.team_id = p_team and variant.output_material_id is not null
    ) made), '{}'::uuid[]);
end;
$$;
revoke all on function public.list_team_restitch_outputs(uuid) from public, anon;
grant execute on function public.list_team_restitch_outputs(uuid) to authenticated, service_role;
