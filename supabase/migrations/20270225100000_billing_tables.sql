-- 099 payments (1/3): invoices, provider payments, the journal. Everything is off.
--
-- The core knows no provider. A provider is a row here and an adapter in the edge function; an
-- adapter turns its own webhook into one of six words (pending, paid, failed, refunded,
-- disputed, restored) and the functions of 20270225200000 decide what happens to the invoice and the plan.
--
-- Money is integer cents. No jsonb, no reference to team materials and no team_/launch_/catalog_
-- name: nothing here joins the cleanup fence. Every table is reachable only through
-- security-definer functions.

-- ---------------------------------------------------------------------------------------------
-- Settings

set local lock_timeout = '150ms';

create table private.billing_providers (
  code text primary key,
  -- How the person pays. Card and crypto stand side by side (owner, 2026-12-23).
  kind text not null,
  -- A stand-in that moves no money.
  sandbox boolean not null default false,
  -- Whether new invoices may use it. A real provider's events for invoices that already exist
  -- are processed even when it is off: the money has moved.
  enabled boolean not null default false,
  -- The least one checkout can take.
  min_cents integer not null default 100,
  constraint billing_providers_code_check check (code ~ '^[a-z0-9_]{2,30}$'),
  constraint billing_providers_kind_check check (kind in ('card', 'crypto')),
  constraint billing_providers_min_check check (min_cents between 0 and 100000)
);
-- The stand-in used to test the core. The edge function refuses it outside beta as well.
insert into private.billing_providers (code, kind, sandbox, enabled, min_cents) values
  ('sandbox', 'card', true, false, 100),
  ('sandbox_crypto', 'crypto', true, false, 100),
  -- Real ones, closed. Paddle takes 70 cents at least; a coin's own least is about two dollars, and
  -- a payment below it is lost, so crypto starts well above.
  ('paddle', 'card', false, false, 100),
  ('nowpayments', 'crypto', false, false, 1000);
-- One provider at a time for each way to pay; both ways may be open together.
create unique index billing_providers_kind_open_idx on private.billing_providers (kind) where enabled;

create table private.billing_settings (
  id boolean primary key default true,
  enabled boolean not null default false,
  invoice_minutes integer not null default 60,
  invoices_per_day integer not null default 20,
  refund_days integer not null default 7,
  -- Spaces one person may own by paying. Each has a subscription of its own (owner, 2026-12-23).
  max_spaces integer not null default 2,
  constraint billing_settings_one_row check (id),
  constraint billing_settings_minutes_check check (invoice_minutes between 10 and 10080),
  constraint billing_settings_per_day_check check (invoices_per_day between 1 and 1000),
  constraint billing_settings_spaces_check check (max_spaces between 1 and 50),
  constraint billing_settings_refund_check check (refund_days between 0 and 60)
);
insert into private.billing_settings (id) values (true);

