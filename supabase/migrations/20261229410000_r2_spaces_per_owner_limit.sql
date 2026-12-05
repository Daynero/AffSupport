-- New spaces live on Soty storage (R2) only, for everyone, and one person owns a limited number of
-- them (owner, 2026-12-05: «ніяких більше гуглів», «щоб ніхто не поліз створювати»). Spaces
-- already on Google Drive stay as they are.
--
-- Defaults for everyone: 1 space, 25 GB per space. A row in storage_r2_pilots is now an override
-- of both (max_spaces, max_space_bytes); the quota stays per space, as it was.
--
-- * service_create_r2_space: no longer for pilots only. A pilot's space is made as before (a pilot
--   space: no tariff, pilot members). Anyone else's is an ordinary space on R2 under the same
--   tariff rule as create_team: an unbound tariff of theirs is bound to it, and without one (and
--   not an administrator) the creation is refused PERMISSION_DENIED, exactly as a Drive space was.
-- * private.space_capacity_bytes: the owner's override, else 25 GB, for every R2 space (it
--   answered 0 for a space whose owner is not a pilot).
-- * storage_r2_pilots.max_spaces (1..50, default 1).
-- * service_create_r2_space_v2: the web's creation (space-storage /spaces/create). It counts the
--   active R2 spaces the person owns under the same per-person lock the creation takes and
--   refuses SPACE_LIMIT_REACHED at the limit. A retry of a creation already made still answers
--   that space. service_create_r2_space itself is unchanged: the operator's space copy
--   (service_space_copy_begin) goes through it and stays outside the limit.
-- * transfer_ownership: an R2 space is not handed to someone already at their limit.
-- * storage_r2_space_allowance(): the signed-in person's limit and count, so the create wizard can
--   say why before anyone tries.
-- * admin_add_storage_r2_pilot gains p_max_spaces (left out: kept as it is, 1 for a new pilot);
--   admin_list_storage_r2_pilots answers max_spaces and owned_spaces.
-- A deleted space is archived (20261224340000) and does not count.
--
-- The code SPACE_LIMIT_REACHED is registered by 20261229400000_space_limit_error_code.sql.

begin;

alter table public.storage_r2_pilots
  add column max_spaces smallint not null default 1
    constraint storage_r2_pilots_max_spaces_range check (max_spaces between 1 and 50);
alter table private.storage_r2_pilot_events add column max_spaces smallint;

create function private.r2_spaces_owned(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.teams t
  where t.owner_id = p_user and t.storage_backend = 'r2' and t.status = 'active';
$$;

create function private.r2_space_limit(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.max_spaces::integer from public.storage_r2_pilots p
                   where p.user_id = p_user and p.removed_at is null), 1);
$$;
revoke all on function private.r2_spaces_owned(uuid) from public, anon, authenticated;
revoke all on function private.r2_space_limit(uuid) from public, anon, authenticated;

-- 25 GB (decimal, as the admin sets it) unless the owner has an override. A removed override no
-- longer counts (it did): its owner is back on the defaults, as for the number of spaces.
create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce(pilot.max_space_bytes, 25000000000)
    from public.teams team
    left join public.storage_r2_pilots pilot on pilot.user_id = team.owner_id and pilot.removed_at is null
    where team.id = p_team and team.storage_backend = 'r2'), 0);
$$;

create or replace function public.service_create_r2_space(p_actor uuid, p_name text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  normalized_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  existing uuid;
  created_id uuid;
  root_id uuid;
  pilot boolean;
  bind_id uuid;
begin
  if p_actor is null or not private.team_profile_active(p_actor) then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- One creation at a time per person, so a retry racing its own first attempt waits for it.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('space-create:' || p_actor::text, 0));

  select request.team_id into existing
  from private.space_create_requests request
  join public.teams team on team.id = request.team_id and team.status = 'active'
  where request.actor_id = p_actor and request.idempotency_key = p_idempotency_key;
  if existing is not null then
    return private.space_created_snapshot(existing, p_actor);
  end if;

  pilot := private.is_storage_r2_pilot_user(p_actor);
  if not pilot then
    -- create_team's rule (034): a space of one's own takes a tariff of one's own, or an admin.
    perform private.claim_space_tariffs(p_actor);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_actor::text, 0));
    select tariff.id into bind_id
    from public.space_tariffs as tariff
    where tariff.owner_id = p_actor
      and tariff.team_id is null
      and tariff.revoked_at is null
      and tariff.ends_on >= private.kyiv_today()
    order by tariff.ends_on, tariff.created_at
    limit 1
    for update;
    if bind_id is null and not exists (select 1 from public.admin_users a where a.user_id = p_actor) then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
  end if;
  if char_length(normalized_name) not between 1 and 120 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The same rule as create_team: no two of your own active spaces share a name.
  if exists (
    select 1
    from public.team_members member
    join public.teams team on team.id = member.team_id
    where member.user_id = p_actor
      and member.status = 'active'
      and team.status = 'active'
      and lower(btrim(team.name)) = lower(normalized_name)
  ) then
    raise exception 'NAME_CONFLICT' using errcode = '23505';
  end if;

  insert into public.teams (name, owner_id, storage_backend, storage_pilot)
  values (normalized_name, p_actor, 'r2', pilot)
  returning id into created_id;
  insert into public.team_members (team_id, user_id, base_role)
  values (created_id, p_actor, 'admin');
  insert into public.team_materials (team_id, name, kind)
  values (created_id, normalized_name, 'folder')
  returning id into root_id;
  update public.teams set storage_root_material_id = root_id where id = created_id;
  insert into private.space_create_requests (actor_id, idempotency_key, team_id)
  values (p_actor, p_idempotency_key, created_id);
  if bind_id is not null then
    update public.space_tariffs as tariff
       set team_id = created_id, bound_at = clock_timestamp(), updated_at = clock_timestamp()
     where tariff.id = bind_id;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (bind_id, created_id, p_actor, 'bound', jsonb_build_object('teamId', created_id));
  end if;

  perform private.record_team_audit(
    created_id, p_actor, 'team.created',
    jsonb_build_object('material_id', root_id, 'state', 'r2'), 'succeeded', null);
  return private.space_created_snapshot(created_id, p_actor);
