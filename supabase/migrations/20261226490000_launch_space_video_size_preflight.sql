-- Reject a launch that can never publish its chosen original videos before accepting it.
create function public.service_assert_space_launch_video_sizes(
  p_team uuid, p_actor uuid, p_materials uuid[]
) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_space_actor(p_team, p_actor, 'view');
  if exists (
    select 1
    from public.team_materials m
    join public.space_objects o on o.id = m.space_object_id and o.team_id = m.team_id
    cross join private.catalog_video_r2_config cfg
    where m.team_id = p_team and m.id = any(p_materials) and m.lifecycle = 'active'
      and m.connection_id is null and m.category = 'video' and o.state = 'committed'
      and cfg.singleton and o.byte_size > cfg.max_object_bytes
      and not exists (
        select 1 from private.catalog_video_r2_copies c
        where c.team_id = p_team and c.source_version = o.content_id
          and c.state in ('ready', 'retiring')
      )
  ) then
    raise exception 'TOO_LARGE' using errcode = '22023';
  end if;
end
$$;
revoke all on function public.service_assert_space_launch_video_sizes(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.service_assert_space_launch_video_sizes(uuid, uuid, uuid[]) to service_role;