-- ---------------------------------------------------------------------------------------------
-- The price list: the one place a price lives (owner, 2026-12-23: the grid is approved for now, so
-- it has to change in one place). `tariff_plans.price_month_usd` holds what a plan starts from
-- (Start, Buyer, the lead's cabinet); the rest is here. Screens read `billing_catalog()`.

create table private.billing_price_rules (
  id boolean primary key default true,
  -- The k-th person costs `first - step * (k - 1)`, never less than the floor.
  buyer_first_cents integer not null default 2000,
  buyer_step_cents integer not null default 25,
  buyer_floor_cents integer not null default 1200,
  helper_first_cents integer not null default 500,
  helper_step_cents integer not null default 25,
  helper_floor_cents integer not null default 250,
  -- What one helper's seat holds. A buyer's seat holds what its plan says.
  helper_storage_gb integer not null default 2,
  helper_cells integer not null default 15,
  -- Helpers beside a single buyer; buyers and helpers of a team.
  solo_helpers_max integer not null default 20,
  team_buyers_max integer not null default 500,
  team_helpers_max integer not null default 500,
  -- A month of a plan with more than one person is rounded down to this.
  round_cents integer not null default 100,
  -- A year costs this many months.
  year_months integer not null default 10,
  -- What a gigabyte costs with no discount: the saving is shown against it.
  storage_full_cents_per_gb integer not null default 15,
  constraint billing_price_rules_one_row check (id),
  constraint billing_price_rules_buyer_check check (
    buyer_floor_cents > 0 and buyer_step_cents >= 0 and buyer_first_cents >= buyer_floor_cents),
  constraint billing_price_rules_helper_check check (
    helper_floor_cents >= round_cents and helper_step_cents >= 0 and helper_first_cents >= helper_floor_cents),
  constraint billing_price_rules_limits_check check (
    solo_helpers_max between 0 and 900 and team_buyers_max between 2 and 900
    and team_helpers_max between 0 and 900 and helper_storage_gb >= 0 and helper_cells >= 0
    and round_cents between 1 and 1000 and year_months between 1 and 12 and storage_full_cents_per_gb > 0)
);
insert into private.billing_price_rules (id) values (true);

-- Bought storage a month. Between two points the price runs straight; the last point is the most
-- one plan can add. More is never dearer per gigabyte: the trigger refuses a list that breaks it.
create table private.billing_storage_points (
  gb integer primary key,
  cents integer not null,
  constraint billing_storage_points_gb_check check (gb between 10 and 10000 and gb % 10 = 0),
  constraint billing_storage_points_cents_check check (cents > 0)
);
create function private.billing_storage_points_get_cheaper()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from (
      select p.gb, p.cents, lag(p.gb) over (order by p.gb) as prior_gb,
             lag(p.cents) over (order by p.gb) as prior_cents
      from private.billing_storage_points as p) as step
    where step.prior_gb is not null
      and (step.cents::bigint * step.prior_gb > step.prior_cents::bigint * step.gb or step.cents < step.prior_cents)
  ) then
    raise exception 'STORAGE_PRICE_GROWS' using errcode = '23514';
  end if;
  return null;
end;
$$;
create constraint trigger billing_storage_points_get_cheaper
  after insert or update or delete on private.billing_storage_points
  deferrable initially deferred
  for each row execute function private.billing_storage_points_get_cheaper();
insert into private.billing_storage_points (gb, cents) values
  (10, 150), (20, 280), (30, 400), (50, 600), (100, 1100), (150, 1550), (200, 2000), (300, 2800),
  (400, 3600), (500, 4300), (1000, 8000), (1500, 11200), (2000, 14000), (3000, 19500),
  (4000, 24600), (5000, 29500), (6000, 34000);

create table private.billing_cell_packs (
  cells integer primary key,
  cents integer not null,
  constraint billing_cell_packs_check check (cells > 0 and cents > 0)
);
insert into private.billing_cell_packs (cells, cents) values (100, 150), (500, 500), (2000, 1500);

-- ---------------------------------------------------------------------------------------------
-- What the plan holds beyond its seats. Bought storage lives and is renewed with the plan, like
-- the extra seats do.

alter table public.space_tariffs
  add column extra_storage_gb integer not null default 0,
  add constraint space_tariffs_extra_storage_check
    check (extra_storage_gb between 0 and 10000 and extra_storage_gb % 10 = 0),
  -- How many of `extra_seats` are helpers' seats. `extra_seats` stays every seat beyond the plan's
  -- own, so whatever counts seats counts them already.
  add column helper_seats integer not null default 0,
  add constraint space_tariffs_helper_seats_check check (helper_seats between 0 and extra_seats);

alter table public.space_tariffs drop constraint space_tariffs_source_check;
alter table public.space_tariffs add constraint space_tariffs_source_check
  check (source in ('manual', 'trial', 'paid'));

alter table public.space_tariff_events drop constraint space_tariff_events_kind_check;
alter table public.space_tariff_events add constraint space_tariff_events_kind_check check (kind in (
  'granted', 'updated', 'extended', 'ended_today', 'ended_now', 'undone', 'member_removed',
  'invitation_revoked', 'bound', 'claimed', 'owner_deleted', 'paid', 'refunded', 'switched'
));

