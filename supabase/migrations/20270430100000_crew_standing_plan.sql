-- A «Team» plan that does not end (specs/104-owner-team).
--
-- * private.crew_standing names the space whose head keeps a team for good, and the gigabytes of its pool.
--   The plan itself is an ordinary row of public.space_tariffs with a far last day, so whatever reads a
--   plan reads this one.
-- * While the row is there the team is held whatever happens to the trial, to payments or to the calendar,
--   and nothing but private.crew_standing_end takes that plan away, shortens or moves it.
-- * Places are no part of it: how many people work in a space is a limit of that space.
-- * A plan whose days stand gives its cells still, past the last day it was bought for.
--
-- Forward-only: no row that is there is rewritten; without a row in private.crew_standing every space
-- is answered as before, but for the cells of a plan whose days stand.
-- Reverse: supabase/rollback/20270430100000_crew_standing_plan.sql.

set local lock_timeout = '250ms';

do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.teams, public.space_tariffs, private.billing_trials in share row exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '5s';

create table private.crew_standing (
  home_id uuid primary key references public.teams (id) on delete cascade,
  tariff_id uuid not null unique references public.space_tariffs (id) on delete cascade,
  -- The whole pool: what the spaces of the team are given and what the head's own space keeps.
  gb integer not null check (gb between 1 and 100000),
  began_at timestamptz not null default now()
);
alter table private.crew_standing enable row level security;
alter table private.crew_standing force row level security;
revoke all on table private.crew_standing from public, anon, authenticated, service_role;

create function private.crew_stays(p_home uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.crew_standing as s where s.home_id = p_home);
$$;

create or replace function pg_temp.standing_edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'STANDING_PLAN_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $edits$
begin
  perform pg_temp.standing_edit('private.space_own_capacity_bytes(uuid)', $t$  select coalesce((
    select case
$t$,
$t$  select coalesce((select s.gb * 1000000000::bigint from private.crew_standing as s where s.home_id = p_team), (
    select case
$t$);
  -- The head pays for no places: how many work in a space is no part of a standing plan.
  perform pg_temp.standing_edit('private.team_own_seat_limit(uuid)', $t$  select case
    when exists (
$t$,
$t$  select case
    when private.crew_stays(p_team) then null
    when exists (
$t$);
  -- Neither the calendar, nor the trial, nor closed payments end it.
  perform pg_temp.standing_edit('private.crew_lead(uuid)', $t$  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$,
$t$  if head.id is not null and private.crew_stays(p_home) then
    held := true;
    return;
  end if;
  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$);
  -- No last day is told of a plan that has none.
  perform pg_temp.standing_edit('private.space_tariff_state(uuid,timestamptz)', $t$  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$,
$t$  if private.crew_stays(p_team)
     and not exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner) then
    return query select 'active'::text, tariff.id, 'lead'::text, null::integer, private.team_seats_used(p_team),
                        null::date, null::timestamptz, null::timestamptz, null::integer, legacy,
                        private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$);
  -- The team of a standing plan is there before the first person and after the last.
  perform pg_temp.standing_edit('private.crew_drop(uuid,uuid)', $t$c.home_id = home and c.team_id <> home) then
$t$,
$t$c.home_id = home and c.team_id <> home)
     and not private.crew_stays(home) then
$t$);
  -- Nothing is sold over it, should payments open one day.
  perform pg_temp.standing_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', $t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
$t$,
$t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null
    or private.crew_stays(p_team)) then
$t$);
  -- A plan whose days stand gives its cells still. In a team on a standing plan the places are not counted,
  -- so the cells are for the person a space was opened to, not for everyone who works there.
  perform pg_temp.standing_edit('private.ai_daily_grant(uuid)', $t$           and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or m.user_id is not null)
$t$,
$t$           and (private.tariff_now() < private.kyiv_day_end(t.ends_on + 3) or private.crew_stands(t.team_id))
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or (m.user_id is not null and not private.crew_stays(t.team_id)))
$t$);
  perform pg_temp.standing_edit('private.ai_daily_grant(uuid)', $t$         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
$t$,
$t$         where share.held_from is not null
           and (team.owner_id = p_user or (m.user_id is not null and not private.crew_stays(share.home_id)))
$t$);
  perform pg_temp.standing_edit('private.task_cleanup_exempt_tables()', $t$    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
$t$,
$t$    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
    ('private', 'crew_standing', 'home_id,tariff_id', 'money and allowances'),
$t$);
end
$edits$;

-- What may not happen to it -----------------------------------------------------------------------

create function private.crew_standing_plan_kept() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.crew_standing as s where s.tariff_id = old.id)
     and (tg_op = 'DELETE' or new.plan_code <> old.plan_code or new.ends_on < old.ends_on
       or new.revoked_at is not null or new.team_id is distinct from old.team_id) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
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

create function private.crew_standing_begin(p_home uuid, p_gb integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  head public.teams%rowtype;
  address text;
  plan public.space_tariffs%rowtype;
  given bigint;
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
  select coalesce(sum(s.gb), 0) into given from private.crew_shares as s
   where s.home_id = head.id and s.held_from is not null;
  if p_gb is null or p_gb < given + (select b.used_gb from private.crew_brings(head.id) as b) then
    raise exception 'CREW_NO_ROOM' using errcode = 'PT409';
  end if;
  insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, ends_on, source,
                                    claimed_at, bound_at)
  select address, head.owner_id, head.id, p.code, greatest(0, private.team_seats_used(head.id) - p.base_seats),
         date '2099-12-31', 'manual', clock_timestamp(), clock_timestamp()
    from public.tariff_plans as p where p.code = 'lead'
  returning * into plan;
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (plan.id, head.id, null, 'granted', null, private.space_tariff_snapshot(plan));
  insert into private.crew_standing (home_id, tariff_id, gb) values (head.id, plan.id, p_gb);
  insert into private.crew_spaces (team_id, home_id, plan_id, gives_inserts, gave_at)
  values (head.id, head.id, head.id, true, now())
  on conflict (team_id) do nothing;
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
  delete from private.crew_standing as s where s.home_id = p_home;
  perform private.crew_drop(p_home, null);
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
    'private.crew_stays(uuid)', 'private.crew_standing_plan_kept()',
    'private.crew_standing_home_kept()', 'private.crew_standing_no_trial()',
    'private.crew_standing_begin(uuid,integer)', 'private.crew_standing_end(uuid)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end
$grants$;
