-- A «Team» plan is people and gigabytes, and the owner of Soty has one that does not end.
--
-- * One row of private.crew_shares is one place of the plan: a person with one space, from the invitation
--   to the last day in the team. It holds gigabytes, and how many may work in that space; those who work
--   there take no places and get no cells of the team.
-- * An invitation is the same row before the person came. It waits until it is taken back.
-- * The head has a row like everybody: what is given to nobody is free, and nobody's.
-- * private.crew_standing marks a plan that stays: neither the calendar, nor the trial, nor closed payments
--   end it. How many people and gigabytes it has is written in the plan and nowhere else.
-- * A plan whose days stand is a live plan to whatever asks, past the last day it was bought for.
--
-- private.crew_shares is made anew and private.crew_asks is left without a reader: both must be empty.
-- Reverse: supabase/rollback/20270430100000_team_people.sql.

set local lock_timeout = '250ms';

do $locks$
begin
  for attempt in 1..200 loop
    begin
      -- What is made anew or gets a column is locked whole at once: a lock made stronger later would wait
      -- with every read of the spaces behind it.
      lock table public.teams, private.crew_spaces, private.crew_shares in access exclusive mode nowait;
      lock table public.space_tariffs, private.billing_trials, private.crew_asks
        in share row exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '5s';

do $empty$
begin
  if exists (select 1 from private.crew_shares) or exists (select 1 from private.crew_asks) then
    raise exception 'CREW_TABLES_IN_USE';
  end if;
end
$empty$;

-- Places ------------------------------------------------------------------------------------------

drop table private.crew_shares;
create table private.crew_shares (
  id uuid primary key default gen_random_uuid(),
  home_id uuid not null references public.teams (id) on delete cascade,
  -- Null while the person has not come.
  team_id uuid unique references public.teams (id) on delete cascade,
  email text check (email = lower(btrim(email)) and char_length(email) between 3 and 320),
  gb integer not null check (gb between 0 and 100000),
  -- How many may work in the space. No part of the plan and of its price.
  members integer not null default 50 check (members between 1 and 1000),
  -- The first day whose own days are not given back yet. Null: the space is on its own plan, and the
  -- numbers are what the head gave it last.
  held_from date,
  -- The old space of the same owner on which the plan that stands lies. Null: on this one.
  plan_id uuid references public.teams (id) on delete set null,
  -- The space the person came with, while more is taken in it than the place has.
  wants_id uuid references public.teams (id) on delete set null,
  asked_by uuid,
  created_at timestamptz not null default now(),
  check (team_id <> home_id and plan_id <> team_id),
  check (team_id is not null or (email is not null and held_from is null and plan_id is null))
);
create index crew_shares_home_idx on private.crew_shares (home_id);
create unique index crew_shares_plan_idx on private.crew_shares (plan_id) where held_from is not null;
create unique index crew_shares_waits_idx on private.crew_shares (home_id, email) where team_id is null;
alter table private.crew_shares enable row level security;
revoke all on private.crew_shares from public, anon, authenticated, service_role;

-- What the head keeps for the space of its own, and whether the person is still to be told where they are.
alter table private.crew_spaces add column own_gb integer check (own_gb between 0 and 100000);
alter table private.crew_spaces add column own_members integer not null default 50
  check (own_members between 1 and 1000);
alter table private.crew_spaces add column tell boolean not null default false;

create table private.crew_standing (
  home_id uuid primary key references public.teams (id) on delete cascade,
  tariff_id uuid not null unique references public.space_tariffs (id) on delete cascade,
  began_at timestamptz not null default now()
);
alter table private.crew_standing enable row level security;
alter table private.crew_standing force row level security;
revoke all on table private.crew_standing from public, anon, authenticated, service_role;

create function private.crew_stays(p_home uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.crew_standing as s where s.home_id = p_home);
$$;

