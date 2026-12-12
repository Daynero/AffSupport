-- Production 2026-12-07 (R2 space): while a launch was generating, its result showed the catalog
-- name `BD_6+1_v2_catalog`; the member copied it into Meta, and when the launch finished the
-- catalog was called `BD_6+12_v_catalog` and the «Copied» mark was gone.
--
-- Two writers named the catalog. get_launch (20261221100000) spelled the early name itself with
-- the standing pattern `<video>+N_v<n>_catalog`; the catalog step (drive-ops/launch-catalog.ts)
-- rendered the space's own catalog name template, frozen with the generation
-- (20261226510000). With a template whose variant stands before its «_v» text, «+1» and «2»
-- ran together and «_v» was left without a number.
--
-- Now the edge function renders the name once, right after admission, with the generation's
-- frozen template and its reserved variant, and stores it here. get_launch shows only that
-- stored name; the catalog step names the catalog with it while the variant it gets is the
-- reserved one. Where nothing is stored yet and the generation has its own catalog template,
-- get_launch shows no name rather than a guess. Generations without a template keep the
-- standing pattern, which is exactly what the edge function renders for them.
--
-- Backward compatible: an older edge function stores nothing and names as before.
begin;

alter table private.launch_catalog_name_reservations
  add column name text
  check (name is null or (char_length(name) between 1 and 512 and name !~ '[[:cntrl:]/\\]'));

-- The stored name, while the catalog still takes the variant it was rendered with.
create function private.launch_frozen_catalog_name(p_team uuid, p_generation uuid)
returns text language sql stable security definer set search_path = '' as $$
  select r.name from private.launch_catalog_name_reservations r
    left join private.catalog_generation_intents i
      on i.team_id = r.team_id and i.request_key = 'launch:' || r.generation_id::text || ':catalog'
     and i.state <> 'canceled'
   where r.generation_id = p_generation and r.team_id = p_team and r.name is not null
     and coalesce(i.variant, r.variant) = r.variant;
$$;
revoke all on function private.launch_frozen_catalog_name(uuid, uuid) from public, anon, authenticated;

-- What the edge function renders the name from.
create function public.service_launch_catalog_name(p_team uuid, p_generation uuid, p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'variant', r.variant,
      'videoName', m.name,
      'creativeCount', private.launch_generation_creative_count(p_team, p_generation),
      'name', r.name)
    from private.launch_catalog_name_reservations r
    join public.team_materials m on m.team_id = r.team_id and m.id = r.video_material_id
    where r.generation_id = p_generation and r.team_id = p_team
  );
end $$;
revoke all on function public.service_launch_catalog_name(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_launch_catalog_name(uuid, uuid, uuid) to service_role;

-- Stores the name once; a second call returns the name already stored.
create function public.service_freeze_launch_catalog_name(
  p_team uuid, p_generation uuid, p_actor uuid, p_variant integer, p_name text
)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_variant is null or p_variant < 1 or p_name is null
     or char_length(p_name) not between 1 and 512 or p_name ~ '[[:cntrl:]/\\]' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.launch_catalog_name_reservations set name = p_name
   where generation_id = p_generation and team_id = p_team and variant = p_variant and name is null;
  return (
    select name from private.launch_catalog_name_reservations
     where generation_id = p_generation and team_id = p_team and variant = p_variant
  );
end $$;
revoke all on function public.service_freeze_launch_catalog_name(uuid, uuid, uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.service_freeze_launch_catalog_name(uuid, uuid, uuid, integer, text)
  to service_role;

-- get_launch: the stored name first; with a frozen template and nothing stored, no name at all.
-- Patched at one seam, so a migration that patched the function's end keeps its change.
do $frozen$
declare d text;
  needle constant text := $find$    if reserved is null and generation is not null then$find$;
begin
  select pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure) into d;
  if strpos(d, 'launch_frozen_catalog_name') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'LAUNCH_FROZEN_CATALOG_NAME_SEAM_CHANGED';
  end if;
  d := replace(d, needle, $add$    if reserved is null and generation is not null then
      reserved := private.launch_frozen_catalog_name(p_team, generation);
    end if;
    if reserved is null and generation is not null and not exists (
      select 1 from private.launch_name_template_snapshots s
       where s.team_id = p_team and s.generation_id = generation and s.catalog is not null
    ) then$add$);
  execute d;
end $frozen$;

commit;