-- Who sits in a helper's seat. It means something only while the plan has helpers' seats: without
-- them everybody is a buyer. An owner is always one.
alter table public.team_members
  add column seat_kind text not null default 'buyer',
  add constraint team_members_seat_kind_check check (seat_kind in ('buyer', 'helper'));
alter table public.team_invitations
  add column seat_kind text not null default 'buyer',
  add constraint team_invitations_seat_kind_check check (seat_kind in ('buyer', 'helper'));

-- The free place for a person someone invited (owner, 2026-12-23: «не учні а помічники»). Not
-- «Assistant»: that is what Soty's AI is called.
update public.tariff_plans set name_uk = 'Помічник', name_en = 'Helper' where code = 'student';

-- ---------------------------------------------------------------------------------------------
-- Invoices

create table private.billing_invoices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  -- The browser's key: the same press of the button is one invoice.
  request_id uuid not null,
  team_id uuid references public.teams(id) on delete set null,
  kind text not null,
  -- 'plan': what is bought. 'adjust': the plan it was added to.
  plan_code text references public.tariff_plans(code) on delete restrict,
  extra_seats integer not null default 0,
  -- How many of `extra_seats` are helpers.
  helper_seats integer not null default 0,
  storage_gb integer not null default 0,
  months integer,
  cells integer,
  -- 'plan', 'adjust': the terms the tariff had (plan|seats|helpers|storage|last day), or 'none'. While the
  -- invoice waits, the terms it was priced against; once granted, the terms it replaced.
  basis text,
  -- Days of those terms nobody had paid for, dropped by this purchase; its refund returns them.
  lost_days integer not null default 0,
  -- What the tariff was before anything was bought for it ('trial', 'manual'); null for a new one.
  source_before text,
  -- The list price, and what the person pays of it.
  price_cents integer not null,
  amount_cents integer not null,
  -- The unused, paid part of the terms this purchase replaces (owner, 2026-12-23: a dearer plan
  -- starts at once and the days that are left are taken off its price), and those days. What is
  -- over the price becomes more days of the new plan.
  credit_cents integer not null default 0,
  credit_days integer not null default 0,
  -- 'new', 'now': from the day it is granted. 'extend': from the last day. 'later': a cheaper
  -- plan, from the last day too, and the plan itself changes then.
  starts text,
  -- The change that was planned before this purchase replaced it (plan|seats|helpers|storage|last day before it).
  next_before text,
  -- The part held from the person's bonus account, and the row that holds it.
  bonus_cents integer not null default 0,
  bonus_request_id uuid references public.referral_requests(id) on delete set null,
  provider text not null references private.billing_providers(code) on delete restrict,
  provider_ref text,
  checkout_url text,
  status text not null default 'open',
  -- Why a person has to look at it. Null when nobody has to.
  attention text,
  tariff_id uuid references public.space_tariffs(id) on delete set null,
  -- The days of the tariff this invoice paid for: (period_from, period_to].
  period_from date,
  period_to date,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  paid_at timestamptz,
  refunded_at timestamptz,
  -- Set while the person holds what this invoice bought: from the grant until it is taken back.
  -- `refunded` with it set means the money went back and the plan has not yet.
  given_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint billing_invoices_kind_check check (kind in ('plan', 'adjust', 'cells')),
  constraint billing_invoices_shape_check check (
    (kind = 'plan' and plan_code is not null and basis is not null and months in (1, 12) and cells is null)
    or (kind = 'adjust' and plan_code is not null and basis is not null and cells is null
        and (extra_seats > 0 or storage_gb > 0))
    or (kind = 'cells' and cells > 0)),
  constraint billing_invoices_lost_check check (lost_days >= 0),
  constraint billing_invoices_seats_check check (extra_seats between 0 and 1999),
  constraint billing_invoices_helpers_check check (helper_seats between 0 and extra_seats),
  constraint billing_invoices_storage_check check (storage_gb between 0 and 10000),
  constraint billing_invoices_amount_check check (
    amount_cents between 0 and 100000000 and (amount_cents > 0 or credit_cents > 0)),
  constraint billing_invoices_price_check check (price_cents between amount_cents and 100000000 and price_cents > 0),
  constraint billing_invoices_starts_check check (
    (kind = 'plan') = (starts is not null) and starts in ('new', 'now', 'extend', 'later')),
  constraint billing_invoices_credit_check check (
    credit_cents >= 0 and credit_days >= 0 and (kind = 'plan' or credit_cents = 0)),
  constraint billing_invoices_bonus_check check (bonus_cents between 0 and amount_cents),
  constraint billing_invoices_status_check check (status in (
    'open', 'processing', 'paid', 'review', 'failed', 'expired', 'canceled', 'refunded')),
  constraint billing_invoices_attention_check check (attention is null or char_length(attention) <= 60),
  constraint billing_invoices_ref_check check (provider_ref is null or char_length(provider_ref) between 1 and 200),
  constraint billing_invoices_url_check check (
    checkout_url is null or (checkout_url ~ '^https?://' and char_length(checkout_url) <= 2000)),
  constraint billing_invoices_period_check check (
    (period_from is null and period_to is null) or period_to >= period_from)
);
create unique index billing_invoices_request_idx on private.billing_invoices (user_id, request_id);
create unique index billing_invoices_provider_ref_idx
  on private.billing_invoices (provider, provider_ref) where provider_ref is not null;
