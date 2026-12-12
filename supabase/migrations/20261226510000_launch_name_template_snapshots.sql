create table private.launch_name_template_snapshots (
  generation_id uuid primary key,
  team_id uuid not null,
  template_version bigint not null,
  campaign jsonb,
  catalog jsonb,
  foreign key (generation_id, team_id)
    references public.team_launch_generations(id, team_id) on delete cascade
);

alter table private.launch_name_template_snapshots enable row level security;
alter table private.launch_name_template_snapshots force row level security;
revoke all on private.launch_name_template_snapshots from public, anon, authenticated, service_role;
create trigger task_cleanup_reference_fence
  before insert or update on private.launch_name_template_snapshots
  for each row execute function private.guard_task_cleanup_reference();

-- The same service projection supplies preparation and the frozen value used by recovery.
create function public.service_launch_name_template_context(
  p_team uuid, p_actor uuid, p_generation uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_generation is null then
    return (
      select jsonb_build_object('version', version::text, 'campaign', campaign, 'catalog', catalog)
      from private.launch_name_templates
      where team_id = p_team
    );
  end if;
  return (
    select jsonb_build_object('version', template_version::text, 'campaign', campaign, 'catalog', catalog)
    from private.launch_name_template_snapshots
    where team_id = p_team and generation_id = p_generation
  );
end;
$$;

revoke all on function public.service_launch_name_template_context(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.service_launch_name_template_context(uuid, uuid, uuid) to service_role;

-- Both generation protocols reach this wrapper, including durable-batch admission.
create or replace function public.service_accept_launch_generation_before_video(
  p_team uuid, p_launch uuid, p_actor uuid, p_expected_version text, p_key text,
  p_digest text, p_config jsonb, p_sources jsonb, p_preview jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  accepted jsonb;
  templates private.launch_name_templates%rowtype;
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,200}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_team::text || p_key, 0));
  if exists (
    select 1 from private.launch_canceled_requests where team_id = p_team and request_key = p_key
  ) then
    raise exception 'PROCESS_CANCELED' using errcode = '55000';
  end if;

  if p_preview ? 'nameTemplateVersion' and not exists (
    select 1 from public.team_launch_generations where team_id = p_team and request_key = p_key
  ) then
    -- This read is the settings decision point. Copy the row now so a later save
    -- does not change the accepted payload or add a lock to the batch's child ordering.
    select * into templates from private.launch_name_templates where team_id = p_team;
    if p_preview->'nameTemplateVersion' is distinct from
       coalesce(to_jsonb(templates.version::text), 'null'::jsonb) then
      raise exception 'LAUNCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;
  end if;

  accepted := public.service_accept_launch_generation_unfenced(
    p_team, p_launch, p_actor, p_expected_version, p_key, p_digest, p_config, p_sources, p_preview
  );

  if templates.version is not null and accepted->>'replayed' = 'false' then
    insert into private.launch_name_template_snapshots(
      generation_id, team_id, template_version, campaign, catalog
    ) values (
      (accepted->>'id')::uuid, p_team, templates.version, templates.campaign, templates.catalog
    );
  end if;
  return accepted;
end;
$$;
