-- The spaces of a team live on the head's plan (specs/101-team-tariff-trial).
--
-- * While the head has a live «Team» plan and may pay for it, every space that joined has a share of
--   it: gigabytes, places for buyers, places for helpers. The head's own space has what is left, and
--   the pool inside it divides that among its buyers with no change.
-- * The plan a joined space had of its own is not touched meanwhile. Its days stand, and are given
--   back once, when the space is off the team: by the head, by itself, or because the head's plan ended.
--   That plan may lie on the old Google Drive space of the same owner (private.crew_plan).
-- * Off the team everything reads the space's own plan again. A space of nobody's team, and every space
--   while no head has the plan, is answered as before.
--
-- Forward-only: no row that is there is rewritten.
-- Reverse: supabase/rollback/20270423110000_team_shares.sql.

set local lock_timeout = '250ms';

do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table private.billing_settings in access exclusive mode nowait;
      lock table public.teams, public.space_tariffs, private.crew_spaces, private.billing_scheduled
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

-- The days of a joined space's own plan stand while it is on the team. Off: they go by.
alter table private.billing_settings add column crew_days_stand boolean not null default true;

create table private.crew_shares (
  team_id uuid primary key references public.teams (id) on delete cascade,
  home_id uuid not null references public.teams (id) on delete cascade,
  gb integer not null check (gb >= 0),
  buyers integer not null check (buyers >= 0),
  helpers integer not null check (helpers >= 0),
  -- The first day whose own days are not given back yet. Null: the space is on its own plan, and the
  -- numbers are what the head gave it last.
  held_from date,
  -- The old space of the same owner on which the plan that stands lies. Null: on this one.
  plan_id uuid references public.teams (id) on delete set null,
  check (team_id <> home_id and plan_id <> team_id)
);
create index crew_shares_home_idx on private.crew_shares (home_id);
create unique index crew_shares_plan_idx on private.crew_shares (plan_id) where held_from is not null;
alter table private.crew_shares enable row level security;
revoke all on private.crew_shares from public, anon, authenticated, service_role;

-- 1. What a space has of its own ------------------------------------------------------------------

-- The three limits as they are, under names of their own; the old names answer for the team below.
do $own$
begin
  execute replace(pg_get_functiondef('private.space_capacity_bytes(uuid)'::regprocedure),
    'private.space_capacity_bytes(', 'private.space_own_capacity_bytes(');
  execute replace(pg_get_functiondef('private.team_seat_limit(uuid)'::regprocedure),
    'private.team_seat_limit(', 'private.team_own_seat_limit(');
  execute replace(pg_get_functiondef('private.team_buyer_limit(uuid)'::regprocedure),
    'private.team_buyer_limit(', 'private.team_own_buyer_limit(');
end
$own$;

create function private.crew_held(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.crew_shares as s where s.team_id = p_team and s.held_from is not null);
$$;

-- The space on a team whose own plan lies here.
create function private.crew_plan_of(p_team uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select s.team_id from private.crew_shares as s
   where s.held_from is not null and (s.plan_id = p_team or (s.team_id = p_team and s.plan_id is null));
$$;

-- The days of the plan that lies here stand: nothing that is due by the calendar may happen to it.
create function private.crew_stands(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.crew_plan_of(p_team) is not null
     and (select b.crew_days_stand from private.billing_settings as b where b.id);
$$;

-- How many it has stood and not been given back yet.
create function private.crew_stood(p_team uuid, p_at timestamptz) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select greatest(0, private.kyiv_today(p_at) - s.held_from) from private.crew_shares as s
     where s.team_id = private.crew_plan_of(p_team) and private.crew_stands(p_team)), 0);
$$;

-- Open whatever the calendar says of its plan: it lives on the head's, or its own stands meanwhile.
create function private.crew_open(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.crew_shares as s
     where s.held_from is not null and (s.team_id = p_team or (s.plan_id = p_team
       and (select b.crew_days_stand from private.billing_settings as b where b.id))));
$$;

create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.gb * 1000000000::bigint from private.crew_shares as s
      where s.team_id = p_team and s.held_from is not null),
    greatest(0, private.space_own_capacity_bytes(p_team) - coalesce((
      select sum(s.gb) * 1000000000::bigint from private.crew_shares as s
       where s.home_id = p_team and s.held_from is not null), 0))::bigint);
$$;

