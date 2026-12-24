-- Team auto-expansion (specs/099-payments/team-auto-expansion.md), part 1: the settings, what is
-- asked for, the budget, and seats.
--
-- Nothing is charged by itself. What a team asks for beyond its paid plan becomes a NEED. Needs
-- inside the owner's budget are held; the owner pays one ordinary 099 addition (`adjust`) for those
-- that are due, and only the paid plan gives seats or gigabytes. An unpaid invitation never counts
-- as a paid seat, so every check of seats written before this one goes on meaning what it meant.
--
-- Lock order: the space (`teams`), then needs. A purchase locks the person, the plan, the space.
-- Nothing here locks a plan.
--
-- `billing_settings.expansion_enabled` is off. While it is off no need is ever written, and without
-- needs each function replaced below answers as its previous body did.

alter table private.billing_settings add column expansion_enabled boolean not null default false;

create table private.billing_expansion_spaces (
  team_id uuid primary key references public.teams(id) on delete cascade,
  -- Whose decision it is. A space with another owner starts from «off».
  owner_id uuid not null,
  enabled boolean not null default false,
  budget_cents integer not null default 0,
  seats boolean not null default true,
  storage boolean not null default true,
  shrink boolean not null default false,
  revision integer not null default 1,
  -- How much of the plan came from needs: only this may be offered for removal at a renewal.
  auto_buyers integer not null default 0,
  auto_helpers integer not null default 0,
  auto_storage_gb integer not null default 0,
  -- The plan has grown, and what it gave is not handed out yet: the next settling does it.
  grown boolean not null default false,
  -- The plan got smaller, and what was kept may have no room now: the next settling looks.
  shrunk boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  constraint billing_expansion_budget_check check (budget_cents between 0 and 10000000),
  constraint billing_expansion_auto_check check (auto_buyers >= 0 and auto_helpers >= 0 and auto_storage_gb >= 0)
);

create table private.billing_expansion_needs (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  resource text not null,
  -- waiting: inside the budget, held. refused: the owner has to decide. ready: there is room now,
  -- the file is asked for again. done, canceled: over.
  state text not null default 'waiting',
  reason text,
  seat_kind text,
  invitation_id uuid references public.team_invitations(id) on delete cascade,
  -- A helper who is to become a buyer.
  member_id uuid references public.team_members(id) on delete cascade,
  actor_id uuid,
  -- The same action asked again is the same need.
  operation_key text not null,
  bytes bigint not null default 0,
  -- Whose bytes: one content counts once, whoever asked for it.
  content_id text,
  -- To be paid now. An invitation is not, until the person comes.
  due boolean not null default true,
  -- When the person came; anything else is due from the start.
  due_at timestamptz,
  -- The owner has had a letter about it.
  told boolean not null default false,
  -- Paid for: these bytes are kept for whoever asked.
  held boolean not null default false,
  expires_at timestamptz not null default 'infinity',
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  constraint billing_expansion_needs_resource_check check (
    (resource = 'seat' and seat_kind in ('buyer', 'helper') and bytes = 0 and content_id is null)
    or (resource = 'storage' and seat_kind is null and bytes > 0 and content_id ~ '^[0-9a-f]{64}$'
        and invitation_id is null and member_id is null)),
  constraint billing_expansion_needs_state_check check (state in ('waiting', 'refused', 'ready', 'done', 'canceled')),
  constraint billing_expansion_needs_reason_check check (
    case when state = 'refused' then reason is not null and reason in ('over_budget', 'plan_limit', 'group_limit') else reason is null end),
  constraint billing_expansion_needs_key_check check (char_length(operation_key) between 1 and 200),
  constraint billing_expansion_needs_settled_check check ((state in ('done', 'canceled')) = (settled_at is not null))
);
create unique index billing_expansion_needs_open_idx on private.billing_expansion_needs (team_id, operation_key)
  where state in ('waiting', 'refused', 'ready');
create index billing_expansion_needs_invitation_idx on private.billing_expansion_needs (invitation_id)
  where invitation_id is not null;
create index billing_expansion_needs_member_idx on private.billing_expansion_needs (member_id)
  where member_id is not null;

-- Rows are only added. No names of files, no addresses, nothing of a provider's.
create table private.billing_expansion_log (
  id bigint generated always as identity primary key,
  -- Not foreign keys: the journal outlives what it tells about.
  team_id uuid not null,
  need_id uuid,
  invoice_id uuid,
  actor_id uuid,
  kind text not null,
  resource text,
  seat_kind text,
  amount integer,
  before_cents integer,
  after_cents integer,
  outcome text not null,
  flow_id uuid,
  operation_id uuid,
  attempt_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  constraint billing_expansion_log_kind_check check (char_length(kind) between 1 and 40),
  constraint billing_expansion_log_outcome_check check (char_length(outcome) between 1 and 60)
);
create index billing_expansion_log_team_idx on private.billing_expansion_log (team_id, id desc);
create trigger billing_expansion_log_no_change before update or delete on private.billing_expansion_log
  for each row execute function private.billing_journal_is_append_only();
create trigger billing_expansion_log_no_truncate before truncate on private.billing_expansion_log
  for each statement execute function private.billing_journal_is_append_only();

do $closed$
declare
  t text;