create index billing_invoices_user_idx on private.billing_invoices (user_id, created_at desc);
create index billing_invoices_tariff_idx on private.billing_invoices (tariff_id) where tariff_id is not null;
create index billing_invoices_waiting_idx
  on private.billing_invoices (expires_at) where status in ('open', 'processing');
create index billing_invoices_attention_idx
  on private.billing_invoices (updated_at) where attention is not null;

-- ---------------------------------------------------------------------------------------------
-- Money that arrived. One row per payment of the provider, whatever number of events tells of it.

create table private.billing_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references private.billing_invoices(id) on delete restrict,
  provider text not null references private.billing_providers(code) on delete restrict,
  external_id text not null,
  -- In hundredths of `currency`. Only dollars pay an invoice; anything else waits for a person.
  amount_cents integer not null,
  currency text not null default 'USD',
  -- The total returned so far, never more than came in.
  refunded_cents integer not null default 0,
  -- What a dispute holds now, apart from the refunds: a won dispute frees it and leaves them.
  disputed_cents integer not null default 0,
  -- When the provider says the last applied dispute event happened; an older one is ignored.
  dispute_at timestamptz,
  kept_cents integer not null
    generated always as (greatest(0, amount_cents - refunded_cents - disputed_cents)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint billing_payments_external_check check (char_length(external_id) between 1 and 200),
  constraint billing_payments_amount_check check (amount_cents between 1 and 100000000),
  constraint billing_payments_currency_check check (currency ~ '^[A-Z0-9_]{2,16}$'),
  constraint billing_payments_refunded_check check (refunded_cents between 0 and amount_cents),
  constraint billing_payments_disputed_check check (disputed_cents between 0 and amount_cents)
);
create unique index billing_payments_once_idx on private.billing_payments (provider, external_id);
create index billing_payments_invoice_idx on private.billing_payments (invoice_id);

-- A provider's payment is one row of the tariff's payments (the source of the referral share).
-- The hand-made rule «same tariff, day and sum = the same payment» stays for the administrator's
-- rows only: two real payments of $20 on one day are two payments.
alter table public.tariff_payments
  add column billing_payment_id uuid references private.billing_payments(id) on delete restrict;
drop index public.tariff_payments_once_idx;
create unique index tariff_payments_once_idx
  on public.tariff_payments (tariff_id, paid_on, amount_usd) where billing_payment_id is null;
create unique index tariff_payments_billing_idx
  on public.tariff_payments (billing_payment_id) where billing_payment_id is not null;

