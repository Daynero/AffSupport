-- Serialize bulk preparation of a current R2 video. No public table access.
create table private.r2_restitch_preparation_leases (
  team_id uuid not null,
  material_id uuid primary key references public.team_materials(id) on delete cascade,
  revision text not null,
  actor_id uuid not null,
  token uuid not null,
  expires_at timestamptz not null
);

revoke all on private.r2_restitch_preparation_leases from public, anon, authenticated, service_role;
alter table private.r2_restitch_preparation_leases enable row level security;
-- Every table that may name a material keeps the attachment cleanup fence (20261205122000):
-- without it private.task_cleanup_coverage_verified() is false for the whole database and the
-- task attachment cleanup stops handing out work.
create trigger task_cleanup_reference_fence before insert or update on private.r2_restitch_preparation_leases
  for each row execute function private.guard_task_cleanup_reference();

-- Mirror the required SourceProfile fields so a malformed legacy cache row
-- cannot suppress a new inspection.
create function private.r2_restitch_profile_readable(p_profile jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    jsonb_typeof(p_profile -> 'path') = 'string' and p_profile ->> 'path' <> ''
    and jsonb_typeof(p_profile -> 'width') = 'number'
    and jsonb_typeof(p_profile -> 'height') = 'number'
    and jsonb_typeof(p_profile -> 'frameRate') = 'number'
    and jsonb_typeof(p_profile -> 'durationSeconds') = 'number',
    false
  );
$$;
revoke all on function private.r2_restitch_profile_readable(jsonb)
  from public, anon, authenticated, service_role;

-- Keep the existing cache validation/writer for both entry points. The legacy
-- entry point still accepts individual restitches and older clients outside a live lease.
do $writer$
begin
  execute replace(
    pg_get_functiondef('public.set_material_restitch_prep(uuid,text,jsonb)'::regprocedure),
    'FUNCTION public.set_material_restitch_prep(', 'FUNCTION private.write_material_restitch_prep('
  );
end $writer$;
revoke all on function private.write_material_restitch_prep(uuid, text, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.set_material_restitch_prep(
  p_material uuid, p_drive_version text, p_prep jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
begin
  select team_id into v_team from public.team_materials where id = p_material;
  if private.space_is_r2(v_team) then
    if auth.uid() is null or not coalesce(private.can(v_team, 'process', auth.uid()), false) then
      raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
    end if;
    perform 1 from public.team_materials where id = p_material for update;
    if exists (
      select 1 from private.r2_restitch_preparation_leases
      where material_id = p_material and revision = p_drive_version and expires_at > clock_timestamp()
    ) or exists (
      select 1 from public.team_material_restitch_prep
      where material_id = p_material and drive_version = p_drive_version
        and detector_version > coalesce((p_prep ->> 'detectorVersion')::integer, 0)
    ) then
      return false;
    end if;
  end if;
  return private.write_material_restitch_prep(p_material, p_drive_version, p_prep);
end;
$$;

create function public.r2_restitch_preparation_lease(
  p_team uuid, p_material uuid, p_revision text, p_token uuid, p_action text,
  p_prep jsonb default null
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_revision text;
  v_lease private.r2_restitch_preparation_leases%rowtype;
  v_now timestamptz;
  v_result text;
begin
  if v_actor is null or not coalesce(private.can(p_team, 'process', v_actor), false)
     or not coalesce(private.space_is_r2(p_team), false) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if p_token is null or p_revision is null or p_action is null
     or p_action not in ('claim', 'renew', 'finish', 'release') then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;

  -- The material lock serializes claim/check/write even before a lease row exists.
  -- It also keeps the current object binding stable until a finish commits.
  select o.content_id into v_revision
  from public.team_materials m
  join public.space_objects o on o.id = m.space_object_id and o.team_id = m.team_id
  where m.team_id = p_team and m.id = p_material and m.lifecycle = 'active'
    and m.connection_id is null and m.kind = 'file' and m.category = 'video'
    and o.kind = 'original' and o.state = 'committed'
  for update of m for share of o;

  if v_revision is null or v_revision <> p_revision then
    return 'stale';
  end if;

  select * into v_lease from private.r2_restitch_preparation_leases
  where material_id = p_material;
  v_now := clock_timestamp();

  if p_action in ('claim', 'finish') then
    -- Match RESTITCH_DETECTOR_VERSION in packages/shared/src/team/restitch.ts.
    select case when unsupported_reason is null then 'ready' else 'unsupported' end
    into v_result
    from public.team_material_restitch_prep
    where team_id = p_team and material_id = p_material and drive_version = p_revision
      and detector_version = 4 and detected_start_seconds >= 0 and detected_end_seconds >= 0
      and (private.r2_restitch_profile_readable(source_profile) or unsupported_reason is not null);
  end if;

  if p_action = 'claim' then
    if v_result is not null then return v_result; end if;
    if p_material = any(public.list_team_restitch_outputs(p_team)) then return 'stale'; end if;
    if v_lease.revision = p_revision and v_lease.expires_at > v_now then
      if v_lease.actor_id = v_actor and v_lease.token = p_token then return 'claimed'; end if;
      return 'busy';
    end if;
    insert into private.r2_restitch_preparation_leases
      (team_id, material_id, revision, actor_id, token, expires_at)
    values (p_team, p_material, p_revision, v_actor, p_token, v_now + interval '2 minutes')
    on conflict (material_id) do update
      set revision = excluded.revision, actor_id = excluded.actor_id,
          token = excluded.token, expires_at = excluded.expires_at;
    return 'claimed';
  end if;

  if v_lease.token is distinct from p_token or v_lease.actor_id is distinct from v_actor
     or v_lease.revision is distinct from p_revision or v_lease.expires_at <= v_now then
    return 'stale';
  end if;
  if p_action = 'renew' then
    update private.r2_restitch_preparation_leases
      set expires_at = v_now + interval '2 minutes' where material_id = p_material;
    return 'claimed';
  end if;

  if p_action = 'finish' and v_result is null then
    if p_prep is null or p_prep ->> 'detectorVersion' is distinct from '4'
       or (nullif(p_prep ->> 'unsupportedReason', '') is null
           and not private.r2_restitch_profile_readable(p_prep -> 'profile'))
       or coalesce((p_prep ->> 'detectedStartSeconds')::numeric, 0) < 0
       or coalesce((p_prep ->> 'detectedEndSeconds')::numeric, 0) < 0 then
      raise exception 'RESTITCH_INVALID' using errcode = '22023';
    end if;
    if not private.write_material_restitch_prep(p_material, p_revision, p_prep) then
      return 'stale';
    end if;
    v_result := case when nullif(p_prep ->> 'unsupportedReason', '') is null
                     then 'saved' else 'unsupported' end;
  end if;
  delete from private.r2_restitch_preparation_leases where material_id = p_material;
  return coalesce(v_result, 'released');
end;
$$;
revoke all on function public.r2_restitch_preparation_lease(uuid, uuid, text, uuid, text, jsonb)
  from public, anon, service_role;
grant execute on function public.r2_restitch_preparation_lease(uuid, uuid, text, uuid, text, jsonb)
  to authenticated;
