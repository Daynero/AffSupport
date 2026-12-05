-- Hover frames made again (owner, 2026-12-05): «нема повної промотки, як на інших відео».
--
-- Two kinds of R2 video show two frames under the pointer, the poster and one still:
--   * uploaded before 2026-12-04 evening: the uploading browser drew its ten frames from the
--     video element after the last seek, ten copies of one picture (fixed in the web 60ebcfc6);
--   * a long creative made by the agent (a re-stitched copy holding its last picture for half
--     an hour): the agent spreads its frames over the whole clip, nine of them on the still.
-- Their frames are made again by a member's open page, with the browser's fixed maker, and land
-- as a sprite of recipe 2 under a key of its own (`…/d/{content}/2/sprite`): a sprite is
-- served `immutable` and kept by address, so one written over the old key would never be seen.
-- Nothing is removed: the old sprite stays until the original goes, and a page that has not
-- heard of the new one keeps showing it.

create table private.space_sprite_rebuilds (
  object_id uuid primary key references public.space_objects(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  reason text not null check (reason in ('browser_frames', 'agent_still_tail')),
  state text not null default 'pending' check (state in ('pending', 'claimed', 'ready', 'failed')),
  claim_id uuid,
  lease_hash text check (lease_hash is null or lease_hash ~ '^[0-9a-f]{64}$'),
  lease_until timestamptz,
  claimed_by uuid,
  attempts integer not null default 0 check (attempts between 0 and 10),
  error_code text check (error_code is null or error_code ~ '^[A-Z][A-Z0-9_]{0,95}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint space_sprite_rebuilds_lease_check check ((state = 'claimed') = (lease_until is not null))
);
create index space_sprite_rebuilds_open_idx on private.space_sprite_rebuilds (team_id, created_at)
  where state in ('pending', 'claimed');
revoke all on table private.space_sprite_rebuilds from public, anon, authenticated;

-- Which sprites: by who made them. A sprite whose agent job made it is the agent's; any other
-- was the uploading browser's.
insert into private.space_sprite_rebuilds (object_id, team_id, reason)
select original.id, original.team_id,
       case when job.reason in ('client_skipped', 'browser_unsupported')
            then 'agent_still_tail' else 'browser_frames' end
  from public.space_objects as original
  join public.space_objects as sprite
    on sprite.derivative_of = original.id and sprite.variant = 'sprite'
   and sprite.recipe_version = 1 and sprite.state = 'committed'
  left join public.space_derivative_jobs as job
    on job.object_id = original.id and job.recipe_version = 1
 where original.kind = 'original' and original.state = 'committed'
   and original.content_type like 'video/%'
   and private.space_is_r2(original.team_id)
   and (
     (coalesce(job.reason, '') not in ('client_skipped', 'browser_unsupported')
       and sprite.created_at < timestamptz '2026-12-05 00:00:00+00')
     or (job.reason in ('client_skipped', 'browser_unsupported')
       and coalesce(original.duration_ms, 0) >= 300000)
   )
on conflict (object_id) do nothing;

-- Until the agent spreads its frames over the moving part (next app release), a long clip whose
-- pictures it made is queued again as soon as they are in.
create function private.space_sprite_rebuild_after_agent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.state = 'ready' and old.state is distinct from 'ready'
     and new.reason in ('client_skipped', 'browser_unsupported')
     and exists (
       select 1 from public.space_objects as original
        where original.id = new.object_id and original.content_type like 'video/%'
          and coalesce(original.duration_ms, 0) >= 300000)
     and exists (
       select 1 from public.space_objects as sprite
        where sprite.derivative_of = new.object_id and sprite.variant = 'sprite'
          and sprite.recipe_version = 1 and sprite.state = 'committed') then
    insert into private.space_sprite_rebuilds (object_id, team_id, reason)
    values (new.object_id, new.team_id, 'agent_still_tail')
    on conflict (object_id) do nothing;
  end if;
  return null;
end;
$$;
create trigger space_derivative_jobs_sprite_rebuild
  after update of state on public.space_derivative_jobs
  for each row execute function private.space_sprite_rebuild_after_agent();

-- The next sprite this member's page makes again, under a lease; null when none waits.
create function public.service_claim_space_sprite_rebuild(p_team uuid, p_actor uuid, p_lease_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  m record;
  v_claim uuid;
  v_until timestamptz := now() + interval '600 seconds';
begin
  if p_team is null or p_actor is null or p_lease_hash is null or p_lease_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'download');

  -- Three leases that ran out are the end of it: the old frames stay.
  update private.space_sprite_rebuilds
     set state = 'failed', claim_id = null, lease_hash = null, lease_until = null,
         error_code = coalesce(error_code, 'LEASE_EXPIRED'), updated_at = now()
   where team_id = p_team and state = 'claimed' and lease_until < now() and attempts >= 3;

  for r in
    select rebuild.object_id
      from private.space_sprite_rebuilds as rebuild
      join public.space_objects as original
        on original.id = rebuild.object_id and original.state = 'committed'
     where rebuild.team_id = p_team
       and (rebuild.state = 'pending' or (rebuild.state = 'claimed' and rebuild.lease_until < now()))
       and rebuild.attempts < 3
       and exists (select 1 from public.team_materials as material
                    where material.space_object_id = rebuild.object_id
                      and material.connection_id is null and material.lifecycle = 'active')
     order by rebuild.created_at, rebuild.object_id
     limit 1
     for update of rebuild skip locked
  loop
    v_claim := gen_random_uuid();
    update private.space_sprite_rebuilds
       set state = 'claimed', claim_id = v_claim, lease_hash = p_lease_hash, lease_until = v_until,
           attempts = attempts + 1, claimed_by = p_actor, updated_at = now()
     where object_id = r.object_id;
    select material.id, material.name, original.content_id, original.content_type, original.byte_size
      into m
      from public.team_materials as material
      join public.space_objects as original on original.id = material.space_object_id
     where material.space_object_id = r.object_id and material.connection_id is null
       and material.lifecycle = 'active'
     order by material.created_at
     limit 1;
    return jsonb_build_object(
      'objectId', r.object_id,
      'claimId', v_claim,
      'materialId', m.id,
      'name', m.name,
      'contentId', m.content_id,
      'contentType', m.content_type,
      'bytes', m.byte_size::text,
      'leaseUntil', v_until);
  end loop;
  return null;
end;
$$;

-- The lease a page's token stands for: where it may stage the new sprite.
create function public.service_space_sprite_rebuild_lease(
  p_team uuid, p_actor uuid, p_object uuid, p_lease_hash text
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  rebuild private.space_sprite_rebuilds%rowtype;
  v_content text;
begin
  select * into rebuild from private.space_sprite_rebuilds
   where object_id = p_object and team_id = p_team;
  if not found or rebuild.state <> 'claimed' or rebuild.lease_hash is distinct from p_lease_hash
     or rebuild.claimed_by is distinct from p_actor or rebuild.lease_until < now() then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  select content_id into v_content from public.space_objects where id = p_object and state = 'committed';
  if v_content is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return jsonb_build_object('objectId', p_object, 'claimId', rebuild.claim_id, 'contentId', v_content);
end;
$$;

-- The page's outcome. `ready` records the new sprite (already copied to its key by the edge
-- function, which checked its bytes) and tells the space's open pages.
create function public.service_finish_space_sprite_rebuild(
  p_team uuid, p_actor uuid, p_object uuid, p_lease_hash text, p_input jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rebuild private.space_sprite_rebuilds%rowtype;
  o public.space_objects%rowtype;
  v_item jsonb := p_input -> 'derivative';
  v_outcome text := p_input ->> 'outcome';
  v_code text := p_input ->> 'errorCode';
  v_state text;
begin
  if v_outcome is null or v_outcome not in ('ready', 'failed')
     or (v_code is not null and v_code !~ '^[A-Z][A-Z0-9_]{0,95}$') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into rebuild from private.space_sprite_rebuilds
   where object_id = p_object and team_id = p_team for update;
  if not found or rebuild.state <> 'claimed' or rebuild.lease_hash is distinct from p_lease_hash
     or rebuild.claimed_by is distinct from p_actor then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_outcome = 'ready' then
    if v_item is null or v_item ->> 'variant' is distinct from 'sprite'
       or not private.space_derivative_fits(v_item) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    select * into o from public.space_objects
     where id = p_object and kind = 'original' and state = 'committed' for update;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    insert into public.space_objects (
      team_id, kind, content_id, byte_size, content_type, r2_key, derivative_of, recipe_version,
      variant, width, height)
    values (
      o.team_id, 'derivative', o.content_id, (v_item ->> 'bytes')::bigint, v_item ->> 'contentType',
      't/' || o.team_id::text || '/d/' || o.content_id || '/2/sprite',
      o.id, 2, 'sprite', (v_item ->> 'width')::integer, (v_item ->> 'height')::integer)
    on conflict (r2_key) where state <> 'purged' do update
      set byte_size = excluded.byte_size, content_type = excluded.content_type,
          width = excluded.width, height = excluded.height, state = 'committed';
    update private.space_sprite_rebuilds
       set state = 'ready', claim_id = null, lease_hash = null, lease_until = null,
           error_code = null, updated_at = now()
     where object_id = p_object;
    perform private.space_derivative_changed(p_team, p_object);
    return jsonb_build_object('state', 'ready', 'contentId', o.content_id);
  end if;
  v_state := case when rebuild.attempts >= 3 then 'failed' else 'pending' end;
  update private.space_sprite_rebuilds
     set state = v_state, claim_id = null, lease_hash = null, lease_until = null,
         error_code = coalesce(v_code, 'PROCESS_FAILED'), updated_at = now()
   where object_id = p_object;
  return jsonb_build_object('state', v_state);
end;
$$;

-- The space's files whose frames were made again: the page asks for those at recipe 2.
create function public.service_space_rebuilt_sprites(p_team uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_space_actor(p_team, p_actor, 'download');
  return coalesce((
    select jsonb_agg(sprite.content_id order by sprite.content_id)
      from (select distinct d.content_id
              from public.space_objects as d
             where d.team_id = p_team and d.kind = 'derivative' and d.variant = 'sprite'
               and d.recipe_version = 2 and d.state = 'committed'
             limit 20000) as sprite), '[]'::jsonb);
end;
$$;

revoke all on function public.service_claim_space_sprite_rebuild(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.service_space_sprite_rebuild_lease(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.service_finish_space_sprite_rebuild(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.service_space_rebuilt_sprites(uuid, uuid) from public, anon, authenticated;
revoke all on function private.space_sprite_rebuild_after_agent() from public, anon, authenticated;
grant execute on function public.service_claim_space_sprite_rebuild(uuid, uuid, text) to service_role;
grant execute on function public.service_space_sprite_rebuild_lease(uuid, uuid, uuid, text) to service_role;
grant execute on function public.service_finish_space_sprite_rebuild(uuid, uuid, uuid, text, jsonb) to service_role;
grant execute on function public.service_space_rebuilt_sprites(uuid, uuid) to service_role;