-- No limit at all stays none.
create or replace function private.team_seat_limit(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when share.seats is not null then share.seats
              when own.seats < given.seats then 0
              else own.seats - given.seats end
    from (select private.team_own_seat_limit(p_team) as seats) as own
    cross join (select coalesce(sum(s.buyers + s.helpers), 0)::integer as seats from private.crew_shares as s
                 where s.home_id = p_team and s.held_from is not null) as given
    left join (select s.buyers + s.helpers as seats from private.crew_shares as s
                where s.team_id = p_team and s.held_from is not null) as share on true;
$$;

create or replace function private.team_buyer_limit(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when share.team_id is not null then case when share.helpers > 0 then share.buyers end
              when own.seats < given.seats then 0
              else own.seats - given.seats end
    from (select private.team_own_buyer_limit(p_team) as seats) as own
    cross join (select coalesce(sum(s.buyers), 0)::integer as seats from private.crew_shares as s
                 where s.home_id = p_team and s.held_from is not null) as given
    left join (select s.* from private.crew_shares as s
                where s.team_id = p_team and s.held_from is not null) as share on true;
$$;

-- 2. The head's plan and what is in it ------------------------------------------------------------

-- Whether the spaces of this team live on the head's plan now, and the first day they do not.
create function private.crew_lead(p_home uuid, out held boolean, out closes date, out until date)
language plpgsql stable security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  head public.teams%rowtype;
  tariff public.space_tariffs%rowtype;
  planned private.billing_scheduled%rowtype;
begin
  held := false;
  closes := today;
  select * into head from public.teams as t where t.id = p_home and t.status = 'active';
  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
  if head.id is null or tariff.id is null or tariff.plan_code <> 'lead' then
    return;
  end if;
  select * into planned from private.billing_scheduled as s where s.tariff_id = tariff.id;
  -- Another plan was bought for after this one. It has begun, even if its job has not come yet.
  if planned.plan_code <> 'lead' then
    until := planned.current_ends_on;
    closes := least(today, planned.current_ends_on + 1);
    held := planned.current_ends_on >= today;
  else
    until := tariff.ends_on;
    closes := least(today, tariff.ends_on + 4);
    held := tariff.ends_on + 3 >= today;
  end if;
  if tariff.revoked_at <= private.tariff_now() then
    held := false;
    closes := least(closes, private.kyiv_today(tariff.revoked_at));
  end if;
  -- While payments are closed for the rest, only a plan «paid» for on the trial is shared. One given by hand
  -- is its owner's alone.
  if held and not private.billing_is_open() and not exists (
    select 1 from private.billing_trials as t
     where t.tariff_id = tariff.id and t.user_id = head.owner_id and private.billing_on_trial(t.user_id)
  ) then
    held := false;
  end if;
end;
$$;

-- What a space comes with: what it had, and never less than it uses.
create function private.crew_brings(p_team uuid, out gb integer, out buyers integer, out helpers integer,
  out used_gb integer, out used_buyers integer, out people integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  used_gb := ceil(private.space_used_bytes(p_team) / 1000000000.0);
  used_buyers := private.team_buyers(p_team, true);
  people := private.team_seats_used(p_team);
  gb := greatest(used_gb, ceil(private.space_own_capacity_bytes(p_team) / 1000000000.0)::integer);
  select plan.base_seats + t.extra_seats - t.helper_seats, t.helper_seats into buyers, helpers
    from private.team_current_tariff(private.crew_plan(p_team), private.tariff_now()) as t
    join public.tariff_plans as plan on plan.code = t.plan_code
   where (t.revoked_at is null or t.revoked_at > private.tariff_now())
     and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3);
  helpers := coalesce(helpers, 0);
  -- A helper may sit in a buyer's place, never the other way round.
  buyers := greatest(coalesce(buyers, 0), used_buyers, people - helpers);
end;
$$;

-- The whole of the head's plan. No limit of places, as an administrator's space has, is a million.
create function private.crew_pool(p_home uuid, out gb integer, out buyers integer, out helpers integer)
language sql stable security definer set search_path = '' as $$
  select floor(private.space_own_capacity_bytes(p_home) / 1000000000.0)::integer,
         coalesce(own.buyers, own.seats, 1000000),
         case when own.seats is null then 1000000 else greatest(0, own.seats - coalesce(own.buyers, own.seats)) end
    from (select private.team_own_seat_limit(p_home) as seats, private.team_own_buyer_limit(p_home) as buyers) as own;
$$;

-- What the head can still give: the pool without the shares and without what the head's space uses.
create function private.crew_free(p_home uuid, out gb integer, out buyers integer, out helpers integer)
language plpgsql stable security definer set search_path = '' as $$
declare
  pool record;
  own record;
  stays integer;
begin
  select * into pool from private.crew_pool(p_home);
  select * into own from private.crew_brings(p_home);
  select pool.gb - own.used_gb - coalesce(sum(s.gb), 0), pool.buyers - coalesce(sum(s.buyers), 0),
         pool.helpers - coalesce(sum(s.helpers), 0)
    into gb, buyers, helpers
    from private.crew_shares as s where s.home_id = p_home and s.held_from is not null;
  stays := least(own.people - own.used_buyers, greatest(0, helpers));
  helpers := helpers - stays;
  buyers := buyers - (own.people - stays);
end;
$$;

-- What the head needs for the team as it is, with these spaces beside it. A Drive space joins no team.
create function private.crew_needs(p_home uuid, p_teams uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('gb', sum(x.gb), 'buyers', sum(x.buyers), 'helpers', sum(x.helpers))
    from (
      select case when lead.held then b.used_gb else b.gb end as gb,
             case when lead.held then b.used_buyers else b.buyers end as buyers,
             case when lead.held then b.people - b.used_buyers else b.helpers end as helpers
        from private.crew_lead(p_home) as lead cross join private.crew_brings(p_home) as b
      union all
      select case when s.held_from is not null then s.gb else greatest(s.gb, b.gb) end,
             case when s.held_from is not null then s.buyers else greatest(s.buyers, b.buyers) end,
             case when s.held_from is not null then s.helpers else greatest(s.helpers, b.helpers) end
        from (select c.team_id from private.crew_spaces as c where c.home_id = p_home
              union select u.id from unnest(p_teams) as u(id)) as asked(team_id)
        join public.teams as t on t.id = asked.team_id and t.status = 'active' and t.id <> p_home
             and private.space_is_r2(t.id)
        left join private.crew_shares as s on s.team_id = t.id and s.home_id = p_home
        cross join lateral private.crew_brings(t.id) as b) as x;
$$;

-- 3. On the team and off it -----------------------------------------------------------------------

-- The order everywhere: the head's plan, the head's space, then of each joined space its plan and itself.
create function private.crew_lock_space(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  plan uuid := case when private.crew_held(p_team)
    then (select s.plan_id from private.crew_shares as s where s.team_id = p_team) else private.crew_plan(p_team) end;
begin
  perform 1 from public.space_tariffs as t where t.team_id in (p_team, plan) order by t.id for update;
  perform 1 from public.teams as t where t.id = p_team for update;
end;
$$;

-- Gives the plan that lies on this space the days it stood until now, and counts on from this day.
-- Called before anything that changes that plan, and once more when the space that joined is off the team.
create function private.crew_rest(p_team uuid, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  joined uuid := private.crew_plan_of(p_team);
  since date;
  stood integer;
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  flag text := coalesce(nullif(current_setting('soty.billing', true), ''), 'off');
begin
  select s.held_from into since from private.crew_shares as s
   where s.team_id = joined and s.held_from is not null for update;
  if since is null or p_day <= since then
    return;
  end if;
  stood := p_day - since;
  update private.crew_shares as s set held_from = p_day where s.team_id = joined;
  if not (select b.crew_days_stand from private.billing_settings as b where b.id) then
    return;
  end if;
  select * into previous from public.space_tariffs as t
   where t.team_id = p_team and t.revoked_at is null
   order by t.ends_on desc, t.created_at desc limit 1 for update;
  if previous.id is null then
    return;
  end if;

  perform set_config('soty.billing', 'on', true);
  update public.space_tariffs as t set ends_on = t.ends_on + stood, updated_at = clock_timestamp()
   where t.id = previous.id returning * into tariff;
  perform set_config('soty.billing', flag, true);
  -- What was paid for those days moves with them.
  update private.billing_credits as c
     set period_from = c.period_from + stood, period_to = c.period_to + stood
    from private.billing_invoices as i
   where i.id = c.to_invoice and i.tariff_id = previous.id and c.closed_at is null and c.period_to > since;
  update private.billing_invoices as i
     set period_from = i.period_from + stood, period_to = i.period_to + stood
   where i.tariff_id = previous.id and i.period_to > since;
  update private.billing_invoices as i
     set basis = private.billing_basis_terms(i.basis) || '|'
       || to_char(split_part(i.basis, '|', 5)::date + stood, 'YYYY-MM-DD')
   where i.tariff_id = previous.id and split_part(i.basis, '|', 5) <> ''
     and (split_part(i.basis, '|', 5)::date > since or split_part(i.basis, '|', 5)::date = previous.ends_on);
  update private.billing_invoices as i
     set next_before = private.billing_basis_terms(i.next_before) || '|'
       || to_char(split_part(i.next_before, '|', 5)::date + stood, 'YYYY-MM-DD')
   where i.tariff_id = previous.id and split_part(i.next_before, '|', 5) <> ''
     and split_part(i.next_before, '|', 5)::date >= since;
  update private.billing_scheduled as s set current_ends_on = s.current_ends_on + stood
   where s.tariff_id = previous.id and s.current_ends_on >= since;
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, null, 'switched', private.space_tariff_snapshot(previous),
          private.space_tariff_snapshot(tariff) || jsonb_build_object('stoodFrom', since, 'stoodDays', stood));
end;
$$;

create function private.crew_let_go(p_team uuid, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_rest(coalesce(
    (select s.plan_id from private.crew_shares as s where s.team_id = p_team), p_team), p_day);
  update private.crew_shares as s set held_from = null where s.team_id = p_team and s.held_from is not null;
  if not found then
    return;
  end if;
  perform private.billing_fit_seats(p_team);
  perform private.after_space_tariff_change(p_team, true);
end;
$$;

-- «The days stand» is switched from this day on: until now they stood, or went by, as they did.
create function private.crew_days_switched() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  one record;
begin
  for one in
    select s.home_id, s.team_id, coalesce(s.plan_id, s.team_id) as plan from private.crew_shares as s
     where s.held_from is not null order by s.home_id, s.team_id
  loop
    perform 1 from public.teams as t where t.id = one.home_id for update;
    perform private.crew_lock_space(one.team_id);
    -- Reads the switch as it was.
    perform private.crew_rest(one.plan, private.kyiv_today());
  end loop;
  return new;
end;
$$;
create trigger billing_settings_crew_days before update of crew_days_stand on private.billing_settings
  for each row when (old.crew_days_stand is distinct from new.crew_days_stand)
  execute function private.crew_days_switched();

-- Brings the shares in line with the team and with the head's plan. Called again, it changes nothing.
create function private.crew_sync(p_home uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  lead record;
  pool record;
  own record;
  one record;
  ids uuid[];
  gb bigint[];
  gb_least bigint[];
  buyers bigint[];
  buyers_least bigint[];
  helpers bigint[];
  helpers_least bigint[];
  given integer;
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
      from private.crew_shares as s where s.home_id = p_home order by s.team_id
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
  -- Behind the locks: nobody is invited to these spaces while their places are counted.
  select array_agg(c.team_id order by c.team_id),
         array_agg((case when s.held_from is not null then s.gb else greatest(s.gb, b.gb) end)::bigint order by c.team_id),
         array_agg(b.used_gb::bigint order by c.team_id),
         array_agg((case when s.held_from is not null then s.buyers else greatest(s.buyers, b.buyers) end)::bigint
                   order by c.team_id),
         array_agg((case when s.held_from is not null then s.helpers else greatest(s.helpers, b.helpers) end)::bigint
                   order by c.team_id),
         array_agg(least((case when s.held_from is not null then s.helpers else greatest(s.helpers, b.helpers) end),
                         b.people - b.used_buyers)::bigint order by c.team_id)
    into ids, gb, gb_least, buyers, helpers, helpers_least
    from private.crew_spaces as c
    left join private.crew_shares as s on s.team_id = c.team_id
    cross join lateral private.crew_brings(c.team_id) as b
   where c.home_id = p_home and c.team_id <> p_home;
  if ids is null then
    return;
  end if;
  select * into pool from private.crew_pool(p_home);
  select * into own from private.crew_brings(p_home);
  -- As they are while the pool has room. Else each gives in proportion, never what is used.
  gb := private.pool_fit(gb, gb_least, greatest(0, pool.gb - own.used_gb), true);
  helpers := private.pool_fit(helpers, helpers_least,
    greatest(0, pool.helpers - (own.people - own.used_buyers)), true);
  select sum(x.h) into given from unnest(helpers) as x(h);
  select array_agg(greatest(b.used_buyers, b.people - x.h)::bigint order by x.i) into buyers_least
    from unnest(ids, helpers) with ordinality as x(id, h, i) cross join lateral private.crew_brings(x.id) as b;
  buyers := private.pool_fit(buyers, buyers_least,
    greatest(0, pool.buyers - greatest(own.used_buyers, own.people - greatest(0, pool.helpers - given))), true);

  for i in 1 .. cardinality(ids) loop
    was_held := private.crew_held(ids[i]);
    was_allowed := private.team_workspace_allowed(ids[i]);
    if not was_held then
      -- It may be another one than on the day it joined: the head's plan was over for a while.
      plan := private.crew_plan(ids[i]);
      update private.crew_spaces as c set plan_id = plan where c.team_id = ids[i] and c.plan_id is distinct from plan;
    end if;
    insert into private.crew_shares as s (team_id, home_id, gb, buyers, helpers, held_from, plan_id)
    values (ids[i], p_home, gb[i], buyers[i], helpers[i], today, nullif(plan, ids[i]))
    on conflict (team_id) do update
       set home_id = excluded.home_id, gb = excluded.gb, buyers = excluded.buyers, helpers = excluded.helpers,
           held_from = coalesce(s.held_from, excluded.held_from),
           plan_id = case when s.held_from is null then excluded.plan_id else s.plan_id end
     where (s.home_id, s.gb, s.buyers, s.helpers) is distinct from
           (excluded.home_id, excluded.gb, excluded.buyers, excluded.helpers) or s.held_from is null;
    if not was_held then
      perform private.after_space_tariff_change(ids[i], was_allowed);
    end if;
  end loop;
end;
$$;

-- The head's plan ended by itself, or its owner may pay again: nothing else would notice.
create function private.crew_sync_due() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  due record;
  done integer := 0;
begin
  for due in
    select h.home_id from (
      select s.home_id from private.crew_shares as s
      union select c.home_id from private.crew_spaces as c where c.team_id <> c.home_id) as h
    cross join lateral private.crew_lead(h.home_id) as lead
    where case when lead.held then exists (
                 select 1 from private.crew_spaces as c
                  where c.home_id = h.home_id and c.team_id <> h.home_id and not private.crew_held(c.team_id))
               else exists (
                 select 1 from private.crew_shares as s where s.home_id = h.home_id and s.held_from is not null) end
    order by h.home_id limit 50
  loop
    -- One that cannot must not keep the others waiting.
    begin
      perform private.crew_sync(due.home_id);
      done := done + 1;
    exception when others then
      if sqlstate in ('40P01', '55P03') or left(sqlstate, 2) in ('08', '53', '57', '58') then
        raise;
      end if;
      raise warning 'crew_sync_due %: %', due.home_id, sqlerrm;
    end;
  end loop;
  return done;
end;
$$;

create function private.crew_moved() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.crew_sync(old.home_id);
  elsif new.team_id <> new.home_id then
    perform private.crew_sync(new.home_id);
  end if;
  return null;
end;
$$;
create trigger crew_spaces_shares after insert or delete on private.crew_spaces
  for each row execute function private.crew_moved();

create function private.crew_plan_moved() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  home uuid;
begin
  for home in
    select distinct x.id from unnest(array[
      case when tg_op <> 'INSERT' then old.team_id end, case when tg_op <> 'DELETE' then new.team_id end]) as x(id)
    where exists (select 1 from private.crew_spaces as c where c.home_id = x.id) order by x.id
  loop
    perform private.crew_sync(home);
  end loop;
  return null;
end;
$$;
create trigger space_tariffs_crew after insert or delete or update of
  team_id, plan_code, extra_seats, helper_seats, extra_storage_gb, ends_on, revoked_at on public.space_tariffs
  for each row execute function private.crew_plan_moved();

-- Fewer places were bought for later: nobody new may take one of those that go.
create function private.crew_plan_planned() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_sync(t.team_id) from public.space_tariffs as t
   where t.id = new.tariff_id and exists (select 1 from private.crew_spaces as c where c.home_id = t.team_id);
  return null;
end;
$$;
create trigger billing_scheduled_crew after insert or update on private.billing_scheduled
  for each row execute function private.crew_plan_planned();

-- A plan that comes to a space already on the team stands from this day, not from the day it joined.
create function private.crew_plan_comes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  old_space uuid;
begin
  if new.team_id is null or (tg_op = 'UPDATE' and new.team_id is not distinct from old.team_id) then
    return new;
  end if;
  select s.plan_id into old_space from private.crew_shares as s
   where s.team_id = new.team_id and s.held_from is not null and new.revoked_at is null;
  if old_space is null then
    perform private.crew_rest(new.team_id, private.kyiv_today());
    return new;
  end if;
  -- It stood on the plan of an old space. That very plan, moved over, stands on; another takes its place.
  if tg_op = 'INSERT' or old.team_id is distinct from old_space then
    perform private.crew_rest(old_space, private.kyiv_today());
  end if;
  update private.crew_shares as s set plan_id = null where s.team_id = new.team_id;
  update private.crew_spaces as c set plan_id = new.team_id where c.team_id = new.team_id;
  return new;
end;
$$;
create trigger space_tariffs_crew_comes before insert or update of team_id on public.space_tariffs
  for each row execute function private.crew_plan_comes();

-- An old space is deleted while its plan stands for another of the same owner: the plan moves there and
-- stands on. Else it would wait for a space that is not made yet, and its days would go by.
create function private.crew_plan_follows(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  joined uuid;
  moved uuid;
begin
  select s.team_id into joined from private.crew_shares as s where s.plan_id = p_team and s.held_from is not null;
  if joined is null then
    return;
  end if;
  if exists (select 1 from public.space_tariffs as t where t.team_id = joined and t.revoked_at is null) then
    perform private.crew_rest(p_team, private.kyiv_today());
    update private.crew_shares as s set plan_id = null where s.team_id = joined;
    update private.crew_spaces as c set plan_id = null where c.team_id = joined;
    return;
  end if;
  update public.space_tariffs as t set team_id = joined, bound_at = clock_timestamp(), updated_at = clock_timestamp()
   where t.team_id = p_team and t.revoked_at is null returning t.id into moved;
  if moved is not null then
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (moved, joined, auth.uid(), 'bound', jsonb_build_object('teamId', joined));
  end if;
end;
$$;

-- 4. Joining --------------------------------------------------------------------------------------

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
  select coalesce(sum(b.gb), 0) as gb, coalesce(sum(b.buyers), 0) as buyers, coalesce(sum(b.helpers), 0) as helpers
    into come
    from (select distinct u.id from unnest(p_teams) as u(id)) as x
    cross join lateral private.crew_brings(x.id) as b
   where x.id <> p_home and not exists (
     select 1 from private.crew_spaces as c where c.team_id = x.id and c.home_id = p_home);
  return case when come.buyers > free.buyers or come.helpers > free.helpers then 'CREW_NO_SEATS'
              when come.gb > free.gb then 'CREW_NO_ROOM' end;
end;
$$;

create function public.admin_crew_needs(p_home uuid, p_teams uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.crew_admin();
  if p_teams is null or cardinality(p_teams) > 200
     or not exists (select 1 from public.teams as t where t.id = p_home and t.status = 'active') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return private.crew_needs(p_home, p_teams) || jsonb_build_object('pool',
    (select case when lead.held then to_jsonb(pool) end
       from private.crew_lead(p_home) as lead cross join private.crew_pool(p_home) as pool));
end;
$$;

-- 5. The head's hands -----------------------------------------------------------------------------

create function public.crew_shares(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  home uuid := private.space_home(p_team);
  lead record;
begin
  if me is null or not private.can(p_team, 'view', me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if home = p_team and private.crew_runs(p_team, me) then
    select * into lead from private.crew_lead(p_team);
    return jsonb_build_object('role', 'head', 'held', lead.held, 'until', lead.until,
      'needs', private.crew_needs(p_team, '{}'),
      'pool', case when lead.held then (select to_jsonb(x) from private.crew_pool(p_team) as x) end,
      'free', case when lead.held then (select to_jsonb(x) from private.crew_free(p_team) as x) end,
      'spaces', (
        select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'owner', private.person_label(t.owner_id),
                 'own', t.id = p_team, 'usedGb', b.used_gb, 'usedBuyers', b.used_buyers, 'people', b.people,
                 'gb', s.gb, 'buyers', s.buyers, 'helpers', s.helpers)
                 order by t.id <> p_team, lower(t.name), t.id)
          from private.crew_spaces as c
          join public.teams as t on t.id = c.team_id
          cross join lateral private.crew_brings(t.id) as b
          left join private.crew_shares as s on s.team_id = t.id and s.held_from is not null
         where c.home_id = p_team));
  end if;
  -- Whoever joined sees their own share; the head's plan is the head's business.
  return coalesce((
    select jsonb_build_object('role', 'joined', 'gb', s.gb, 'buyers', s.buyers, 'helpers', s.helpers)
      from private.crew_shares as s join public.teams as t on t.id = s.team_id
     where s.team_id = p_team and s.held_from is not null and t.owner_id = me),
    jsonb_build_object('role', 'none'));
end;
$$;

create function public.crew_share_set(p_home uuid, p_team uuid, p_gb integer, p_buyers integer, p_helpers integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  share private.crew_shares%rowtype;
  free record;
  has record;
begin
  if me is null or not private.crew_runs(p_home, me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_gb is null or p_buyers is null or p_helpers is null
     or least(p_gb, p_buyers, p_helpers) < 0 or greatest(p_gb, p_buyers, p_helpers) > 1000000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.crew_lock(p_home, p_team);
  select * into share from private.crew_shares as s
   where s.team_id = p_team and s.home_id = p_home and s.held_from is not null for update;
  if share.team_id is null or not (select lead.held from private.crew_lead(p_home) as lead) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  select * into free from private.crew_free(p_home);
  select * into has from private.crew_brings(p_team);
  if p_gb > share.gb + greatest(0, free.gb) and p_gb > share.gb then
    raise exception 'CREW_NO_ROOM' using errcode = 'PT409';
  end if;
  if (p_buyers > share.buyers + greatest(0, free.buyers) and p_buyers > share.buyers)
     or (p_helpers > share.helpers + greatest(0, free.helpers) and p_helpers > share.helpers) then
    raise exception 'CREW_NO_SEATS' using errcode = 'PT409';
  end if;
  if (p_gb < share.gb and p_gb < has.used_gb)
     or ((p_buyers < share.buyers or p_helpers < share.helpers)
       and (p_buyers < has.used_buyers or p_buyers + p_helpers < has.people)) then
    raise exception 'CREW_SHARE_IN_USE' using errcode = 'PT409';
  end if;
  if (share.gb, share.buyers, share.helpers) is distinct from (p_gb, p_buyers, p_helpers) then
    update private.crew_shares as s set gb = p_gb, buyers = p_buyers, helpers = p_helpers where s.team_id = p_team;
    perform private.record_team_audit(p_home, me, 'crew.share', jsonb_build_object(
      'note', (select left(t.name, 120) from public.teams as t where t.id = p_team),
      'from', concat_ws(' · ', share.gb, share.buyers, share.helpers),
      'to', concat_ws(' · ', p_gb, p_buyers, p_helpers)), 'succeeded', null);
  end if;
  return public.crew_shares(p_home);
end;
$$;

-- 6. The trial --------------------------------------------------------------------------------------

-- Time may be wound only while no other space lives by this person's plan, nor theirs by another's.
create or replace function private.trial_alone(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from private.crew_shares as s join public.teams as t on t.id in (s.home_id, s.team_id)
     where t.owner_id = p_user and s.held_from is not null);
$$;

-- 7. Who else asks for the plan -------------------------------------------------------------------

-- A «Team» plan is for everybody in the team, not only for those in the head's space.
create function private.billing_people_fit(p_team uuid, p_people integer, p_buyers integer, p_plan text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select private.billing_people_fit(p_team, p_people, p_buyers) and (p_plan is distinct from 'lead' or coalesce((
    select sum(private.team_seats_used(c.team_id)) <= p_people and sum(private.team_buyers(c.team_id, true)) <= p_buyers
      from private.crew_spaces as c where c.home_id = p_team), true));
$$;

create or replace function pg_temp.share_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'TEAM_SHARES_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $asks$
declare
  terms_fn constant regprocedure := 'private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)';
begin
  -- It keeps no file in use. Without this line the search for files of finished tasks stops for the whole
  -- database (private.task_cleanup_coverage_verified).
  perform pg_temp.share_edit('private.task_cleanup_exempt_tables()',
    '    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
',
    '    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
    (''private'', ''crew_shares'', ''team_id,home_id,plan_id'', ''money and allowances''),
');

  -- The space is open, whatever its own plan says.
  perform pg_temp.share_edit('private.team_workspace_allowed(uuid)',
    '        (team.storage_pilot and private.is_storage_r2_pilot_user(team.owner_id))',
    '        private.crew_open(team.id)
        or (team.storage_pilot and private.is_storage_r2_pilot_user(team.owner_id))');
  -- Its own plan stays in the answer, so that plan's row knows itself. The dates are the head's business.
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)',
    '  remaining integer;
', '  remaining integer;
  on_team integer;
');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)',
    '  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)',
    '  select s.buyers + s.helpers into on_team from private.crew_shares as s
   where s.team_id = p_team and s.held_from is not null;
  if on_team is not null then
    return query select ''active''::text, tariff.id, ''lead''::text, on_team, private.team_seats_used(p_team), null::date,
                        null::timestamptz, null::timestamptz, null::integer, legacy, private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)',
    'private.team_current_tariff(p_team, p_at) as current_tariff;
', 'private.team_current_tariff(p_team, p_at) as current_tariff;
  tariff.ends_on := tariff.ends_on + private.crew_stood(p_team, p_at);
');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)',
    'or resolved = ''blocked'') then plan_seats',
    'or resolved = ''blocked'') then greatest(0, plan_seats - (
        select coalesce(sum(s.buyers + s.helpers), 0)::integer from private.crew_shares as s
         where s.home_id = p_team and s.held_from is not null))');
  -- The old space whose plan stands has as many days tomorrow as today: nothing to warn of.
  perform pg_temp.share_edit('private.queue_tariff_notices(timestamp with time zone)',
    '    if st.tariff_id = tariff.id then
', '    if st.tariff_id = tariff.id and not coalesce(private.crew_stands(tariff.team_id), false) then
');
  perform pg_temp.share_edit('private.team_tariff_json(uuid,uuid)',
    '    ''current'', exists (',
    '    ''current'', private.crew_open(p_team) or exists (');
  perform pg_temp.share_edit('private.team_tariff_json(uuid,uuid)',
    '    ''isOwner'', is_owner,
', '    ''isOwner'', is_owner,
    ''onTeam'', (
      select jsonb_build_object(''home'', home.name, ''stands'', b.crew_days_stand,
          -- The days of their own plan, as many as there would be today off the team.
          ''ownDaysLeft'', case when is_owner then own.ends_on
            - case when b.crew_days_stand then share.held_from else private.kyiv_today() end end)
        from private.crew_shares as share
        join public.teams as home on home.id = share.home_id
        join private.billing_settings as b on b.id
        left join lateral (
          select t.ends_on from public.space_tariffs as t
           where t.team_id = coalesce(share.plan_id, share.team_id) and t.revoked_at is null
           order by t.ends_on desc, t.created_at desc limit 1) as own on true
       where share.team_id = p_team and share.held_from is not null),
');
  perform pg_temp.share_edit('private.admin_tariff_row(uuid)',
    '    ''legacyAlso'', coalesce(row_state.legacy_also, false),
', '    ''legacyAlso'', coalesce(row_state.legacy_also, false),
    ''onTeam'', (select home.name from private.crew_shares as share join public.teams as home on home.id = share.home_id
                where share.team_id = private.crew_plan_of(tariff.team_id) and tariff.revoked_at is null),
');
  perform pg_temp.share_edit('private.commercial_drive_allowed(uuid,uuid)',
    ' and (exists(select 1 from public.admin_users where user_id=p_actor)',
    ' and (private.crew_open(p_team) or exists(select 1 from public.admin_users where user_id=p_actor)');
  perform pg_temp.share_edit('private.space_on_team_at(uuid,timestamp with time zone)',
    'select mine.whole or (', 'select mine.whole or private.crew_held(p_team) or (');
  perform pg_temp.share_edit('private.knowledge_reward_cells(uuid)',
    '        exists (select 1 from public.admin_users a where a.user_id = team.owner_id)',
    '        private.crew_open(team.id)
        or exists (select 1 from public.admin_users a where a.user_id = team.owner_id)');
  -- The guess for a payment without named days knew nothing of the days the plan stood.
  perform pg_temp.share_edit('private.billing_unused(uuid)',
    '    select p.id, p.paid_on, round(p.amount_usd * 100)::integer as amount,
           term.starts_on as term_from, term.ends_on as term_to,
           t.cents as told, coalesce(t.unused, 0) as unused, t.ahead
    from public.tariff_payments as p
', '    select p.id, p.paid_on + stood.days as paid_on, round(p.amount_usd * 100)::integer as amount,
           term.starts_on + stood.days as term_from, term.ends_on + stood.days as term_to,
           t.cents as told, coalesce(t.unused, 0) as unused, t.ahead
    from public.tariff_payments as p
    -- The plan stood still after this money came: its days are as much later.
    cross join lateral (
      select coalesce(sum((e.after ->> ''stoodDays'')::integer), 0)::integer as days
      from public.space_tariff_events as e
      where e.tariff_id = p_tariff and e.undone_at is null and e.after ? ''stoodDays'' and not (e.after ? ''trial'')
        and e.created_at > p.created_at) as stood
');
  -- Of the two plans, the bigger number of cells.
  perform pg_temp.share_edit('private.ai_daily_grant(uuid)',
    '           and (t.owner_id = p_user or m.user_id is not null)
', '           and (t.owner_id = p_user or m.user_id is not null)
         union all
         select false, ''team'',
                case when team.owner_id <> p_user and share.helpers > 0 and m.seat_kind = ''helper''
                          and m.base_role <> ''admin''
                     then least(plan.cells_per_seat, (select r.helper_cells from private.billing_price_rules as r))
                     else plan.cells_per_seat end
         from private.crew_shares share
         join public.teams team on team.id = share.team_id and team.status = ''active''
         join public.tariff_plans plan on plan.code = ''lead'' and plan.cells_per_seat is not null
         left join public.team_members m
           on m.team_id = share.team_id and m.user_id = p_user and m.status = ''active''
         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
');
  -- The pool is the head's: a joined space has its share and divides nothing.
  perform pg_temp.share_edit('private.pool_plan(uuid)',
    '  where live.code = ''lead'' and private.billing_open_to(live.owner_id);',
    '  where live.code = ''lead'' and private.billing_open_to(live.owner_id) and not private.crew_held(p_team);');

  -- Buying. Whoever is on a team buys no plan for that space; their cells they may.
  perform pg_temp.share_edit(terms_fn,
    'where tm.owner_id = p_user and tm.status = ''active'' and not exists (',
    'where tm.owner_id = p_user and tm.status = ''active'' and not private.crew_held(tm.id) and private.crew_plan_of(tm.id) is null and not exists (');
  perform pg_temp.share_edit(terms_fn,
    '  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
', '  if p_kind <> ''cells'' and (private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
    reason := ''SPACE_ON_TEAM'';
    return;
  end if;
  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
');
  perform pg_temp.share_edit(terms_fn,
    'private.billing_people_fit(p_team, buyers + helper_seats, buyers)',
    'private.billing_people_fit(p_team, buyers + helper_seats, buyers, plan.code)');
  perform pg_temp.share_edit('private.billing_fulfil(uuid)',
    'plan.base_seats + inv.extra_seats - inv.helper_seats) then',
    'plan.base_seats + inv.extra_seats - inv.helper_seats, plan.code) then');
  perform pg_temp.share_edit('private.billing_take_back(uuid)',
    'plan.base_seats + back_extra - back_helpers) then',
    'plan.base_seats + back_extra - back_helpers, plan.code) then', 2);
  -- Money that was on its way when the space joined: its plan first gets the days it stood.
  perform pg_temp.share_edit('private.billing_fulfil(uuid)',
    '      return ''SPACE_NOT_YOURS'';
    end if;
    was_allowed := private.team_workspace_allowed(team);
', '      return ''SPACE_NOT_YOURS'';
    end if;
    if private.crew_plan_of(team) is not null then
      perform private.crew_rest(team, private.kyiv_today());
      select * into previous from public.space_tariffs as t where t.id = target;
    end if;
    was_allowed := private.team_workspace_allowed(team);
');
  -- Only now the space has the limits of what was bought, when its owner is a Soty administrator.
  perform pg_temp.share_edit('private.billing_fulfil(uuid)',
    '    perform private.trial_keep(inv.user_id, tariff.id, previous);
', '    perform private.trial_keep(inv.user_id, tariff.id, previous);
    perform private.crew_sync(tariff.team_id);
');
  perform pg_temp.share_edit('private.billing_take_back(uuid)',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    if private.crew_plan_of(previous.team_id) is not null then
      perform private.crew_rest(previous.team_id, today);
      select * into previous from public.space_tariffs as t where t.id = previous.id;
    end if;
  end if;
');
  -- A plan bought for later waits as long as the one before it stands. The head's own goes on: who lives
  -- on it leaves by its last day.
  perform pg_temp.share_edit('private.billing_switch()',
    '    where s.current_ends_on < private.kyiv_today()
', '    where s.current_ends_on < private.kyiv_today() and not coalesce(private.crew_stands(t.team_id), false)
');
  perform pg_temp.share_edit('private.billing_switch_tariff(uuid)',
    '  if planned.tariff_id is null then
', '  if planned.tariff_id is null or coalesce(private.crew_stands(previous.team_id), false) then
');
  perform pg_temp.share_edit('private.billing_switch_tariff(uuid)',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    perform private.crew_sync(previous.team_id);
');

  -- Changes of a standing plan from other hands. A day that is named is meant as of today; the same day again
  -- comes with every change of the note or the places.
  perform pg_temp.share_edit('public.admin_mutate_space_tariff(uuid,uuid,timestamp with time zone,text,jsonb)',
    ' perform set_config(''soty.tariff_mutation'',''on'',true);
', ' if p_action <> ''update'' or (p_input->>''endsOn'')::date <> current_row.ends_on then
  perform private.crew_rest(current_row.team_id, private.kyiv_today());
 end if;
 perform set_config(''soty.tariff_mutation'',''on'',true);
');
  -- An old space goes to another person with its plan: it stands no more for the new space of the first one.
  perform pg_temp.share_edit('public.admin_reassign_space_tariff(uuid,uuid,boolean)',
    ' perform 1 from public.teams where id=previous.team_id for update;
', ' perform 1 from public.teams where id=previous.team_id for update;
 perform private.crew_rest(previous.team_id, private.kyiv_today());
 update private.crew_shares set plan_id = null where plan_id = previous.team_id and held_from is not null;
 update private.crew_spaces set plan_id = team_id where plan_id = previous.team_id and team_id <> previous.team_id;
');
  perform pg_temp.share_edit('public.admin_extend_space_tariff(uuid,integer,boolean)',
    'or (row_state = ''legacy'' and previous.ends_on + 3', 'or (row_state in (''legacy'', ''active'') and previous.ends_on + 3');
  perform pg_temp.share_edit('public.redeem_promo_code(text)',
    '  if existing.id is not null then
    stopped := existing.ends_on + 3 < today;
', '  if existing.id is not null then
    if private.crew_plan_of(existing.team_id) is not null then
      perform private.crew_rest(existing.team_id, today);
      select * into existing from public.space_tariffs as t where t.id = existing.id;
    end if;
    stopped := existing.ends_on + 3 < today;
');

  -- The end of the trial. Its own space may itself be on another's team by now.
  perform pg_temp.share_edit('private.trial_end(uuid,boolean)',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    if private.crew_plan_of(previous.team_id) is not null then
      perform private.crew_rest(previous.team_id, today);
      select * into previous from public.space_tariffs as t where t.id = previous.id;
    end if;
');
  perform pg_temp.share_edit('private.trial_back(private.billing_trials,boolean)',
    '  delete from private.billing_scheduled as s where s.tariff_id = previous.id;
', '  -- Whoever lived on this plan is back on their own, before the plan is what it was.
  perform private.crew_sync(previous.team_id);
  delete from private.billing_scheduled as s where s.tariff_id = previous.id;
');
  perform pg_temp.share_edit('private.trial_end(uuid,boolean)',
    '  update private.billing_invoices as i
     set status = case', '  -- Whoever lived on this plan is back on their own, before the plan is what it was.
  perform private.crew_sync(x.home_id) from (
    select distinct s.home_id from private.crew_shares as s join public.teams as t on t.id = s.home_id
     where t.owner_id = p_user and s.held_from is not null) as x;
  update private.billing_invoices as i
     set status = case');

  -- From the head down, always: also when a joined space is deleted, or it and the head would wait for each other.
  perform pg_temp.share_edit('private.crew_lock(uuid,uuid)',
    '    perform 1 from public.teams as t where t.id = p_team for update;', '    perform private.crew_lock_space(p_team);');
  perform pg_temp.share_edit('public.delete_space(uuid)',
    '  perform 1 from public.teams as team where team.id = p_team and team.owner_id = actor for update;
', '  if exists (select 1 from public.teams as team where team.id = p_team and team.owner_id = actor) then
    perform private.crew_lock(c.home_id, c.team_id) from private.crew_spaces as c where p_team in (c.team_id, c.plan_id);
    perform private.crew_lock_space(p_team);
  end if;
  perform 1 from public.teams as team where team.id = p_team and team.owner_id = actor for update;
');
  perform pg_temp.share_edit('public.delete_space(uuid)',
    '  -- Its tariff goes back to its owner, for the next space they create.', '  perform private.crew_plan_follows(p_team);
  -- Its tariff goes back to its owner, for the next space they create.');
end
$asks$;

-- 8. Who may call what ----------------------------------------------------------------------------

do $grants$
declare
  fn regprocedure;
begin
  foreach fn in array array[
    'private.space_own_capacity_bytes(uuid)', 'private.team_own_seat_limit(uuid)', 'private.team_own_buyer_limit(uuid)',
    'private.crew_held(uuid)', 'private.crew_plan_of(uuid)', 'private.crew_stands(uuid)',
    'private.crew_stood(uuid,timestamptz)', 'private.crew_open(uuid)', 'private.crew_plan_follows(uuid)', 'private.crew_lead(uuid)', 'private.crew_brings(uuid)',
    'private.crew_pool(uuid)', 'private.crew_free(uuid)', 'private.crew_needs(uuid,uuid[])',
    'private.crew_lock_space(uuid)', 'private.crew_rest(uuid,date)', 'private.crew_let_go(uuid,date)',
    'private.crew_sync(uuid)', 'private.crew_sync_due()', 'private.crew_moved()', 'private.crew_plan_moved()',
    'private.crew_plan_planned()', 'private.crew_plan_comes()', 'private.crew_days_switched()',
    'private.billing_people_fit(uuid,integer,integer,text)', 'public.admin_crew_needs(uuid,uuid[])',
    'public.crew_shares(uuid)', 'public.crew_share_set(uuid,uuid,integer,integer,integer)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end
$grants$;
grant execute on function public.admin_crew_needs(uuid, uuid[]) to authenticated;
grant execute on function public.crew_shares(uuid) to authenticated;
grant execute on function public.crew_share_set(uuid, uuid, integer, integer, integer) to authenticated;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    -- After midnight in Kyiv, before the plans bought for later begin (soty-billing-switch, at 3).
    perform cron.schedule('soty-crew-shares', '2-59/15 * * * *',
      $job$set statement_timeout = '60s'; select private.crew_sync_due()$job$);
  end if;
end
$cron$;
