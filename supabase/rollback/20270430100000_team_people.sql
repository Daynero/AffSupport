-- Takes 20270430100000 back. A plan that stays is let go first, by hand and on purpose:
--   select private.crew_standing_end(home_id) from private.crew_standing;
-- and everybody leaves the team, or is taken back: a place does not fit into the table there was before.
-- Run it before supabase/rollback/20270423110000_team_shares.sql, and after 20270430110000_team_people_places.sql:
-- it refuses while that one stands.
begin;
set local lock_timeout = '250ms';

do $order$
begin
  if to_regprocedure('private.crew_waiting(uuid)') is not null then
    raise exception 'TEAM_PEOPLE_PLACES_STAND';
  end if;
end
$order$;

-- Never waits with the reads of the spaces behind it: takes everything at once, or tries again.
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.teams, public.space_tariffs, private.billing_trials, private.crew_standing,
        private.crew_spaces, private.crew_shares in access exclusive mode nowait;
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
  if exists (select 1 from private.crew_standing) or exists (select 1 from private.crew_shares) then
    raise exception 'TEAM_PEOPLE_IN_USE';
  end if;
end
$empty$;

drop trigger space_tariffs_standing on public.space_tariffs;
drop trigger teams_crew_standing on public.teams;
drop trigger billing_trials_standing on private.billing_trials;
drop function private.crew_begin(uuid,uuid);
drop function private.crew_days_stand(uuid);
drop function private.crew_enter(uuid,uuid,uuid);
drop function private.crew_give(uuid,uuid,integer,integer,text);
drop function private.crew_leads(uuid);
drop function private.crew_new_space(uuid,uuid);
drop function private.crew_own_gb(uuid);
drop function private.crew_standing_begin(uuid,integer,integer);
drop function private.crew_standing_end(uuid);
drop function private.crew_standing_home_kept();
drop function private.crew_standing_no_trial();
drop function private.crew_standing_plan_kept();
drop function private.crew_stays(uuid);
drop function private.crew_tidy(uuid);
drop function private.crew_unask(uuid);
drop function private.plan_people_used(uuid,text);
drop function public.crew_accept(uuid,uuid);
drop function public.crew_buy(uuid,integer,integer,uuid,integer);
drop function public.crew_people(uuid);
drop function public.crew_place_add(uuid,text,integer);
drop function public.crew_place_hint(uuid);
drop function public.crew_place_set(uuid,uuid,integer,integer,text);
drop function public.crew_told_seen(uuid);
drop function private.crew_pool(uuid);
drop function private.crew_free(uuid);
drop function private.crew_brings(uuid);
drop table private.crew_standing;
alter table private.crew_spaces drop column own_gb, drop column own_members, drop column tell;
drop table private.crew_shares;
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

-- The functions as they were, word for word.
set local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.ai_daily_grant(p_user uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (select g.daily_grant from private.ai_credit_grants g where g.user_id = p_user),
    (select
       case
         when s.legacy_accounts_before is null then s.base_daily_grant
         when exists (
           select 1 from auth.users u
           where u.id = p_user
             -- An account with no creation time (a hand-made row) counts as a current one.
             and (u.created_at is null or u.created_at < s.legacy_accounts_before)
             and (s.legacy_until is null or private.kyiv_today() <= s.legacy_until)
         ) then greatest(s.base_daily_grant, coalesce(plan_cells.cells, 0))
         else coalesce(plan_cells.cells, s.no_plan_daily_grant)
       end
     from private.ai_settings s
     cross join lateral (
       select greatest(
         sum(held.cells) filter (where held.own and held.source <> 'trial'),
         max(held.cells))::integer as cells
       from (
         select t.owner_id is not distinct from p_user as own, t.source,
                case when t.owner_id is distinct from p_user and t.helper_seats > 0 and m.seat_kind = 'helper'
                          and m.base_role <> 'admin'
                     then least(plan.cells_per_seat, (select r.helper_cells from private.billing_price_rules as r))
                     else plan.cells_per_seat end as cells
         from public.space_tariffs t
         join public.tariff_plans plan on plan.code = t.plan_code
         left join public.team_members m
           on m.team_id = t.team_id and m.user_id = p_user and m.status = 'active'
         where (t.revoked_at is null or t.revoked_at > private.tariff_now())
           and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or m.user_id is not null)
         union all
         select false, 'team',
                case when team.owner_id <> p_user and share.helpers > 0 and m.seat_kind = 'helper'
                          and m.base_role <> 'admin'
                     then least(plan.cells_per_seat, (select r.helper_cells from private.billing_price_rules as r))
                     else plan.cells_per_seat end
         from private.crew_shares share
         join public.teams team on team.id = share.team_id and team.status = 'active'
         join public.tariff_plans plan on plan.code = 'lead' and plan.cells_per_seat is not null
         left join public.team_members m
           on m.team_id = share.team_id and m.user_id = p_user and m.status = 'active'
         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
       ) as held
     ) as plan_cells
     where s.id)
  ) + coalesce((
    select sum(b.extra_daily)::integer
    from private.ai_credit_boosts b
    where b.user_id = p_user
      and private.kyiv_today() >= b.starts_on
      and private.kyiv_today() < b.ends_on
  ), 0);
$function$;

CREATE OR REPLACE FUNCTION private.billing_people_fit(p_team uuid, p_people integer, p_buyers integer, p_plan text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select private.billing_people_fit(p_team, p_people, p_buyers) and (p_plan is distinct from 'lead' or coalesce((
    select sum(private.team_seats_used(c.team_id)) <= p_people and sum(private.team_buyers(c.team_id, true)) <= p_buyers
      from private.crew_spaces as c where c.home_id = p_team), true));
$function$;

CREATE OR REPLACE FUNCTION private.billing_subscription_json(p_tariff space_tariffs)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'planCode', p_tariff.plan_code,
    'buyers', plan.base_seats + p_tariff.extra_seats - p_tariff.helper_seats,
    'helpers', p_tariff.helper_seats,
    'storageGb', p_tariff.extra_storage_gb,
    'source', p_tariff.source,
    'monthCents', private.billing_month_cents(
      p_tariff.plan_code, p_tariff.extra_seats, p_tariff.helper_seats, p_tariff.extra_storage_gb),
    'endsOn', coalesce(later.current_ends_on, p_tariff.ends_on)::text,
    'daysLeft', greatest(0, coalesce(later.current_ends_on, p_tariff.ends_on) - private.kyiv_today()),
    'active', p_tariff.ends_on >= private.kyiv_today(),
    'next', case when later.tariff_id is not null then jsonb_build_object(
      'planCode', later.plan_code,
      'buyers', later_plan.base_seats + later.extra_seats - later.helper_seats,
      'helpers', later.helper_seats,
      'storageGb', later.storage_gb,
      'startsOn', (later.current_ends_on + 1)::text,
      'endsOn', p_tariff.ends_on::text) end)
  from public.tariff_plans as plan
  left join private.billing_scheduled as later on later.tariff_id = p_tariff.id
  left join public.tariff_plans as later_plan on later_plan.code = later.plan_code
  where plan.code = p_tariff.plan_code;
$function$;

CREATE OR REPLACE FUNCTION private.billing_terms(p_user uuid, p_team uuid, p_kind text, p_plan text, p_buyers integer, p_helpers integer, p_storage_gb integer, p_period text, p_cells integer, OUT reason text, OUT tariff_id uuid, OUT plan_code text, OUT extra_seats integer, OUT helper_seats integer, OUT storage_gb integer, OUT months integer, OUT cells integer, OUT basis text, OUT next_before text, OUT price_cents integer, OUT credit_cents integer, OUT credit_days integer, OUT amount_cents integer, OUT starts text, OUT starts_on date, OUT ends_on date, OUT lost_days integer)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  rules private.billing_price_rules%rowtype;
  change record;
  buyers integer;
  held_buyers integer;
  days integer;
  delta integer;
  yearly boolean;
  on_trial boolean := private.billing_on_trial(p_user);
