-- 093 W4+W5 (1/3): the plan grid in the database, promo codes and where a person came from.
--
-- Additive only. Nothing here changes who may open a space: the new plan columns are a
-- reference grid (nothing reads them for access, seats, storage or cells), and the two new plans
-- are not offered on the showcase (showcase = false) — they exist so a code can grant them.
-- The tables below are readable only through security-definer functions (20270201200000).

-- ---------------------------------------------------------------------------------------------
-- A. Plans.

set local lock_timeout = '450ms';

alter table public.tariff_plans
  add column if not exists storage_gb_per_seat integer,
  add column if not exists cells_per_seat integer,
  add column if not exists price_month_usd numeric,
  add column if not exists extra_seat_usd numeric,
  add column if not exists is_public boolean not null default true;

-- 'start' and 'student' are one-seat plans with the same capabilities as 'solo'.
insert into public.tariff_plans (
  code, name_uk, name_en, summary_uk, summary_en, base_seats, invites_allowed,
  extra_seats_allowed, max_extra_seats, billing_period, highlight, features, showcase, sort_order,
  active
)
select 'start', 'Старт', 'Start', '', '', 1, solo.invites_allowed,
       false, 0, solo.billing_period, false, solo.features, false, 8, true
from public.tariff_plans as solo
where solo.code = 'solo'
on conflict (code) do nothing;

insert into public.tariff_plans (
  code, name_uk, name_en, summary_uk, summary_en, base_seats, invites_allowed,
  extra_seats_allowed, max_extra_seats, billing_period, highlight, features, showcase, sort_order,
  active
)
select 'student', 'Учень', 'Student', '', '', 1, solo.invites_allowed,
       false, 0, solo.billing_period, false, solo.features, false, 5, true
from public.tariff_plans as solo
where solo.code = 'solo'
on conflict (code) do nothing;

-- The grid (reference only). base_seats of 'lead' is deliberately not touched.
update public.tariff_plans set storage_gb_per_seat = 2, cells_per_seat = 15,
  price_month_usd = 0, extra_seat_usd = null, is_public = false where code = 'student';
update public.tariff_plans set storage_gb_per_seat = 5, cells_per_seat = 30,
  price_month_usd = 5, extra_seat_usd = null, is_public = true where code = 'start';
update public.tariff_plans set storage_gb_per_seat = 30, cells_per_seat = 60,
  price_month_usd = 20, extra_seat_usd = null, is_public = true where code = 'solo';
update public.tariff_plans set storage_gb_per_seat = 30, cells_per_seat = 60,
  price_month_usd = 30, extra_seat_usd = 10, is_public = true,
  name_uk = 'Команда', name_en = 'Team' where code = 'lead';

-- The order of plans for "same or higher": student < start < solo < lead.
create function private.tariff_plan_rank(p_plan text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_plan when 'student' then 1 when 'start' then 2 when 'solo' then 3 when 'lead' then 4 end;
$$;
revoke all on function private.tariff_plan_rank(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- B. Promo codes. No jsonb, no reference to team materials: nothing here joins the cleanup fence.

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  plan_code text not null references public.tariff_plans(code) on delete restrict,
  days integer not null,
  then_plan_code text references public.tariff_plans(code) on delete restrict,
  then_days integer,
  bonus_credits integer,
  max_redemptions integer not null,
  expires_at timestamptz,
  owner_label text,
  referrer_id uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint promo_codes_code_check check (code ~ '^[A-Z0-9]{4,24}$'),
  constraint promo_codes_days_check check (days between 1 and 366),
  constraint promo_codes_then_check check (
    (then_plan_code is null and then_days is null)
    or (then_plan_code is not null and then_days between 1 and 366)
  ),
  constraint promo_codes_bonus_check check (bonus_credits is null or bonus_credits between 1 and 100000),
  constraint promo_codes_max_check check (max_redemptions between 1 and 100000),
  constraint promo_codes_label_check check (owner_label is null or char_length(owner_label) <= 120)
);
create unique index promo_codes_code_idx on public.promo_codes (code);

create table public.promo_redemptions (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.promo_codes(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  plan_code text not null,
  days integer not null,
  outcome text not null,
  tariff_id uuid references public.space_tariffs(id) on delete set null,
  bonus_credits integer,
  created_at timestamptz not null default now(),
  constraint promo_redemptions_outcome_check check (outcome in ('granted', 'extended', 'restarted', 'upgraded'))
);
-- One account, one activation of a code. The function checks first; this is the backstop.
create unique index promo_redemptions_once_idx on public.promo_redemptions (code_id, user_id)
  where user_id is not null;
create index promo_redemptions_user_idx on public.promo_redemptions (user_id);

-- Failed attempts, for the limit of five an hour per account. Rows older than a day are swept
-- by the function that reads them.
create table public.promo_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint promo_attempts_reason_check check (char_length(reason) <= 40)
);
create index promo_attempts_user_idx on public.promo_attempts (user_id, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- C. Where a person came from: one row per account, written once.

create table public.acquisition_sources (
  user_id uuid primary key references auth.users(id) on delete cascade,
  kind text not null,
  value text not null default '',
  created_at timestamptz not null default now(),
  constraint acquisition_sources_kind_check check (kind in ('code', 'ref', 'src', 'direct')),
  constraint acquisition_sources_value_check check (value ~ '^[A-Za-z0-9_-]{0,64}$'),
  constraint acquisition_sources_direct_check check (kind <> 'direct' or value = '')
);
create index acquisition_sources_kind_idx on public.acquisition_sources (kind, value);

alter table public.promo_codes enable row level security;
alter table public.promo_codes force row level security;
alter table public.promo_redemptions enable row level security;
alter table public.promo_redemptions force row level security;
alter table public.promo_attempts enable row level security;
alter table public.promo_attempts force row level security;
alter table public.acquisition_sources enable row level security;
alter table public.acquisition_sources force row level security;
revoke all on public.promo_codes from public, anon, authenticated;
revoke all on public.promo_redemptions from public, anon, authenticated;
revoke all on public.promo_attempts from public, anon, authenticated;
revoke all on public.acquisition_sources from public, anon, authenticated;
