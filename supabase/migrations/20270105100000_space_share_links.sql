-- Public share links for single files of an R2 space ("Скопіювати посилання" in the explorer).
--
-- Additive. A link is an unguessable token for one material; anyone holding it may view or
-- download that one file (never list, upload or import). It lives until revoked_at is set or
-- the material is trashed/deleted, or the space stops being an active R2 space.
-- The table is reachable only through the two functions below.

set local lock_timeout = '950ms';

create table public.space_share_links (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  material_id uuid not null,
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{43}$'),
  created_by uuid,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  foreign key (material_id, team_id) references public.team_materials(id, team_id) on delete cascade
);
create unique index space_share_links_active_idx on public.space_share_links (material_id)
  where revoked_at is null;

alter table public.space_share_links enable row level security;
revoke all on table public.space_share_links from public, anon, authenticated;

create trigger task_cleanup_reference_fence before insert or update on public.space_share_links
  for each row execute function private.guard_task_cleanup_reference();

-- The caller's own session (auth.uid()): a member who may view the space gets the file's link.
create function public.space_share_link_get_or_create(p_team uuid, p_material uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_token text;
begin
  if v_actor is null or not private.team_profile_active(v_actor)
     or not private.can(p_team, 'view', v_actor) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if not exists (
    select 1
    from public.teams team
    join public.team_materials material on material.team_id = team.id
    join public.space_objects object on object.id = material.space_object_id and object.team_id = team.id
    where team.id = p_team and team.status = 'active' and team.storage_backend = 'r2'
      and material.id = p_material and material.kind <> 'folder'
      and material.lifecycle = 'active'
      and object.kind = 'original' and object.state = 'committed'
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select link.token into v_token from public.space_share_links link
  where link.material_id = p_material and link.revoked_at is null;
  if v_token is not null then
    return v_token;
  end if;
  insert into public.space_share_links (team_id, material_id, token, created_by)
  values (
    p_team, p_material,
    translate(rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='), '+/', '-_'),
    v_actor
  )
  on conflict (material_id) where revoked_at is null do nothing
  returning token into v_token;
  if v_token is null then
    select link.token into v_token from public.space_share_links link
    where link.material_id = p_material and link.revoked_at is null;
  end if;
  return v_token;
end;
$$;

-- The files host (Worker, or space-storage on beta) with the service key. No row = 404.
create function public.service_space_share_resolve(p_token text)
returns table (team_id uuid, r2_key text, file_name text, content_type text, byte_size bigint)
language sql stable security definer set search_path = '' as $$
  select link.team_id, object.r2_key, material.name, object.content_type, object.byte_size
  from public.space_share_links link
  join public.teams team on team.id = link.team_id and team.status = 'active' and team.storage_backend = 'r2'
  join public.team_materials material on material.id = link.material_id and material.team_id = link.team_id
  join public.space_objects object on object.id = material.space_object_id and object.team_id = link.team_id
  where link.token = p_token and link.revoked_at is null
    and material.kind <> 'folder' and material.lifecycle = 'active'
    and object.kind = 'original' and object.state = 'committed';
$$;

revoke all on function public.space_share_link_get_or_create(uuid, uuid) from public, anon, authenticated;
grant execute on function public.space_share_link_get_or_create(uuid, uuid) to authenticated;
revoke all on function public.service_space_share_resolve(text) from public, anon, authenticated;
grant execute on function public.service_space_share_resolve(text) to service_role;
