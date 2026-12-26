-- 093 W6 (1/3): referral program — tables only. Accounting, never payouts: nothing here moves
-- money, debits a balance or touches USDT. Every table is closed to clients (RLS forced, all
-- privileges revoked); the only way in or out is a security-definer function of the next file.

-- A person's own code. Eight signs from an alphabet without look-alikes (no I, L, O, 0, 1).
set local lock_timeout = '950ms';

create table public.referral_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now(),
  constraint referral_codes_code_check check (code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$')
);
create unique index referral_codes_code_idx on public.referral_codes (code);

-- Who brought whom. One row per person, for ever: the first code entered wins.
create table public.referral_attributions (
  referred_id uuid primary key references auth.users(id) on delete cascade,
  referrer_id uuid not null references auth.users(id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now(),
  constraint referral_attributions_self_check check (referred_id <> referrer_id)
);
create index referral_attributions_referrer_idx on public.referral_attributions (referrer_id, created_at);
-- Backstop against two people binding to each other, whichever way round.
create unique index referral_attributions_pair_idx
  on public.referral_attributions (least(referred_id, referrer_id), greatest(referred_id, referrer_id));

-- One row of settings, changed by an administrator in SQL.
create table public.referral_settings (
  id boolean primary key default true,
  percent numeric(5, 2) not null default 15,
  months integer not null default 12,
  hold_days integer not null default 14,
  bonus_days integer not null default 60,
  accruals_enabled boolean not null default true,
  constraint referral_settings_one_row check (id),
  constraint referral_settings_percent_check check (percent between 0 and 100),
  constraint referral_settings_months_check check (months between 1 and 60),
  constraint referral_settings_hold_check check (hold_days between 0 and 365),
  constraint referral_settings_bonus_check check (bonus_days between 0 and 366)
);
insert into public.referral_settings (id) values (true);

-- A payment an administrator recorded against a tariff. The only source of accruals.
create table public.tariff_payments (
  id uuid primary key default gen_random_uuid(),
  tariff_id uuid not null references public.space_tariffs(id) on delete restrict,
  payer_id uuid references auth.users(id) on delete set null,
  amount_usd numeric(10, 2) not null,
  paid_on date not null,
  note text,
  voided_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint tariff_payments_amount_check check (amount_usd > 0),
  constraint tariff_payments_note_check check (note is null or char_length(note) <= 500)
);
-- The same payment recorded twice (a double click, a retry) is one payment.
create unique index tariff_payments_once_idx on public.tariff_payments (tariff_id, paid_on, amount_usd);
create index tariff_payments_payer_idx on public.tariff_payments (payer_id, paid_on);

-- What the person who brought someone has earned from one payment.
create table public.referral_accruals (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.tariff_payments(id) on delete restrict,
  referrer_id uuid references auth.users(id) on delete set null,
  referred_id uuid references auth.users(id) on delete set null,
  percent numeric(5, 2) not null,
  amount_usd numeric(10, 2) not null,
  confirm_after date not null,
  voided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint referral_accruals_amount_check check (amount_usd >= 0)
);
create unique index referral_accruals_payment_idx on public.referral_accruals (payment_id);
create index referral_accruals_referrer_idx on public.referral_accruals (referrer_id);

-- Extra daily cells for a person, for a stretch of days: [starts_on, ends_on).
create table private.ai_credit_boosts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  extra_daily integer not null,
  starts_on date not null,
  ends_on date not null,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint ai_credit_boosts_extra_check check (extra_daily > 0),
  constraint ai_credit_boosts_days_check check (ends_on > starts_on),
  constraint ai_credit_boosts_reason_check check (char_length(reason) between 1 and 80)
);
create index ai_credit_boosts_user_idx on private.ai_credit_boosts (user_id, starts_on, ends_on);
-- A referred person gets the doubled cells once.
create unique index ai_credit_boosts_referral_once_idx on private.ai_credit_boosts (user_id)
  where reason = 'referral';

alter table public.referral_codes enable row level security;
alter table public.referral_codes force row level security;
alter table public.referral_attributions enable row level security;
alter table public.referral_attributions force row level security;
alter table public.referral_settings enable row level security;
alter table public.referral_settings force row level security;
alter table public.tariff_payments enable row level security;
alter table public.tariff_payments force row level security;
alter table public.referral_accruals enable row level security;
alter table public.referral_accruals force row level security;
alter table private.ai_credit_boosts enable row level security;
alter table private.ai_credit_boosts force row level security;
revoke all on public.referral_codes from public, anon, authenticated;
revoke all on public.referral_attributions from public, anon, authenticated;
revoke all on public.referral_settings from public, anon, authenticated;
revoke all on public.tariff_payments from public, anon, authenticated;
revoke all on public.referral_accruals from public, anon, authenticated;
revoke all on private.ai_credit_boosts from public, anon, authenticated, service_role;