end;
$$;

create function public.service_create_r2_space_v2(p_actor uuid, p_name text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_actor is null or not private.team_profile_active(p_actor) then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The lock service_create_r2_space takes (re-entrant here): two creations of one person, or a
  -- creation and a transfer to them, cannot both see room for one more.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('space-create:' || p_actor::text, 0));
  if not exists (
    select 1 from private.space_create_requests request
    join public.teams team on team.id = request.team_id and team.status = 'active'
    where request.actor_id = p_actor and request.idempotency_key = p_idempotency_key
  ) and private.r2_spaces_owned(p_actor) >= private.r2_space_limit(p_actor) then
    raise exception 'SPACE_LIMIT_REACHED';
  end if;
  return public.service_create_r2_space(p_actor, p_name, p_idempotency_key);
end;
$$;
revoke all on function public.service_create_r2_space_v2(uuid, text, text) from public, anon, authenticated;
grant execute on function public.service_create_r2_space_v2(uuid, text, text) to service_role;

create function public.storage_r2_space_allowance() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is not null and private.team_profile_active(auth.uid()) then
    jsonb_build_object('maxSpaces', private.r2_space_limit(auth.uid()),
                       'ownedSpaces', private.r2_spaces_owned(auth.uid())) end;
$$;
revoke all on function public.storage_r2_space_allowance() from public, anon;
grant execute on function public.storage_r2_space_allowance() to authenticated;

-- transfer_ownership: after the new owner is found among the members.
do $migration$
declare
  d text;
  find text;
begin
  select pg_get_functiondef('public.transfer_ownership(uuid,uuid,text)'::regprocedure) into d;
  find := $f$    and member.user_id = p_to_user
    and member.status = 'active'
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
$f$;
  if (length(d) - length(replace(d, find, ''))) / length(find) <> 1 then
    raise exception 'transfer_ownership: the new owner''s check is not where 20261229400000 expects it';
  end if;
  d := replace(d, find, find || $r$
  -- 20261229400000: an R2 space goes only to someone with room for one more.
  if private.space_is_r2(p_team) then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('space-create:' || p_to_user::text, 0));
    if private.r2_spaces_owned(p_to_user) >= private.r2_space_limit(p_to_user) then
      raise exception 'SPACE_LIMIT_REACHED';
    end if;
  end if;
$r$);
  execute d;
end
$migration$;

-- Admin: the number of spaces beside the size of each.
drop function public.admin_add_storage_r2_pilot(text, bigint);
create function public.admin_add_storage_r2_pilot(p_email text, p_max_bytes bigint, p_max_spaces integer default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_target uuid;
  v_existing public.storage_r2_pilots%rowtype;
  v_spaces smallint;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_max_bytes is null or p_max_bytes <= 0 or p_max_bytes > 10995116277760
     or (p_max_spaces is not null and p_max_spaces not between 1 and 50) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select u.id into v_target from auth.users u
   where lower(u.email) = lower(btrim(coalesce(p_email, ''))) limit 1;
  if v_target is null then
    raise exception 'STORAGE_R2_PILOT_UNKNOWN_EMAIL' using errcode = 'P0002';
  end if;
  select * into v_existing from public.storage_r2_pilots where user_id = v_target for update;
  v_spaces := coalesce(p_max_spaces, v_existing.max_spaces, 1);
  insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces, added_by)
  values (v_target, p_max_bytes, v_spaces, auth.uid())
  on conflict (user_id) do update set max_space_bytes = excluded.max_space_bytes,
    max_spaces = excluded.max_spaces, added_by = excluded.added_by, removed_at = null,
    added_at = case when public.storage_r2_pilots.removed_at is null then public.storage_r2_pilots.added_at else now() end;
  insert into private.storage_r2_pilot_events (actor_id, user_id, action, max_space_bytes, max_spaces)
  values (auth.uid(), v_target, case when v_existing.user_id is null or v_existing.removed_at is not null then 'add' else 'update' end,
    p_max_bytes, v_spaces);
  return v_target;
end;
$$;
revoke all on function public.admin_add_storage_r2_pilot(text, bigint, integer) from public, anon;
grant execute on function public.admin_add_storage_r2_pilot(text, bigint, integer) to authenticated;

drop function public.admin_list_storage_r2_pilots();
create function public.admin_list_storage_r2_pilots()
returns table(user_id uuid, email text, max_space_bytes text, added_at timestamptz, removed_at timestamptz,
  max_spaces integer, owned_spaces integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select p.user_id, u.email::text, p.max_space_bytes::text, p.added_at, p.removed_at,
         p.max_spaces::integer, private.r2_spaces_owned(p.user_id)
  from public.storage_r2_pilots p
  join auth.users u on u.id = p.user_id
  order by p.added_at;
end;
$$;
revoke all on function public.admin_list_storage_r2_pilots() from public, anon;
grant execute on function public.admin_list_storage_r2_pilots() to authenticated;

commit;
