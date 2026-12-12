create function public.service_bind_launch_campaign_names(
  p_team uuid, p_generation uuid, p_actor uuid, p_owner text, p_fence text,
  p_catalog_name text, p_campaigns jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  revision uuid;
  expected_count integer;
  affected integer;
begin
  perform public.service_touch_launch_generation(
    p_team, p_generation, p_actor, p_owner, p_fence, 'result_committing'
  );

  select g.revision_id into revision
    from public.team_launch_generations g
    join public.team_launch_revision_catalogs c
      on c.team_id = g.team_id and c.revision_id = g.revision_id
    join private.launch_name_template_snapshots s
      on s.team_id = g.team_id and s.generation_id = g.id
    where g.team_id = p_team and g.id = p_generation
      and c.name_snapshot = p_catalog_name and s.campaign is not null;

  if revision is null then
    raise exception 'SOURCE_CHANGED' using errcode = '55000';
  end if;

  select count(*) into expected_count
    from public.team_launch_campaigns where team_id = p_team and revision_id = revision;

  if jsonb_typeof(p_campaigns) is distinct from 'array'
     or jsonb_array_length(p_campaigns) is distinct from expected_count then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  update public.team_launch_campaigns c
    set name = item.name
    from jsonb_to_recordset(p_campaigns) as item(ordinal integer, name text)
    where c.team_id = p_team and c.revision_id = revision and c.ordinal = item.ordinal
      and char_length(item.name) between 1 and 2000;

  get diagnostics affected = row_count;
  if affected <> expected_count then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.service_bind_launch_campaign_names(uuid, uuid, uuid, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.service_bind_launch_campaign_names(uuid, uuid, uuid, text, text, text, jsonb)
  to service_role;

create function public.service_launch_bound_catalog_name(
  p_team uuid, p_generation uuid, p_actor uuid
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select c.name_snapshot
    from public.team_launch_generations g
    join public.team_launch_revision_catalogs c
      on c.team_id = g.team_id and c.revision_id = g.revision_id
    where g.team_id = p_team and g.id = p_generation and g.actor_id = p_actor
      and private.can(p_team, 'edit', p_actor);
$$;

revoke all on function public.service_launch_bound_catalog_name(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.service_launch_bound_catalog_name(uuid, uuid, uuid) to service_role;