begin
  foreach t in array array['billing_expansion_spaces', 'billing_expansion_needs', 'billing_expansion_log'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public, anon, authenticated, service_role', t);
  end loop;
end $closed$;

-- ---------------------------------------------------------------------------------------------
-- What there is.

create function private.expansion_uuid(p_setting text)
returns uuid
language sql
stable
set search_path = ''
as $$
  select case when v ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then v::uuid end
  from (select lower(current_setting(p_setting, true)) as v) as s;
$$;

create function private.expansion_note(
  p_team uuid, p_kind text, p_outcome text, p_need private.billing_expansion_needs default null,
  p_before integer default null, p_after integer default null, p_amount integer default null, p_invoice uuid default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.billing_expansion_log (
    team_id, need_id, invoice_id, actor_id, kind, resource, seat_kind, amount, before_cents, after_cents, outcome,
    flow_id, operation_id, attempt_id)
  values (
    p_team, (p_need).id, p_invoice, coalesce(auth.uid(), (p_need).actor_id), p_kind, (p_need).resource,
    (p_need).seat_kind, p_amount, p_before, p_after, p_outcome,
    private.expansion_uuid('soty.flow_id'), private.expansion_uuid('soty.operation_id'),
    private.expansion_uuid('soty.attempt_id'));
$$;

-- The plan an addition can be bought for: the lead's, running today, with no other one bought ahead.
create function private.expansion_tariff(p_team uuid)
returns public.space_tariffs
language sql
stable
security definer
set search_path = ''
as $$
  select t from public.space_tariffs as t
  join public.teams as tm on tm.id = t.team_id and tm.status = 'active' and tm.owner_id = t.owner_id
  where t.id = private.billing_target_tariff(tm.owner_id, p_team)
    and t.plan_code = 'lead' and t.ends_on >= private.kyiv_today()
    and private.billing_next(t.id) is null
    and not exists (select 1 from public.admin_users as staff where staff.user_id = tm.owner_id);
$$;

-- Whether this space may ask for more of a resource now. `limits`: whether the owner's limits of
-- the buyers hold — while auto-expansion is on, whatever it may buy.
create function private.expansion_active(p_team uuid, p_resource text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce((select s.expansion_enabled from private.billing_settings as s where s.id), false) then
    return false;
  end if;
  return private.billing_is_open()
    and exists (
      select 1 from private.billing_expansion_spaces as e
      join public.teams as tm on tm.id = e.team_id and tm.owner_id = e.owner_id
      where e.team_id = p_team and e.enabled
        and case p_resource when 'seat' then e.seats when 'storage' then e.storage when 'limits' then true else false end)
    and (private.expansion_tariff(p_team)).id is not null
    and (p_resource <> 'storage' or private.billing_storage_sold(p_team));
end;
$$;

-- An invitation nobody paid a seat for.
create function private.expansion_unpaid(p_invitation uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.billing_expansion_needs as n
    where n.invitation_id = p_invitation and n.state = 'waiting');
$$;

create or replace function private.team_pending_invites(p_team uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.team_invitations as invitation
  where invitation.team_id = p_team
    and invitation.state = 'pending'
    and invitation.expires_at > now()
    and not private.expansion_unpaid(invitation.id);
$$;

create or replace function private.team_buyers(p_team uuid, p_admins_only boolean default false)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select (select count(*) from public.team_members as m join public.teams as team on team.id = m.team_id
          where m.team_id = p_team and m.status = 'active'
            and (m.user_id = team.owner_id or m.base_role = 'admin'
                 or (not p_admins_only and m.seat_kind = 'buyer'))
            and not exists (select 1 from public.admin_users as staff where staff.user_id = m.user_id))::integer
    + (select count(*) from public.team_invitations as i
       where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()
         and not private.expansion_unpaid(i.id)
         and (i.initial_role = 'admin' or (not p_admins_only and i.seat_kind = 'buyer')))::integer;
$$;

-- 20261130100000. Where the space may ask for more seats, its people are counted by kind below.
create or replace function private.assert_team_seat_free(
  p_team uuid,
  p_count_invitations boolean default true,
  p_exclude_invitation uuid default null,
  p_exclude_email text default null
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  seat_limit integer := private.team_seat_limit(p_team);
  used integer;
begin
  if seat_limit is null then
    return;
  end if;
  used := private.team_seat_members(p_team);
  if p_count_invitations then
    used := used + (
      select count(*)::integer
      from public.team_invitations as invitation
      where invitation.team_id = p_team
        and invitation.state = 'pending'
        and invitation.expires_at > now()
        and invitation.id is distinct from p_exclude_invitation
        and (p_exclude_email is null or lower(invitation.target_email::text) <> lower(p_exclude_email))
        and not private.expansion_unpaid(invitation.id)
    );
  end if;
  if used >= seat_limit and not private.expansion_active(p_team, 'seat') then
    raise exception 'SEATS_FULL' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- What it costs.

-- A month of these terms at the rate the plan was bought; a year is cheaper by the month.
create function private.expansion_month(p_tariff public.space_tariffs, p_buyers integer, p_helpers integer, p_storage_gb integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select ceil(private.billing_month_cents(p_tariff.plan_code, p_buyers - plan.base_seats + p_helpers, p_helpers, p_storage_gb)
    * case when coalesce((
        select i.months = 12 from private.billing_invoices as i
        where i.tariff_id = p_tariff.id and i.kind = 'plan' and i.status = 'paid'
        order by i.paid_at desc limit 1), false)
      then rules.year_months / 12.0 else 1 end)::integer
  from public.tariff_plans as plan cross join private.billing_price_rules as rules
  where plan.code = p_tariff.plan_code;
$$;

-- `private.space_capacity_bytes` of the plan with other numbers. `p_grows`: only what grows with
-- them, without the larger limit an old agreement gives.
create function private.expansion_capacity(
  p_tariff public.space_tariffs, p_buyers integer, p_helpers integer, p_storage_gb integer, p_grows boolean default false
)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when pilot.max_space_bytes is null or (p_grows and own.paid) then live.bytes
    when own.paid then greatest(pilot.max_space_bytes, live.bytes)
    else pilot.max_space_bytes + p_storage_gb * 1000000000::bigint end
  from public.tariff_plans as plan
  cross join lateral (
    select ((plan.storage_gb_per_seat::numeric * p_buyers
      + (select r.helper_storage_gb from private.billing_price_rules as r) * p_helpers
      + p_storage_gb) * 1000000000)::bigint as bytes) as live
  cross join lateral (select p_tariff.source = 'paid' or private.has_guest_limit(p_tariff.owner_id) as paid) as own
  left join public.storage_r2_pilots as pilot on pilot.user_id = p_tariff.owner_id and pilot.removed_at is null
  where plan.code = p_tariff.plan_code;
$$;

-- The seats of a plan and who sits on them. An unpaid invitation sits on none.
create function private.expansion_seats(
  p_tariff public.space_tariffs,
  out buyers integer, out helpers integer, out buyers_used integer, out helpers_used integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select plan.base_seats + p_tariff.extra_seats - p_tariff.helper_seats, p_tariff.helper_seats,
         private.team_buyers(p_tariff.team_id),
         private.team_seats_used(p_tariff.team_id) - private.team_buyers(p_tariff.team_id)
  from public.tariff_plans as plan where plan.code = p_tariff.plan_code;
$$;

-- Needs that still stand. held: inside the budget. due: to be paid now. asked: due, and what only
-- the owner can let through. now: asked, without a seat nobody was invited to yet. all: held, and
-- what only the owner can let through.
create function private.expansion_live(p_team uuid, p_scope text)
returns setof private.billing_expansion_needs
language sql
stable
security definer
set search_path = ''
as $$
  select n.* from private.billing_expansion_needs as n
  where n.team_id = p_team and n.state in ('waiting', 'refused', 'ready') and n.expires_at > now()
    and case p_scope
      when 'held' then n.state = 'waiting'
      when 'due' then n.state = 'waiting' and n.due
      when 'asked' then (n.state = 'waiting' and n.due) or (n.state = 'refused' and n.reason = 'over_budget')
      when 'now' then (n.state = 'waiting' and n.due)
        or (n.state = 'refused' and n.reason = 'over_budget' and n.operation_key not like 'ask:%')
      when 'all' then n.state = 'waiting' or (n.state = 'refused' and n.reason = 'over_budget')
      when 'open' then n.state in ('waiting', 'refused', 'ready')
      else false end
    and (n.invitation_id is null or exists (
      select 1 from public.team_invitations as i
      where i.id = n.invitation_id and i.state = 'pending' and i.expires_at > now()))
    and (n.member_id is null or exists (
      select 1 from public.team_members as m
      where m.id = n.member_id and m.status = 'active' and m.seat_kind = 'helper'))
    -- The same file came another way, or whoever asked is no longer here.
    and (n.content_id is null or (
      not exists (
        select 1 from public.space_objects as o
        where o.team_id = n.team_id and o.content_id = n.content_id and o.kind = 'original' and o.state = 'committed')
      and exists (
        select 1 from public.team_members as m
        where m.team_id = n.team_id and m.user_id = n.actor_id and m.status = 'active')));
$$;

-- What is reserved already for this very file, whoever uploads it: it is stored once.
create function private.expansion_uploading(p_team uuid, p_content text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(max(r.bytes), 0)::bigint
  from public.space_storage_reservations as r
  join public.space_uploads as u on u.reservation_id = r.id
  where r.team_id = p_team and r.state in ('reserved', 'uncertain') and u.declared_content_id = p_content;
$$;

-- What the plan has to become for these needs, and what a month of it costs. A helper may sit on a
-- buyer's paid seat; a buyer never sits on a helper's. Seats bring their gigabytes only once they
-- are paid, so storage counts on those that would be paid for now.
create function private.expansion_target(
  p_tariff public.space_tariffs, p_scope text,
  out buyers integer, out helpers integer, out storage_gb integer,
  out before_cents integer, out after_cents integer, out reason text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c record;
  n record;
  due record;
  plan public.tariff_plans%rowtype;
  need numeric;
  b integer;
  h integer;
begin
  select * into c from private.expansion_seats(p_tariff);
  select * into plan from public.tariff_plans as p where p.code = p_tariff.plan_code;
  select count(*) filter (where x.seat_kind = 'buyer')::integer as buyers,
         (count(*) filter (where x.seat_kind = 'helper') - count(x.member_id))::integer as helpers,
         (select coalesce(sum(file.bytes), 0) from (
            select greatest(0, max(f.bytes) - private.expansion_uploading(p_tariff.team_id, f.content_id)) as bytes
            from private.expansion_live(p_tariff.team_id, p_scope) as f
            where f.resource = 'storage' group by f.content_id) as file) as bytes
    into n from private.expansion_live(p_tariff.team_id, p_scope) as x;
  buyers := greatest(c.buyers, c.buyers_used + n.buyers);
  helpers := greatest(c.helpers, c.buyers_used + c.helpers_used + n.buyers + n.helpers - buyers);
  storage_gb := p_tariff.extra_storage_gb;
  if n.bytes > 0 then
    b := buyers;
    h := helpers;
    if p_scope in ('held', 'all', 'asked') then
      select count(*) filter (where x.seat_kind = 'buyer')::integer as buyers,
             (count(*) filter (where x.seat_kind = 'helper') - count(x.member_id))::integer as helpers
        into due from private.expansion_live(p_tariff.team_id, case p_scope when 'held' then 'due' else 'now' end) as x;
      b := greatest(c.buyers, c.buyers_used + due.buyers);
      h := greatest(c.helpers, c.buyers_used + c.helpers_used + due.buyers + due.helpers - b);
    end if;
    need := n.bytes + private.expansion_taken(p_tariff.team_id);
    if need > private.expansion_capacity(p_tariff, b, h, storage_gb) then
      storage_gb := storage_gb + 10 * ceil(
        (need - private.expansion_capacity(p_tariff, b, h, storage_gb, true)) / 10000000000)::integer;
    end if;
  end if;
  before_cents := private.expansion_month(p_tariff, c.buyers, c.helpers, p_tariff.extra_storage_gb);
  after_cents := private.expansion_month(p_tariff, buyers, helpers, storage_gb);
  if after_cents is null
     or buyers > (select r.team_buyers_max from private.billing_price_rules as r)
     or (plan.max_extra_seats is not null and buyers - plan.base_seats > plan.max_extra_seats)
     or helpers > greatest(c.helpers, private.billing_helpers_max(plan.code)) then
    reason := 'plan_limit';
  elsif after_cents > (select e.budget_cents from private.billing_expansion_spaces as e where e.team_id = p_tariff.team_id)
        and after_cents > before_cents then
    reason := 'over_budget';
  end if;
end;
$$;

-- Paid for by somebody's need and not used yet. `p_except`: a content that is being asked for.
create function private.expansion_kept(p_team uuid, p_except text default null)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(file.bytes), 0)::bigint from (
    -- While it is being uploaded its reservation counts already.
    select greatest(0, max(n.bytes) - private.expansion_uploading(p_team, n.content_id)) as bytes
    from private.expansion_live(p_team, 'open') as n
    where n.state = 'ready' and n.held and n.content_id is distinct from p_except
    group by n.content_id) as file;
$$;

-- Bytes nobody else may take: stored, being uploaded, and paid for by somebody's need.
create function private.expansion_taken(p_team uuid, p_except text default null)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select private.space_used_bytes(p_team) + private.space_reserved_bytes(p_team) + private.expansion_kept(p_team, p_except);
$$;

-- ---------------------------------------------------------------------------------------------
-- What happens to needs.

-- Closes the needs that ended, gives room to the ones it is there for, oldest first, and lets
-- through what the budget allows now. After the plan has grown (`grown`) the room is kept for
-- whoever asked. Doing it twice does nothing the second time.
create function private.expansion_settle(p_team uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.billing_expansion_needs%rowtype;
  tariff public.space_tariffs%rowtype;
  c record;
  target record;
  b integer;
  h integer;
  -- With a smaller plan bought ahead, no more than that one will hold (099).
  buyers_max integer;
  seats_max integer;
  paid boolean;
  less boolean;
  asks boolean;
  capacity bigint;
  taken bigint;
  uploading bigint;
  wants bigint;
  kept bigint;
  moved integer := 0;
begin
  if not exists (select 1 from private.billing_expansion_needs as x
                 where x.team_id = p_team and x.state in ('waiting', 'refused', 'ready'))
     and not exists (select 1 from private.billing_expansion_spaces as e where e.team_id = p_team and (e.grown or e.shrunk)) then
    return 0;
  end if;
  perform 1 from public.teams as tm where tm.id = p_team for no key update;
  -- Undone with everything else when something below fails, so a payment is handed out once.
  update private.billing_expansion_spaces as e set grown = false where e.team_id = p_team and e.grown;
  paid := found;

  for n in
    update private.billing_expansion_needs as x
       set state = case when x.held and exists (
             select 1 from public.space_objects as o
             where o.team_id = x.team_id and o.content_id = x.content_id and o.kind = 'original' and o.state = 'committed')
             then 'done' else 'canceled' end,
           reason = null, settled_at = clock_timestamp()
     where x.team_id = p_team and x.state in ('waiting', 'refused', 'ready')
       and x.id not in (select l.id from private.expansion_live(p_team, 'open') as l)
    returning x.*
  loop
    if n.state = 'done' then
      perform private.expansion_note(p_team, 'used', 'uploading', n);
    else
      -- Paid for, and the file never came.
      perform private.expansion_note(p_team, 'canceled', case when n.held and n.expires_at <= now() then 'unused' else 'gone' end, n);
    end if;
    moved := moved + 1;
  end loop;

  select t.* into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(null, p_team)
    and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3);
  if tariff.id is null then
    return moved;
  end if;
  seats_max := private.team_seat_limit(p_team);
  select later_plan.base_seats + later.extra_seats - later.helper_seats into buyers_max
  from private.billing_scheduled as later join public.tariff_plans as later_plan on later_plan.code = later.plan_code
  where later.tariff_id = tariff.id;

  -- The plan got smaller, the money back for one: what was kept and has no room now waits again, or
  -- ends where the owner has turned the asking off. Only then: a file that replaces another counts
  -- beside it until it is in, and that takes nothing from what was paid for.
  capacity := private.space_capacity_bytes(p_team);
  update private.billing_expansion_spaces as e set shrunk = false where e.team_id = p_team and e.shrunk;
  less := found;
  if less then
    asks := exists (select 1 from private.billing_expansion_spaces as e where e.team_id = p_team and e.enabled and e.storage);
    for n in
      select x.* from private.billing_expansion_needs as x
      where x.team_id = p_team and x.state = 'ready' and x.held
        and x.bytes > private.expansion_uploading(p_team, x.content_id)
      order by x.expires_at desc, x.id desc
    loop
      exit when private.expansion_taken(p_team) <= capacity;
      update private.billing_expansion_needs as x
         set state = case when asks then 'waiting' else 'canceled' end, held = false,
             expires_at = clock_timestamp() + interval '14 days',
             settled_at = case when not asks then clock_timestamp() end
       where x.id = n.id;
      if not asks then
        perform private.expansion_note(p_team, 'canceled', 'off', n);
      end if;
      moved := moved + 1;
    end loop;
  end if;

  -- Counted once: a folder of files is hundreds of needs, and this runs inside the payment.
  taken := private.expansion_taken(p_team);
  for n in
    select x.* from private.billing_expansion_needs as x
    where x.team_id = p_team and x.state in ('waiting', 'refused') and x.reason is distinct from 'group_limit'
    -- What was just paid for goes to whoever it was paid for: those who are here, those the owner
    -- let through, and only then an invitation nobody came by. What got free, to the longest wait.
    order by case when not paid or (x.state = 'waiting' and x.due) then 0 when x.state = 'refused' then 1 else 2 end,
             case when paid then coalesce(x.due_at, x.created_at) else x.created_at end, x.id
  loop
    if n.resource = 'seat' then
      select * into c from private.expansion_seats(tariff);
      b := c.buyers_used + case when n.seat_kind = 'buyer' then 1 else 0 end;
      h := c.helpers_used + case when n.seat_kind = 'helper' then 1 else 0 end - case when n.member_id is not null then 1 else 0 end;
      if b <= least(c.buyers, buyers_max) and b + h <= least(c.buyers + c.helpers, seats_max) then
        update private.billing_expansion_needs as x
           set state = 'done', reason = null, settled_at = clock_timestamp() where x.id = n.id;
        if n.member_id is not null then
          update public.team_members as m set seat_kind = n.seat_kind, updated_at = clock_timestamp()
           where m.id = n.member_id and m.status = 'active';
        end if;
        perform private.expansion_note(p_team, 'granted', case when paid then 'paid' else 'free' end, n);
        moved := moved + 1;
        continue;
      end if;
    else
      -- What this very file has already: being uploaded, or kept for somebody else who asked for it.
      uploading := private.expansion_uploading(p_team, n.content_id);
      wants := greatest(0, n.bytes - uploading);
      select greatest(0, coalesce(max(x.bytes), 0) - uploading) into kept from private.billing_expansion_needs as x
      where x.team_id = p_team and x.state = 'ready' and x.held and x.content_id = n.content_id;
      if taken - kept + wants <= capacity then
        update private.billing_expansion_needs as x
           set state = 'ready', reason = null, held = paid,
               expires_at = clock_timestamp() + interval '24 hours'
         where x.id = n.id;
        if paid then
          taken := taken + greatest(0, wants - kept);
        end if;
        perform private.expansion_note(p_team, 'granted', case when paid then 'paid' else 'free' end, n);
        moved := moved + 1;
        continue;
      end if;
    end if;

    -- No room. What was refused may fit the budget by now.
    if n.state = 'refused' and private.expansion_active(p_team, n.resource) then
      if n.resource = 'seat' and n.invitation_id is null and n.member_id is null then
        -- Asked for without an invitation: the budget is there, so it can be sent now.
        update private.billing_expansion_needs as x set state = 'waiting', reason = null, due = false where x.id = n.id;
        select * into target from private.expansion_target(tariff, 'held');
        update private.billing_expansion_needs as x
           set state = case when target.reason is null then 'done' else 'refused' end,
               reason = target.reason, due = true,
               settled_at = case when target.reason is null then clock_timestamp() end
         where x.id = n.id;
      else
        update private.billing_expansion_needs as x set state = 'waiting', reason = null where x.id = n.id;
        select * into target from private.expansion_target(tariff, 'held');
        if target.reason is not null then
          update private.billing_expansion_needs as x set state = 'refused', reason = target.reason where x.id = n.id;
        end if;
      end if;
      if target.reason is null then
        perform private.expansion_note(p_team, 'allowed', 'budget', n, target.before_cents, target.after_cents);
        moved := moved + 1;
      end if;
    end if;
  end loop;
  return moved;
end;
$$;

-- What waits was inside the budget when it was asked for. A lower budget, or somebody else's file in
-- the room it counted on, may have changed that: then the newest files go to the owner's decision.
-- An invitation stays: it was sent, and the payment itself asks the budget again.
-- Not a part of the settling: a seat being asked for right now must not push a file out.
create function private.expansion_trim(p_team uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.billing_expansion_needs%rowtype;
  tariff public.space_tariffs%rowtype;
  target record;
  moved integer := 0;
begin
  if not private.expansion_active(p_team, 'storage')
     or not exists (select 1 from private.billing_expansion_needs as x
                    where x.team_id = p_team and x.state = 'waiting' and x.resource = 'storage') then
    return 0;
  end if;
  perform 1 from public.teams as tm where tm.id = p_team for no key update;
  tariff := private.expansion_tariff(p_team);
  -- An invoice is out for what waits. Until it is paid or runs out, what it was made for stays.
  if exists (select 1 from private.billing_invoices as i
             where i.tariff_id = tariff.id and i.kind = 'adjust' and i.status in ('open', 'processing')
               and i.expires_at > now()) then
    return 0;
  end if;
  loop
    select * into target from private.expansion_target(tariff, 'held');
    exit when target.reason is null or target.storage_gb = tariff.extra_storage_gb;
    update private.billing_expansion_needs as x set state = 'refused', reason = target.reason
     where x.id = (select l.id from private.expansion_live(p_team, 'held') as l
                   where l.resource = 'storage' order by l.created_at desc, l.id desc limit 1)
    returning * into n;
    exit when n.id is null;
    perform private.expansion_note(p_team, 'refused', target.reason, n, target.before_cents, target.after_cents);
    moved := moved + 1;
  end loop;
  return moved;
end;
$$;

-- Somebody needs a seat of a kind. The space is locked by the caller. Null when a paid one took
-- them, `waiting` when it is inside the budget, else why not — then nothing is held.
create function private.expansion_admit_seat(
  p_team uuid, p_kind text, p_invitation uuid, p_member uuid, p_due boolean, p_actor uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  key text := case when p_invitation is not null then 'invitation:' || p_invitation::text else 'member:' || p_member::text end;
  n private.billing_expansion_needs%rowtype;
  target record;
  again boolean := exists (
    select 1 from private.billing_expansion_needs as x
    where x.team_id = p_team and x.operation_key = key and x.state = 'waiting' and x.seat_kind = p_kind);
begin
  insert into private.billing_expansion_needs (team_id, resource, seat_kind, invitation_id, member_id, actor_id, operation_key, due)
  values (p_team, 'seat', p_kind, p_invitation, p_member, p_actor, key, p_due)
  on conflict (team_id, operation_key) where state in ('waiting', 'refused', 'ready')
    do update set seat_kind = excluded.seat_kind, state = 'waiting', reason = null
  returning * into n;
  perform private.expansion_settle(p_team);
  select * into n from private.billing_expansion_needs as x where x.id = n.id;
  if n.state <> 'waiting' then
    return null;
  end if;
  if not private.expansion_active(p_team, 'seat') then
    return 'off';
  end if;
  select * into target from private.expansion_target(private.expansion_tariff(p_team), 'held');
  if target.reason is not null then
    return target.reason;
  end if;
  if not again then
    perform private.expansion_note(p_team, 'reserved', 'budget', n, target.before_cents, target.after_cents);
  end if;
  return 'waiting';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Seats.

-- 20270225200000. Where the space may ask for more, a buyer is never made a helper for want of a
-- seat, and nobody comes in on a seat that is not paid.
create or replace function private.team_seat_kind_assign()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(new.team_id);
  asked text := nullif(current_setting('soty.seat_kind', true), '');
  is_admin boolean;
  open_seats boolean;
  invitation record;
  accepted uuid;
  c record;
begin
  if tg_table_name = 'team_invitations' then
    is_admin := new.initial_role = 'admin';
    if private.expansion_active(new.team_id, 'seat') then
      new.seat_kind := case when asked = 'helper' then 'helper' else 'buyer' end;
      buyers := coalesce(buyers, 0);
    else
      new.seat_kind := case when buyers is null or private.team_buyers(new.team_id) < buyers then 'buyer' else 'helper' end;
    end if;
  else
    is_admin := new.base_role = 'admin';
    if new.status <> 'active' then
      return new;
    end if;
    if exists (select 1 from public.teams as team where team.id = new.team_id and team.owner_id = new.user_id) then
      new.seat_kind := 'buyer';
      return new;
    end if;
    if tg_op = 'INSERT' or old.status <> 'active' then
      open_seats := private.expansion_active(new.team_id, 'seat');
      if exists (select 1 from private.billing_expansion_spaces as e where e.team_id = new.team_id) then
        accepted := private.expansion_uuid('soty.accepted_invitation');
      end if;
      -- Where seats are paid for one by one, also the invitation of somebody whose address changed.
      select i.id, i.seat_kind, i.state = 'pending' and i.expires_at > now() as pending into invitation
      from public.team_invitations as i
      where i.team_id = new.team_id
        and (lower(i.target_email::text) = lower(private.team_confirmed_email(new.user_id)::text)
             or (i.target_user_id = new.user_id and (open_seats or private.expansion_unpaid(i.id)))
             or i.id = accepted)
      -- The one being accepted, where a person has two: an unpaid one never comes in on the other's seat.
      order by (i.id is not distinct from accepted) desc,
        (open_seats and i.state = 'pending' and i.expires_at > now()) desc, i.created_at desc limit 1;
      if invitation.pending and private.expansion_unpaid(invitation.id) then
        perform private.expansion_settle(new.team_id);
        if private.expansion_unpaid(invitation.id) then
          -- Where no addition can be bought now (other terms are bought ahead, the switch is off) the
          -- owner has nothing to pay, so whoever came is not told to wait for a payment.
          if coalesce((select s.expansion_enabled from private.billing_settings as s where s.id), false)
             and private.billing_is_open() and (private.expansion_tariff(new.team_id)).id is not null then
            raise exception 'SEAT_AWAITS_PAYMENT' using errcode = '22023';
          end if;
          raise exception 'SEATS_FULL' using errcode = '22023';
        end if;
      end if;
      if open_seats and invitation.pending is not true
         and not exists (select 1 from public.admin_users as staff where staff.user_id = new.user_id) then
        select * into c from private.expansion_seats(private.expansion_tariff(new.team_id));
        if c.buyers_used >= c.buyers or c.buyers_used + c.helpers_used >= c.buyers + c.helpers then
          raise exception 'SEATS_FULL' using errcode = '22023';
        end if;
        new.seat_kind := 'buyer';
      else
        new.seat_kind := case when buyers is null and not open_seats then 'buyer' else coalesce(invitation.seat_kind,
          case when private.team_buyers(new.team_id) < coalesce(buyers, 1) then 'buyer' else 'helper' end) end;
      end if;
    elsif is_admin and (buyers is null or private.team_buyers(new.team_id) < buyers) then
      -- A helper made an administrator takes a free buyer's seat.
      new.seat_kind := 'buyer';
    end if;
  end if;
  if is_admin and buyers is not null and new.seat_kind = 'helper' then
    raise exception 'HELPER_NOT_ADMIN' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- 20270228100000. Says which invitation is being accepted; the rest of the body stays as it is.
do $accept$
declare
  body text := pg_get_functiondef('public.accept_invitation(uuid,text)'::regprocedure);
  mark constant text := E'  insert into public.team_members (team_id, user_id, base_role)\n';
  closing constant text := E'  update public.team_invitations\n  set state = ''accepted'', responded_at = clock_timestamp()\n';
begin
  if array_length(string_to_array(body, mark), 1) <> 2 or array_length(string_to_array(body, closing), 1) <> 2 then
    raise exception 'accept_invitation is not the body this migration knows';
  end if;
  body := replace(body, closing, $new$  -- 20270324120000: whoever is in needs no second seat, so the owner is not asked to pay for one.
  update public.team_invitations as other
  set state = 'revoked', responded_at = clock_timestamp(), updated_at = clock_timestamp()
  where other.team_id = invitation_row.team_id and other.id <> invitation_row.id and other.state = 'pending'
    and (other.target_user_id = actor or other.target_email = private.team_confirmed_email(actor))
    and private.expansion_unpaid(other.id);
$new$ || closing);
  execute replace(body, mark, $new$  -- 20270324120000: its seat, not that of another invitation of the same person.
  perform set_config('soty.accepted_invitation', invitation_row.id::text, true);
$new$ || mark);
end $accept$;

create function private.expansion_invitation_seat()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  answer text;
begin
  if new.state <> 'pending' or new.expires_at <= now() then
    return null;
  end if;
  if tg_op = 'UPDATE' and old.state = 'pending' and old.expires_at > now() and old.seat_kind = new.seat_kind then
    -- It has held its seat all along.
    return null;
  end if;
  if current_setting('soty.expansion_fit', true) = 'on' then
    -- A purchase made it a helper's: it keeps its seat (`billing_fit_seats`).
    return null;
  end if;
  if not private.expansion_active(new.team_id, 'seat') then
    if private.expansion_unpaid(new.id) then
      perform private.expansion_settle(new.team_id);
    end if;
    return null;
  end if;
  answer := private.expansion_admit_seat(new.team_id, new.seat_kind, new.id, null, false, new.inviter_id);
  if answer = 'over_budget' then
    raise exception 'SEATS_BUDGET' using errcode = '22023';
  elsif answer <> 'waiting' then
    raise exception 'SEATS_FULL' using errcode = '22023';
  end if;
  return null;
end;
$$;
create trigger team_invitations_expansion_seat
  after insert or update of state, expires_at, seat_kind on public.team_invitations
  for each row execute function private.expansion_invitation_seat();

-- 20270225200000. An invitation nobody paid a seat for sits on none, so it is not one to move; and
-- the budget is not asked about those the purchase itself moves.
create or replace function private.billing_fit_seats(p_team uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  over integer := private.team_buyers(p_team) - private.team_buyer_limit(p_team);
  moved integer;
begin
  if coalesce(over, 0) <= 0 then
    return;
  end if;
  perform set_config('soty.expansion_fit', 'on', true);
  update public.team_invitations as i set seat_kind = 'helper', updated_at = clock_timestamp()
   where i.id in (
     select x.id from public.team_invitations as x
     where x.team_id = p_team and x.state = 'pending' and x.expires_at > now()
       and x.initial_role <> 'admin' and x.seat_kind = 'buyer' and not private.expansion_unpaid(x.id)
     order by x.created_at desc limit over);
  get diagnostics moved = row_count;
  perform set_config('soty.expansion_fit', '', true);
  update public.team_members as m set seat_kind = 'helper', updated_at = clock_timestamp()
   where m.id in (
     select x.id from public.team_members as x join public.teams as team on team.id = x.team_id
     where x.team_id = p_team and x.status = 'active' and x.user_id <> team.owner_id
       and x.base_role <> 'admin' and x.seat_kind = 'buyer'
       and not exists (select 1 from public.admin_users as staff where staff.user_id = x.user_id)
     order by x.joined_at desc limit over - moved);
  -- The plan was settled while there were too many buyers: a helper's seat may be free only now.
  begin
    perform private.expansion_settle(p_team);
  exception when query_canceled or others then
    raise warning 'billing_fit_seats %: %', p_team, sqlerrm;
  end;
end;
$$;

-- 20270225200000. A helper becomes a buyer when that seat is paid for.
create or replace function public.set_team_seat(p_team uuid, p_kind text, p_user uuid default null, p_invitation uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  buyers integer;
  held text;
  role text;
  member uuid;
  answer text;
  active boolean;
  n private.billing_expansion_needs%rowtype;
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('buyer', 'helper') or (p_user is null) = (p_invitation is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select tm.owner_id into owner from public.teams as tm where tm.id = p_team and tm.status = 'active' for update;
  buyers := private.team_buyer_limit(p_team);
  active := private.expansion_active(p_team, 'seat');
  if owner is null or (buyers is null and not active) then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  if p_user is not null then
    select m.id, m.seat_kind, case when m.user_id = owner then 'admin' else m.base_role end into member, held, role
    from public.team_members as m where m.team_id = p_team and m.user_id = p_user and m.status = 'active' for update;
  else
    select i.seat_kind, i.initial_role into held, role from public.team_invitations as i
    where i.id = p_invitation and i.team_id = p_team and i.state = 'pending' for update;
  end if;
  if held is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if role = 'admin' then
    if p_kind = 'helper' then
      raise exception 'HELPER_NOT_ADMIN' using errcode = '22023';
    end if;
  elsif held <> p_kind then
    if active and p_kind = 'buyer' and member is not null then
      answer := private.expansion_admit_seat(p_team, 'buyer', null, member, true, auth.uid());
      if answer = 'over_budget' then
        raise exception 'SEATS_BUDGET' using errcode = '22023';
      elsif answer <> 'waiting' then
        raise exception 'SEATS_FULL' using errcode = '22023';
      end if;
      -- Null: done by the settling. Waiting: they stay a helper until it is paid.
      return public.team_seats(p_team);
    end if;
    if p_kind = 'buyer' and not active and private.team_buyers(p_team) >= buyers then
      raise exception 'SEATS_FULL' using errcode = '22023';
    end if;
    update public.team_members as m set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_user is not null and m.team_id = p_team and m.user_id = p_user and m.status = 'active';
    update public.team_invitations as i set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_invitation is not null and i.id = p_invitation;
  elsif p_kind = 'helper' and member is not null then
    -- They were to become a buyer, and nobody has paid for it yet: not any more.
    update private.billing_expansion_needs as x set state = 'canceled', reason = null, settled_at = clock_timestamp()
     where x.team_id = p_team and x.member_id = member and x.state in ('waiting', 'refused') returning * into n;
    if n.id is not null then
      perform private.expansion_note(p_team, 'canceled', 'gone', n);
    end if;
  end if;
  return public.team_seats(p_team);
end;
$$;

-- 20270225200000, with the seats that wait for the owner's payment. Their list is there only when
-- the space may ask for seats, so the answer of every other space is the same to a byte.
create or replace function public.team_seats(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(p_team);
  used integer;
  more jsonb := '{}'::jsonb;
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if private.expansion_active(p_team, 'seat')
     or exists (select 1 from private.expansion_live(p_team, 'held') as n where n.resource = 'seat') then
    more := jsonb_build_object('expands', private.expansion_active(p_team, 'seat'),
      'awaiting', coalesce((
        select jsonb_agg(coalesce(n.invitation_id, m.user_id) order by n.created_at)
        from private.expansion_live(p_team, 'held') as n
        left join public.team_members as m on m.id = n.member_id
        where n.resource = 'seat'), '[]'::jsonb));
  end if;
  if buyers is null and more = '{}'::jsonb then
    return jsonb_build_object('split', false);
  end if;
  buyers := coalesce(buyers, private.team_seat_limit(p_team));
  used := private.team_buyers(p_team);
  return more || jsonb_build_object(
    'split', true,
    'buyers', jsonb_build_object('total', buyers, 'used', used),
    'helpers', jsonb_build_object('total', private.team_seat_limit(p_team) - buyers,
                                  'used', private.team_seats_used(p_team) - used),
    'members', coalesce((
      select jsonb_object_agg(m.user_id, case when m.user_id = team.owner_id or m.base_role = 'admin' then 'buyer' else m.seat_kind end)
      from public.team_members as m join public.teams as team on team.id = m.team_id
      where m.team_id = p_team and m.status = 'active'), '{}'::jsonb),
    'invitations', coalesce((
      select jsonb_object_agg(i.id, case when i.initial_role = 'admin' then 'buyer' else i.seat_kind end)
      from public.team_invitations as i
      where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()), '{}'::jsonb));
end;
$$;

-- `create_invitation` with the kind of seat.
create function public.create_seat_invitation(
  p_team uuid, p_email text, p_initial_role text, p_token_hash bytea, p_seat_kind text
)
returns table (
  id uuid, team_name text, inviter_name text, target_email text, target_user_id uuid, initial_role text,
  state text, delivery_state text, delivery_error_code text, expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_seat_kind is null or p_seat_kind not in ('buyer', 'helper') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform set_config('soty.seat_kind', p_seat_kind, true);
  return query select * from public.create_invitation(p_team, p_email, p_initial_role, p_token_hash);
  perform set_config('soty.seat_kind', '', true);
end;
$$;

-- An invitation the budget did not let through was rolled back with everything else, so whoever
-- sent it asks the owner in a call of its own.
create function public.ask_team_seat(p_team uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.billing_expansion_needs%rowtype;
  target record;
begin
  if p_kind is null or p_kind not in ('buyer', 'helper') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.teams as tm where tm.id = p_team and tm.status = 'active' for update;
  if not found or not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.expansion_active(p_team, 'seat') then
    return 'off';
  end if;
  insert into private.billing_expansion_needs (team_id, resource, state, reason, seat_kind, actor_id, operation_key, expires_at)
  values (p_team, 'seat', 'refused', 'over_budget', p_kind, auth.uid(), 'ask:' || p_kind, clock_timestamp() + interval '14 days')
  on conflict (team_id, operation_key) where state in ('waiting', 'refused', 'ready')
    do update set expires_at = excluded.expires_at
  returning * into n;
  perform private.expansion_settle(p_team);
  select * into n from private.billing_expansion_needs as x where x.id = n.id;
  if n.state <> 'refused' then
    return 'free';
  end if;
  select * into target from private.expansion_target(private.expansion_tariff(p_team), 'asked');
  perform private.expansion_note(p_team, 'refused', n.reason, n, target.before_cents, target.after_cents);
  return n.reason;
end;
$$;

-- The person came and their seat is not paid: now it is due.
create function public.knock_team_seat(p_invitation uuid, p_plain_token text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.team_invitations%rowtype;
  n private.billing_expansion_needs%rowtype;
  target record;
begin
  perform 1 from public.teams as tm
  where tm.id = (select i.team_id from public.team_invitations as i where i.id = p_invitation) for update;
  select * into invitation from public.team_invitations as i where i.id = p_invitation for update;
  if invitation.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if not private.team_invitation_identity_matches(invitation, auth.uid(), p_plain_token) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if invitation.state <> 'pending' or invitation.expires_at <= now() then
    raise exception 'EXPIRED' using errcode = '22023';
  end if;
  perform private.expansion_settle(invitation.team_id);
  select * into n from private.billing_expansion_needs as x where x.invitation_id = p_invitation and x.state = 'waiting';
  if n.id is null or exists (
    select 1 from public.team_members as m
    where m.team_id = invitation.team_id and m.user_id = auth.uid() and m.status = 'active') then
    return 'free';
  end if;
  if not n.due then
    update private.billing_expansion_needs as x set due = true, due_at = clock_timestamp()
     where x.id = n.id returning * into n;
    if (private.expansion_tariff(n.team_id)).id is not null then
      select * into target from private.expansion_target(private.expansion_tariff(n.team_id), 'due');
      perform private.expansion_note(n.team_id, 'due', 'came', n, target.before_cents, target.after_cents);
    else
      perform private.expansion_note(n.team_id, 'due', 'came', n);
    end if;
  end if;
  return 'waiting';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The plan changed.

create function private.expansion_plan_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  asked record;
  grown_buyers integer := (new.extra_seats - new.helper_seats) - (old.extra_seats - old.helper_seats);
  grown_helpers integer := new.helper_seats - old.helper_seats;
  grown_gb integer := new.extra_storage_gb - old.extra_storage_gb;
  grew boolean := grown_buyers > 0 or grown_helpers > 0 or grown_gb > 0;
  less boolean := grown_buyers < 0 or grown_helpers < 0 or grown_gb < 0 or old.plan_code is distinct from new.plan_code
    or old.team_id is distinct from new.team_id or (old.revoked_at is null and new.revoked_at is not null);
begin
  if new.team_id is null
     or not exists (select 1 from private.billing_expansion_spaces as e where e.team_id = new.team_id) then
    return null;
  end if;
  -- Money already gave its plan: nothing that goes wrong here may take it back. Each part stands
  -- alone, and what the first one writes is what the sweep goes by when a later one did not work out
  -- or in time: `others` alone does not catch the time running out.
  begin
    -- The space before its settings, as `set_team_expansion` locks them.
    perform 1 from public.teams as tm where tm.id = new.team_id for no key update;
    if grew or less then
      update private.billing_expansion_spaces as e set grown = e.grown or grew, shrunk = e.shrunk or less
       where e.team_id = new.team_id;
    end if;
  exception when query_canceled or others then
    raise warning 'expansion_plan_changed (grown) %: %', new.id, sqlerrm;
  end;
  begin
    if old.plan_code = new.plan_code and old.team_id = new.team_id then
      select * into asked from private.expansion_target(old, 'asked');
      update private.billing_expansion_spaces as e
         set auto_buyers = greatest(0, e.auto_buyers + case when grown_buyers > 0
               then least(grown_buyers, asked.buyers - (select c.buyers from private.expansion_seats(old) as c)) else grown_buyers end),
             auto_helpers = greatest(0, e.auto_helpers + case when grown_helpers > 0
               then least(grown_helpers, asked.helpers - old.helper_seats) else grown_helpers end),
             auto_storage_gb = greatest(0, e.auto_storage_gb + case when grown_gb > 0
               then least(grown_gb, asked.storage_gb - old.extra_storage_gb) else grown_gb end)
       where e.team_id = new.team_id;
      if grown_buyers <> 0 or grown_helpers <> 0 or grown_gb <> 0 then
        perform private.expansion_note(new.team_id, 'plan', case when grown_buyers + grown_helpers > 0 or grown_gb > 0 then 'grown' else 'reduced' end,
          null, private.expansion_month(old, (select c.buyers from private.expansion_seats(old) as c), old.helper_seats, old.extra_storage_gb),
          private.expansion_month(new, (select c.buyers from private.expansion_seats(new) as c), new.helper_seats, new.extra_storage_gb),
          -- The addition that is being given or taken back now, by what it holds. A change made by
          -- hand has none.
          null, (select i.id from private.billing_invoices as i
                 where current_setting('soty.billing', true) = 'on' and i.tariff_id = new.id and i.kind = 'adjust'
                   and (i.given_at is null) = grew and i.extra_seats = abs(new.extra_seats - old.extra_seats)
                   and i.helper_seats = abs(grown_helpers) and i.storage_gb = abs(grown_gb)
                 order by i.updated_at desc limit 1));
      end if;
    elsif old.plan_code is distinct from new.plan_code then
      update private.billing_expansion_spaces as e
         set auto_buyers = 0, auto_helpers = 0, auto_storage_gb = 0 where e.team_id = new.team_id;
    end if;
  exception when query_canceled or others then
    raise warning 'expansion_plan_changed (counts) %: %', new.id, sqlerrm;
  end;
  begin
    perform private.expansion_settle(new.team_id);
  exception when query_canceled or others then
    raise warning 'expansion_plan_changed (needs) %: %', new.id, sqlerrm;
  end;
  begin
    perform private.expansion_trim(new.team_id);
  exception when query_canceled or others then
    raise warning 'expansion_plan_changed (budget) %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
create trigger space_tariffs_expansion
  after update of plan_code, extra_seats, helper_seats, extra_storage_gb, ends_on, revoked_at, team_id on public.space_tariffs
  for each row when (old.* is distinct from new.*) execute function private.expansion_plan_changed();

-- ---------------------------------------------------------------------------------------------
-- The owner's settings and what they see.

-- What one payment would add for these needs; null when there is nothing to pay for.
create function private.expansion_order(p_tariff public.space_tariffs, p_scope text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c record;
  target record;
  pays record;
  whole record;
  amount integer := 0;
  refusal text;
begin
  select * into c from private.expansion_seats(p_tariff);
  select * into target from private.expansion_target(p_tariff, p_scope);
  if target.buyers = c.buyers and target.helpers = c.helpers and target.storage_gb = p_tariff.extra_storage_gb then
    return null;
  end if;
  -- A seat nobody was invited to yet is only let through: it is paid for when somebody comes for it,
  -- as any other. Paid for ahead, it would go to whoever waits already.
  select * into pays from private.expansion_target(p_tariff, case p_scope when 'asked' then 'now' else p_scope end);
  if (pays.buyers, pays.helpers, pays.storage_gb) is distinct from (c.buyers, c.helpers, p_tariff.extra_storage_gb) then
    select terms.amount_cents, terms.reason into amount, refusal
    from private.billing_terms(p_tariff.owner_id, p_tariff.team_id, 'adjust', null,
      pays.buyers, pays.helpers, pays.storage_gb, null, null) as terms;
  end if;
  select * into whole from private.expansion_target(p_tariff, case p_scope when 'asked' then 'all' else p_scope end);
  return jsonb_build_object(
    -- What the payment is for; the rest is what the plan grows to with everything let through.
    'buyers', pays.buyers, 'helpers', pays.helpers, 'storageGb', pays.storage_gb,
    'addBuyers', target.buyers - c.buyers, 'addHelpers', target.helpers - c.helpers,
    'addStorageGb', target.storage_gb - p_tariff.extra_storage_gb,
    'monthCents', target.after_cents, 'amountCents', amount, 'reason', refusal,
    -- The budget was lowered, or the room these needs counted on is gone: the owner raises it first,
    -- to `budgetCents`. What the budget did not let through needs one that also holds everybody it
    -- did: an invitation nobody came by yet is not paid now, and would take the seat all the same.
    'over', whole.reason, 'budgetCents', whole.after_cents);
end;
$$;

-- Everything the owner's screen shows. `available` is false for every space this is not for, and
-- then there is nothing else to say.
create function public.team_expansion(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tariff public.space_tariffs%rowtype;
  e private.billing_expansion_spaces%rowtype;
  c record;
  held record;
  asked jsonb;
begin
  if not exists (
    select 1 from public.teams as tm
    where tm.id = p_team and tm.owner_id = auth.uid() and tm.status = 'active') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not coalesce((select s.expansion_enabled from private.billing_settings as s where s.id), false)
     or not private.billing_is_open() then
    return jsonb_build_object('available', false);
  end if;
  tariff := private.expansion_tariff(p_team);
  if tariff.id is null then
    return jsonb_build_object('available', false);
  end if;
  select * into e from private.billing_expansion_spaces as x where x.team_id = p_team;
  select * into c from private.expansion_seats(tariff);
  select * into held from private.expansion_target(tariff, 'held');
  asked := private.expansion_order(tariff, 'asked');
  return jsonb_build_object(
    'available', true,
    'enabled', coalesce(e.enabled and e.owner_id = auth.uid(), false),
    'budgetCents', coalesce(e.budget_cents, 0),
    'seats', coalesce(e.seats, true),
    'storage', coalesce(e.storage, true) and private.billing_storage_sold(p_team),
    'storageSold', private.billing_storage_sold(p_team),
    'shrink', coalesce(e.shrink, false),
    'revision', coalesce(e.revision, 0),
    'endsOn', tariff.ends_on,
    'monthCents', held.before_cents,
    'heldMonthCents', held.after_cents,
    'next', jsonb_build_object(
      'buyerCents', private.expansion_month(tariff, held.buyers + 1, held.helpers, held.storage_gb) - held.after_cents,
      'helperCents', private.expansion_month(tariff, held.buyers, held.helpers + 1, held.storage_gb) - held.after_cents,
      'storageCents', private.expansion_month(tariff, held.buyers, held.helpers, held.storage_gb + 10) - held.after_cents),
    'buyers', jsonb_build_object('total', c.buyers, 'used', c.buyers_used, 'held', held.buyers - c.buyers),
    'helpers', jsonb_build_object('total', c.helpers, 'used', c.helpers_used, 'held', held.helpers - c.helpers),
    'space', jsonb_build_object(
      'capacityBytes', private.space_capacity_bytes(p_team)::text,
      'usedBytes', private.space_used_bytes(p_team)::text,
      'heldBytes', (private.space_reserved_bytes(p_team) + private.expansion_kept(p_team))::text),
    -- Money for this plan is on its way: it changes the terms, so a second payment made meanwhile
    -- would be taken and give nothing.
    'paying', exists (
      select 1 from private.billing_invoices as i
      where i.tariff_id = tariff.id and i.kind in ('plan', 'adjust')
        and (i.status = 'processing'
          -- Or it is here and a person looks at it: the plan may still be given for it.
          or (i.status = 'review' and i.given_at is null and i.attention is distinct from 'TERMS_CHANGED'
            and (i.attention = 'STUCK' or exists (
              select 1 from private.billing_payments as p where p.invoice_id = i.id and p.kept_cents > 0))))),
    -- Inside the budget: one payment for everything that waits for money now.
    'due', private.expansion_order(tariff, 'due'),
    -- With what the budget did not let through, when there is any.
    'asked', case when exists (
        select 1 from private.expansion_live(p_team, 'asked') as n where n.state = 'refused') then asked end,
    'needs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'resource', n.resource, 'state', n.state, 'reason', n.reason, 'due', n.due, 'seatKind', n.seat_kind,
        'bytes', n.bytes::text, 'who', coalesce(i.target_email::text, whose.display_name, asker.display_name), 'at', n.created_at)
        order by n.created_at, n.id)
      from private.expansion_live(p_team, 'open') as n
      left join public.team_invitations as i on i.id = n.invitation_id
      left join public.team_members as m on m.id = n.member_id
      left join public.profiles as whose on whose.id = m.user_id
      left join public.profiles as asker on asker.id = n.actor_id), '[]'::jsonb),
    'log', coalesce((
      select jsonb_agg(row.line order by row.id desc) from (
        select l.id, jsonb_build_object(
          'id', l.id, 'at', l.created_at, 'kind', l.kind, 'outcome', l.outcome, 'resource', l.resource,
          'seatKind', l.seat_kind, 'amount', l.amount, 'beforeCents', l.before_cents, 'afterCents', l.after_cents,
          'who', p.display_name) as line
        from private.billing_expansion_log as l left join public.profiles as p on p.id = l.actor_id
        where l.team_id = p_team order by l.id desc limit 50) as row), '[]'::jsonb));
end;
$$;

create function public.set_team_expansion(
  p_team uuid, p_revision integer, p_enabled boolean, p_budget_cents integer,
  p_seats boolean, p_storage boolean, p_shrink boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  was private.billing_expansion_spaces%rowtype;
  tariff public.space_tariffs%rowtype;
  n private.billing_expansion_needs%rowtype;
begin
  if p_enabled is null or p_budget_cents is null or p_budget_cents not between 0 and 10000000
     or p_seats is null or p_storage is null or p_shrink is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.teams as tm
  where tm.id = p_team and tm.owner_id = auth.uid() and tm.status = 'active' for update;
  if not found then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  tariff := private.expansion_tariff(p_team);
  if tariff.id is null or not private.billing_is_open()
     or not (select s.expansion_enabled from private.billing_settings as s where s.id) then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  select * into was from private.billing_expansion_spaces as x where x.team_id = p_team for update;
  if coalesce(was.revision, 0) is distinct from p_revision then
    raise exception 'EDIT_CONFLICT' using errcode = 'P0001';
  end if;
  insert into private.billing_expansion_spaces as x (team_id, owner_id, enabled, budget_cents, seats, storage, shrink)
  values (p_team, auth.uid(), p_enabled, p_budget_cents, p_seats, p_storage, p_shrink)
  on conflict (team_id) do update
    set owner_id = excluded.owner_id, enabled = excluded.enabled, budget_cents = excluded.budget_cents,
        seats = excluded.seats, storage = excluded.storage, shrink = excluded.shrink,
        revision = x.revision + 1, updated_at = clock_timestamp();
  perform private.expansion_note(p_team, 'settings', case when p_enabled then 'on' else 'off' end, null,
    was.budget_cents, p_budget_cents);
  -- Off: nothing more is asked of the owner by itself. An invitation goes on waiting for its seat.
  for n in
    update private.billing_expansion_needs as x set state = 'canceled', reason = null, settled_at = clock_timestamp()
     where x.team_id = p_team and x.state in ('waiting', 'refused')
       and ((x.resource = 'storage' and not (p_enabled and p_storage))
         or (x.resource = 'seat' and x.invitation_id is null and not (p_enabled and p_seats)))
    returning x.*
  loop
    perform private.expansion_note(p_team, 'canceled', 'off', n);
  end loop;
  perform private.expansion_settle(p_team);
  perform private.expansion_trim(p_team);
  return public.team_expansion(p_team);
end;
$$;

do $grants$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as name from pg_proc as p
    where p.pronamespace = 'private'::regnamespace and p.proname like 'expansion\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.name);
  end loop;
end $grants$;
revoke all on function public.create_seat_invitation(uuid, text, text, bytea, text) from public, anon;
revoke all on function public.ask_team_seat(uuid, text) from public, anon;
revoke all on function public.knock_team_seat(uuid, text) from public, anon;
revoke all on function public.team_expansion(uuid) from public, anon;
revoke all on function public.set_team_expansion(uuid, integer, boolean, integer, boolean, boolean, boolean) from public, anon;
grant execute on function public.create_seat_invitation(uuid, text, text, bytea, text) to authenticated;
grant execute on function public.ask_team_seat(uuid, text) to authenticated;
grant execute on function public.knock_team_seat(uuid, text) to authenticated;
grant execute on function public.team_expansion(uuid) to authenticated;
grant execute on function public.set_team_expansion(uuid, integer, boolean, integer, boolean, boolean, boolean) to authenticated;
