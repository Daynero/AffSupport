-- The people of a «Team» plan, after the review of 20270430100000.
--
-- * A space made for a place is the place's alone: it gives its owner no allowance, and off the team it is
--   closed like any space without a plan, and is not counted among the spaces its owner may have.
--   One left like that is taken again while its files fit into the place; three at most are left behind.
-- * Who said yes and was short of room comes in when the head gives it only while the space is still theirs.
-- * As many people work in the space of the head as its plan was bought for, until the head says fewer; a plan
--   that stays says it itself.
-- * What a space will be off the team is told in one place, to the person and to the head.
-- * The journal of the head's space does not tell the address of somebody who has not come.
--
-- Functions, and one column that may be empty now. Reverse: supabase/rollback/20270430110000_team_people_places.sql.

set local lock_timeout = '250ms';

-- Never waits with the reads of the teams behind it: takes the table at once, or tries again.
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table private.crew_spaces in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '5s';

-- Empty while the head has said nothing. What stands there is the number 20270430100000 wrote by itself.
alter table private.crew_spaces alter column own_members drop not null, alter column own_members drop default;
update private.crew_spaces as c set own_members = null where c.own_members = 50;

-- The space a person said yes with, while their yes still holds: live, theirs, and in no team.
create function private.crew_waiting(p_place uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from private.crew_shares as s
    join public.teams as t on t.id = s.wants_id and t.status = 'active' and private.space_is_r2(t.id)
   where s.id = p_place and s.team_id is null
     and lower(private.team_confirmed_email(t.owner_id)::text) = s.email
     and private.space_home(t.id) is null;
$$;

-- What a space will be off the team. «plan»: on its own plan, with its days; «room»: open, with that much
-- room; «closes»: nobody opens it until it has a plan, and its files are kept. The last days a plan is
-- forgiven are no plan to come back to.
create function private.crew_back(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('bytes', private.space_own_capacity_bytes(t.id), 'days', own.days, 'kind', case
      when t.storage_pilot and not private.is_storage_r2_pilot_user(t.owner_id) then 'closes'
      when own.team_id = t.id and own.days > 0 then 'plan'
      when t.storage_pilot
        or exists (select 1 from public.admin_users as a where a.user_id = t.owner_id)
        or (private.tariff_legacy_rule_enabled() and private.team_legacy_open(t.id))
        -- The plan of it holds another space of the owner in a team.
        or exists (select 1 from private.crew_shares as o
                    where o.plan_id = t.id and o.held_from is not null and private.crew_days_stand(o.home_id)) then 'room'
      else 'closes' end)
    from public.teams as t
    left join private.crew_shares as s on s.team_id = t.id
    left join lateral (
      select plan.team_id, plan.ends_on + private.crew_stood(plan.team_id, private.tariff_now()) - private.kyiv_today() as days
        from private.team_current_tariff(coalesce(s.plan_id, t.id), private.tariff_now()) as plan
       where plan.revoked_at is null or plan.revoked_at > private.tariff_now()) as own on true
   where t.id = p_team;
$$;

-- The spaces made for the places of a person that no team holds now, and that have had no plan of their own.
create function private.crew_left(p_user uuid) returns table (team_id uuid, used_gb integer)
language sql stable security definer set search_path = '' as $$
  select t.id, b.used_gb
    from public.teams as t cross join lateral private.crew_brings(t.id) as b
   where t.owner_id = p_user and t.status = 'active' and not t.storage_pilot and private.space_home(t.id) is null
     and exists (select 1 from private.space_create_requests as r
                  where r.team_id = t.id and r.actor_id = p_user and starts_with(r.idempotency_key, 'crew-place-'))
     and not exists (select 1 from public.space_tariffs as own where own.team_id = t.id);
$$;

-- How many spaces a person has of those Soty lets them have. Closed since a team let it go, one is not among them.
create or replace function private.r2_spaces_owned(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.teams as t
   where t.owner_id = p_user and t.storage_backend = 'r2' and t.status = 'active'
     and (private.team_workspace_allowed(t.id)
       or t.id not in (select l.team_id from private.crew_left(p_user) as l));
$$;

-- Not counted, they could be brought back from the trash without end: here too there are three at most.
do $restore$
declare
  d text := pg_get_functiondef('public.restore_space(uuid)'::regprocedure);
  was text := $t$if is_r2 and private.r2_spaces_owned(actor) >= private.r2_space_limit(actor) then$t$;
begin
  if array_length(string_to_array(d, was), 1) <> 2 then
    raise exception 'restore_space is not the body this migration knows';
  end if;
  execute replace(d, was, $t$if is_r2 and (private.r2_spaces_owned(actor) >= private.r2_space_limit(actor)
      or ((select count(*) from private.crew_left(actor)) >= 3
        and exists (select 1 from private.space_create_requests as r
                     where r.team_id = p_team and starts_with(r.idempotency_key, 'crew-place-')))) then$t$);
end
$restore$;

create or replace function private.team_seat_limit(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case
    when share.members is not null then share.members
    when own.seats is null then null
    when private.crew_leads(p_team) then (
      select case when private.crew_stays(p_team) then coalesce(c.own_members, greatest(50, least(1000, own.seats)))
                  else least(c.own_members, own.seats) end
        from private.crew_spaces as c where c.team_id = p_team)
    else own.seats end
    from (select private.team_own_seat_limit(p_team) as seats) as own
    left join (select s.members from private.crew_shares as s
                where s.team_id = p_team and s.held_from is not null) as share on true;
$$;

create or replace function public.crew_people(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  home uuid := private.space_home(p_team);
  lead record;
begin
  if me is null or not private.can(p_team, 'view', me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if coalesce(home, p_team) = p_team and private.crew_runs(p_team, me)
     and (home is not null or private.space_on_team(p_team)) then
    select * into lead from private.crew_lead(p_team);
    return jsonb_build_object('role', 'head', 'held', lead.held, 'until', lead.until,
      'stays', private.crew_stays(p_team),
      'personGb', (select plan.storage_gb_per_seat from public.tariff_plans as plan where plan.code = 'lead'),
      'pool', case when lead.held then (select to_jsonb(x) from private.crew_pool(p_team) as x) end,
      'free', case when lead.held then (select to_jsonb(x) from private.crew_free(p_team) as x) end,
      'places', (
        select jsonb_agg(x.place order by x.kind, x.name, x.id) from (
          select 0 as kind, lower(t.name) as name, t.id, jsonb_build_object('id', t.id, 'state', 'head',
                   'space', t.name, 'person', private.person_label(t.owner_id),
                   'gb', case when lead.held then private.crew_own_gb(t.id) end, 'usedGb', b.used_gb,
                   'members', private.team_seat_limit(t.id), 'people', b.people,
                   'mostMembers', case when private.crew_stays(t.id) then 1000
                     else least(1000, private.team_own_seat_limit(t.id)) end) as place
            from public.teams as t cross join lateral private.crew_brings(t.id) as b where t.id = p_team
          union all
          select 1, lower(t.name), t.id, jsonb_build_object('id', t.id, 'state', 'in',
                   'space', t.name, 'person', private.person_label(t.owner_id),
                   'gb', s.gb, 'usedGb', b.used_gb, 'members', private.team_seat_limit(t.id), 'people', b.people,
                   -- Their days are theirs to know.
                   'back', private.crew_back(t.id) - 'days')
            from private.crew_spaces as c join public.teams as t on t.id = c.team_id
            left join private.crew_shares as s on s.team_id = t.id and s.held_from is not null
            cross join lateral private.crew_brings(t.id) as b
           where c.home_id = p_team and c.team_id <> p_team
          union all
          select 2, s.email, s.id, jsonb_build_object('id', s.id, 'state', 'waits', 'email', s.email,
                   'gb', s.gb, 'members', s.members,
                   -- They came with more than the place has: as much as is taken there.
                   'usedGb', (select b.used_gb from private.crew_waiting(s.id) as w(id)
                     cross join lateral private.crew_brings(w.id) as b where w.id is not null))
            from private.crew_shares as s where s.home_id = p_team and s.team_id is null) as x));
  end if;
  return coalesce((
    select jsonb_build_object('role', 'joined', 'person', private.person_label(coalesce(private.pool_manager(h.id), h.owner_id)),
        'held', s.held_from is not null, 'gb', case when s.held_from is not null then s.gb end, 'usedGb', b.used_gb,
        'back', private.crew_back(p_team))
      from private.crew_spaces as c
      join public.teams as t on t.id = c.team_id and t.owner_id = me
      join public.teams as h on h.id = c.home_id
      left join private.crew_shares as s on s.team_id = c.team_id
      cross join lateral private.crew_brings(c.team_id) as b
     where c.team_id = p_team and c.home_id <> p_team), jsonb_build_object('role', 'none'));
end;
$$;

create or replace function private.crew_give(p_home uuid, p_place uuid, p_gb integer, p_members integer, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  place private.crew_shares%rowtype;
  had integer;
  worked integer;
  room integer;
  has record;
  address text := lower(btrim(p_email));
begin
  if p_gb not between 0 and 100000 or p_members not between 1 and 1000
     or address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(address) > 320 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.crew_lock(p_home, p_home);
  select * into place from private.crew_shares as s
   where s.home_id = p_home and p_place in (s.id, s.team_id) for update;
  if place.id is null and p_place is distinct from p_home then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_place <> p_home and place.team_id is not null then
    perform private.crew_lock_space(place.team_id);
  end if;
  if not (select lead.held from private.crew_lead(p_home) as lead) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if p_place = p_home then perform private.crew_begin(p_home, me); end if;
  select case when p_place = p_home then private.crew_own_gb(p_home) else place.gb end,
         case when p_place = p_home
              then (select coalesce(c.own_members, 1000) from private.crew_spaces as c where c.team_id = p_home)
              else place.members end into had, worked;
  select * into has from private.crew_brings(case when p_place = p_home then p_home else place.team_id end);
  select greatest(0, free.gb) into room from private.crew_free(p_home) as free;
  if p_gb > had + room then raise exception 'CREW_NO_ROOM' using errcode = 'PT409'; end if;
  if (p_gb < had and p_gb < has.used_gb) or (p_members < worked and p_members < has.people) then
    raise exception 'CREW_SHARE_IN_USE' using errcode = 'PT409';
  end if;
  -- As many as its plan was bought for; a plan that stays says it itself.
  if p_place = p_home and not private.crew_stays(p_home) and p_members > private.team_own_seat_limit(p_home) then
    raise exception 'CREW_NO_SEATS' using errcode = 'PT409';
  end if;
  if address is not null and address is distinct from place.email then
    if place.id is null or place.team_id is not null then
      raise exception 'WRONG_STATE' using errcode = 'PT409';
    end if;
    if exists (select 1 from private.crew_shares as s
                where s.home_id = p_home and s.email = address and s.team_id is null and s.id <> place.id) then
      raise exception 'CREW_ASKED' using errcode = 'PT409';
    end if;
  end if;
  if p_place = p_home then
    update private.crew_spaces as c set own_gb = coalesce(p_gb, had), own_members = coalesce(p_members, c.own_members)
     where c.team_id = p_home;
  else
    update private.crew_shares as s
       set gb = coalesce(p_gb, s.gb), members = coalesce(p_members, s.members), email = coalesce(address, s.email),
           wants_id = case when address is distinct from place.email and address is not null then null else s.wants_id end
     where s.id = place.id returning * into place;
  end if;
  if p_gb <> had then
    -- Of somebody who has not come there is nothing to call them by but the address, and that is not told.
    perform private.record_team_audit(p_home, me, 'crew.share', jsonb_strip_nulls(jsonb_build_object(
      'note', (select left(t.name, 120) from public.teams as t
                where t.id = case when p_place = p_home then p_home else place.team_id end),
      'from', had::text, 'to', p_gb::text)), 'succeeded', null);
  end if;
  -- The person has said yes already, and was short of room only. Behind the locks: since then the space may
  -- have been deleted, given to somebody else, or taken into another team.
  if place.wants_id is not null then
    perform private.crew_lock_space(place.wants_id);
    if private.crew_waiting(place.id) is null then
      update private.crew_shares as s set wants_id = null where s.id = place.id;
    elsif place.gb >= (select b.used_gb from private.crew_brings(place.wants_id) as b) then
      perform private.crew_enter(place.id, place.wants_id, me);
    end if;
  end if;
end;
$$;

-- A space for whoever comes without one, or wants another for this team. The same press twice is one space,
-- and so is the next invitation while no team holds it and the place has room for its files: the emptiest one.
-- With three left behind no more are made. Nobody's allowance is touched: the place gives the room.
create or replace function private.crew_new_space(p_user uuid, p_place uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  key text := 'crew-place-' || replace(p_place::text, '-', '');
  label text := coalesce(nullif(btrim(left(regexp_replace(private.person_label(p_user), '\s+', ' ', 'g'), 100)), ''), 'Soty');
  named text;
  made uuid;
  root uuid;
begin
  if not private.team_profile_active(p_user) then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('space-create:' || p_user::text, 0));
  select l.team_id into made from private.crew_left(p_user) as l
   where l.used_gb <= (select s.gb from private.crew_shares as s where s.id = p_place)
      or (select count(*) from private.crew_left(p_user)) >= 3
   order by l.used_gb, l.team_id limit 1;
  if made is not null then return made; end if;
  made := private.create_guest_space(p_user);
  if made is not null then return made; end if;
  for n in 1 .. 50 loop
    named := label || case when n > 1 then ' ' || n else '' end;
    exit when not exists (
      select 1 from public.team_members as m join public.teams as t on t.id = m.team_id
       where m.user_id = p_user and m.status = 'active' and t.status = 'active'
         and lower(btrim(t.name)) = lower(named));
  end loop;
  insert into public.teams (name, owner_id, storage_backend, storage_pilot) values (named, p_user, 'r2', false)
  returning id into made;
  insert into public.team_members (team_id, user_id, base_role) values (made, p_user, 'admin');
  insert into public.team_materials (team_id, name, kind) values (made, named, 'folder') returning id into root;
  update public.teams as t set storage_root_material_id = root where t.id = made;
  insert into private.space_create_requests (actor_id, idempotency_key, team_id) values (p_user, key, made);
  perform private.record_team_audit(made, p_user, 'team.created',
    jsonb_build_object('material_id', root, 'state', 'r2'), 'succeeded', null);
  return made;
end;
$$;

create or replace function public.crew_accept(p_ask uuid, p_team uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  home uuid;
  mine uuid := p_team;
  label text;
  came text;
begin
  -- Two pages of one person go one after the other: the second finds what the first has done.
  perform pg_advisory_xact_lock(hashtextextended('space-create:' || me::text, 0));
  home := private.crew_ask_of(p_ask);
  if home is null then
    -- The same press again.
    select t.id into mine from private.crew_shares as s join public.teams as t on t.id = s.team_id
     where s.id = p_ask and t.owner_id = me;
    if mine is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    return jsonb_build_object('state', 'in', 'team', mine);
  end if;
  mine := coalesce(mine, private.crew_new_space(me, p_ask));
  if not exists (select 1 from public.teams as t where t.id = mine and t.owner_id = me and t.status = 'active') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- In the order everybody takes them, the space of the head first: only then is this one renamed.
  perform private.crew_lock(home, mine);
  -- Given room while the locks were waited for, they are in already.
  if exists (select 1 from private.crew_shares as s join public.teams as t on t.id = s.team_id and t.owner_id = me
              where s.id = p_ask and s.team_id = mine) then
    return jsonb_build_object('state', 'in', 'team', mine);
  end if;
  label := left(private.person_label(me), 120);
  if label <> '' and exists (
      select 1 from private.guest_spaces as g join public.teams as t on t.id = g.team_id
        join private.guest_space_settings as s on s.singleton
       where g.team_id = mine and t.name = s.space_name)
     and not exists (
      select 1 from public.team_members as m join public.teams as t on t.id = m.team_id
       where m.user_id = me and m.status = 'active' and t.status = 'active' and t.id <> mine
         and lower(btrim(t.name)) = lower(label)) then
    update public.teams as t set name = label where t.id = mine;
  end if;
  came := private.crew_enter(p_ask, mine, me);
  -- The head may have written another address while the locks were waited for, or the space gone to another person.
  if not exists (select 1 from private.crew_shares as s join public.teams as t on t.id = mine and t.owner_id = me
                  where s.id = p_ask and s.email = lower(private.team_confirmed_email(me)::text)) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('state', came, 'team', mine);
end;
$$;

revoke all on function private.crew_left(uuid) from public, anon, authenticated, service_role;
revoke all on function private.crew_waiting(uuid) from public, anon, authenticated, service_role;
revoke all on function private.crew_back(uuid) from public, anon, authenticated, service_role;