begin
  extra_seats := 0;
  helper_seats := 0;
  storage_gb := 0;
  credit_cents := 0;
  credit_days := 0;
  lost_days := 0;
  select * into rules from private.billing_price_rules as r where r.id;
  if p_team is null then
    -- One subscription is one space (owner, 2026-12-23). No space named means the next one, so every
    -- space there is must run on its own plan already: else the money is probably meant for it.
    if exists (
      select 1 from public.teams as tm
      where tm.owner_id = p_user and tm.status = 'active' and not private.crew_held(tm.id) and private.crew_plan_of(tm.id) is null and not exists (
        select 1 from public.space_tariffs as o
        where o.team_id = tm.id and o.revoked_at is null and o.ends_on + 3 >= today)
    ) then
      reason := 'CHOOSE_SPACE';
      return;
    end if;
    if (select count(*) from public.teams as tm where tm.owner_id = p_user and tm.status = 'active')
       >= (select s.max_spaces from private.billing_settings as s where s.id) then
      reason := 'SPACE_LIMIT';
      return;
    end if;
  elsif not exists (
    select 1 from public.teams as tm
    where tm.id = p_team and tm.owner_id = p_user and tm.status = 'active'
  ) then
    -- The same answer for another person's space and for one that does not exist.
    reason := 'SPACE_NOT_YOURS';
    return;
  end if;
  if p_kind <> 'cells' and (private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
    reason := 'SPACE_ON_TEAM';
    return;
  end if;
  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
  if tariff.id is not null and tariff.owner_id is distinct from p_user then
    reason := 'SPACE_NOT_YOURS';
    return;
  end if;
  tariff_id := tariff.id;
  if on_trial and exists (
    select 1 from private.billing_trials as kept join public.space_tariffs as held on held.id = kept.tariff_id
    where kept.user_id = p_user and held.revoked_at is null and held.id is distinct from tariff.id
  ) then
    reason := 'SPACE_LIMIT';
    return;
  end if;

  if p_kind = 'plan' then
    select * into plan from public.tariff_plans as p
    where p.code = p_plan and p.active and p.is_public and p.price_month_usd > 0;
    if plan.code is null then
      reason := 'PLAN_UNAVAILABLE';
      return;
    end if;
    plan_code := plan.code;
    buyers := coalesce(p_buyers, plan.base_seats);
    helper_seats := coalesce(p_helpers, 0);
    storage_gb := coalesce(p_storage_gb, 0);
    if buyers < plan.base_seats or buyers > rules.team_buyers_max
       or (buyers > plan.base_seats and not plan.extra_seats_allowed)
       or (plan.max_extra_seats is not null and buyers - plan.base_seats > plan.max_extra_seats)
       or helper_seats < 0 or helper_seats > private.billing_helpers_max(plan.code) then
      reason := 'SEATS_INVALID';
      return;
    end if;
    extra_seats := buyers - plan.base_seats + helper_seats;
    if storage_gb < 0 or storage_gb % 10 <> 0 or private.billing_storage_cents(storage_gb) is null
       or (storage_gb > 0 and not (private.billing_addons_allowed(plan.code) and private.billing_storage_sold(p_team))) then
      reason := 'STORAGE_INVALID';
      return;
    end if;
    months := case p_period when 'month' then 1 when 'year' then 12 end;
    if months is null then
      reason := 'PERIOD_INVALID';
      return;
    end if;
    if not private.billing_people_fit(p_team, buyers + helper_seats, buyers, plan.code) then
      reason := 'SEATS_IN_USE';
      return;
    end if;
    price_cents := private.billing_month_cents(plan.code, extra_seats, helper_seats, storage_gb)
      * case when months = 12 then rules.year_months else 1 end;
    select * into change from private.billing_change(tariff.id, plan.code, extra_seats, helper_seats, storage_gb);
    if change.reason is not null then
      reason := change.reason;
      return;
    end if;
    starts := change.starts;
    credit_cents := change.credit_cents;
    credit_days := change.credit_days;
    lost_days := change.lost_days;
    amount_cents := private.billing_after_credit(price_cents, credit_cents);
    days := private.billing_days(change.base, months, price_cents, amount_cents + credit_cents, amount_cents);
    starts_on := case when starts = 'later' then change.base + 1 when starts = 'extend' then change.base else today end;
    ends_on := change.base + days;
    basis := case when tariff.id is null then 'none' else private.billing_basis(tariff) end;
    next_before := private.billing_next(tariff.id);
    if ends_on > today + 1100 then
      reason := 'TERM_TOO_LONG';
    end if;
    return;
  end if;

  -- People, storage and cells need a plan that runs today, not its extra three days.
  if tariff.id is null or tariff.ends_on < today or not private.billing_addons_allowed(tariff.plan_code) then
    reason := 'NO_ACTIVE_PLAN';
    return;
  end if;
  plan_code := tariff.plan_code;
  starts_on := today;
  ends_on := tariff.ends_on;

  if p_kind = 'cells' and not on_trial then
    cells := p_cells;
    price_cents := private.billing_cells_cents(p_cells);
    amount_cents := price_cents;
    if amount_cents is null then
      reason := 'CELLS_INVALID';
    end if;
    return;
  end if;

  if p_kind = 'adjust' then
    next_before := private.billing_next(tariff.id);
    if next_before is not null then
      -- These terms end soon and the next ones are already bought.
      reason := 'CHANGE_SCHEDULED';
      return;
    end if;
    select * into plan from public.tariff_plans as p where p.code = tariff.plan_code;
    held_buyers := plan.base_seats + tariff.extra_seats - tariff.helper_seats;
    buyers := coalesce(p_buyers, held_buyers);
    -- `extra_seats`, `helper_seats` and `storage_gb` are what is added, not the new total.
    helper_seats := coalesce(p_helpers, tariff.helper_seats) - tariff.helper_seats;
    extra_seats := buyers - held_buyers + helper_seats;
    storage_gb := coalesce(p_storage_gb, tariff.extra_storage_gb) - tariff.extra_storage_gb;
    if buyers < held_buyers or helper_seats < 0 or buyers > rules.team_buyers_max
       or (buyers > held_buyers and not plan.extra_seats_allowed)
       or (plan.max_extra_seats is not null and buyers > held_buyers and buyers - plan.base_seats > plan.max_extra_seats)
       or (helper_seats > 0 and tariff.helper_seats + helper_seats > private.billing_helpers_max(plan.code)) then
      reason := 'SEATS_INVALID';
      return;
    end if;
    if storage_gb < 0 or storage_gb % 10 <> 0
       or private.billing_storage_cents(tariff.extra_storage_gb + storage_gb) is null
       or (storage_gb > 0 and not private.billing_storage_sold(p_team)) then
      reason := 'STORAGE_INVALID';
      return;
    end if;
    if extra_seats = 0 and storage_gb = 0 then
      reason := 'NOTHING_TO_BUY';
      return;
    end if;
    basis := private.billing_basis(tariff);
    delta := private.billing_month_cents(plan.code, tariff.extra_seats + extra_seats,
        tariff.helper_seats + helper_seats, tariff.extra_storage_gb + storage_gb)
      - private.billing_month_cents(plan.code, tariff.extra_seats, tariff.helper_seats, tariff.extra_storage_gb);
    if delta is null or delta <= 0 then
      -- A plan whose price was taken away: nothing to count from.
      reason := 'PLAN_UNAVAILABLE';
      return;
    end if;
    -- Until the plan's last day, at the rate the plan itself was bought.
    yearly := coalesce((
      select i.months = 12 from private.billing_invoices as i
      where i.tariff_id = tariff.id and i.kind = 'plan' and i.status = 'paid' and i.trial = on_trial
      order by i.paid_at desc limit 1), false);
    price_cents := greatest(100, ceil(
      delta::numeric * greatest(1, tariff.ends_on - today) / 30
      * case when yearly then rules.year_months / 12.0 else 1 end)::integer);
    amount_cents := price_cents;
    return;
  end if;

  reason := 'KIND_INVALID';
end;
$function$;

CREATE OR REPLACE FUNCTION private.crew_ask_of(p_ask uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select a.home_id from private.crew_asks as a
   where a.id = p_ask and a.created_at >= now() - interval '14 days'
     and a.email = (select lower(u.email) from auth.users as u
                     where u.id = auth.uid() and u.email_confirmed_at is not null);
$function$;

CREATE OR REPLACE FUNCTION private.crew_brings(p_team uuid, OUT gb integer, OUT buyers integer, OUT helpers integer, OUT used_gb integer, OUT used_buyers integer, OUT people integer)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_diagnosis(p_team uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
      'home_id', c.home_id,
      'head', c.home_id = p_team,
      'joined_at', c.joined_at,
      -- Whether the spaces of the team live on the head's plan now, and its last day.
      'plan_held', lead.held, 'plan_until', lead.until,
      'trial', private.trial_space(c.home_id),
      'held_from', s.held_from,
      'share', case when s.held_from is not null then
        jsonb_build_object('gb', s.gb, 'buyers', s.buyers, 'helpers', s.helpers) end,
      'uses', jsonb_build_object('gb', b.used_gb, 'buyers', b.used_buyers, 'people', b.people),
      'days_stand', (select x.crew_days_stand from private.billing_settings as x where x.id),
      -- The plan of its own, untouched while it is on the team, and the space where it lies: this one, or
      -- the old one of the same owner.
      'own', (select jsonb_build_object('space_id', own.team_id, 'plan', own.plan_code, 'ends_on', own.ends_on,
                'revoked', own.revoked_at is not null and own.revoked_at <= private.tariff_now())
                from private.team_current_tariff(coalesce(s.plan_id, private.crew_plan(p_team), p_team),
                  private.tariff_now()) as own where own.id is not null))
    || case when c.home_id = p_team and lead.held then jsonb_build_object(
      'pool', (select to_jsonb(x) from private.crew_pool(p_team) as x),
      'free', (select to_jsonb(x) from private.crew_free(p_team) as x)) else '{}'::jsonb end
    || case when c.home_id = p_team then jsonb_build_object(
      'needs', private.crew_needs(p_team, '{}'),
      'spaces', (select coalesce(jsonb_agg(jsonb_build_object('team_id', o.team_id, 'held_from', x.held_from,
                          'gb', x.gb, 'buyers', x.buyers, 'helpers', x.helpers) order by o.team_id), '[]'::jsonb)
                   from private.crew_spaces as o
                   left join private.crew_shares as x on x.team_id = o.team_id
                  where o.home_id = p_team and o.team_id <> p_team)) else '{}'::jsonb end
    from private.crew_spaces as c
    cross join lateral private.crew_lead(c.home_id) as lead
    cross join lateral private.crew_brings(p_team) as b
    left join private.crew_shares as s on s.team_id = c.team_id
   where c.team_id = p_team;
$function$;

CREATE OR REPLACE FUNCTION private.crew_drop(p_team uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if not exists (select 1 from private.crew_spaces as c where c.home_id = home and c.team_id <> home) then
    insert into private.crew_past as p (team_id, home_id, gave, until)
    select c.team_id, home, c.gives_inserts or coalesce(c.gave_until > now(), false), now() + private.crew_keeps()
      from private.crew_spaces as c where c.team_id = home
    on conflict (team_id, home_id) do update set gave = excluded.gave, until = excluded.until;
    delete from private.crew_spaces as c where c.team_id = home;
  end if;
  delete from private.crew_past as p where p.until < now();
end;
$function$;

CREATE OR REPLACE FUNCTION private.crew_free(p_home uuid, OUT gb integer, OUT buyers integer, OUT helpers integer)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_lead(p_home uuid, OUT held boolean, OUT closes date, OUT until date)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_needs(p_home uuid, p_teams uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_open(p_team uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from private.crew_shares as s
     where s.held_from is not null and (s.team_id = p_team or (s.plan_id = p_team
       and (select b.crew_days_stand from private.billing_settings as b where b.id))));
$function$;

CREATE OR REPLACE FUNCTION private.crew_plan_live(p_team uuid, p_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from public.space_tariffs as t
                  where t.team_id = p_team and t.starts_at <= p_at
                    and (t.revoked_at is null or t.revoked_at > p_at)
                    and p_at < private.kyiv_day_end(t.ends_on + 3));
$function$;

CREATE OR REPLACE FUNCTION private.crew_pool(p_home uuid, OUT gb integer, OUT buyers integer, OUT helpers integer)
 RETURNS record
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select floor(private.space_own_capacity_bytes(p_home) / 1000000000.0)::integer,
         coalesce(own.buyers, own.seats, 1000000),
         case when own.seats is null then 1000000 else greatest(0, own.seats - coalesce(own.buyers, own.seats)) end
    from (select private.team_own_seat_limit(p_home) as seats, private.team_own_buyer_limit(p_home) as buyers) as own;
$function$;

CREATE OR REPLACE FUNCTION private.crew_refusal(p_home uuid, p_teams uuid[])
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_rest(p_team uuid, p_day date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.crew_space_archived()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.crew_drop(new.id, auth.uid());
  delete from private.crew_asks as a where a.home_id = new.id;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.crew_stands(p_team uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select private.crew_plan_of(p_team) is not null
     and (select b.crew_days_stand from private.billing_settings as b where b.id);
$function$;

CREATE OR REPLACE FUNCTION private.crew_sync(p_home uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.legacy_only_spaces()
 RETURNS TABLE(team_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select team.id
  from public.teams as team
  where team.status = 'active'
    and private.team_legacy_open(team.id)
    and not exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = team.owner_id)
    and not exists (
      select 1 from public.space_tariffs as tariff
      where tariff.team_id = team.id
        and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
        and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
    );
$function$;

CREATE OR REPLACE FUNCTION private.space_capacity_bytes(p_team uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (select s.gb * 1000000000::bigint from private.crew_shares as s
      where s.team_id = p_team and s.held_from is not null),
    greatest(0, private.space_own_capacity_bytes(p_team) - coalesce((
      select sum(s.gb) * 1000000000::bigint from private.crew_shares as s
       where s.home_id = p_team and s.held_from is not null), 0))::bigint);
$function$;

CREATE OR REPLACE FUNCTION private.space_on_team_at(p_team uuid, p_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with side as (
    select s.id, s.owner_id, private.crew_plan_at(s.id, p_at) as plan_id
      from public.teams as s
     where s.id in (p_team, private.space_home(p_team)) and s.status = 'active'
  ), tariff as (
    select side.id as team_id, plan.invites_allowed
      from side
      join public.space_tariffs as t on t.team_id = side.plan_id
      join public.tariff_plans as plan on plan.code = t.plan_code
     where t.starts_at <= p_at
       and (t.revoked_at is null or t.revoked_at > p_at)
       and p_at < private.kyiv_day_end(t.ends_on + 3)
  ), team as (
    select s.id, exists (select 1 from public.admin_users as a where a.user_id = s.owner_id)
             or exists (select 1 from tariff where tariff.team_id = s.id and tariff.invites_allowed) as whole
      from side as s
  )
  select coalesce((
    select mine.whole or private.crew_held(p_team) or (
        exists (select 1 from tariff where tariff.team_id = p_team)
        and exists (select 1 from team as head where head.id <> p_team and head.whole))
      from team as mine where mine.id = p_team), false);
$function$;

CREATE OR REPLACE FUNCTION private.space_own_capacity_bytes(p_team uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((
    select case
      when pilot.max_space_bytes is null then coalesce(live.bytes, 25000000000)
      when live.source = 'paid' or private.has_guest_limit(team.owner_id)
        then greatest(pilot.max_space_bytes, live.bytes)
      else pilot.max_space_bytes + coalesce(live.extra_bytes, 0) end
    from public.teams team
    left join public.storage_r2_pilots pilot on pilot.user_id = team.owner_id and pilot.removed_at is null
    left join lateral (
      select tariff.source, tariff.extra_storage_gb * 1000000000::bigint as extra_bytes,
             ((plan.storage_gb_per_seat::numeric * (plan.base_seats + tariff.extra_seats - tariff.helper_seats)
               + (select r.helper_storage_gb from private.billing_price_rules as r) * tariff.helper_seats
               + tariff.extra_storage_gb) * 1000000000)::bigint as bytes
        from public.space_tariffs tariff
        join public.tariff_plans plan on plan.code = tariff.plan_code
       where tariff.team_id = team.id
         and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
         and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
         and plan.storage_gb_per_seat is not null
       order by tariff.ends_on desc, tariff.created_at desc
       limit 1) live on true
    where team.id = p_team and team.storage_backend = 'r2'), 0);
$function$;

CREATE OR REPLACE FUNCTION private.space_tariff_state(p_team uuid, p_at timestamp with time zone DEFAULT private.tariff_now())
 RETURNS TABLE(state text, tariff_id uuid, plan_code text, seats_total integer, seats_used integer, ends_on date, ends_at timestamp with time zone, grace_until timestamp with time zone, days_left integer, legacy_also boolean, pending_invites integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  owner uuid;
  tariff public.space_tariffs%rowtype;
  plan_seats integer;
  legacy boolean;
  live boolean := false;
  resolved text;
  remaining integer;
  on_team integer;
begin
  select team.owner_id into owner
  from public.teams as team where team.id = p_team and team.status = 'active';
  if owner is null then
    return query select 'none'::text, null::uuid, null::text, 0, 0, null::date, null::timestamptz,
                        null::timestamptz, null::integer, false, 0;
    return;
  end if;

  legacy := private.tariff_legacy_rule_enabled() and private.team_legacy_open(p_team);
  select current_tariff.* into tariff from private.team_current_tariff(p_team, p_at) as current_tariff;
  tariff.ends_on := tariff.ends_on + private.crew_stood(p_team, p_at);
  if tariff.id is not null then
    select plan.base_seats + tariff.extra_seats into plan_seats
    from public.tariff_plans as plan where plan.code = tariff.plan_code;
    remaining := tariff.ends_on - private.kyiv_today(p_at);
    live := (tariff.revoked_at is null or tariff.revoked_at > p_at)
      and p_at < private.kyiv_day_end(tariff.ends_on + 3);
  end if;

  select s.buyers + s.helpers into on_team from private.crew_shares as s
   where s.team_id = p_team and s.held_from is not null;
  if on_team is not null then
    return query select 'active'::text, tariff.id, 'lead'::text, on_team, private.team_seats_used(p_team), null::date,
                        null::timestamptz, null::timestamptz, null::integer, legacy, private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
    resolved := 'internal';
  elsif live then
    resolved := case when remaining > 3 then 'active' when remaining >= 0 then 'expiring' else 'grace' end;
    -- US2.2: while the legacy rule holds the space, it has no warnings.
    if resolved in ('expiring', 'grace') and legacy then
      resolved := 'legacy';
    end if;
  elsif legacy then
    resolved := 'legacy';
  elsif tariff.id is not null then
    resolved := 'blocked';
  else
    resolved := 'none';
  end if;

  return query select
    resolved,
    tariff.id,
    tariff.plan_code,
    case
      when resolved = 'internal' then null::integer
      when tariff.id is not null and (live or resolved = 'blocked') then greatest(0, plan_seats - (
        select coalesce(sum(s.buyers + s.helpers), 0)::integer from private.crew_shares as s
         where s.home_id = p_team and s.held_from is not null))
      else 50
    end,
    private.team_seats_used(p_team),
    tariff.ends_on,
    case when tariff.id is not null then private.kyiv_day_end(tariff.ends_on) end,
    case when tariff.id is not null then private.kyiv_day_end(tariff.ends_on + 3) end,
    remaining,
    legacy,
    private.team_pending_invites(p_team);
end;
$function$;

CREATE OR REPLACE FUNCTION private.task_cleanup_exempt_tables()
 RETURNS TABLE(schema_name text, table_name text, signature text, why text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  values
    ('private', 'agent_access_calls', 'id,access_id,user_id,team_id,tool,level,client,request_sha256,args_sha256,state,code,result_ref', 'keys, leases and devices'),
    ('private', 'agent_access_functions', 'name,signature,level,runs_as,team_arg,person_arg', 'keys, leases and devices'),
    ('private', 'agent_access_keys', 'id,user_id,name,key_tail,level', 'keys, leases and devices'),
    ('private', 'agent_access_spaces', 'access_id,team_id', 'keys, leases and devices'),
    ('private', 'task_cleanup_passes', 'state,coverage,schema_name,table_name,filenode', 'the queue itself'),
    ('private', 'agent_silence_launch_stops', 'generation_id,team_id,code', 'spaces, attempts and receipts'),
    ('private', 'agent_silence_quick_stops', 'attempt_id,team_id,code', 'spaces, attempts and receipts'),
    ('private', 'ai_allowance_reservations', 'id,user_id,feature,state', 'money and allowances'),
    ('private', 'ai_budget_months', 'updated_by', 'money and allowances'),
    ('private', 'ai_credit_bonus_uses', 'user_id,op_key', 'money and allowances'),
    ('private', 'ai_credit_bonuses', 'user_id,note,granted_by,source', 'money and allowances'),
    ('private', 'ai_credit_boosts', 'id,user_id,reason', 'money and allowances'),
    ('private', 'billing_trials', 'user_id,added_by,tariff_id,was_plan,was_source', 'money and allowances'),
    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
    ('private', 'ai_credit_grants', 'user_id,updated_by', 'money and allowances'),
    ('private', 'ai_credit_ledger', 'user_id,op_key,kind,feature,price_version', 'money and allowances'),
    ('private', 'ai_feature_allowances', 'feature', 'money and allowances'),
    ('private', 'ai_features', 'id', 'money and allowances'),
    ('private', 'ai_month_holds', 'op_key,subject_id,state', 'money and allowances'),
    ('private', 'ai_settings', 'price_version,updated_by', 'money and allowances'),
    ('private', 'ai_space_pilot', 'team_id,enabled_by', 'money and allowances'),
    ('private', 'ai_usage_events', 'feature,user_id,subject_id,model,outcome,stop_reason,op_key', 'money and allowances'),
    ('private', 'assistant_conversations', 'id,team_id,user_id,title', 'people, help and service settings'),
    ('private', 'billing_credits', 'id,to_invoice,from_invoice,from_payment', 'money and allowances'),
    ('private', 'billing_invoices', 'id,user_id,request_id,team_id,kind,plan_code,basis,source_before,starts,next_before,bonus_request_id,provider,provider_ref,checkout_url,status,attention,tariff_id,referral_code', 'money and allowances'),
    ('private', 'billing_journal', 'invoice_id,provider,event_id,kind,external_id,currency,payload_sha256,outcome,actor_id', 'money and allowances'),
    ('private', 'billing_payments', 'id,invoice_id,provider,external_id,currency', 'money and allowances'),
    ('private', 'billing_providers', 'code,kind', 'money and allowances'),
    ('private', 'billing_scheduled', 'tariff_id,plan_code', 'money and allowances'),
    ('private', 'bulk_trash_dismissals', 'group_id,actor_id', 'spaces, attempts and receipts'),
    ('private', 'catalog_image_journal', 'team_id,job_id,entry_id,publication_id,stage,code,actor_id', 'ids of jobs, pictures and publications'),
    ('private', 'code_names', 'look', 'people, help and service settings'),
    ('private', 'commercial_access_journal', 'id,owner_id,team_id,kind', 'money and allowances'),
    ('private', 'commercial_google_principals', 'actor_id,account_email,permission_id', 'money and allowances'),
    ('private', 'creation_closures', 'intent_id,team_id,origin,reason,code', 'spaces, attempts and receipts'),
    ('private', 'drive_credential_references', 'team_id,actor_id,credential_id', 'keys, leases and devices'),
    ('private', 'drive_oauth_transactions', 'team_id,actor_id,pkce_verifier_secret_id,request_origin,credential_id', 'keys, leases and devices'),
    ('private', 'google_drive_credentials', 'id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope', 'keys, leases and devices'),
    ('private', 'google_sheets_read_budgets', 'credential_id', 'keys, leases and devices'),
    ('private', 'guest_space_settings', 'space_name', 'people, help and service settings'),
    ('private', 'guest_spaces', 'user_id,team_id', 'people, help and service settings'),
    ('private', 'knowledge_video_rewards', 'user_id,youtube_id', 'people, help and service settings'),
    ('private', 'knowledge_video_views', 'user_id,youtube_id', 'people, help and service settings'),
    ('private', 'meta_connect_links', 'team_id,actor', 'keys, leases and devices'),
    ('private', 'meta_connections', 'social,actor,vault_secret_id,meta_user', 'keys, leases and devices'),
    ('private', 'meta_upload_enrollment', 'team_id', 'keys, leases and devices'),
    ('private', 'process_output_identity_fences', 'file_id', 'keys, leases and devices'),
    ('private', 'product_catalog_draws', 'team_id,pool,item_id', 'spaces, attempts and receipts'),
    ('private', 'quick_catalog_attempts', 'id,team_id,actor_id,attempt_key,command_digest', 'spaces, attempts and receipts'),
    ('private', 'recovery_route_wakes', 'route', 'keys, leases and devices'),
    ('private', 'recovery_settled_credentials', 'delegation_id,operation_id,job_id', 'keys, leases and devices'),
    ('private', 'referral_notices', 'id,kind,request_id,state,last_error', 'money and allowances'),
    ('private', 'referral_partners', 'user_id', 'money and allowances'),
    ('private', 'referral_public_codes', 'code,look,user_id', 'money and allowances'),
    ('private', 'referral_shares', 'payment_id,referrer_id', 'money and allowances'),
    ('private', 'removed_labels', 'label_id,team_id,scope,name,color,created_by,carriers,removed_by', 'spaces, attempts and receipts'),
    ('private', 'restitch_control_screen_ranges', 'range_grant_id,control_grant_id', 'keys, leases and devices'),
    ('private', 'restitch_global_videos', 'id,object_key,checksum,state,name,poster', 'keys, leases and devices'),
    ('private', 'restitch_native_controls', 'id,root_operation_id,team_id,actor_id,session_id,enrollment_id,native_instance_id,claim_id,auth_mode,process_alias_id', 'keys, leases and devices'),
    ('private', 'restitch_pool_choices', 'team_id,user_id,slot,mode', 'which files a person draws from, not the files'),
    ('private', 'restitch_pool_offs', 'user_id,content', 'what a picture shows, by its content'),
    ('private', 'restitch_released_executor_claims', 'root_operation_id,claim_id,native_instance_id,executor_id,operation_state,reason', 'keys, leases and devices'),
    ('private', 'restitch_selection_executor_claims', 'root_operation_id,claim_id,native_instance_id,executor_id,quiescence_id,terminal_outcome', 'keys, leases and devices'),
    ('private', 'restitch_selection_executors', 'root_operation_id,executor_id,state', 'keys, leases and devices'),
    ('private', 'restitch_tail_copies', 'id,video_id,shape_key,kind,sha256,object_key,state,made_by,retire_reason', 'keys, leases and devices'),
    ('private', 'restitch_tail_copy_demand', 'shape_key,actor_id,video_id,team_id', 'keys, leases and devices'),
    ('private', 'restitch_tail_tickets', 'video_id,actor_id,team_id', 'keys, leases and devices'),
    ('private', 'settle_row_failures', 'scope,row_id,last_code', 'people, help and service settings'),
    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
    ('private', 'space_insert_roots', 'team_id,folder_id,name,description,added_by', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_sets', 'team_id,run_by,run_job', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_clips', 'team_id,material_id,content_id,root_id,folder_id,name', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'crew_looks', 'home_id,content_id,counted_by,holder', 'what a picture shows, by its content'),
    ('private', 'crew_spaces', 'team_id,home_id,plan_id,added_by', 'spaces, attempts and receipts'),
    ('private', 'crew_asks', 'id,home_id,email,asked_by', 'spaces, attempts and receipts'),
    ('private', 'crew_past', 'team_id,home_id', 'spaces, attempts and receipts'),
    ('private', 'space_clip_auto', 'team_id,folder_id,user_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_auto_looks', 'team_id,folder_id,user_id,content_id,holder', 'what a picture shows, by its content'),
    ('private', 'space_clip_blind', 'team_id,content_id,sprite_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_folders', 'team_id,folder_id,sort_lease', 'what a picture shows, by its content'),
    ('private', 'space_clip_looking', 'team_id,content_id,holder', 'what a picture shows, by its content'),
    ('private', 'space_clip_looks', 'team_id,content_id,shows,action,subject,tags,writing', 'what a picture shows, by its content'),
    ('private', 'space_clip_sorted', 'team_id,folder_id,content_id,theme_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_themes', 'id,team_id,folder_id,name,family,about', 'what a picture shows, by its content'),
    ('private', 'space_create_requests', 'actor_id,idempotency_key,team_id', 'spaces, attempts and receipts'),
    ('private', 'space_folder_audits', 'team_id,after_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_commits', 'team_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_drift', 'team_id,material_id,problem', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_entries', 'team_id,material_id,parent_id,kind,name,name_key,alias,alias_key,state,content_v,changed_by_installation,freed_parent_id,freed_key', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_flags', 'team_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_mounts', 'id,team_id,user_id,installation,host_hash,device,token_hash,old_token_hash,state,reason', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_ops', 'team_id,device,op,request_hash,material_id,conflict_id,refused_ids,refused_codes,refused_causes', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_streams', 'team_id,epoch,channel', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_trashed', 'team_id,device,gesture,material_id,user_id,op,event_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_uploads', 'id,team_id,device,op,request_hash,parent_id,name,content_v,item_id,base_v,material_id,conflict_id,replaced_v', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_openings', 'team_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_asks', 'id,team_id,buyer_id,kind,asked_by,state,closed_by', 'spaces, attempts and receipts'),
    ('private', 'space_pool_helpers', 'team_id,user_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_log', 'team_id,actor_id,action,person_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_places', 'team_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_shares', 'team_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pools', 'team_id,manager_id,owner_id', 'spaces, attempts and receipts'),
    ('private', 'space_removals', 'team_ref,owner_ref,tariff_ref,last_refusal', 'spaces, attempts and receipts'),
    ('private', 'space_share_files', 'object_id,team_id,state,verdict,claim_id,upload_id,error_code', 'stored bytes, not the file that shows them'),
    ('private', 'space_share_unranked', 'team_id', 'stored bytes, not the file that shows them'),
    ('private', 'space_sprite_rebuilds', 'object_id,team_id,reason,state,claim_id,lease_hash,claimed_by,error_code', 'stored bytes, not the file that shows them'),
    ('private', 'space_storage_journal', 'operation_id,stage,outcome,code,team_id,ingress,client', 'stored bytes, not the file that shows them'),
    ('private', 'space_storage_removed_spaces', 'team_ref,last_error', 'stored bytes, not the file that shows them'),
    ('private', 'storage_r2_pilot_events', 'actor_id,user_id,action', 'people, help and service settings'),
    ('private', 'support_conversations', 'id,user_name,lang,mode,taken_by,needs_human,claim', 'people, help and service settings'),
    ('private', 'support_counters', 'name', 'people, help and service settings'),
    ('private', 'support_messages', 'conversation_id,author,kind,body,file_id,sensitive', 'people, help and service settings'),
    ('private', 'support_outbox', 'conversation_id,target,kind,body,buttons,state,error', 'people, help and service settings'),
    ('private', 'support_usage', 'conversation_id,model,outcome', 'people, help and service settings'),
    ('private', 'task_attachment_cleanup', 'id,team_id,task_id,material_id>,actor_id,state,reason,operation_id', 'the queue itself'),
    ('private', 'task_owned_uploads', 'material_id>,team_id,task_id,actor_id,upload_operation_id,parent_folder_id,drive_file_id,space_upload_id', 'the queue itself'),
    ('private', 'task_upload_intents', 'team_id,actor_id,task_id,request_key', 'spaces, attempts and receipts'),
    ('private', 'team_bulk_trash_groups', 'id,team_id,actor_id,source_ids', 'what a person put in the trash'),
    ('private', 'team_bulk_trash_items', 'group_id,material_id>,idempotency_key,error_code', 'what a person put in the trash'),
    ('private', 'team_recovery_claim_receipts', 'delegation_id,request_id,state,response_secret_id,operation_id', 'keys, leases and devices'),
    ('private', 'team_recovery_credentials', 'delegation_id,audience,operation_id,job_id', 'keys, leases and devices'),
    ('private', 'team_recovery_delegations', 'id,team_id,actor_id,installation_id,rotation_id,rotation_secret_id,agent_block_reason,agent_block_code', 'keys, leases and devices'),
    ('private', 'team_recovery_enrollments', 'id,team_id,actor_id,installation_id,delegation_id,response_secret_id', 'keys, leases and devices'),
    ('private', 'team_recovery_rate_buckets', 'installation_id,kind', 'keys, leases and devices'),
    ('private', 'team_recovery_retirement_attempts', 'actor_id,attempt_id,installation_id', 'keys, leases and devices'),
    ('private', 'team_recovery_retirement_rates', 'actor_id', 'keys, leases and devices'),
    ('private', 'two_factor_entries', 'id,owner,name,vault_secret_id', 'people, help and service settings'),
    ('private', 'vady_classes', 'class,area,title_uk,check_fn,heal_fn', 'people, help and service settings'),
    ('private', 'vady_digests', 'kind,outcome', 'people, help and service settings'),
    ('private', 'vady_settings', 'connect_code_hash,agent_token_sha256', 'people, help and service settings'),
    ('private', 'vady_waiting', 'class,key', 'people, help and service settings'),
    ('private', 'workspace_pauses', 'id,team_id,state', 'spaces, attempts and receipts'),
    ('private', 'workspace_recoveries', 'id,pause_id,team_id,state', 'spaces, attempts and receipts'),
    ('private', 'workspace_recovery_items', 'id,recovery_id,pause_item_id,team_id,state,stage,reason_code,operation_id,attempt_id', 'spaces, attempts and receipts'),
    ('private', 'write_once_receipts', 'team_id,actor_id,request_id,request_digest,result_id', 'spaces, attempts and receipts'),
    ('public', 'acquisition_sources', 'user_id,kind,value', 'people, help and service settings'),
    ('public', 'admin_users', 'user_id', 'people, help and service settings'),
    ('public', 'analytics_daily_events', 'event_name', 'people, help and service settings'),
    ('public', 'analytics_daily_tool_outcomes', 'tool,local_app_version,platform', 'people, help and service settings'),
    ('public', 'app_update_settings', 'remind_below,updated_by', 'people, help and service settings'),
    ('public', 'geo_options', 'code', 'people, help and service settings'),
    ('public', 'knowledge_guide_progress', 'user_id,place', 'people, help and service settings'),
    ('public', 'knowledge_places', 'place', 'people, help and service settings'),
    ('public', 'knowledge_video_progress', 'user_id', 'people, help and service settings'),
    ('public', 'knowledge_videos', 'place,youtube_id,updated_by,title_uk,title_en', 'people, help and service settings'),
    ('public', 'language_options', 'code', 'people, help and service settings'),
    ('public', 'profiles', 'id,email,display_name,avatar_url,language,plan,account_status,transcript_delete_pref', 'people, help and service settings'),
    ('public', 'promo_attempts', 'user_id,reason', 'money and allowances'),
    ('public', 'promo_codes', 'id,code,plan_code,then_plan_code,owner_label,referrer_id,created_by', 'money and allowances'),
    ('public', 'promo_redemptions', 'id,code_id,user_id,plan_code,outcome,tariff_id', 'money and allowances'),
    ('public', 'referral_accruals', 'id,payment_id,referrer_id,referred_id', 'money and allowances'),
    ('public', 'referral_attributions', 'referred_id,referrer_id,code,source', 'money and allowances'),
    ('public', 'referral_codes', 'user_id,code', 'money and allowances'),
    ('public', 'referral_requests', 'id,user_id,kind,wallet,network,purpose,user_note,status,decided_by,admin_note,tx_hash', 'money and allowances'),
    ('public', 'release_testers', 'user_id,added_by', 'people, help and service settings'),
    ('public', 'role_permissions', 'role,permission', 'people, help and service settings'),
    ('public', 'space_derivative_jobs', 'object_id,team_id,reason,state,claimed_by_device,error_code,claim_id,lease_hash,claimed_by', 'stored bytes, not the file that shows them'),
    ('public', 'space_object_purges', 'object_id,team_id,r2_key,reason,state,last_error_code', 'stored bytes, not the file that shows them'),
    ('public', 'space_object_refs', 'object_id,owner_kind,owner_id,team_id,category', 'stored bytes, not the file that shows them'),
    ('public', 'space_objects', 'id,team_id,kind,content_id,sha256,content_type,r2_key,derivative_of,variant,codec,state,usage_category,md5,charged_to', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_reconciliations', 'id,team_id,state,last_key,last_error', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_reservations', 'id,team_id,operation_id,purpose,state,created_by,charged_to', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_usage', 'team_id,category', 'stored bytes, not the file that shows them'),
    ('public', 'space_tariff_notices', 'id,tariff_id,kind,state,last_error,requested_by', 'money and allowances'),
    ('public', 'space_tariffs', 'id,owner_email,owner_id,team_id,plan_code,source,external_ref,note,granted_by', 'money and allowances'),
    ('public', 'space_upload_derivatives', 'upload_id,variant,content_type,staging_key,state,md5,reject_reason', 'stored bytes, not the file that shows them'),
    ('public', 'storage_r2_pilots', 'user_id,added_by', 'people, help and service settings'),
    ('public', 'support_goals', 'id,slug,currency,title_en,title_uk,description_en,description_uk,status', 'people, help and service settings'),
    ('public', 'tariff_payments', 'id,tariff_id,payer_id,note,created_by,billing_payment_id', 'money and allowances'),
    ('public', 'tariff_plans', 'code,name_uk,name_en,summary_uk,summary_en,billing_period,features', 'money and allowances'),
    ('public', 'tariff_settings', 'admin_telegram,admin_email,updated_by', 'money and allowances'),
    ('public', 'team_audit_events', 'id,team_id,actor_id,actor_label_snapshot,action,target,result,error_code', 'a history of what happened'),
    ('public', 'team_catalog_events', 'team_id,material_id,event_kind,parent_folder_id', 'a history of what happened'),
    ('public', 'user_catalog_publication_time', 'user_id,time_of_day', 'people, help and service settings'),
    ('public', 'windows_app_waitlist', 'user_id,email', 'people, help and service settings')
$function$;

CREATE OR REPLACE FUNCTION private.team_buyer_limit(p_team uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when share.team_id is not null then case when share.helpers > 0 then share.buyers end
              when own.seats < given.seats then 0
              else own.seats - given.seats end
    from (select private.team_own_buyer_limit(p_team) as seats) as own
    cross join (select coalesce(sum(s.buyers), 0)::integer as seats from private.crew_shares as s
                 where s.home_id = p_team and s.held_from is not null) as given
    left join (select s.* from private.crew_shares as s
                where s.team_id = p_team and s.held_from is not null) as share on true;
$function$;

CREATE OR REPLACE FUNCTION private.team_seat_limit(p_team uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when share.seats is not null then share.seats
              when own.seats < given.seats then 0
              else own.seats - given.seats end
    from (select private.team_own_seat_limit(p_team) as seats) as own
    cross join (select coalesce(sum(s.buyers + s.helpers), 0)::integer as seats from private.crew_shares as s
                 where s.home_id = p_team and s.held_from is not null) as given
    left join (select s.buyers + s.helpers as seats from private.crew_shares as s
                where s.team_id = p_team and s.held_from is not null) as share on true;
$function$;

CREATE OR REPLACE FUNCTION private.team_tariff_json(p_team uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  st record;
  plan public.tariff_plans%rowtype;
  is_owner boolean;
  seat_limit integer;
begin
  select * into st from private.space_tariff_state(p_team, private.tariff_now());
  select tariff_plan.* into plan from public.tariff_plans as tariff_plan where tariff_plan.code = st.plan_code;
  select team.owner_id = p_user into is_owner from public.teams as team where team.id = p_team;
  is_owner := coalesce(is_owner, false);
  seat_limit := private.team_seat_limit(p_team);
  return jsonb_build_object(
    'tariffToday', private.kyiv_today()::text,
    'state', st.state,
    'planCode', st.plan_code,
    'planNameUk', plan.name_uk,
    'planNameEn', plan.name_en,
    'seatsTotal', st.seats_total,
    'seatsUsed', st.seats_used,
    'pendingInvites', st.pending_invites,
    'canInvite', seat_limit is null or coalesce(plan.invites_allowed, false) or seat_limit > 1,
    'endsOn', case when is_owner then st.ends_on::text end,
    'endsAt', case when is_owner then to_jsonb(st.ends_at) end,
    'graceUntil', case when is_owner then (st.ends_on + 3)::text end,
    'daysLeft', case when is_owner then st.days_left end,
    'isOwner', is_owner,
    'onTeam', (
      select jsonb_build_object('home', home.name, 'stands', b.crew_days_stand,
          -- The days of their own plan, as many as there would be today off the team.
          'ownDaysLeft', case when is_owner then own.ends_on
            - case when b.crew_days_stand then share.held_from else private.kyiv_today() end end)
        from private.crew_shares as share
        join public.teams as home on home.id = share.home_id
        join private.billing_settings as b on b.id
        left join lateral (
          select t.ends_on from public.space_tariffs as t
           where t.team_id = coalesce(share.plan_id, share.team_id) and t.revoked_at is null
           order by t.ends_on desc, t.created_at desc limit 1) as own on true
       where share.team_id = p_team and share.held_from is not null),
    'updaterPausedByTariff', exists (
      select 1 from public.team_catalog_updaters as updater
      where updater.team_id = p_team and updater.paused_by_tariff_at is not null
    ),
    'recovery',private.workspace_recovery_json(p_team,p_user),
    -- Told to members too, without the dates: under the legacy rule the state alone cannot say
    -- whether a paid tariff still covers the space.
    'current', private.crew_open(p_team) or exists (
      select 1 from public.space_tariffs as paid
      where paid.id = st.tariff_id
        and (paid.revoked_at is null or paid.revoked_at > private.tariff_now())
        and private.tariff_now() < private.kyiv_day_end(paid.ends_on + 3)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.validate_commercial_tariff()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare capacity integer;
begin
  if new.team_id is not null then
    perform 1 from public.teams where id = new.team_id for update;
    if new.owner_id is not null and not exists (select 1 from public.teams where id = new.team_id and owner_id = new.owner_id) then
      raise exception 'TARIFF_BOUND' using errcode = 'P0001';
    end if;
    select base_seats + new.extra_seats into capacity from public.tariff_plans where code = new.plan_code;
    if new.revoked_at is null and capacity < private.team_seats_used(new.team_id) then
      raise exception 'SEATS_IN_USE' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_space_tariff(p_id uuid, p_plan text, p_ends_on date, p_extra_seats integer, p_note text, p_external_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := private.require_tariff_admin();
  previous public.space_tariffs%rowtype;
  updated public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  was_allowed boolean;
  new_ends date;
  new_extra integer;
begin
  if coalesce(current_setting('soty.tariff_mutation',true),'off') <> 'on' then
    raise exception 'WRONG_STATE' using errcode='P0001';
  end if;
  select * into previous from public.space_tariffs where id = p_id for update;
  if previous.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if previous.revoked_at is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  new_ends := coalesce(p_ends_on, previous.ends_on);
  new_extra := coalesce(p_extra_seats, previous.extra_seats);
  if coalesce(p_plan, previous.plan_code) = previous.plan_code and new_extra = previous.extra_seats then
    select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
  else
    plan := private.checked_tariff_terms(coalesce(p_plan, previous.plan_code), new_extra);
  end if;
  if new_ends <> previous.ends_on and new_ends < private.kyiv_today() then
    raise exception 'TARIFF_DATE_INVALID' using errcode = '22023';
  end if;
  if previous.team_id is not null
     and plan.base_seats + new_extra < private.team_seats_used(previous.team_id) then
    raise exception 'SEATS_IN_USE' using errcode = '22023';
  end if;
  was_allowed := private.team_workspace_allowed(previous.team_id);

  update public.space_tariffs as tariff
     set plan_code = plan.code,
         ends_on = new_ends,
         extra_seats = new_extra,
         note = nullif(btrim(p_note), ''),
         external_ref = nullif(btrim(p_external_ref), ''),
         updated_at = clock_timestamp()
   where tariff.id = p_id
  returning * into updated;

  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (p_id, updated.team_id, actor, 'updated',
          private.space_tariff_snapshot(previous), private.space_tariff_snapshot(updated));
  perform private.after_space_tariff_change(updated.team_id, was_allowed);
  return private.admin_tariff_row(p_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.crew_ask(p_home uuid, p_email text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  address text := lower(btrim(coalesce(p_email, '')));
  made uuid;
begin
  perform private.crew_head(p_home);
  if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(address) > 320 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.crew_lock(p_home, p_home);
  delete from private.crew_asks as a where a.home_id = p_home and a.created_at < now() - interval '14 days';
  if (select count(*) from private.crew_asks as a where a.home_id = p_home) >= 100 then
    raise exception 'RATE_LIMITED' using errcode = 'PT409';
  end if;
  insert into private.crew_asks as a (home_id, email, asked_by) values (p_home, address, auth.uid())
  on conflict (home_id, email) do update set created_at = now(), asked_by = excluded.asked_by
  returning a.id into made;
  return made;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crew_decline(p_ask uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if private.crew_ask_of(p_ask) is not null then
    delete from private.crew_asks as a where a.id = p_ask;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crew_join(p_ask uuid, p_team uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  home uuid := private.crew_ask_of(p_ask);
begin
  if home is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.teams as t
                  where t.id = p_team and t.owner_id = auth.uid() and t.status = 'active') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform private.crew_put(home, p_team, auth.uid());
  delete from private.crew_asks as a where a.id = p_ask;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crew_overview(p_team uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := auth.uid();
  home uuid := private.space_home(p_team);
begin
  if me is null or not private.can(p_team, 'view', me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The head: the spaces, who works there and how full they are. Not one file.
  if private.crew_runs(p_team, me) and coalesce(home, p_team) = p_team
     and (home is not null or private.space_on_team(p_team)) then
    return jsonb_build_object('role', 'head',
      'spaces', (
        select jsonb_agg(jsonb_build_object(
            'id', t.id, 'name', t.name, 'owner', private.person_label(t.owner_id), 'own', t.id = p_team,
            'people', (select coalesce(jsonb_agg(private.person_label(m.user_id) order by m.joined_at, m.id), '[]'::jsonb)
                         from public.team_members as m where m.team_id = t.id and m.status = 'active'),
            'usedBytes', private.space_used_bytes(t.id), 'capacityBytes', private.space_capacity_bytes(t.id),
            'lapsed', not private.space_on_team(t.id),
            'gives', case when coalesce(c.gives_inserts, true) then 'on'
                          when c.gives_asked_at is not null then 'asked' else 'off' end,
            'clips', case when coalesce(c.gives_inserts, true) then
              (select count(*) from private.space_insert_given(t.id)) end,
            -- Of how many the clips are, while they are still being looked at.
            'total', case when coalesce(c.gives_inserts, true) then private.space_insert_total(t.id) end
          ) order by t.id <> p_team, lower(t.name), t.id)
          from public.teams as t
          left join private.crew_spaces as c on c.team_id = t.id
         where t.id = p_team or c.home_id = p_team),
      'asks', (
        select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'email', a.email,
                 'until', a.created_at + interval '14 days') order by a.created_at desc, a.id), '[]'::jsonb)
          from private.crew_asks as a
         where a.home_id = p_team and a.created_at >= now() - interval '14 days'));
  end if;
  -- Whoever joined: whose team it is, and their own word about their inserts.
  if home is not null and home <> p_team
     and exists (select 1 from public.teams as t where t.id = p_team and t.owner_id = me) then
    return (
      select jsonb_build_object('role', 'joined',
          'head', private.person_label(coalesce(private.pool_manager(home), h.owner_id)), 'home', h.name,
          'gives', case when c.gives_inserts then 'on' when c.gives_asked_at is not null then 'asked' else 'off' end,
          'clips', (select count(*) from private.space_insert_given(p_team)),
          'spaces', (select count(*) from private.crew_spaces as o where o.home_id = home),
          'bySoty', c.added_by is distinct from me, 'since', c.joined_at)
        from private.crew_spaces as c join public.teams as h on h.id = c.home_id
       where c.team_id = p_team);
  end if;
  return jsonb_build_object('role', 'none');
end;
$function$;

CREATE OR REPLACE FUNCTION public.crew_share_set(p_home uuid, p_team uuid, p_gb integer, p_buyers integer, p_helpers integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.crew_shares(p_team uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.crew_take_back(p_ask uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  delete from private.crew_asks as a
   where a.id = p_ask and auth.uid() is not null and private.crew_runs(a.home_id, auth.uid());
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_space_removal_preview(p_team uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  actor_role text;
begin
  if actor is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  actor_role := private.team_role(p_team, actor);
  if actor_role is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if actor_role <> 'owner' then
    return jsonb_build_object('role', actor_role);
  end if;

  return jsonb_build_object(
    'role', actor_role,
    'purgeAfter', clock_timestamp() + private.space_removal_term(),
    'storedPictures', (
      select count(*) from private.catalog_image_publications as picture
      where picture.team_id = p_team and picture.state = 'ready'
    ) + (
      select count(*) from private.launch_creative_images as picture
      where picture.team_id = p_team and picture.state = 'ready'
    ),
    'sharedLinks', (
      select count(*) from public.space_share_links as link
      join public.team_materials as file on file.id = link.material_id and file.lifecycle = 'active'
      where link.team_id = p_team and link.revoked_at is null
    ),
    'otherMembers', (
      select count(*) from public.team_members as member
      where member.team_id = p_team and member.status = 'active' and member.user_id <> actor
    ),
    'pendingInvitations', (
      select count(*) from public.team_invitations as invitation
      where invitation.team_id = p_team and invitation.state = 'pending'
        and invitation.expires_at > clock_timestamp()
    ),
    'files', (
      select count(*) from public.team_materials as material
      where material.team_id = p_team and material.lifecycle = 'active'
        and material.kind = 'file' and material.companion_of is null
    ),
    'catalogs', (
      select count(*) from public.team_product_catalogs as catalog
      join public.team_materials as material
        on material.id = catalog.material_id and material.lifecycle = 'active'
      where catalog.team_id = p_team
    ),
    'tasks', (select count(*) from public.team_tasks as task where task.team_id = p_team),
    'launches', (
      select count(*) from public.team_launches as launch
      where launch.team_id = p_team and launch.archived_at is null
    ),
    'accounts', (
      select count(*) from public.team_accounts as account
      where account.team_id = p_team and account.archived_at is null
    ),
    'storedVideos', (
      select count(*) from private.catalog_video_r2_copies as copy
      where copy.team_id = p_team and copy.state = 'ready'
    ),
    'tariff', exists (
      select 1 from public.space_tariffs as tariff
      where tariff.team_id = p_team and tariff.revoked_at is null
        and tariff.ends_on >= private.kyiv_today()
    ),
    'driveFolder', (
      select connection.root_folder_name from public.team_drive_connections as connection
      where connection.team_id = p_team and connection.state <> 'detached'
      order by connection.created_at desc limit 1
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.my_crew_asks()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'home', h.name, 'head', private.person_label(a.asked_by),
      'spaces', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.created_at, t.id),
                                 '[]'::jsonb)
                   from public.teams as t
                  where t.owner_id = auth.uid() and t.status = 'active' and t.id <> a.home_id
                    and private.space_home(t.id) is null and private.space_is_r2(t.id))
    ) order by a.created_at desc, a.id), '[]'::jsonb)
    from private.crew_asks as a
    join public.teams as h on h.id = a.home_id and h.status = 'active'
   where private.crew_ask_of(a.id) is not null;
$function$;

do $grants$
declare
  fn regprocedure;
begin
  foreach fn in array array['private.crew_pool(uuid)', 'private.crew_free(uuid)', 'private.crew_brings(uuid)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end
$grants$;
commit;