-- What each purchase took over from the terms it replaced: one row per earlier invoice, or per
-- payment an administrator had recorded. A refund follows these rows both ways.
create table private.billing_credits (
  id uuid primary key default gen_random_uuid(),
  to_invoice uuid not null references private.billing_invoices(id) on delete restrict,
  from_invoice uuid references private.billing_invoices(id) on delete restrict,
  from_payment uuid references public.tariff_payments(id) on delete restrict,
  cents integer not null,
  days integer not null,
  -- The days of that invoice as they were: a refund of the purchase puts them back.
  period_from date,
  period_to date,
  -- The purchase was refunded and the days went back, or the money behind them did.
  closed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint billing_credits_source_check check ((from_invoice is null) <> (from_payment is null)),
  constraint billing_credits_amount_check check (cents >= 0 and days > 0)
);
create index billing_credits_to_idx on private.billing_credits (to_invoice);
create index billing_credits_from_invoice_idx on private.billing_credits (from_invoice) where from_invoice is not null;
create index billing_credits_from_payment_idx on private.billing_credits (from_payment) where from_payment is not null;

-- A cheaper plan starts when the one that runs ends (owner, 2026-12-23). `space_tariffs.ends_on` is
-- the end of both, so nothing calls a paid plan «expiring»; these are the terms it turns into the
-- day after `current_ends_on`.
create table private.billing_scheduled (
  tariff_id uuid primary key references public.space_tariffs(id) on delete cascade,
  plan_code text not null references public.tariff_plans(code) on delete restrict,
  extra_seats integer not null,
  helper_seats integer not null,
  storage_gb integer not null,
  current_ends_on date not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint billing_scheduled_terms_check check (
    extra_seats >= 0 and helper_seats between 0 and extra_seats and storage_gb >= 0)
);
create index billing_scheduled_day_idx on private.billing_scheduled (current_ends_on);
create index billing_scheduled_plan_idx on private.billing_scheduled (plan_code);

-- ---------------------------------------------------------------------------------------------
-- The journal. Rows are only added. No addresses, no card or wallet data, no provider payload:
-- its SHA-256 is enough to prove which body was read.

create table private.billing_journal (
  id bigint generated always as identity primary key,
  -- Not a foreign key: the journal outlives what it tells about.
  invoice_id uuid,
  provider text,
  event_id text,
  kind text not null,
  external_id text,
  amount_cents integer,
  currency text,
  payload_sha256 text,
  outcome text not null,
  actor_id uuid,
  occurred_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint billing_journal_kind_check check (char_length(kind) between 1 and 40),
  constraint billing_journal_outcome_check check (char_length(outcome) between 1 and 60),
  constraint billing_journal_event_check check ((event_id is null) or (provider is not null)),
  constraint billing_journal_hash_check check (payload_sha256 is null or payload_sha256 ~ '^[0-9a-f]{64}$')
);
-- An event is processed once, whatever number of times it is delivered.
create unique index billing_journal_event_idx
  on private.billing_journal (provider, event_id) where event_id is not null;
create index billing_journal_invoice_idx on private.billing_journal (invoice_id, id);

create function private.billing_journal_is_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'BILLING_JOURNAL_APPEND_ONLY' using errcode = '42501';
end;
$$;
create trigger billing_journal_no_change
  before update or delete on private.billing_journal
  for each row execute function private.billing_journal_is_append_only();
create trigger billing_journal_no_truncate
  before truncate on private.billing_journal
  for each statement execute function private.billing_journal_is_append_only();

-- ---------------------------------------------------------------------------------------------
-- Nobody reads or writes these directly.

-- The price list above is checked now: a table with a check still waiting cannot be altered.
set constraints all immediate;

do $closed$
declare
  t text;
begin
  foreach t in array array['billing_providers', 'billing_settings', 'billing_price_rules',
    'billing_storage_points', 'billing_cell_packs', 'billing_invoices', 'billing_payments',
    'billing_credits', 'billing_scheduled', 'billing_journal'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public, anon, authenticated, service_role', t);
  end loop;
end $closed$;
revoke all on function private.billing_journal_is_append_only(), private.billing_storage_points_get_cheaper()
  from public, anon, authenticated, service_role;
