-- Resolve publication once per source in one request, preserving creative order.
create function public.service_space_catalog_video_links(p_team uuid, p_actor uuid, p_materials uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  material_id uuid;
  decisions jsonb := '{}'::jsonb;
begin
  if coalesce(cardinality(p_materials), 0) not between 1 and 400
     or array_position(p_materials, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  -- Resolve in stable lock order for overlapping batches.
  for material_id in select distinct id from unnest(p_materials) as item(id) order by id loop
    decisions := decisions || jsonb_build_object(
      material_id::text,
      public.service_space_catalog_video_link(p_team, p_actor, material_id)
    );
  end loop;

  return (
    select jsonb_agg(decisions -> item.id::text order by item.ordinality)
    from unnest(p_materials) with ordinality as item(id, ordinality)
  );
end
$$;

revoke all on function public.service_space_catalog_video_links(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.service_space_catalog_video_links(uuid, uuid, uuid[]) to service_role;


-- The copy worker was already nudged. Release both leases and avoid a tight retry loop.
create function public.service_wait_launch_space_video_copies(
  p_team uuid, p_generation uuid, p_actor uuid, p_owner text, p_fence text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  generation public.team_launch_generations%rowtype;
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform 1 from public.team_launches
  where id = (select launch_id from public.team_launch_generations where id = p_generation and team_id = p_team)
    and archived_at is null for update;
  if not found then raise exception 'LEASE_MISMATCH' using errcode = '55000'; end if;

  select * into generation from public.team_launch_generations
  where id = p_generation and team_id = p_team for update;
  if generation.id is null or generation.actor_id is distinct from p_actor
     or generation.state <> 'running' or generation.lease_owner is distinct from p_owner
     or generation.fence::text is distinct from p_fence
     or generation.lease_expires_at is null or generation.lease_expires_at <= clock_timestamp() then
    raise exception 'LEASE_MISMATCH' using errcode = '55000';
  end if;

  update private.catalog_generation_intents set lease_expires_at = clock_timestamp(), updated_at = clock_timestamp()
  where team_id = p_team and request_key = 'launch:' || p_generation::text || ':catalog'
    and lease_expires_at > clock_timestamp() and state not in ('registered', 'canceled');

  update public.team_launch_generations
  set lease_expires_at = clock_timestamp(), next_attempt_at = clock_timestamp() + interval '15 seconds',
      updated_at = clock_timestamp()
  where id = p_generation;
end
$$;

revoke all on function public.service_wait_launch_space_video_copies(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.service_wait_launch_space_video_copies(uuid, uuid, uuid, text, text) to service_role;
