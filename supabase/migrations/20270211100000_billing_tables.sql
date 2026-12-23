-- 099 payments (1/3): invoices, provider payments, the journal. Everything is off.
--
-- The core knows no provider. A provider is a row here and an adapter in the edge function; an
-- adapter turns its own webhook into one of six words (pending, paid, failed, refunded,
-- disputed, restored) and the functions of 20270211200000 decide what happens to the invoice and the plan.
--
-- Money is integer cents. No jsonb, no reference to team materials and no team_/launch_/catalog_
-- name: nothing here joins the cleanup fence. Every table is reachable only through
-- security-definer functions.

-- ---------------------------------------------------------------------------------------------
-- Settings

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
  ('sandbox_crypto', 'crypto', true, false, 100);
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
-- What the plan holds beyond its seats. Bought storage lives and is renewed with the plan, like
-- the extra seats do.

alter table public.space_tariffs
  add column extra_storage_gb integer not null default 0,
  add constraint space_tariffs_extra_storage_check
    check (extra_storage_gb between 0 and 2000 and extra_storage_gb % 10 = 0);

alter table public.space_tariffs drop constraint space_tariffs_source_check;
alter table public.space_tariffs add constraint space_tariffs_source_check
  check (source in ('manual', 'trial', 'paid'));

alter table public.space_tariff_events drop constraint space_tariff_events_kind_check;
alter table public.space_tariff_events add constraint space_tariff_events_kind_check check (kind in (
  'granted', 'updated', 'extended', 'ended_today', 'ended_now', 'undone', 'member_removed',
  'invitation_revoked', 'bound', 'claimed', 'owner_deleted', 'paid', 'refunded'
));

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
  storage_gb integer not null default 0,
  months integer,
  cells integer,
  -- 'plan', 'adjust': the terms the tariff had (plan|seats|storage|last day), or 'none'. While the
  -- invoice waits, the terms it was priced against; once granted, the terms it replaced.
  basis text,
  -- Days of those terms nobody had paid for, dropped by this purchase; its refund returns them.
  lost_days integer not null default 0,
  -- What the tariff was before anything was bought for it ('trial', 'manual'); null for a new one.
  source_before text,
  amount_cents integer not null,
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
  constraint billing_invoices_storage_check check (storage_gb between 0 and 2000),
  constraint billing_invoices_amount_check check (amount_cents between 1 and 100000000),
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

alter table private.billing_providers enable row level security;
alter table private.billing_providers force row level security;
alter table private.billing_settings enable row level security;
alter table private.billing_settings force row level security;
alter table private.billing_invoices enable row level security;
alter table private.billing_invoices force row level security;
alter table private.billing_payments enable row level security;
alter table private.billing_payments force row level security;
alter table private.billing_journal enable row level security;
alter table private.billing_journal force row level security;
revoke all on private.billing_providers, private.billing_settings, private.billing_invoices,
  private.billing_payments, private.billing_journal from public, anon, authenticated, service_role;
revoke all on function private.billing_journal_is_append_only() from public, anon, authenticated, service_role;