-- Whether the days of their own plans stand while people are in this team.
create function private.crew_days_stand(p_home uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.crew_stays(p_home)
      or coalesce((select b.crew_days_stand from private.billing_settings as b where b.id), false);
$$;

create or replace function private.crew_open(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.crew_shares as s
     where s.held_from is not null
       and (s.team_id = p_team or (s.plan_id = p_team and private.crew_days_stand(s.home_id))));
$$;

create or replace function private.crew_stands(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.crew_shares as s
     where s.team_id = private.crew_plan_of(p_team) and private.crew_days_stand(s.home_id));
$$;

-- The numbers -------------------------------------------------------------------------------------

drop function private.crew_pool(uuid);
drop function private.crew_free(uuid);
drop function private.crew_brings(uuid);

create function private.crew_pool(p_home uuid, out gb integer, out people integer)
language sql stable security definer set search_path = '' as $$
  select floor(private.space_own_capacity_bytes(p_home) / 1000000000.0)::integer,
         coalesce((
           select least(plan.base_seats + t.extra_seats, later_plan.base_seats + later.extra_seats)
             from private.team_current_tariff(p_home, private.tariff_now()) as t
             join public.tariff_plans as plan on plan.code = t.plan_code
             left join private.billing_scheduled as later on later.tariff_id = t.id
             left join public.tariff_plans as later_plan on later_plan.code = later.plan_code), 0);
$$;

-- What a space comes with: the room it has, the room it takes, and who works there.
create function private.crew_brings(p_team uuid, out gb integer, out used_gb integer, out people integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  used_gb := ceil(private.space_used_bytes(p_team) / 1000000000.0);
  people := private.team_seats_used(p_team);
  gb := greatest(used_gb, ceil(private.space_own_capacity_bytes(p_team) / 1000000000.0)::integer);
end;
$$;

-- Whether the space is the head's, and there is a plan to share.
create function private.crew_leads(p_team uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.crew_spaces as c where c.team_id = p_team and c.home_id = p_team) then
    return false;
  end if;
  return (select lead.held from private.crew_lead(p_team) as lead);
end;
$$;

-- What the head has for the space of its own: what it said, else as much as comes with one place.
create function private.crew_own_gb(p_home uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(ceil(private.space_used_bytes(p_home) / 1000000000.0)::integer,
    coalesce((select c.own_gb from private.crew_spaces as c where c.team_id = p_home),
      least((select plan.storage_gb_per_seat from public.tariff_plans as plan where plan.code = 'lead'),
            (select pool.gb from private.crew_pool(p_home) as pool))));
$$;

-- Given to nobody. Who has not come yet has the place already.
create function private.crew_free(p_home uuid, out gb integer, out people integer)
language sql stable security definer set search_path = '' as $$
  select pool.gb - private.crew_own_gb(p_home) - given.gb, pool.people - 1 - given.people
    from private.crew_pool(p_home) as pool
    cross join (select coalesce(sum(s.gb), 0)::integer as gb, count(*)::integer as people
                  from private.crew_shares as s where s.home_id = p_home) as given;
$$;

create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.gb * 1000000000::bigint from private.crew_shares as s
      where s.team_id = p_team and s.held_from is not null),
    case when private.crew_leads(p_team) then private.crew_own_gb(p_team) * 1000000000::bigint
         else private.space_own_capacity_bytes(p_team) end);
$$;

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

create or replace function private.team_buyer_limit(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when not private.crew_held(p_team) and not private.crew_leads(p_team)
              then private.team_own_buyer_limit(p_team) end;
$$;

-- `buyers` and `helpers` are for a page opened before this: a person is a buyer there.
create or replace function private.crew_needs(p_home uuid, p_teams uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('gb', sum(x.gb), 'people', count(*), 'buyers', count(*), 'helpers', 0)
    from (
      select case when private.crew_leads(p_home) then private.crew_own_gb(p_home) else b.gb end as gb
        from private.crew_brings(p_home) as b
      union all
      select s.gb from private.crew_shares as s where s.home_id = p_home and s.team_id is null
      union all
      select case when s.id is null then b.gb else greatest(s.gb, b.used_gb) end
        from (select c.team_id from private.crew_spaces as c where c.home_id = p_home
              union select u.id from unnest(p_teams) as u(id)) as asked(team_id)
        join public.teams as t on t.id = asked.team_id and t.status = 'active' and t.id <> p_home
             and private.space_is_r2(t.id)
        left join private.crew_shares as s on s.team_id = t.id and s.home_id = p_home
        cross join lateral private.crew_brings(t.id) as b) as x;
$$;

-- Who works in the space counts against its plan, unless a team is on the plan: that one is for places.
create function private.plan_people_used(p_team uuid, p_plan text) returns integer
language sql stable security definer set search_path = '' as $$
  select case when p_plan = 'lead' and exists (select 1 from private.crew_spaces as c where c.home_id = p_team)
              then 0 else private.team_seats_used(p_team) end;
$$;

create or replace function private.billing_people_fit(p_team uuid, p_people integer, p_buyers integer, p_plan text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_plan = 'lead' and exists (select 1 from private.crew_spaces as c where c.home_id = p_team)
              then (private.crew_needs(p_team, '{}') ->> 'people')::integer <= p_people
              else private.billing_people_fit(p_team, p_people, p_buyers) end;
$$;

create or replace function private.crew_refusal(p_home uuid, p_teams uuid[]) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  free record;
  come record;
begin
  if not (select lead.held from private.crew_lead(p_home) as lead) then
    return null;
  end if;
  select * into free from private.crew_free(p_home);
  select coalesce(sum(b.gb), 0) as gb, count(*) as people into come
    from (select distinct u.id from unnest(p_teams) as u(id)) as x
    cross join lateral private.crew_brings(x.id) as b
   where x.id <> p_home
     and not exists (select 1 from private.crew_spaces as c where c.team_id = x.id and c.home_id = p_home)
     -- Whose place is there already.
     and not exists (select 1 from private.crew_shares as s where s.team_id = x.id and s.home_id = p_home);
  return case when come.people > 0 and come.people > free.people then 'CREW_NO_SEATS'
              when come.gb > 0 and come.gb > free.gb then 'CREW_NO_ROOM' end;
end;
$$;

-- Coming and leaving ------------------------------------------------------------------------------

create function private.crew_begin(p_home uuid, p_actor uuid) returns void
language sql security definer set search_path = '' as $$
  insert into private.crew_spaces (team_id, home_id, plan_id, gives_inserts, gave_at, added_by)
  values (p_home, p_home, private.crew_plan(p_home), true, now(), p_actor)
  on conflict (team_id) do nothing;
$$;

-- The team is over with the last place in it.
create function private.crew_tidy(p_home uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.crew_stays(p_home)
     or exists (select 1 from private.crew_spaces as c where c.home_id = p_home and c.team_id <> p_home)
     or exists (select 1 from private.crew_shares as s where s.home_id = p_home and s.team_id is null) then
    return;
  end if;
  insert into private.crew_past as p (team_id, home_id, gave, until)
  select c.team_id, p_home, c.gives_inserts or coalesce(c.gave_until > now(), false), now() + private.crew_keeps()
    from private.crew_spaces as c where c.team_id = p_home and c.home_id = p_home
  on conflict (team_id, home_id) do update set gave = excluded.gave, until = excluded.until;
  delete from private.crew_spaces as c where c.team_id = p_home and c.home_id = p_home;
end;
$$;

create or replace function private.crew_drop(p_team uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  home uuid := private.space_home(p_team);
  gone uuid;
begin
  if home is null then return; end if;
  perform private.crew_lock(home, p_team);
  -- It may have left while the locks were waited for. The head goes with everybody.
  for gone in
    select c.team_id from private.crew_spaces as c
     where c.home_id = home and c.team_id <> home and p_team in (c.team_id, home)
     order by c.team_id
  loop
    insert into private.crew_past as p (team_id, home_id, gave, until)
    select c.team_id, home, c.gives_inserts or coalesce(c.gave_until > now(), false), now() + private.crew_keeps()
      from private.crew_spaces as c where c.team_id = gone
    on conflict (team_id, home_id) do update set gave = excluded.gave, until = excluded.until;
    delete from private.crew_spaces as c where c.team_id = gone;
    perform private.crew_told(home, gone, p_actor, 'crew.left');
  end loop;
  if p_team = home then
    delete from private.crew_shares as s where s.home_id = home and s.team_id is null;
  end if;
  perform private.crew_tidy(home);
  delete from private.crew_past as p where p.until < now();
end;
$$;

create or replace function private.crew_space_archived() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_drop(new.id, auth.uid());
  return null;
end;
$$;

-- Gives everyone in the team the head's plan, or lets them go when there is none.
create or replace function private.crew_sync(p_home uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  lead record;
  one record;
  ids uuid[];
  kinds text[];
  room bigint[];
  taken bigint[];
  was_held boolean;
  was_allowed boolean;
  plan uuid;
begin
  if not exists (select 1 from private.crew_shares as s where s.home_id = p_home)
     and not exists (select 1 from private.crew_spaces as c where c.home_id = p_home and c.team_id <> p_home) then
    return;
  end if;
  perform 1 from public.teams as t where t.id = p_home for update;
  select * into lead from private.crew_lead(p_home);

  for one in
    select s.team_id, s.held_from, exists (
        select 1 from private.crew_spaces as c where c.team_id = s.team_id and c.home_id = p_home) as stays
      from private.crew_shares as s where s.home_id = p_home and s.team_id is not null order by s.team_id
  loop
    if one.held_from is not null and not (one.stays and lead.held) then
      perform private.crew_lock_space(one.team_id);
      perform private.crew_let_go(one.team_id, lead.closes);
    end if;
    if not one.stays then
      delete from private.crew_shares as s where s.team_id = one.team_id;
    end if;
  end loop;
  if not lead.held then
    return;
  end if;

  for one in
    select c.team_id from private.crew_spaces as c
     where c.home_id = p_home and c.team_id <> p_home order by c.team_id
  loop
    perform private.crew_lock_space(one.team_id);
  end loop;
  -- Behind the locks: nothing is put into these spaces while their room is counted.
  select array_agg(x.id order by x.kind, x.id), array_agg(x.kind order by x.kind, x.id),
         array_agg(x.gb order by x.kind, x.id), array_agg(x.least order by x.kind, x.id)
    into ids, kinds, room, taken
    from (
      select 'head' as kind, c.team_id as id, private.crew_own_gb(p_home)::bigint as gb, b.used_gb::bigint as least
        from private.crew_spaces as c cross join lateral private.crew_brings(c.team_id) as b
       where c.team_id = p_home and c.home_id = p_home
      union all
      select 'in', c.team_id, (case when s.id is null then b.gb else greatest(s.gb, b.used_gb) end)::bigint,
             b.used_gb::bigint
        from private.crew_spaces as c
        left join private.crew_shares as s on s.team_id = c.team_id
        cross join lateral private.crew_brings(c.team_id) as b
       where c.home_id = p_home and c.team_id <> p_home
      union all
      select 'waits', s.id, s.gb::bigint, 0 from private.crew_shares as s
       where s.home_id = p_home and s.team_id is null) as x;
  -- As they are while the pool has room. Else each gives in proportion, never what is used.
  room := private.pool_fit(room, taken, (select pool.gb from private.crew_pool(p_home) as pool), true);

  for i in 1 .. cardinality(ids) loop
    if kinds[i] = 'head' then
      update private.crew_spaces as c set own_gb = room[i] where c.team_id = ids[i] and c.own_gb is distinct from room[i];
    elsif kinds[i] = 'waits' then
      update private.crew_shares as s set gb = room[i] where s.id = ids[i] and s.gb <> room[i];
    else
      was_held := private.crew_held(ids[i]);
      was_allowed := private.team_workspace_allowed(ids[i]);
      plan := null;
      if not was_held then
        -- It may be another one than on the day it joined: the head's plan was over for a while.
        plan := private.crew_plan(ids[i]);
        update private.crew_spaces as c set plan_id = plan
         where c.team_id = ids[i] and c.plan_id is distinct from plan;
      end if;
      insert into private.crew_shares as s (team_id, home_id, gb, members, held_from, plan_id)
      values (ids[i], p_home, room[i], greatest(50, private.team_seats_used(ids[i])), today, nullif(plan, ids[i]))
      on conflict (team_id) do update
         set home_id = excluded.home_id, gb = excluded.gb,
             members = greatest(s.members, private.team_seats_used(s.team_id)),
             held_from = coalesce(s.held_from, excluded.held_from),
             plan_id = case when s.held_from is null then excluded.plan_id else s.plan_id end
       where (s.home_id, s.gb) is distinct from (excluded.home_id, excluded.gb) or s.held_from is null;
      if not was_held then
        perform private.after_space_tariff_change(ids[i], was_allowed);
      end if;
    end if;
  end loop;
end;
$$;

-- Pairs of what stands there once and what takes its place, put in together.
create or replace function pg_temp.people_edit(p_function regprocedure, variadic p_pairs text[]) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. cardinality(p_pairs) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'TEAM_PEOPLE_PATCH_MISSING: % in %', left(p_pairs[i], 80), p_function;
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

do $edits$
begin
  -- A plan that stays is what is written in it, whatever else its owner was given by hand.
  perform pg_temp.people_edit('private.space_own_capacity_bytes(uuid)', $t$    select case
      when pilot.max_space_bytes is null$t$,
$t$    select case
      when private.crew_stays(team.id) then live.bytes
      when pilot.max_space_bytes is null$t$);
  perform pg_temp.people_edit('private.validate_commercial_tariff()',
    $t$private.team_seats_used(new.team_id)$t$, $t$private.plan_people_used(new.team_id, new.plan_code)$t$);
  perform pg_temp.people_edit('public.admin_update_space_tariff(uuid,text,date,integer,text,text)',
    $t$private.team_seats_used(previous.team_id)$t$, $t$private.plan_people_used(previous.team_id, plan.code)$t$);
  -- Neither the calendar, nor the trial, nor closed payments end it.
  perform pg_temp.people_edit('private.crew_lead(uuid)', $t$  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$,
$t$  if head.id is not null and private.crew_stays(p_home) then
    held := true;
    return;
  end if;
  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$);
  -- No last day is told of a plan that has none; and places are not told of as people of one space.
  perform pg_temp.people_edit('private.space_tariff_state(uuid,timestamptz)',
    $t$  select s.buyers + s.helpers into on_team from private.crew_shares as s$t$,
    $t$  select s.members into on_team from private.crew_shares as s$t$,
    $t$  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$,
$t$  if private.crew_stays(p_team)
     and not exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner) then
    return query select 'active'::text, tariff.id, 'lead'::text, private.team_seat_limit(p_team),
                        private.team_seats_used(p_team), null::date, null::timestamptz, null::timestamptz,
                        null::integer, legacy, private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$,
    -- Days that stand do not run out, however few they are.
    $t$case when remaining > 3 then 'active'$t$,
    $t$case when remaining > 3 or private.crew_stands(p_team) then 'active'$t$,
    $t$greatest(0, plan_seats - (
        select coalesce(sum(s.buyers + s.helpers), 0)::integer from private.crew_shares as s
         where s.home_id = p_team and s.held_from is not null))$t$,
$t$case
        when private.crew_leads(p_team) then private.team_seat_limit(p_team) else plan_seats end$t$);
  -- Nothing is sold over it, should payments open one day.
  perform pg_temp.people_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', $t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
$t$,
$t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null
    or private.crew_stays(p_team)) then
$t$);
  -- The page of paying has nothing to say of its last day either.
  perform pg_temp.people_edit('private.billing_subscription_json(public.space_tariffs)',
    $t$    'active', p_tariff.ends_on$t$,
    $t$    'stays', exists (select 1 from private.crew_standing as s where s.tariff_id = p_tariff.id),
    'active', p_tariff.ends_on$t$);
  -- The days of a plan stand by the team it is in, and not by the switch alone.
  perform pg_temp.people_edit('private.crew_rest(uuid,date)',
    $t$  if not (select b.crew_days_stand from private.billing_settings as b where b.id) then$t$,
    $t$  if not private.crew_days_stand((select s.home_id from private.crew_shares as s where s.team_id = joined)) then$t$);
  perform pg_temp.people_edit('private.team_tariff_json(uuid,uuid)',
    $t$'stands', b.crew_days_stand,$t$, $t$'stands', private.crew_days_stand(share.home_id),$t$,
    $t$case when b.crew_days_stand then share.held_from$t$,
    $t$case when private.crew_days_stand(share.home_id) then share.held_from$t$,
    -- The team is told of by the person who leads it, not by the name of their space.
    $t$jsonb_build_object('home', home.name, $t$,
    $t$jsonb_build_object('home', home.name,
          'head', private.person_label(coalesce(private.pool_manager(home.id), home.owner_id)), $t$,
    -- The old space a plan lies on: its last day moves while another space of the owner is in the team.
    $t$    'updaterPausedByTariff', exists ($t$,
    $t$    'waitsFor', case when is_owner and private.crew_stands(p_team) then (
      select t.name from public.teams as t where t.id = private.crew_plan_of(p_team) and t.id <> p_team) end,
    'updaterPausedByTariff', exists ($t$);
  -- And while they stand it is a live plan, past the last day it was bought for.
  perform pg_temp.people_edit('private.crew_plan_live(uuid,timestamptz)',
    $t$private.kyiv_day_end(t.ends_on + 3)$t$,
    $t$private.kyiv_day_end(t.ends_on + 3 + private.crew_stood(t.team_id, p_at))$t$);
  perform pg_temp.people_edit('private.space_on_team_at(uuid,timestamptz)',
    $t$private.kyiv_day_end(t.ends_on + 3)$t$,
    $t$private.kyiv_day_end(t.ends_on + 3 + private.crew_stood(t.team_id, p_at))$t$);
  perform pg_temp.people_edit('private.legacy_only_spaces()',
    $t$    and not exists (select 1 from public.admin_users as owner_admin$t$,
    $t$    and not private.crew_open(team.id)
    and not exists (select 1 from public.admin_users as owner_admin$t$);
  perform pg_temp.people_edit('public.get_space_removal_preview(uuid)',
    $t$    'tariff', exists ($t$, $t$    'tariff', private.crew_stands(p_team) or exists ($t$);
  -- Cells are for the person a place was given to. Who works in a space has those of the plan of its own
  -- while it stands: as many people as it was bought for, whoever came first.
  perform pg_temp.people_edit('private.ai_daily_grant(uuid)', $t$           and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or m.user_id is not null)
$t$,
$t$           and (private.tariff_now() < private.kyiv_day_end(t.ends_on + 3) or private.crew_stands(t.team_id))
           and plan.cells_per_seat is not null
           and case
             when t.owner_id = p_user then true
             when m.user_id is null or private.crew_leads(t.team_id) then false
             when private.crew_stands(t.team_id) then (
               select count(*) from public.team_members as o
                where o.team_id = t.team_id and o.status = 'active' and o.user_id is distinct from t.owner_id
                  and (o.joined_at, o.id) <= (m.joined_at, m.id)) < plan.base_seats + t.extra_seats
             else true end
$t$,
    $t$         select false, 'team',
                case when team.owner_id <> p_user and share.helpers > 0 and m.seat_kind = 'helper'
                          and m.base_role <> 'admin'
                     then least(plan.cells_per_seat, (select r.helper_cells from private.billing_price_rules as r))
                     else plan.cells_per_seat end
$t$,
$t$         select false, 'team', plan.cells_per_seat
$t$,
    $t$         left join public.team_members m
           on m.team_id = share.team_id and m.user_id = p_user and m.status = 'active'
         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
$t$,
$t$         where share.held_from is not null and team.owner_id = p_user
$t$);
  perform pg_temp.people_edit('private.crew_diagnosis(uuid)',
    $t$jsonb_build_object('gb', s.gb, 'buyers', s.buyers, 'helpers', s.helpers) end$t$,
    $t$jsonb_build_object('gb', s.gb, 'members', s.members) end$t$,
    $t$'uses', jsonb_build_object('gb', b.used_gb, 'buyers', b.used_buyers, 'people', b.people)$t$,
    $t$'uses', jsonb_build_object('gb', b.used_gb, 'people', b.people)$t$,
    $t$'days_stand', (select x.crew_days_stand from private.billing_settings as x where x.id)$t$,
    $t$'days_stand', private.crew_days_stand(c.home_id), 'stays', private.crew_stays(c.home_id)$t$,
    $t$'gb', x.gb, 'buyers', x.buyers, 'helpers', x.helpers)$t$, $t$'gb', x.gb, 'members', x.members)$t$,
    $t$      'needs', private.crew_needs(p_team, '{}'),
$t$, $t$      'needs', private.crew_needs(p_team, '{}'), 'own_gb', c.own_gb,
      'waits', (select count(*) from private.crew_shares as w where w.home_id = p_team and w.team_id is null),
$t$);
  -- Invitations are among the places now. A page opened before this wants a last day: there is none.
  perform pg_temp.people_edit('public.crew_overview(uuid)', $t$                 'until', a.created_at + interval '14 days') order by a.created_at desc, a.id), '[]'::jsonb)
          from private.crew_asks as a
         where a.home_id = p_team and a.created_at >= now() - interval '14 days'));$t$,
$t$                 'until', a.created_at + interval '10 years') order by a.created_at desc, a.id), '[]'::jsonb)
          from private.crew_shares as a where a.home_id = p_team and a.team_id is null));$t$,
    $t$'bySoty', c.added_by is distinct from me, 'since', c.joined_at)$t$,
    $t$'bySoty', c.added_by is distinct from me, 'since', c.joined_at, 'tell', c.tell)$t$);
  perform pg_temp.people_edit('private.task_cleanup_exempt_tables()', $t$    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
$t$,
$t$    ('private', 'crew_shares', 'id,home_id,team_id,email,plan_id,wants_id,asked_by', 'money and allowances'),
    ('private', 'crew_standing', 'home_id,tariff_id', 'money and allowances'),
$t$);
end
$edits$;

