-- Takes 20270430110000 back: the functions as 20270430100000 left them, with what the review found in them.
-- A space made meanwhile stays as it is. Run it before 20270430100000_team_people.sql.
begin;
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

update private.crew_spaces as c set own_members = 50 where c.own_members is null;
alter table private.crew_spaces alter column own_members set default 50, alter column own_members set not null;

create or replace function private.r2_spaces_owned(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.teams t
  where t.owner_id = p_user and t.storage_backend = 'r2' and t.status = 'active';
$$;

do $restore$
declare
  d text := pg_get_functiondef('public.restore_space(uuid)'::regprocedure);
  was text := $t$if is_r2 and (private.r2_spaces_owned(actor) >= private.r2_space_limit(actor)
      or ((select count(*) from private.crew_left(actor)) >= 3
        and exists (select 1 from private.space_create_requests as r
                     where r.team_id = p_team and starts_with(r.idempotency_key, 'crew-place-')))) then$t$;
begin
  if array_length(string_to_array(d, was), 1) <> 2 then
    raise exception 'restore_space is not the body 20270430110000 left';
  end if;
  execute replace(d, was, $t$if is_r2 and private.r2_spaces_owned(actor) >= private.r2_space_limit(actor) then$t$);
end
$restore$;

create or replace function private.team_seat_limit(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case
    when share.members is not null then share.members
    when own.seats is null then null
    when private.crew_leads(p_team) then (select c.own_members from private.crew_spaces as c where c.team_id = p_team)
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
                   'members', private.team_seat_limit(t.id), 'people', b.people) as place
            from public.teams as t cross join lateral private.crew_brings(t.id) as b where t.id = p_team
          union all
          select 1, lower(t.name), t.id, jsonb_build_object('id', t.id, 'state', 'in',
                   'space', t.name, 'person', private.person_label(t.owner_id),
                   'gb', s.gb, 'usedGb', b.used_gb, 'members', private.team_seat_limit(t.id), 'people', b.people)
            from private.crew_spaces as c join public.teams as t on t.id = c.team_id
            left join private.crew_shares as s on s.team_id = t.id and s.held_from is not null
            cross join lateral private.crew_brings(t.id) as b
           where c.home_id = p_team and c.team_id <> p_team
          union all
          select 2, s.email, s.id, jsonb_build_object('id', s.id, 'state', 'waits', 'email', s.email,
                   'gb', s.gb, 'members', s.members,
                   -- They came with more than the place has: as much as is taken there.
                   'usedGb', (select b.used_gb from private.crew_brings(s.wants_id) as b where s.wants_id is not null))
            from private.crew_shares as s where s.home_id = p_team and s.team_id is null) as x));
  end if;
  return coalesce((
    select jsonb_build_object('role', 'joined', 'person', private.person_label(coalesce(private.pool_manager(h.id), h.owner_id)),
        'held', s.held_from is not null, 'gb', case when s.held_from is not null then s.gb end, 'usedGb', b.used_gb,
        -- Off the team: the days of the plan of its own, or none and the room there is without one.
        'back', (select jsonb_build_object('bytes', private.space_own_capacity_bytes(p_team),
                   'days', case when (own.revoked_at is null or own.revoked_at > private.tariff_now())
                     then own.ends_on + private.crew_stood(own.team_id, private.tariff_now()) - private.kyiv_today() end)
                   from (select 1) as one
                   left join lateral private.team_current_tariff(coalesce(s.plan_id, p_team), private.tariff_now()) as own on true))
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
         case when p_place = p_home then (select c.own_members from private.crew_spaces as c where c.team_id = p_home)
              else place.members end into had, worked;
  select * into has from private.crew_brings(case when p_place = p_home then p_home else place.team_id end);
  select greatest(0, free.gb) into room from private.crew_free(p_home) as free;
  if p_gb > had + room then raise exception 'CREW_NO_ROOM' using errcode = 'PT409'; end if;
  if (p_gb < had and p_gb < has.used_gb) or (p_members < worked and p_members < has.people) then
    raise exception 'CREW_SHARE_IN_USE' using errcode = 'PT409';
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
    update private.crew_spaces as c set own_gb = coalesce(p_gb, had), own_members = coalesce(p_members, worked)
     where c.team_id = p_home;
  else
    update private.crew_shares as s
       set gb = coalesce(p_gb, s.gb), members = coalesce(p_members, s.members), email = coalesce(address, s.email),
           wants_id = case when address is distinct from place.email and address is not null then null else s.wants_id end
     where s.id = place.id returning * into place;
  end if;
  if p_gb <> had then
    perform private.record_team_audit(p_home, me, 'crew.share', jsonb_build_object(
      'note', case when place.id is not null and place.team_id is null then left(place.email, 120)
                   else (select left(t.name, 120) from public.teams as t where t.id = coalesce(place.team_id, p_home)) end,
      'from', had::text, 'to', p_gb::text), 'succeeded', null);
  end if;
  -- The person has said yes already, and was short of room only.
  if place.wants_id is not null and private.space_home(place.wants_id) is null
     and place.gb >= (select b.used_gb from private.crew_brings(place.wants_id) as b) then
    perform private.crew_enter(place.id, place.wants_id, me);
  end if;
end;
$$;

create or replace function private.crew_new_space(p_user uuid, p_place uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  settings private.guest_space_settings%rowtype;
  key text := 'crew-place-' || replace(p_place::text, '-', '');
  label text := coalesce(nullif(left(private.person_label(p_user), 100), ''), 'Soty');
  named text;
  made uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('space-create:' || p_user::text, 0));
  select r.team_id into made from private.space_create_requests as r
    join public.teams as t on t.id = r.team_id and t.status = 'active'
   where r.actor_id = p_user and r.idempotency_key = key;
  if made is not null then return made; end if;
  made := private.create_guest_space(p_user);
  if made is not null then return made; end if;
  if not private.is_storage_r2_pilot_user(p_user) then
    select * into settings from private.guest_space_settings as g where g.singleton;
    insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces, added_by)
    values (p_user, settings.space_bytes, 1, null)
    on conflict (user_id) do update set removed_at = null, max_space_bytes = excluded.max_space_bytes;
  end if;
  for n in 1 .. 50 loop
    named := label || case when n > 1 then ' ' || n else '' end;
    exit when not exists (
      select 1 from public.team_members as m join public.teams as t on t.id = m.team_id
       where m.user_id = p_user and m.status = 'active' and t.status = 'active'
         and lower(btrim(t.name)) = lower(named));
  end loop;
  perform public.service_create_r2_space(p_user, named, key);
  return (select r.team_id from private.space_create_requests as r where r.actor_id = p_user and r.idempotency_key = key);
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
  -- The head may have written another address while the locks were waited for.
  if not exists (select 1 from private.crew_shares as s
                  where s.id = p_ask and s.email = lower(private.team_confirmed_email(me)::text)) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('state', came, 'team', mine);
end;
$$;

drop function private.crew_waiting(uuid);
drop function private.crew_left(uuid);
drop function private.crew_back(uuid);
commit;