-- What the head does ------------------------------------------------------------------------------

-- One list for the head: the pool, what is free, and a row for everybody, the head and those who have not
-- come yet too. Whoever joined sees what they were given and what would be there without the team.
create function public.crew_people(p_team uuid) returns jsonb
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

-- The person comes into the place kept for them. «waits»: more is taken in the space than the place has.
create function private.crew_enter(p_place uuid, p_team uuid, p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  place private.crew_shares%rowtype;
begin
  select * into place from private.crew_shares as s where s.id = p_place;
  if place.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform private.crew_lock(place.home_id, p_team);
  -- It may have been taken back, or changed, while the locks were waited for.
  select * into place from private.crew_shares as s where s.id = p_place for update;
  if place.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if place.team_id is not null or place.home_id = p_team or private.space_home(p_team) is not null then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if (select lead.held from private.crew_lead(place.home_id) as lead)
     and place.gb < (select b.used_gb from private.crew_brings(p_team) as b) then
    update private.crew_shares as s set wants_id = p_team where s.id = p_place;
    return 'waits';
  end if;
  update private.crew_shares as s set team_id = p_team, wants_id = null where s.id = p_place;
  perform private.crew_put(place.home_id, p_team, p_actor);
  return 'in';
end;
$$;

-- What a place has. A place is told by its own number, by the space in it, or by the head's space.
create function private.crew_give(p_home uuid, p_place uuid, p_gb integer, p_members integer, p_email text) returns void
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

create function public.crew_place_set(p_home uuid, p_place uuid, p_gb integer default null,
  p_members integer default null, p_email text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_head(p_home);
  perform private.crew_give(p_home, p_place, p_gb, p_members, p_email);
  return public.crew_people(p_home);
end;
$$;

-- A place for a person who may not have an account yet. The same press twice is the same place.
create function public.crew_place_add(p_home uuid, p_email text, p_gb integer default 30) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(coalesce(p_email, '')));
  made uuid;
  free record;
begin
  perform private.crew_head(p_home);
  if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(address) > 320
     or p_gb is null or p_gb not between 0 and 100000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.crew_lock(p_home, p_home);
  select s.id into made from private.crew_shares as s
   where s.home_id = p_home and s.email = address and s.team_id is null;
  if made is not null then return made; end if;
  if address = (select private.team_confirmed_email(t.owner_id)::text from public.teams as t where t.id = p_home) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if (select lead.held from private.crew_lead(p_home) as lead) then
    select * into free from private.crew_free(p_home);
    if free.people < 1 then raise exception 'CREW_NO_SEATS' using errcode = 'PT409'; end if;
    if p_gb > greatest(0, free.gb) then raise exception 'CREW_NO_ROOM' using errcode = 'PT409'; end if;
  elsif (select count(*) from private.crew_shares as s where s.home_id = p_home and s.team_id is null) >= 100 then
    raise exception 'RATE_LIMITED' using errcode = 'PT409';
  end if;
  perform private.crew_begin(p_home, auth.uid());
  insert into private.crew_shares (home_id, email, gb, asked_by) values (p_home, address, p_gb, auth.uid())
  returning id into made;
  return made;
end;
$$;

-- More people and gigabytes for a plan that stays: the numbers it is to have, so that a press repeated, or
-- made from two pages at once, does not add twice. With the place that was short of them, in one step.
create function public.crew_buy(p_home uuid, p_people integer, p_gb integer, p_place uuid default null,
  p_place_gb integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
begin
  perform private.crew_head(p_home);
  perform private.crew_lock(p_home, p_home);
  select t.* into previous from private.crew_standing as s join public.space_tariffs as t on t.id = s.tariff_id
   where s.home_id = p_home for update of t;
  -- Any other plan is bought where plans are bought.
  if previous.id is null then raise exception 'CREW_PLAN_BOUGHT' using errcode = 'PT409'; end if;
  select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
  if p_people is null or p_gb is null or p_people not between plan.base_seats and 2000
     or p_gb - p_people * plan.storage_gb_per_seat not between 0 and 10000
     or mod(p_gb - p_people * plan.storage_gb_per_seat, 10) <> 0 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.space_tariffs as t
     set extra_seats = p_people - plan.base_seats, extra_storage_gb = p_gb - p_people * plan.storage_gb_per_seat,
         updated_at = clock_timestamp()
   where t.id = previous.id
     and (t.extra_seats, t.extra_storage_gb)
         is distinct from (p_people - plan.base_seats, p_gb - p_people * plan.storage_gb_per_seat)
  returning * into tariff;
  if tariff.id is not null then
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
    values (tariff.id, p_home, me, 'switched', private.space_tariff_snapshot(previous),
            private.space_tariff_snapshot(tariff));
  end if;
  if p_place is not null then
    perform private.crew_give(p_home, p_place, p_place_gb, null, null);
  end if;
  return public.crew_people(p_home);
end;
$$;

-- An invitation is over: taken back by the head, or refused by the person.
create function private.crew_unask(p_place uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  home uuid := (select s.home_id from private.crew_shares as s where s.id = p_place and s.team_id is null);
begin
  if home is null then return; end if;
  perform private.crew_lock(home, home);
  delete from private.crew_shares as s where s.id = p_place and s.team_id is null;
  perform private.crew_tidy(home);
end;
$$;

create or replace function public.crew_take_back(p_ask uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and exists (
    select 1 from private.crew_shares as s where s.id = p_ask and private.crew_runs(s.home_id, auth.uid())) then
    perform private.crew_unask(p_ask);
  end if;
end;
$$;

-- What the person does ----------------------------------------------------------------------------

create or replace function private.crew_ask_of(p_ask uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select s.home_id from private.crew_shares as s
   where s.id = p_ask and s.team_id is null
     and s.email = (select lower(u.email) from auth.users as u
                     where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;

create or replace function public.crew_decline(p_ask uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.crew_ask_of(p_ask) is not null then
    perform private.crew_unask(p_ask);
  end if;
end;
$$;

create or replace function public.my_crew_asks() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'home', h.name, 'head', private.person_label(coalesce(a.asked_by, h.owner_id)), 'gb', a.gb,
      'wants', a.wants_id, 'held', (select lead.held from private.crew_lead(a.home_id) as lead),
      'stands', private.crew_days_stand(a.home_id),
      'spaces', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                          'usedGb', ceil(private.space_used_bytes(t.id) / 1000000000.0)::integer,
                          'empty', exists (select 1 from private.guest_spaces as g where g.team_id = t.id)
                            and t.name = (select g.space_name from private.guest_space_settings as g where g.singleton))
                          order by t.created_at, t.id), '[]'::jsonb)
                   from public.teams as t
                  where t.owner_id = auth.uid() and t.status = 'active' and t.id <> a.home_id
                    and private.space_home(t.id) is null and private.space_is_r2(t.id)),
      -- In a team already: shown, and not to be chosen.
      'busy', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.created_at, t.id), '[]'::jsonb)
                 from public.teams as t
                where t.owner_id = auth.uid() and t.status = 'active' and private.space_home(t.id) is not null)
    ) order by a.created_at desc, a.id), '[]'::jsonb)
    from private.crew_shares as a
    join public.teams as h on h.id = a.home_id and h.status = 'active'
   where private.crew_ask_of(a.id) is not null;
$$;

-- A space for whoever comes without one, or wants another for this team. The same press twice is one space.
create function private.crew_new_space(p_user uuid, p_place uuid) returns uuid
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

-- Without a space it is a new one. The empty space everybody gets on the first day takes the person's name.
create function public.crew_accept(p_ask uuid, p_team uuid default null) returns jsonb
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

-- Before the sign-in: which address the link is for, and not whose, nor from whom.
create function public.crew_place_hint(p_ask uuid) returns text
language sql stable security definer set search_path = '' as $$
  select left(s.email, 1) || '•••' || substr(s.email, strpos(s.email, '@'))
    from private.crew_shares as s where s.id = p_ask and s.team_id is null;
$$;

create function public.crew_told_seen(p_team uuid) returns void
language sql security definer set search_path = '' as $$
  update private.crew_spaces as c set tell = false
    from public.teams as t where c.team_id = p_team and t.id = p_team and t.owner_id = auth.uid() and c.tell;
$$;

-- A page opened before this ------------------------------------------------------------------------

create or replace function public.crew_ask(p_home uuid, p_email text) returns uuid
language sql security definer set search_path = '' as $$
  select public.crew_place_add(p_home, p_email);
$$;

create or replace function public.crew_join(p_ask uuid, p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_team is null then raise exception 'PERMISSION_DENIED' using errcode = '42501'; end if;
  if public.crew_accept(p_ask, p_team) ->> 'state' = 'waits' then
    raise exception 'CREW_NO_ROOM' using errcode = 'PT409';
  end if;
end;
$$;

create or replace function public.crew_shares(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  lead record;
begin
  if me is null or not private.can(p_team, 'view', me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if private.space_home(p_team) = p_team and private.crew_runs(p_team, me) then
    select * into lead from private.crew_lead(p_team);
    return jsonb_build_object('role', 'head', 'held', lead.held, 'until', lead.until,
      'needs', private.crew_needs(p_team, '{}'),
      'pool', case when lead.held then (select jsonb_build_object('gb', x.gb, 'buyers', x.people, 'helpers', 0)
                                          from private.crew_pool(p_team) as x) end,
      'free', case when lead.held then (select jsonb_build_object('gb', x.gb, 'buyers', x.people, 'helpers', 0)
                                          from private.crew_free(p_team) as x) end,
      'spaces', (
        select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'owner', private.person_label(t.owner_id),
                 'own', t.id = p_team, 'usedGb', b.used_gb, 'usedBuyers', 1, 'people', 1,
                 'gb', s.gb, 'buyers', case when s.gb is not null then 1 end, 'helpers', case when s.gb is not null then 0 end)
                 order by t.id <> p_team, lower(t.name), t.id)
          from private.crew_spaces as c
          join public.teams as t on t.id = c.team_id
          cross join lateral private.crew_brings(t.id) as b
          left join private.crew_shares as s on s.team_id = t.id and s.held_from is not null
         where c.home_id = p_team));
  end if;
  return coalesce((
    select jsonb_build_object('role', 'joined', 'gb', s.gb, 'buyers', 1, 'helpers', 0)
      from private.crew_shares as s join public.teams as t on t.id = s.team_id
     where s.team_id = p_team and s.held_from is not null and t.owner_id = me),
    jsonb_build_object('role', 'none'));
end;
$$;

create or replace function public.crew_share_set(p_home uuid, p_team uuid, p_gb integer, p_buyers integer, p_helpers integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.crew_runs(p_home, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_gb is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  perform private.crew_give(p_home, p_team, p_gb, null, null);
  return public.crew_shares(p_home);
end;
$$;

-- What may not happen to a plan that stays ----------------------------------------------------------

create function private.crew_standing_plan_kept() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  home uuid := (select s.home_id from private.crew_standing as s where s.tariff_id = old.id);
  given record;
begin
  if home is null then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'DELETE' or new.plan_code <> old.plan_code or new.ends_on < old.ends_on or new.helper_seats <> 0
     or new.revoked_at is not null or new.team_id is distinct from old.team_id or new.source <> old.source then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if new.extra_seats < old.extra_seats or new.extra_storage_gb < old.extra_storage_gb then
    select 1 + count(*) as people, private.crew_own_gb(home) + coalesce(sum(s.gb), 0) as gb into given
      from private.crew_shares as s where s.home_id = home;
    if exists (select 1 from public.tariff_plans as plan where plan.code = new.plan_code
                and (plan.base_seats + new.extra_seats < given.people
                  or plan.storage_gb_per_seat * (plan.base_seats + new.extra_seats) + new.extra_storage_gb < given.gb)) then
      raise exception 'CREW_SHARE_IN_USE' using errcode = 'PT409';
    end if;
  end if;
  return new;
end;
$$;
create trigger space_tariffs_standing before update or delete on public.space_tariffs
  for each row execute function private.crew_standing_plan_kept();

-- The space the whole team lives on is not deleted from under it.
create function private.crew_standing_home_kept() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.crew_stays(old.id) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
create trigger teams_crew_standing before update of status on public.teams
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function private.crew_standing_home_kept();

-- The trial puts a plan in place of the one there is and takes it away again: not over this one.
create function private.crew_standing_no_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.crew_standing as s join public.teams as t on t.id = s.home_id
              where t.owner_id = new.user_id) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
create trigger billing_trials_standing before insert on private.billing_trials
  for each row execute function private.crew_standing_no_trial();

-- The beginning and the end: for whoever runs the database, no person calls them --------------------

create function private.crew_standing_begin(p_home uuid, p_people integer, p_gb integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  head public.teams%rowtype;
  address text;
  plan public.space_tariffs%rowtype;
begin
  select * into head from public.teams as t where t.id = p_home and t.status = 'active' for update;
  if head.id is null or not private.space_is_r2(head.id) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  address := private.team_confirmed_email(head.owner_id)::text;
  -- One plan for a space; a space on another's team leads none; and the trial goes first.
  if address is null or coalesce(private.space_home(head.id), head.id) <> head.id
     or exists (select 1 from public.space_tariffs as t where t.team_id = head.id and t.revoked_at is null)
     or exists (select 1 from private.billing_trials as t where t.user_id = head.owner_id) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, extra_storage_gb,
                                    ends_on, source, claimed_at, bound_at)
  select address, head.owner_id, head.id, p.code, p_people - p.base_seats, p_gb - p_people * p.storage_gb_per_seat,
         date '2099-12-31', 'manual', clock_timestamp(), clock_timestamp()
    from public.tariff_plans as p where p.code = 'lead'
  returning * into plan;
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (plan.id, head.id, null, 'granted', null, private.space_tariff_snapshot(plan));
  insert into private.crew_standing (home_id, tariff_id) values (head.id, plan.id);
  perform private.crew_begin(head.id, null);
  -- Those who are in the team already come onto the plan now, and there has to be enough of it.
  if (select free.gb < 0 or free.people < 0 from (
        select x.gb - (private.crew_needs(head.id, '{}') ->> 'gb')::integer as gb,
               x.people - (private.crew_needs(head.id, '{}') ->> 'people')::integer as people
          from private.crew_pool(head.id) as x) as free) then
    raise exception 'CREW_NO_ROOM' using errcode = 'PT409';
  end if;
  perform private.crew_sync(head.id);
  return plan.id;
end;
$$;

-- Everyone is back on the plan of their own, with the days it stood.
create function private.crew_standing_end(p_home uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  previous public.space_tariffs%rowtype;
  was_allowed boolean;
begin
  perform private.crew_lock(p_home, p_home);
  select t.* into previous from private.crew_standing as s join public.space_tariffs as t on t.id = s.tariff_id
   where s.home_id = p_home for update of t;
  if previous.id is null then return; end if;
  was_allowed := private.team_workspace_allowed(p_home);
  -- The days are given back while it is still known that they stood.
  perform private.crew_drop(p_home, null);
  delete from private.crew_standing as s where s.home_id = p_home;
  perform private.crew_tidy(p_home);
  update public.space_tariffs as t set revoked_at = private.tariff_now(), updated_at = clock_timestamp()
   where t.id = previous.id;
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  select t.id, t.team_id, null, 'ended_now', private.space_tariff_snapshot(previous), private.space_tariff_snapshot(t)
    from public.space_tariffs as t where t.id = previous.id;
  perform private.after_space_tariff_change(p_home, was_allowed);
end;
$$;

do $grants$
declare
  fn regprocedure;
begin
  foreach fn in array array[
    'private.crew_stays(uuid)', 'private.crew_days_stand(uuid)', 'private.crew_pool(uuid)', 'private.crew_free(uuid)',
    'private.crew_brings(uuid)', 'private.plan_people_used(uuid,text)', 'private.crew_leads(uuid)', 'private.crew_own_gb(uuid)',
    'private.crew_begin(uuid,uuid)', 'private.crew_tidy(uuid)', 'private.crew_enter(uuid,uuid,uuid)',
    'private.crew_give(uuid,uuid,integer,integer,text)', 'private.crew_unask(uuid)',
    'private.crew_new_space(uuid,uuid)', 'private.crew_standing_plan_kept()', 'private.crew_standing_home_kept()',
    'private.crew_standing_no_trial()', 'private.crew_standing_begin(uuid,integer,integer)',
    'private.crew_standing_end(uuid)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
  foreach fn in array array[
    'public.crew_people(uuid)', 'public.crew_place_set(uuid,uuid,integer,integer,text)',
    'public.crew_place_add(uuid,text,integer)', 'public.crew_buy(uuid,integer,integer,uuid,integer)',
    'public.crew_accept(uuid,uuid)', 'public.crew_place_hint(uuid)', 'public.crew_told_seen(uuid)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
  grant execute on function public.crew_place_hint(uuid) to anon;
end
$grants$;
