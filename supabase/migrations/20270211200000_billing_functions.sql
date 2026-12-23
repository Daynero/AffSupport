-- 099 payments (2/3): the rules.
--
-- * The server names every price. A browser sends what the person chose and the sum they saw; a
--   different sum is refused (PRICE_CHANGED), never adjusted.
-- * An invoice is granted in the transaction that records its money, once: `billing_settle` is the
--   only door, it holds the person's lock and the invoice row, and it compares what arrived with
--   what is due every time. Two payments for one invoice are one plan and a note for a person.
-- * An event is processed once (provider, event_id); a payment is one row (provider, external_id)
--   whatever number of events tells of it, in any order.
-- * Money is never dropped: a payment that is late, short, or cannot be granted leaves the
--   invoice in `review` with the reason.
-- * What was given is known by `given_at`, never by the reason a person reads. A return that could
--   not take the plan back keeps it set, and `billing_finish` tries again until it is empty.
-- * The flag closes new invoices only. Money for an invoice that exists is always processed.
--
-- Lock order, everywhere: the event, the person (715, shared with promo codes), the payer (717,
-- shared with referral requests and recorded payments), the invoice, the tariff, the space.

-- ---------------------------------------------------------------------------------------------
-- A. Recording a payment against a tariff: the body of `admin_record_tariff_payment`
-- (20270201600000), now shared by the administrator and the provider.

create function private.record_tariff_payment(
  p_tariff uuid,
  p_amount numeric,
  p_paid_on date,
  p_note text,
  p_actor uuid,
  p_billing_payment uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  amount numeric(10, 2);
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  settings public.referral_settings%rowtype;
  attribution public.referral_attributions%rowtype;
  payer uuid;
  payment public.tariff_payments%rowtype;
  prior_count integer;
  prior_first date;
  first_paid date;
  accrual public.referral_accruals%rowtype;
  boost_given boolean := false;
  boost_rows integer;
begin
  if p_tariff is null or p_amount is null or p_paid_on is null
     or p_amount <= 0 or p_amount > 1000000
     or p_paid_on > today + 1 or p_paid_on < today - 800
     or (p_note is not null and char_length(btrim(p_note)) > 500) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  amount := round(p_amount, 2);
  if amount <= 0 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  if tariff.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into plan from public.tariff_plans as p where p.code = tariff.plan_code;
  payer := tariff.owner_id;
  if payer is null then
    select u.id into payer from auth.users as u where lower(u.email) = lower(tariff.owner_email::text);
  end if;
  if payer is not null then
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || payer::text, 717));
  end if;

  -- No target: both «the administrator recorded it twice» and «the provider told of it twice».
  insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on, note, created_by, billing_payment_id)
  values (tariff.id, payer, amount, p_paid_on, nullif(btrim(p_note), ''), p_actor, p_billing_payment)
  on conflict do nothing
  returning * into payment;
  if payment.id is null then
    -- The same payment again: the first one stands, nothing is accrued twice.
    if p_billing_payment is null then
      select * into payment from public.tariff_payments as x
      where x.tariff_id = tariff.id and x.paid_on = p_paid_on and x.amount_usd = amount
        and x.billing_payment_id is null;
    else
      select * into payment from public.tariff_payments as x where x.billing_payment_id = p_billing_payment;
    end if;
    return jsonb_build_object(
      'duplicate', true,
      'payment', jsonb_build_object('id', payment.id, 'tariffId', payment.tariff_id,
        'amountUsd', payment.amount_usd, 'paidOn', payment.paid_on::text, 'note', payment.note)
    );
  end if;

  select * into settings from public.referral_settings as s where s.id;
  if payer is not null then
    select * into attribution from public.referral_attributions as a where a.referred_id = payer;
    select count(*), min(x.paid_on) into prior_count, prior_first
    from public.tariff_payments as x
    where x.payer_id = payer and x.id <> payment.id and x.voided_at is null;
    first_paid := least(coalesce(prior_first, p_paid_on), p_paid_on);

    if attribution.referred_id is not null then
      -- The person's first payment doubles their daily cells (one plan's worth) for a while, once.
      if prior_count = 0 and settings.bonus_days > 0 and plan.cells_per_seat is not null then
        insert into private.ai_credit_boosts (user_id, extra_daily, starts_on, ends_on, reason)
        values (payer, plan.cells_per_seat,
                p_paid_on, p_paid_on + settings.bonus_days, 'referral')
        on conflict do nothing;
        get diagnostics boost_rows = row_count;
        boost_given := boost_rows > 0;
      end if;
      -- Every payment inside the window earns the referrer a share.
      if settings.accruals_enabled
         and attribution.referrer_id is not null
         and p_paid_on <= (first_paid + make_interval(months => settings.months))::date then
        insert into public.referral_accruals (
          payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after
        ) values (
          payment.id, attribution.referrer_id, payer, settings.percent,
          round(amount * settings.percent / 100, 2), p_paid_on + settings.hold_days
        ) returning * into accrual;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'payment', jsonb_build_object('id', payment.id, 'tariffId', payment.tariff_id,
      'amountUsd', payment.amount_usd, 'paidOn', payment.paid_on::text, 'note', payment.note),
    'accrual', case when accrual.id is null then null else jsonb_build_object(
      'id', accrual.id, 'amountUsd', accrual.amount_usd, 'percent', accrual.percent,
      'confirmAfter', accrual.confirm_after::text) end,
    'boostGranted', boost_given
  );
end;
$$;

create or replace function public.admin_record_tariff_payment(
  p_tariff uuid,
  p_amount numeric,
  p_paid_on date,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
begin
  if p_amount > 100000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return private.record_tariff_payment(p_tariff, p_amount, p_paid_on, p_note, actor, null);
end;
$$;

-- 20270201600000, minus the provider's payments: voiding one would leave the plan it paid for.
-- Those go back through `admin_mark_billing_refunded`, which takes the plan too.
create or replace function public.admin_void_tariff_payment(p_payment uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment public.tariff_payments%rowtype;
  voided_rows integer;
begin
  perform private.require_tariff_admin();
  if p_payment is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if exists (select 1 from public.tariff_payments as p
             where p.id = p_payment and p.billing_payment_id is not null) then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  update public.tariff_payments as p
     set voided_at = coalesce(p.voided_at, now())
   where p.id = p_payment
  returning * into payment;
  if payment.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.referral_accruals as a
     set voided_at = coalesce(a.voided_at, payment.voided_at)
   where a.payment_id = payment.id and a.voided_at is null;
  get diagnostics voided_rows = row_count;
  return jsonb_build_object('id', payment.id, 'voidedAt', to_jsonb(payment.voided_at),
                            'accrualVoided', voided_rows > 0);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- B. Prices, in cents. The plan rows are the grid; the packs are the grid's packs.

-- Bought storage a month: 10 GB $1.50, 50 GB $6, 200 GB $20, the cheapest way to hold that much.
create function private.billing_storage_cents(p_gb integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (p_gb / 200) * 2000
    + least(2000, ((p_gb % 200) / 50) * 600 + least(600, ((p_gb % 200) % 50) / 10 * 150));
$$;

create function private.billing_cells_cents(p_cells integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_cells when 100 then 150 when 500 then 500 when 2000 then 1500 end;
$$;

-- What a month of these terms costs; null for a plan that has no price.
create function private.billing_month_cents(p_plan text, p_extra_seats integer, p_storage_gb integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when plan.price_month_usd > 0 then
    round(plan.price_month_usd * 100)::integer
    + p_extra_seats * round(coalesce(plan.extra_seat_usd, 0) * 100)::integer
    + private.billing_storage_cents(p_storage_gb) end
  from public.tariff_plans as plan where plan.code = p_plan;
$$;

-- Storage, seats and cells are bought on top of these plans only.
create function private.billing_addons_allowed(p_plan text)
returns boolean
language sql
immutable
set search_path = ''
as $$ select coalesce(p_plan in ('solo', 'lead'), false); $$;

create function private.billing_basis(p_tariff public.space_tariffs)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_tariff.plan_code || '|' || p_tariff.extra_seats || '|' || p_tariff.extra_storage_gb
    || '|' || to_char(p_tariff.ends_on, 'YYYY-MM-DD');
$$;

-- The same without the last day: a renewal moves the day and leaves the terms.
create function private.billing_basis_terms(p_basis text)
returns text
language sql
immutable
set search_path = ''
as $$ select regexp_replace(p_basis, '\|[^|]*$', ''); $$;

-- The day the bought months are counted from.
--
-- Stopped or no tariff: today. The same terms: the last day (the extra three days are not a gift,
-- as with an administrator's extension). Other terms: today plus what is left of the paid days,
-- counted over by price. Days nobody paid for (a code, a trial) are not counted over; `lost_days`
-- says how many, so the screen can say it before the payment.
--
-- With `p_apply` the invoices whose days were counted over get their new days, in order, so a
-- later refund of any of them takes back exactly its own part.
create function private.billing_plan_base(
  p_tariff uuid,
  p_plan text,
  p_extra_seats integer,
  p_storage_gb integer,
  p_apply boolean,
  out base date,
  out lost_days integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  old_cents integer;
  new_cents integer := private.billing_month_cents(p_plan, p_extra_seats, p_storage_gb);
  days_left integer;
  part integer;
  scaled integer;
  covered date;
  inv record;
begin
  base := today;
  lost_days := 0;
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  if tariff.id is null then
    return;
  end if;
  if tariff.revoked_at is not null or tariff.ends_on + 3 < today then
    if p_apply then
      update private.billing_invoices as i
         set period_from = least(i.period_from, today), period_to = least(i.period_to, today)
       where i.tariff_id = tariff.id and i.kind = 'plan' and i.given_at is not null and i.period_to > today;
    end if;
    return;
  end if;
  if tariff.plan_code = p_plan and tariff.extra_seats = p_extra_seats
     and tariff.extra_storage_gb = p_storage_gb then
    base := tariff.ends_on;
    return;
  end if;

  days_left := greatest(0, tariff.ends_on - today);
  old_cents := coalesce(private.billing_month_cents(tariff.plan_code, tariff.extra_seats, tariff.extra_storage_gb), 0);
  for inv in
    select i.id, i.period_from, i.period_to from private.billing_invoices as i
    where i.tariff_id = tariff.id and i.kind = 'plan' and i.given_at is not null and i.period_to > today
    order by i.period_from, i.created_at
  loop
    part := least(days_left, inv.period_to - greatest(inv.period_from, today));
    scaled := floor(part::numeric * old_cents / new_cents)::integer;
    if p_apply then
      update private.billing_invoices as i
         set period_from = base, period_to = base + scaled
       where i.id = inv.id;
    end if;
    base := base + scaled;
    days_left := days_left - part;
  end loop;
  -- What is left was not bought here. It counts as far as the payments an administrator recorded
  -- reach: a year for five months' money or more, else a month each, one after another. An old
  -- payment does not make the days of a later code paid ones.
  if days_left > 0 then
    for inv in
      select p.paid_on, p.amount_usd from public.tariff_payments as p
      where p.tariff_id = tariff.id and p.billing_payment_id is null and p.voided_at is null
      order by p.paid_on, p.created_at
    loop
      covered := greatest(coalesce(covered, inv.paid_on), inv.paid_on)
        + case when old_cents > 0 and inv.amount_usd * 100 >= old_cents * 5 then 366 else 31 end;
    end loop;
    part := least(days_left, greatest(0, coalesce(covered, today) - today));
    base := base + floor(part::numeric * old_cents / new_cents)::integer;
    days_left := days_left - part;
  end if;
  lost_days := days_left;
end;
$$;

-- The tariff a purchase for this space lands on: the space's own, else (no space) the one that
-- waits for the person's space.
create function private.billing_target_tariff(p_user uuid, p_team uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.space_tariffs as t
  where t.revoked_at is null
    and ((p_team is not null and t.team_id = p_team)
      or (p_team is null and t.team_id is null and t.owner_id = p_user))
  order by t.ends_on desc, t.created_at desc
  limit 1;
$$;

-- What a choice costs and gives, or why it cannot be bought. Writes nothing.
create function private.billing_terms(
  p_user uuid,
  p_team uuid,
  p_kind text,
  p_plan text,
  p_people integer,
  p_storage_gb integer,
  p_period text,
  p_cells integer,
  out reason text,
  out tariff_id uuid,
  out plan_code text,
  out extra_seats integer,
  out storage_gb integer,
  out months integer,
  out cells integer,
  out basis text,
  out amount_cents integer,
  out ends_on date,
  out lost_days integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  counted record;
  delta integer;
  yearly boolean;
begin
  extra_seats := 0;
  storage_gb := 0;
  lost_days := 0;
  if p_team is null then
    -- One subscription is one space (owner, 2026-12-23). No space named means the next one, so every
    -- space there is must run on its own plan already: else the money is probably meant for it.
    if exists (
      select 1 from public.teams as tm
      where tm.owner_id = p_user and tm.status = 'active' and not exists (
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
  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
  if tariff.id is not null and tariff.owner_id is distinct from p_user then
    reason := 'SPACE_NOT_YOURS';
    return;
  end if;
  tariff_id := tariff.id;

  if p_kind = 'plan' then
    select * into plan from public.tariff_plans as p
    where p.code = p_plan and p.active and p.is_public and p.price_month_usd > 0;
    if plan.code is null then
      reason := 'PLAN_UNAVAILABLE';
      return;
    end if;
    plan_code := plan.code;
    extra_seats := coalesce(p_people, plan.base_seats) - plan.base_seats;
    storage_gb := coalesce(p_storage_gb, 0);
    if extra_seats < 0 or extra_seats > 998
       or (extra_seats > 0 and (not plan.extra_seats_allowed or coalesce(plan.extra_seat_usd, 0) <= 0))
       or (plan.max_extra_seats is not null and extra_seats > plan.max_extra_seats) then
      reason := 'SEATS_INVALID';
      return;
    end if;
    if storage_gb < 0 or storage_gb > 2000 or storage_gb % 10 <> 0
       or (storage_gb > 0 and not private.billing_addons_allowed(plan.code)) then
      reason := 'STORAGE_INVALID';
      return;
    end if;
    months := case p_period when 'month' then 1 when 'year' then 12 end;
    if months is null then
      reason := 'PERIOD_INVALID';
      return;
    end if;
    if p_team is not null and plan.base_seats + extra_seats < private.team_seats_used(p_team) then
      reason := 'SEATS_IN_USE';
      return;
    end if;
    -- A year costs ten months.
    amount_cents := private.billing_month_cents(plan.code, extra_seats, storage_gb)
      * case when months = 12 then 10 else 1 end;
    select * into counted from private.billing_plan_base(tariff.id, plan.code, extra_seats, storage_gb, false);
    ends_on := (counted.base + make_interval(months => months))::date;
    lost_days := counted.lost_days;
    basis := case when tariff.id is null then 'none' else private.billing_basis(tariff) end;
    if ends_on > today + 1100 then
      reason := 'TERM_TOO_LONG';
    end if;
    return;
  end if;

  -- Seats, storage and cells need a plan that runs today, not its extra three days.
  if tariff.id is null or tariff.ends_on < today or not private.billing_addons_allowed(tariff.plan_code) then
    reason := 'NO_ACTIVE_PLAN';
    return;
  end if;
  plan_code := tariff.plan_code;
  ends_on := tariff.ends_on;

  if p_kind = 'cells' then
    cells := p_cells;
    amount_cents := private.billing_cells_cents(p_cells);
    if amount_cents is null then
      reason := 'CELLS_INVALID';
    end if;
    return;
  end if;

  if p_kind = 'adjust' then
    select * into plan from public.tariff_plans as p where p.code = tariff.plan_code;
    -- `extra_seats` and `storage_gb` are what is added, not the new total.
    extra_seats := coalesce(p_people, plan.base_seats + tariff.extra_seats) - plan.base_seats - tariff.extra_seats;
    storage_gb := coalesce(p_storage_gb, tariff.extra_storage_gb) - tariff.extra_storage_gb;
    if extra_seats < 0 or tariff.extra_seats + extra_seats > 998
       or (extra_seats > 0 and (not plan.extra_seats_allowed or coalesce(plan.extra_seat_usd, 0) <= 0))
       or (plan.max_extra_seats is not null and tariff.extra_seats + extra_seats > plan.max_extra_seats) then
      reason := 'SEATS_INVALID';
      return;
    end if;
    if storage_gb < 0 or tariff.extra_storage_gb + storage_gb > 2000 or storage_gb % 10 <> 0 then
      reason := 'STORAGE_INVALID';
      return;
    end if;
    if extra_seats = 0 and storage_gb = 0 then
      reason := 'NOTHING_TO_BUY';
      return;
    end if;
    basis := private.billing_basis(tariff);
    delta := private.billing_month_cents(plan.code, tariff.extra_seats + extra_seats, tariff.extra_storage_gb + storage_gb)
      - private.billing_month_cents(plan.code, tariff.extra_seats, tariff.extra_storage_gb);
    if delta is null or delta <= 0 then
      -- A plan whose price was taken away: nothing to count from.
      reason := 'PLAN_UNAVAILABLE';
      return;
    end if;
    -- Until the plan's last day, at the rate the plan itself was bought.
    yearly := coalesce((
      select i.months = 12 from private.billing_invoices as i
      where i.tariff_id = tariff.id and i.kind = 'plan' and i.status = 'paid'
      order by i.paid_at desc limit 1), false);
    amount_cents := greatest(100, ceil(
      delta::numeric * greatest(1, tariff.ends_on - today) / 30
      * case when yearly then 10.0 / 12 else 1 end)::integer);
    return;
  end if;

  reason := 'KIND_INVALID';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- C. Granting, taking back, settling.

create function private.billing_log(
  p_invoice uuid, p_kind text, p_outcome text, p_actor uuid default null, p_amount integer default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.billing_journal (invoice_id, kind, outcome, actor_id, amount_cents)
  values (p_invoice, p_kind, left(p_outcome, 60), p_actor, p_amount);
$$;

-- The two locks every change of a person's money takes, in this order.
create function private.billing_lock_person(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is not null then
    perform pg_advisory_xact_lock(hashtextextended('promo_user:' || p_user::text, 715));
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || p_user::text, 717));
  end if;
end;
$$;

-- The bonus account as it is, below zero too: `referral_available` (20270202200000) shows a debt as
-- zero, and adding what an open invoice holds to that zero would spend the same money twice.
create function private.billing_bonus_balance(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select floor(100 * (
    coalesce((select sum(a.amount_usd) from public.referral_accruals as a
              where a.referrer_id = p_user and a.voided_at is null
                and private.kyiv_today() >= a.confirm_after), 0)
    - coalesce((select sum(r.amount_usd) from public.referral_requests as r
                where r.user_id = p_user and r.status in ('requested', 'done')), 0)))::integer;
$$;

-- Holds the invoice's part of the bonus account. The caller has checked that it is there.
create function private.billing_hold_bonus(p_invoice uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  with held as (
    insert into public.referral_requests (user_id, kind, amount_usd, purpose, status, decided_at, admin_note)
    select i.user_id, 'soty', i.bonus_cents / 100.0,
           case when i.kind = 'cells' then 'cells'
                when i.kind = 'adjust' and i.extra_seats = 0 then 'storage'
                else 'plan' end,
           'done', clock_timestamp(), 'billing'
    from private.billing_invoices as i where i.id = p_invoice
    returning id
  )
  update private.billing_invoices as i set bonus_request_id = held.id from held where i.id = p_invoice;
$$;

-- The held part of the bonus account goes back. Safe to repeat. The row goes away instead of being
-- «rejected»: nobody refused anything, and the cabinet would say so. The invoice keeps the sum and
-- the journal keeps the story.
create function private.billing_release_bonus(p_invoice uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.referral_requests as r
   using private.billing_invoices as i
   where i.id = p_invoice and r.id = i.bonus_request_id and r.status = 'done';
$$;

create function private.billing_bonus_held(p_invoice uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select i.bonus_cents from private.billing_invoices as i
    join public.referral_requests as r on r.id = i.bonus_request_id
    where i.id = p_invoice and r.status = 'done'), 0);
$$;

-- The friend's share follows the money that stayed: down with a partial return, up again when a
-- dispute is won. A second payment that went back changes nothing, the invoice is still covered.
create function private.billing_fit_accruals(p_invoice uuid, p_covered boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.referral_accruals as a
     set amount_usd = round(case when p_covered then p.amount_usd
                                 else least(p.amount_usd, b.kept_cents / 100.0) end * a.percent / 100, 2)
    from public.tariff_payments as p join private.billing_payments as b on b.id = p.billing_payment_id
   where b.invoice_id = p_invoice and a.payment_id = p.id and a.voided_at is null;
$$;

-- Gives what the invoice bought. Null when given, else the reason it was not.
-- Called through `billing_attempt` only, with the person and the invoice locked.
create function private.billing_fulfil(p_invoice uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  inv private.billing_invoices%rowtype;
  email text;
  team uuid;
  target uuid;
  candidates integer;
  plan public.tariff_plans%rowtype;
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  counted record;
  was_allowed boolean := false;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice;
  if inv.user_id is null then
    return 'ACCOUNT_GONE';
  end if;
  email := private.team_confirmed_email(inv.user_id)::text;
  if email is null then
    return 'ACCOUNT_GONE';
  end if;
  perform private.claim_space_tariffs(inv.user_id);

  team := inv.team_id;
  if team is null and inv.kind = 'plan' then
    -- Bought for the plan that waited; it may have its space by now.
    select t.id, t.team_id into target, team from public.space_tariffs as t
    where t.id = inv.tariff_id and t.owner_id = inv.user_id and t.revoked_at is null;
  end if;
  if team is null and target is null and inv.kind = 'plan' then
    -- Bought before there was a space (or the space is gone): the person's only space without a
    -- plan takes it, else it waits for the next space, as a code's plan does.
    select count(*), min(tm.id::text)::uuid into candidates, team
    from public.teams as tm
    where tm.owner_id = inv.user_id and tm.status = 'active'
      and not exists (select 1 from public.space_tariffs as o where o.team_id = tm.id and o.revoked_at is null);
    if candidates <> 1 or private.billing_target_tariff(inv.user_id, null) is not null then
      team := null;
    end if;
  end if;

  if inv.kind = 'plan' then
    target := coalesce(target, private.billing_target_tariff(inv.user_id, team));
  else
    target := inv.tariff_id;
    select t.team_id into team from public.space_tariffs as t where t.id = target;
  end if;
  if target is not null then
    select * into previous from public.space_tariffs as t where t.id = target for update;
    -- Cells belong to the person: a plan that stopped while they were paying does not matter.
    if previous.owner_id is distinct from inv.user_id
       or (previous.revoked_at is not null and inv.kind <> 'cells') then
      return case when inv.kind = 'adjust' then 'TERMS_CHANGED' else 'SPACE_NOT_YOURS' end;
    end if;
  end if;
  if inv.kind = 'cells' then
    if previous.id is null then
      return 'NO_ACTIVE_PLAN';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || inv.user_id::text, 0));
    insert into private.ai_credit_bonuses (user_id, amount, note)
    values (inv.user_id, inv.cells, 'billing ' || inv.id::text);
    return null;
  end if;
  if team is not null then
    perform 1 from public.teams as tm
    where tm.id = team and tm.owner_id = inv.user_id and tm.status = 'active' for update;
    if not found then
      return 'SPACE_NOT_YOURS';
    end if;
    was_allowed := private.team_workspace_allowed(team);
  end if;

  perform set_config('soty.billing', 'on', true);
  if inv.kind = 'adjust' then
    -- Priced against exact terms: a plan renewed or changed since would make it a gift.
    if previous.id is null or previous.ends_on < today
       or private.billing_basis(previous) is distinct from inv.basis then
      perform set_config('soty.billing', 'off', true);
      return 'TERMS_CHANGED';
    end if;
    update public.space_tariffs as t
       set extra_seats = t.extra_seats + inv.extra_seats,
           extra_storage_gb = t.extra_storage_gb + inv.storage_gb,
           updated_at = clock_timestamp()
     where t.id = previous.id
    returning * into tariff;
    update private.billing_invoices as i
       set tariff_id = tariff.id, team_id = tariff.team_id, period_from = today, period_to = tariff.ends_on
     where i.id = inv.id;
  else
    -- An invoice the person had left behind must not undo what they chose after it. A renewal of the
    -- same terms harms nothing, and a plan that stopped has nothing to lose.
    if previous.id is not null and previous.ends_on + 3 >= today
       and private.billing_basis_terms(private.billing_basis(previous)) not in (
         private.billing_basis_terms(inv.basis),
         inv.plan_code || '|' || inv.extra_seats || '|' || inv.storage_gb) then
      perform set_config('soty.billing', 'off', true);
      return 'TERMS_CHANGED';
    end if;
    -- Paid for one more space, and by now every space this person may have is there.
    if previous.id is null and team is null
       and (select count(*) from public.teams as tm where tm.owner_id = inv.user_id and tm.status = 'active')
         >= (select s.max_spaces from private.billing_settings as s where s.id) then
      perform set_config('soty.billing', 'off', true);
      return 'SPACE_LIMIT';
    end if;
    select * into plan from public.tariff_plans as p where p.code = inv.plan_code;
    if team is not null and plan.base_seats + inv.extra_seats < private.team_seats_used(team) then
      perform set_config('soty.billing', 'off', true);
      return 'SEATS_IN_USE';
    end if;
    select * into counted from private.billing_plan_base(
      previous.id, inv.plan_code, inv.extra_seats, inv.storage_gb, true);
    if previous.id is not null then
      update public.space_tariffs as t
         set plan_code = inv.plan_code,
             extra_seats = inv.extra_seats,
             extra_storage_gb = inv.storage_gb,
             ends_on = (counted.base + make_interval(months => inv.months))::date,
             source = 'paid',
             updated_at = clock_timestamp()
       where t.id = previous.id
      returning * into tariff;
    else
      insert into public.space_tariffs (
        owner_email, owner_id, team_id, plan_code, extra_seats, extra_storage_gb, ends_on, source,
        claimed_at, bound_at
      ) values (
        email, inv.user_id, team, inv.plan_code, inv.extra_seats, inv.storage_gb,
        (counted.base + make_interval(months => inv.months))::date, 'paid',
        clock_timestamp(), case when team is not null then clock_timestamp() end
      ) returning * into tariff;
    end if;
    update private.billing_invoices as i
       set tariff_id = tariff.id, team_id = tariff.team_id,
           period_from = counted.base, period_to = tariff.ends_on,
           basis = case when previous.id is null then 'none' else private.billing_basis(previous) end,
           lost_days = counted.lost_days,
           source_before = case when previous.source <> 'paid' then previous.source else (
             select o.source_before from private.billing_invoices as o
             where o.tariff_id = previous.id and o.kind = 'plan' and o.given_at is not null
             order by o.given_at desc limit 1) end
     where i.id = inv.id;
  end if;
  perform set_config('soty.billing', 'off', true);

  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, inv.user_id, 'paid',
          case when previous.id is not null then private.space_tariff_snapshot(previous) end,
          private.space_tariff_snapshot(tariff) || jsonb_build_object('invoiceId', inv.id));
  if inv.kind = 'plan' then
    perform private.queue_space_tariff_letter(tariff.id, case when previous.id is null then 'granted' else 'renewed' end);
  end if;
  perform private.after_space_tariff_change(tariff.team_id, was_allowed);
  return null;
end;
$$;

-- Takes back what a paid invoice gave. Null when done, else why a person has to finish it.
create function private.billing_take_back(p_invoice uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  inv private.billing_invoices%rowtype;
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  dropped integer;
  returned integer;
  was_allowed boolean;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice;
  if inv.kind = 'cells' then
    if inv.user_id is null then
      return null;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || inv.user_id::text, 0));
    -- Cells already spent stay a debt: the next pack pays it off first.
    insert into private.ai_credit_bonuses (user_id, amount, note)
    values (inv.user_id, -inv.cells, 'billing refund ' || inv.id::text);
    return null;
  end if;

  select * into previous from public.space_tariffs as t where t.id = inv.tariff_id for update;
  if previous.id is null or previous.revoked_at is not null then
    return null;
  end if;
  if previous.team_id is not null then
    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
  was_allowed := private.team_workspace_allowed(previous.team_id);

  if inv.kind = 'adjust' then
    if previous.ends_on < today then
      return null;
    end if;
    -- Renewed or changed since: the seats and the storage of today were paid by another invoice.
    if previous.ends_on <> inv.period_to
       or exists (
         select 1 from private.billing_invoices as later
         where later.tariff_id = previous.id and later.kind = 'plan' and later.given_at > inv.given_at)
       or previous.extra_seats < inv.extra_seats or previous.extra_storage_gb < inv.storage_gb then
      return 'REFUND_TERMS_CHANGED';
    end if;
    select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
    if previous.team_id is not null
       and plan.base_seats + previous.extra_seats - inv.extra_seats < private.team_seats_used(previous.team_id) then
      return 'REFUND_SEATS_IN_USE';
    end if;
    perform set_config('soty.billing', 'on', true);
    update public.space_tariffs as t
       set extra_seats = t.extra_seats - inv.extra_seats,
           extra_storage_gb = t.extra_storage_gb - inv.storage_gb,
           updated_at = clock_timestamp()
     where t.id = previous.id
    returning * into tariff;
  else
    -- Never more than there is: an administrator may have made the term shorter since.
    dropped := greatest(0, least(inv.period_to, previous.ends_on) - greatest(inv.period_from, today));
    -- The invoices after this one move earlier by its days.
    update private.billing_invoices as i
       set period_from = i.period_from - dropped, period_to = i.period_to - dropped
     where i.tariff_id = previous.id and i.kind = 'plan' and i.given_at is not null
       and i.id <> inv.id and i.period_from >= inv.period_to;
    returned := inv.lost_days - (today - private.kyiv_today(inv.given_at));
    if returned > 0 and previous.team_id is not null and coalesce((
         select p.base_seats + split_part(inv.basis, '|', 2)::integer from public.tariff_plans as p
         where p.code = split_part(inv.basis, '|', 1)), 0) < private.team_seats_used(previous.team_id) then
      -- More people than the earlier plan holds: it cannot come back, and the returned money must
      -- not leave the dearer one running.
      returned := 0;
    end if;
    perform set_config('soty.billing', 'on', true);
    if dropped > 0 and previous.ends_on - dropped <= today and returned > 0 then
      -- Nothing else holds the plan, and this purchase had dropped days of a code or a gift: what
      -- would be left of them by now comes back.
      update public.space_tariffs as t
         set plan_code = split_part(inv.basis, '|', 1),
             extra_seats = split_part(inv.basis, '|', 2)::integer,
             extra_storage_gb = split_part(inv.basis, '|', 3)::integer,
             ends_on = today + returned, source = coalesce(inv.source_before, 'trial'), updated_at = clock_timestamp()
       where t.id = previous.id
      returning * into tariff;
    else
      update public.space_tariffs as t
         set ends_on = t.ends_on - dropped,
             -- Nothing else holds the plan: it closes now, without the extra three days.
             revoked_at = case when dropped > 0 and t.ends_on - dropped <= today then now() end,
             -- The days that stay were not bought: the plan is again what it was before.
             source = case when exists (
                 select 1 from private.billing_invoices as o
                 where o.tariff_id = t.id and o.kind = 'plan' and o.id <> inv.id
                   and o.given_at is not null and o.period_to > today)
               then t.source else coalesce(inv.source_before, t.source) end,
             updated_at = clock_timestamp()
       where t.id = previous.id
      returning * into tariff;
    end if;
  end if;
  perform set_config('soty.billing', 'off', true);

  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, null, 'refunded',
          private.space_tariff_snapshot(previous),
          private.space_tariff_snapshot(tariff) || jsonb_build_object('invoiceId', inv.id));
  perform private.after_space_tariff_change(tariff.team_id, was_allowed);
  return null;
end;
$$;

-- Runs the grant or the return. Whatever stops it becomes the reason a person reads, with all it
-- wrote undone, so the money itself is always recorded. Only what a repeat of the same event can
-- cure (a deadlock, a lock not given, a lost connection, no room, a stopped server) is passed on
-- for the repeat. Not 40001 and not 55000: this database raises both as ordinary refusals (a video
-- being replaced in the space is one), and `billing_finish` comes back to those.
create function private.billing_attempt(p_invoice uuid, p_give boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_give then
    return private.billing_fulfil(p_invoice);
  end if;
  return private.billing_take_back(p_invoice);
exception when others then
  if sqlstate in ('40P01', '55P03') or left(sqlstate, 2) in ('08', '53', '57', '58') then
    raise;
  end if;
  return left(case when p_give then '' else 'REFUND_' end
    || coalesce(nullif(btrim(sqlerrm), ''), sqlstate), 60);
end;
$$;

-- Compares the money with the invoice and brings the invoice to where the money puts it. The
-- only door to granting and taking back; safe to call any number of times.
create function private.billing_settle(p_invoice uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv private.billing_invoices%rowtype;
  received integer;
  returned integer;
  -- Money in another currency that is still here.
  foreign_money boolean;
  payments integer;
  due integer;
  problem text;
  rest integer;
  part integer;
  pay record;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice for update;
  select coalesce(sum(p.kept_cents) filter (where p.currency = 'USD'), 0),
         coalesce(sum(p.amount_cents - p.kept_cents) filter (where p.currency = 'USD'), 0),
         coalesce(bool_or(p.currency <> 'USD' and p.kept_cents > 0), false), count(*)
    into received, returned, foreign_money, payments
  from private.billing_payments as p where p.invoice_id = inv.id;

  if inv.status = 'refunded' then
    if received > 0 or foreign_money then
      update private.billing_invoices as i
         set attention = 'PAID_AFTER_REFUND', updated_at = clock_timestamp() where i.id = inv.id;
      return 'paid_after_refund';
    end if;
    if inv.given_at is not null then
      -- What was given could not be taken then. A reason means nothing was, so it is safe to repeat.
      problem := private.billing_attempt(inv.id, false);
      if problem is distinct from inv.attention then
        perform private.billing_log(inv.id, 'taken_back', coalesce(problem, 'done'));
      end if;
    end if;
    update private.billing_invoices as i
       set attention = problem, given_at = case when problem is not null then i.given_at end,
           updated_at = clock_timestamp()
     where i.id = inv.id;
    return 'refunded';
  end if;

  if inv.status = 'paid' then
    due := inv.amount_cents - private.billing_bonus_held(inv.id);
    if received >= due then
      update private.billing_invoices as i
         set attention = case when received > due then 'PAID_TWICE'
                              when foreign_money then 'CURRENCY'
                              -- Only a person closes these.
                              when i.attention in ('CURRENCY', 'SPACE_DELETED') then i.attention end,
             updated_at = clock_timestamp()
       where i.id = inv.id;
      perform private.billing_fit_accruals(inv.id, true);
      return case when received > due then 'paid_twice' when foreign_money then 'currency' else 'paid' end;
    end if;
    if received > 0 then
      -- Part of the money went back: a person decides, the plan stays.
      update private.billing_invoices as i
         set attention = 'PARTLY_REFUNDED', updated_at = clock_timestamp() where i.id = inv.id;
      perform private.billing_fit_accruals(inv.id, false);
      return 'partly_refunded';
    end if;
    update private.billing_invoices as i
       set status = 'refunded', refunded_at = clock_timestamp(), updated_at = clock_timestamp()
     where i.id = inv.id;
    problem := private.billing_attempt(inv.id, false);
    update private.billing_invoices as i
       set attention = coalesce(problem, case when foreign_money then 'PAID_AFTER_REFUND' end),
           given_at = case when problem is not null then i.given_at end
     where i.id = inv.id;
    update public.tariff_payments as p set voided_at = now()
      from private.billing_payments as b
     where b.invoice_id = inv.id and p.billing_payment_id = b.id and p.voided_at is null;
    update public.referral_accruals as a set voided_at = now()
      from public.tariff_payments as p join private.billing_payments as b on b.id = p.billing_payment_id
     where b.invoice_id = inv.id and a.payment_id = p.id and a.voided_at is null;
    -- The doubled cells came with the first payment; without a payment there is nothing to double.
    if inv.user_id is not null and not exists (
      select 1 from public.tariff_payments as p where p.payer_id = inv.user_id and p.voided_at is null
    ) then
      delete from private.ai_credit_boosts as b where b.user_id = inv.user_id and b.reason = 'referral';
    end if;
    perform private.billing_release_bonus(inv.id);
    perform private.billing_log(inv.id, 'taken_back', coalesce(problem, 'done'), null, returned);
    return 'refunded';
  end if;

  -- Not granted yet: open, processing, failed, expired, canceled or review.
  if inv.bonus_cents > 0 and inv.user_id is not null and received between 1 and inv.amount_cents - 1
     and received + inv.bonus_cents >= inv.amount_cents
     and private.billing_bonus_held(inv.id) = 0
     and private.billing_bonus_balance(inv.user_id) >= inv.bonus_cents then
    -- The first try failed or ran out of time and the bonus went back; the money came all the same.
    perform private.billing_hold_bonus(inv.id);
    perform private.billing_log(inv.id, 'bonus_held', 'again', null, inv.bonus_cents);
  end if;
  due := inv.amount_cents - private.billing_bonus_held(inv.id);
  if received < due then
    if received > 0 or foreign_money then
      problem := case when foreign_money then 'CURRENCY' else 'UNDERPAID' end;
      update private.billing_invoices as i
         set status = 'review', attention = problem, updated_at = clock_timestamp() where i.id = inv.id;
      return lower(problem);
    end if;
    if payments > 0 then
      update private.billing_invoices as i
         set status = 'refunded', attention = null, refunded_at = clock_timestamp(), updated_at = clock_timestamp()
       where i.id = inv.id;
      perform private.billing_release_bonus(inv.id);
      return 'refunded';
    end if;
    return inv.status;
  end if;

  problem := private.billing_attempt(inv.id, true);
  if problem is not null then
    update private.billing_invoices as i
       set status = 'review', attention = problem, updated_at = clock_timestamp() where i.id = inv.id;
    if problem is distinct from inv.attention then
      perform private.billing_log(inv.id, 'granted', problem, null, received);
    end if;
    return 'review';
  end if;
  update private.billing_invoices as i
     set status = 'paid', paid_at = clock_timestamp(), given_at = clock_timestamp(),
         updated_at = clock_timestamp(),
         attention = case when received > due then 'PAID_TWICE' when foreign_money then 'CURRENCY' end
   where i.id = inv.id
  returning * into inv;
  -- Real money only, and only what was due: the bonus account earns nobody a share.
  rest := due;
  for pay in
    select p.id, p.kept_cents as net from private.billing_payments as p
    where p.invoice_id = inv.id and p.currency = 'USD' and p.kept_cents > 0 order by p.created_at, p.id
  loop
    part := least(rest, pay.net);
    exit when part <= 0;
    perform private.record_tariff_payment(
      inv.tariff_id, part / 100.0, private.kyiv_today(), 'billing ' || inv.id::text, null, pay.id);
    rest := rest - part;
  end loop;
  perform private.billing_log(inv.id, 'granted', 'done', null, received);
  return 'paid';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- D. The person's side.

create function private.billing_invoice_json(p_invoice private.billing_invoices)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_invoice.id,
    'teamId', p_invoice.team_id,
    'kind', p_invoice.kind,
    'planCode', p_invoice.plan_code,
    'extraSeats', p_invoice.extra_seats,
    'storageGb', p_invoice.storage_gb,
    'months', p_invoice.months,
    'cells', p_invoice.cells,
    'amountCents', p_invoice.amount_cents,
    'bonusCents', p_invoice.bonus_cents,
    'dueCents', p_invoice.amount_cents - p_invoice.bonus_cents,
    'method', (select p.kind from private.billing_providers as p where p.code = p_invoice.provider),
    'status', p_invoice.status,
    'checkoutUrl', case when p_invoice.status in ('open', 'processing') then p_invoice.checkout_url end,
    'endsOn', case when p_invoice.status = 'paid' then p_invoice.period_to::text end,
    'createdAt', to_jsonb(p_invoice.created_at),
    'expiresAt', to_jsonb(p_invoice.expires_at),
    'paidAt', to_jsonb(p_invoice.paid_at),
    'refundedAt', to_jsonb(p_invoice.refunded_at)
  );
$$;

create function private.require_billing_person()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not private.team_profile_active(uid)
     or private.team_confirmed_email(uid) is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return uid;
end;
$$;

-- Whether paying is open, what is in the bonus account and the person's invoices.
create function public.billing_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
  is_open boolean;
begin
  select s.enabled and exists (select 1 from private.billing_providers as p where p.enabled) into is_open
  from private.billing_settings as s where s.id;
  return jsonb_build_object(
    'enabled', coalesce(is_open, false),
    -- What the person may choose from, and the least each one takes.
    'methods', case when is_open then (
      select jsonb_agg(jsonb_build_object('kind', p.kind, 'minCents', p.min_cents) order by p.kind)
      from private.billing_providers as p where p.enabled) else '[]'::jsonb end,
    'bonusCents', case when is_open then greatest(0, private.billing_bonus_balance(uid)) else 0 end,
    'invoices', coalesce((
      select jsonb_agg(private.billing_invoice_json(i) order by i.created_at desc)
      from (select * from private.billing_invoices as x where x.user_id = uid
            order by x.created_at desc limit 24) as i), '[]'::jsonb));
end;
$$;

create function public.billing_quote(
  p_team uuid,
  p_kind text,
  p_plan text default null,
  p_people integer default null,
  p_storage_gb integer default null,
  p_period text default null,
  p_cells integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
  terms record;
begin
  if not (public.billing_overview() ->> 'enabled')::boolean then
    return jsonb_build_object('ok', false, 'code', 'BILLING_OFF');
  end if;
  select * into terms from private.billing_terms(
    uid, p_team, p_kind, p_plan, p_people, p_storage_gb, p_period, p_cells);
  if terms.reason is not null then
    return jsonb_build_object('ok', false, 'code', terms.reason);
  end if;
  return jsonb_build_object(
    'ok', true, 'amountCents', terms.amount_cents, 'endsOn', terms.ends_on::text,
    'lostDays', terms.lost_days, 'bonusCents', greatest(0, private.billing_bonus_balance(uid)));
end;
$$;

create function public.billing_invoice(p_invoice uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
  answer jsonb;
begin
  select private.billing_invoice_json(i) into answer
  from private.billing_invoices as i where i.id = p_invoice and i.user_id = uid;
  if answer is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return answer;
end;
$$;

-- The person changed their mind. Money already on its way is still accepted later.
create function public.billing_cancel(p_invoice uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
  inv private.billing_invoices%rowtype;
begin
  perform private.billing_lock_person(uid);
  select * into inv from private.billing_invoices as i
  where i.id = p_invoice and i.user_id = uid for update;
  if inv.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if inv.status = 'open' then
    update private.billing_invoices as i
       set status = 'canceled', updated_at = clock_timestamp() where i.id = inv.id
    returning * into inv;
    perform private.billing_release_bonus(inv.id);
    perform private.billing_log(inv.id, 'canceled', 'by_person', uid);
  end if;
  return private.billing_invoice_json(inv);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- E. The edge function's side (service role). `p_user` is the caller the function authenticated.

create function public.service_billing_create(
  p_user uuid,
  p_request uuid,
  p_expected_cents integer,
  p_team uuid,
  p_kind text,
  p_plan text,
  p_people integer,
  p_storage_gb integer,
  p_period text,
  p_cells integer,
  p_use_bonus boolean,
  p_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings private.billing_settings%rowtype;
  provider private.billing_providers%rowtype;
  terms record;
  inv private.billing_invoices%rowtype;
  old record;
  bonus integer := 0;
begin
  if p_user is null or p_request is null or not private.team_profile_active(p_user)
     or private.team_confirmed_email(p_user) is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select * into settings from private.billing_settings as s where s.id;
  if not settings.enabled or not exists (select 1 from private.billing_providers as p where p.enabled) then
    return jsonb_build_object('ok', false, 'code', 'BILLING_OFF');
  end if;

  perform private.billing_lock_person(p_user);
  select * into inv from private.billing_invoices as i where i.user_id = p_user and i.request_id = p_request;
  if inv.id is not null then
    -- The same press again. The answer is the first one's, whatever the second one asks for.
    return jsonb_build_object('ok', true, 'replay', true, 'provider', inv.provider,
                              'invoice', private.billing_invoice_json(inv));
  end if;
  select * into provider from private.billing_providers as p where p.kind = p_method and p.enabled;
  if provider.code is null then
    return jsonb_build_object('ok', false, 'code', 'METHOD_UNAVAILABLE');
  end if;
  if (select count(*) from private.billing_invoices as i
      where i.user_id = p_user and i.created_at > now() - interval '1 day') >= settings.invoices_per_day then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY_INVOICES');
  end if;

  perform private.claim_space_tariffs(p_user);
  select * into terms from private.billing_terms(
    p_user, p_team, p_kind, p_plan, p_people, p_storage_gb, p_period, p_cells);
  if terms.reason is not null then
    return jsonb_build_object('ok', false, 'code', terms.reason);
  end if;
  if p_expected_cents is distinct from terms.amount_cents then
    return jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'amountCents', terms.amount_cents);
  end if;

  if coalesce(p_use_bonus, false) then
    -- What the invoices closed below hold is free again by the time it is taken.
    bonus := least(terms.amount_cents, greatest(0, private.billing_bonus_balance(p_user)
      + coalesce((select sum(private.billing_bonus_held(i.id)) from private.billing_invoices as i
                  where i.user_id = p_user and i.status = 'open'), 0)::integer));
    -- The rest has to be a sum the provider takes.
    if bonus < terms.amount_cents then
      bonus := least(bonus, terms.amount_cents - provider.min_cents);
    end if;
    if bonus < 100 then
      return jsonb_build_object('ok', false, 'code', 'BONUS_TOO_SMALL');
    end if;
  end if;
  if terms.amount_cents - bonus > 0 and terms.amount_cents < provider.min_cents then
    return jsonb_build_object('ok', false, 'code', 'AMOUNT_TOO_SMALL');
  end if;

  -- One invoice to pay at a time: the earlier one closes and gives its bonus back first.
  for old in
    select i.id from private.billing_invoices as i
    where i.user_id = p_user and i.status = 'open' for update
  loop
    update private.billing_invoices as i
       set status = 'canceled', updated_at = clock_timestamp() where i.id = old.id;
    perform private.billing_release_bonus(old.id);
    perform private.billing_log(old.id, 'canceled', 'replaced', p_user);
  end loop;

  insert into private.billing_invoices (
    user_id, request_id, team_id, kind, plan_code, extra_seats, storage_gb, months, cells, basis,
    tariff_id, amount_cents, bonus_cents, provider, expires_at
  ) values (
    p_user, p_request, p_team, p_kind, terms.plan_code, terms.extra_seats, terms.storage_gb, terms.months,
    terms.cells, terms.basis,
    -- It goes to this very plan, wherever it is by then: a plan that waited may have its space.
    terms.tariff_id,
    terms.amount_cents, bonus, provider.code,
    now() + make_interval(mins => settings.invoice_minutes)
  ) returning * into inv;
  if bonus > 0 then
    perform private.billing_hold_bonus(inv.id);
  end if;
  perform private.billing_log(inv.id, 'created', p_kind, p_user, inv.amount_cents);

  if bonus = terms.amount_cents then
    -- The bonus account covers all of it: there is nothing to wait for.
    perform private.billing_settle(inv.id);
    select * into inv from private.billing_invoices as i where i.id = inv.id;
    if inv.status <> 'paid' then
      -- Not given, so not taken.
      update private.billing_invoices as i
         set status = 'failed', attention = null, updated_at = clock_timestamp() where i.id = inv.id
      returning * into inv;
      perform private.billing_release_bonus(inv.id);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'replay', false, 'provider', inv.provider,
                            'invoice', private.billing_invoice_json(inv));
end;
$$;

-- The provider's own number and page for an invoice. Set once.
create function public.service_billing_attach(p_invoice uuid, p_user uuid, p_provider_ref text, p_url text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv private.billing_invoices%rowtype;
begin
  update private.billing_invoices as i
     set provider_ref = p_provider_ref, checkout_url = p_url, updated_at = clock_timestamp()
   where i.id = p_invoice and i.user_id = p_user and i.status in ('open', 'processing')
     and i.provider_ref is null
  returning * into inv;
  if inv.id is null then
    select * into inv from private.billing_invoices as i where i.id = p_invoice and i.user_id = p_user;
    if inv.id is null then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;
  return private.billing_invoice_json(inv);
end;
$$;

-- One webhook event, already verified and put into the core's words by the provider's adapter.
-- `p_amount_cents`: for 'paid' the sum of the payment so far (a payment made in parts grows), for
-- 'refunded' the total returned so far, for 'disputed' what the dispute holds (null = all of it).
-- 'restored' is a dispute that was won: the money is here again, and a person gives the plan back.
-- `p_occurred_at` orders the disputes; refunds only add up, so their order does not matter.
create function public.service_billing_apply_event(
  p_provider text,
  p_event_id text,
  p_kind text,
  p_invoice uuid,
  p_external_id text,
  p_amount_cents integer,
  p_currency text,
  p_occurred_at timestamptz,
  p_payload_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  provider private.billing_providers%rowtype;
  inv private.billing_invoices%rowtype;
  payment private.billing_payments%rowtype;
  person uuid;
  outcome text;
  money text := upper(btrim(coalesce(p_currency, '')));
  happened timestamptz := least(coalesce(p_occurred_at, now()), now());
begin
  if p_event_id is null or char_length(p_event_id) not between 1 and 200
     or p_kind is null or p_kind not in ('pending', 'paid', 'failed', 'refunded', 'disputed', 'restored')
     or (p_external_id is not null and char_length(p_external_id) not between 1 and 200)
     or (p_kind in ('paid', 'refunded', 'disputed', 'restored') and p_external_id is null)
     or (p_kind = 'paid' and (p_amount_cents is null or p_amount_cents not between 1 and 100000000))
     or (p_amount_cents is not null and p_amount_cents < 0) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into provider from private.billing_providers as p where p.code = p_provider;
  -- The stand-in moves no money, so unlike a real provider it stops with its switch.
  if provider.code is null or (provider.sandbox and not provider.enabled) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_event:' || p_provider || ':' || p_event_id, 718));
  if exists (select 1 from private.billing_journal as j where j.provider = p_provider and j.event_id = p_event_id) then
    return jsonb_build_object('ok', true, 'outcome', 'duplicate');
  end if;

  select i.user_id into person from private.billing_invoices as i
  where i.id = p_invoice and i.provider = p_provider;
  perform private.billing_lock_person(person);
  select * into inv from private.billing_invoices as i
  where i.id = p_invoice and i.provider = p_provider for update;

  if inv.id is null then
    outcome := 'unknown_invoice';
  elsif p_kind = 'pending' then
    if inv.status = 'open' then
      update private.billing_invoices as i
         set status = 'processing', expires_at = greatest(i.expires_at, now() + interval '3 days'),
             updated_at = clock_timestamp()
       where i.id = inv.id;
    end if;
    outcome := 'noted';
  elsif p_kind = 'failed' then
    if inv.status in ('open', 'processing') or (inv.status = 'review' and not exists (
      select 1 from private.billing_payments as p where p.invoice_id = inv.id)) then
      update private.billing_invoices as i
         set status = 'failed', attention = null, updated_at = clock_timestamp() where i.id = inv.id;
      perform private.billing_release_bonus(inv.id);
      outcome := 'failed';
    else
      outcome := 'noted';
    end if;
  else
    select * into payment from private.billing_payments as p
    where p.provider = p_provider and p.external_id = p_external_id for update;
    if payment.id is not null and payment.invoice_id <> inv.id then
      outcome := 'payment_of_another_invoice';
    elsif p_kind <> 'restored' and p_amount_cents is not null
          and (money !~ '^[A-Z0-9_]{2,16}$'
            or money <> coalesce(payment.currency, case when p_kind = 'paid' then money else 'USD' end)) then
      -- A sum that cannot be compared with the payment: for a person, not for a guess.
      update private.billing_invoices as i
         set status = case when i.status in ('paid', 'refunded') then i.status else 'review' end,
             attention = 'CURRENCY', updated_at = clock_timestamp()
       where i.id = inv.id;
      outcome := 'currency';
    elsif p_kind = 'paid' then
      if payment.id is not null and p_amount_cents <= payment.amount_cents then
        -- Told of before, or already returned: a payment does not arrive twice.
        outcome := 'payment_known';
      elsif payment.id is not null then
        -- The rest of a payment made in parts, or a payment whose partial return came first.
        update private.billing_payments as p
           set amount_cents = p_amount_cents, updated_at = clock_timestamp() where p.id = payment.id;
        outcome := private.billing_settle(inv.id);
      else
        -- Another currency is written down too: it pays for nothing, and a person sees it.
        insert into private.billing_payments (invoice_id, provider, external_id, amount_cents, currency)
        values (inv.id, p_provider, p_external_id, p_amount_cents, money);
        outcome := private.billing_settle(inv.id);
      end if;
    elsif p_kind = 'restored' then
      if payment.id is null then
        outcome := 'unknown_payment';
      elsif payment.dispute_at > happened then
        outcome := 'stale';
      else
        update private.billing_payments as p
           set disputed_cents = 0, dispute_at = happened, updated_at = clock_timestamp() where p.id = payment.id;
        outcome := private.billing_settle(inv.id);
      end if;
    elsif payment.id is null then
      -- The return came first. The row stops the payment that is still on its way.
      p_amount_cents := greatest(1, coalesce(nullif(p_amount_cents, 0), inv.amount_cents - inv.bonus_cents));
      insert into private.billing_payments (
        invoice_id, provider, external_id, amount_cents, refunded_cents, disputed_cents, dispute_at
      ) values (
        inv.id, p_provider, p_external_id, p_amount_cents,
        case when p_kind = 'refunded' then p_amount_cents else 0 end,
        case when p_kind = 'disputed' then p_amount_cents else 0 end,
        case when p_kind = 'disputed' then happened end);
      outcome := private.billing_settle(inv.id);
    elsif p_kind = 'refunded' then
      update private.billing_payments as p
         set refunded_cents = greatest(p.refunded_cents, least(p.amount_cents, coalesce(p_amount_cents, p.amount_cents))),
             updated_at = clock_timestamp()
       where p.id = payment.id;
      outcome := private.billing_settle(inv.id);
    elsif payment.dispute_at > happened or (payment.dispute_at = happened and payment.disputed_cents = 0) then
      -- The dispute this tells of is already over.
      outcome := 'stale';
    else
      update private.billing_payments as p
         set disputed_cents = greatest(p.disputed_cents, least(p.amount_cents, coalesce(p_amount_cents, p.amount_cents))),
             dispute_at = happened, updated_at = clock_timestamp()
       where p.id = payment.id;
      outcome := private.billing_settle(inv.id);
    end if;
  end if;

  insert into private.billing_journal (
    invoice_id, provider, event_id, kind, external_id, amount_cents, currency, payload_sha256, outcome, occurred_at
  ) values (
    coalesce(inv.id, p_invoice), p_provider, p_event_id, p_kind, p_external_id, p_amount_cents,
    left(upper(p_currency), 8), p_payload_sha256, outcome, p_occurred_at
  );
  return jsonb_build_object('ok', true, 'outcome', outcome);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- F. The administrator's side.

create function public.admin_list_billing_invoices(p_attention_only boolean default true)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(private.billing_invoice_json(i) || jsonb_build_object(
        'attention', i.attention,
        'provider', i.provider,
        'providerRef', i.provider_ref,
        'email', (select u.email from auth.users as u where u.id = i.user_id),
        'spaceName', (select tm.name from public.teams as tm where tm.id = i.team_id),
        'receivedCents', (select coalesce(sum(p.kept_cents), 0) from private.billing_payments as p
                          where p.invoice_id = i.id and p.currency = 'USD'),
        'payments', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', p.id, 'externalId', p.external_id, 'amountCents', p.amount_cents,
                         'keptCents', p.kept_cents, 'currency', p.currency) order by p.created_at, p.id), '[]'::jsonb)
                     from private.billing_payments as p where p.invoice_id = i.id),
        -- The money went back and what it bought is still there.
        'takeBackPending', i.status = 'refunded' and i.given_at is not null,
        -- Seven days from the person's first payment.
        'refundable', i.status = 'paid'
          and i.paid_at > now() - make_interval(days => (select s.refund_days from private.billing_settings as s where s.id))
          and not exists (select 1 from private.billing_invoices as e
                          where e.user_id = i.user_id and e.paid_at < i.paid_at)
      ) order by i.updated_at desc)
    from (select * from private.billing_invoices as x
          where not coalesce(p_attention_only, true) or x.attention is not null
          order by x.updated_at desc limit 200) as i), '[]'::jsonb);
end;
$$;

-- Tries again after the reason is gone (a seat was freed, a space was made).
create function public.admin_retry_billing_invoice(p_invoice uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  person uuid;
  outcome text;
begin
  select i.user_id into person from private.billing_invoices as i where i.id = p_invoice;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform private.billing_lock_person(person);
  outcome := private.billing_settle(p_invoice);
  perform private.billing_log(p_invoice, 'retried', outcome, actor);
  return jsonb_build_object('outcome', outcome);
end;
$$;

-- The administrator returned the money by hand (a wallet transfer, the provider's panel). This
-- moves no money: it records that all of it, or one payment of it, went back, and takes back what
-- was given when nothing is left. An invoice that waits with no payment recorded just closes.
create function public.admin_mark_billing_refunded(p_invoice uuid, p_payment uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  inv private.billing_invoices%rowtype;
  person uuid;
  outcome text;
  marked integer;
begin
  select i.user_id into person from private.billing_invoices as i where i.id = p_invoice;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform private.billing_lock_person(person);
  select * into inv from private.billing_invoices as i where i.id = p_invoice for update;
  if inv.status not in ('paid', 'review', 'refunded') then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  update private.billing_payments as p
     set refunded_cents = p.amount_cents, updated_at = clock_timestamp()
   where p.invoice_id = inv.id and (p_payment is null or p.id = p_payment);
  get diagnostics marked = row_count;
  if p_payment is not null and marked = 0 then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if marked = 0 and inv.status = 'review' then
    update private.billing_invoices as i
       set status = 'refunded', attention = null, refunded_at = clock_timestamp(), updated_at = clock_timestamp()
     where i.id = inv.id;
    perform private.billing_release_bonus(inv.id);
    outcome := 'refunded';
  else
    if inv.bonus_cents = inv.amount_cents then
      -- Nothing came from outside: what is returned is the bonus itself.
      perform private.billing_release_bonus(inv.id);
    end if;
    outcome := private.billing_settle(inv.id);
  end if;
  perform private.billing_log(inv.id, 'marked_refunded', outcome, actor);
  return jsonb_build_object('outcome', outcome);
end;
$$;

-- The administrator looked and settled it by hand: the plan is as it should be. An invoice in
-- `review` still owes an answer (retry it, or mark it returned), so it cannot be closed here.
create function public.admin_close_billing_attention(p_invoice uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  inv private.billing_invoices%rowtype;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice for update;
  if inv.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if inv.attention is null or inv.status not in ('paid', 'refunded') then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  update private.billing_invoices as i
     set attention = null,
         -- Money that is here again (a dispute won) may still go back: then the plan goes with it.
         given_at = case when i.status = 'paid' or exists (
             select 1 from private.billing_payments as p where p.invoice_id = i.id and p.kept_cents > 0)
           then i.given_at end,
         updated_at = clock_timestamp()
   where i.id = inv.id;
  perform private.billing_log(inv.id, 'attention_closed', inv.attention, actor);
  return jsonb_build_object('outcome', inv.status);
end;
$$;

-- Money the provider told of that belongs to no invoice here, or to another one than it says. The
-- journal is only added to, so «looked at» is one more row.
create function public.admin_list_billing_orphans()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', j.id, 'provider', j.provider, 'eventId', j.event_id, 'kind', j.kind, 'reason', j.outcome,
        'invoiceId', j.invoice_id, 'externalId', j.external_id, 'amountCents', j.amount_cents,
        'currency', j.currency, 'createdAt', to_jsonb(j.created_at)) order by j.id desc)
    from (select * from private.billing_journal as x
          where x.outcome in ('unknown_invoice', 'unknown_payment', 'payment_of_another_invoice')
            and x.kind in ('paid', 'refunded', 'disputed', 'restored')
            and not exists (select 1 from private.billing_journal as seen
                            where seen.kind = 'orphan_closed' and seen.external_id = x.id::text)
          order by x.id desc limit 200) as j), '[]'::jsonb);
end;
$$;

create function public.admin_close_billing_orphan(p_event bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
begin
  if not exists (
    select 1 from private.billing_journal as j
    where j.id = p_event and j.outcome in ('unknown_invoice', 'unknown_payment', 'payment_of_another_invoice')
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into private.billing_journal (kind, external_id, outcome, actor_id)
  values ('orphan_closed', p_event::text, 'by_person', actor);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- G. Time. Unpaid invoices close and give the bonus back; what stopped half-way is tried again.

create function private.billing_expire()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv record;
  closed integer := 0;
begin
  for inv in
    select i.id, i.status from private.billing_invoices as i
    where i.status in ('open', 'processing') and i.expires_at < now()
    order by i.expires_at limit 200 for update skip locked
  loop
    if inv.status = 'open' then
      update private.billing_invoices as i
         set status = 'expired', updated_at = clock_timestamp() where i.id = inv.id;
      perform private.billing_release_bonus(inv.id);
      perform private.billing_log(inv.id, 'expired', 'unpaid');
    else
      -- The provider said the money is coming and then went silent.
      update private.billing_invoices as i
         set status = 'review', attention = 'STUCK', updated_at = clock_timestamp() where i.id = inv.id;
      perform private.billing_log(inv.id, 'expired', 'stuck');
    end if;
    closed := closed + 1;
  end loop;
  return closed;
end;
$$;

-- Money that is here and gave nothing yet (a seat was freed, a video finished being replaced), and
-- money that went back while the plan stayed. Oldest look first, so one that never can does not
-- keep the others waiting. A job of its own: it takes the person's lock before the invoice's.
create function private.billing_finish()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv record;
  tried integer := 0;
begin
  for inv in
    select i.id, i.user_id from private.billing_invoices as i
    where i.attention is not null and i.updated_at < now() - interval '10 minutes'
      and ((i.status = 'refunded' and i.given_at is not null)
        or (i.status = 'review' and exists (
              select 1 from private.billing_payments as p
              where p.invoice_id = i.id and p.currency = 'USD' and p.kept_cents > 0)))
    order by i.updated_at limit 20
  loop
    perform private.billing_lock_person(inv.user_id);
    perform private.billing_settle(inv.id);
    tried := tried + 1;
  end loop;
  return tried;
end;
$$;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-billing-finish') then
      perform cron.unschedule('soty-billing-finish');
    end if;
    perform cron.schedule('soty-billing-finish', '7-59/15 * * * *',
      $job$set statement_timeout = '60s'; select private.billing_finish()$job$);
    if exists (select 1 from cron.job where jobname = 'soty-billing-expire') then
      perform cron.unschedule('soty-billing-expire');
    end if;
    perform cron.schedule('soty-billing-expire', '*/15 * * * *',
      $job$set statement_timeout = '15s'; select private.billing_expire()$job$);
  end if;
end $cron$;

-- ---------------------------------------------------------------------------------------------
-- The second space. A paid subscription that waits for its space lets its owner create exactly that
-- one, whatever the ordinary limit; once it is bound the limit is the ordinary one again.

-- The ordinary limit alone (the body of 20261229410000).
create function private.r2_space_ordinary_limit(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.max_spaces::integer from public.storage_r2_pilots p
                   where p.user_id = p_user and p.removed_at is null), 1);
$$;
revoke all on function private.r2_space_ordinary_limit(uuid) from public, anon, authenticated;

create or replace function private.r2_space_limit(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(
    private.r2_space_ordinary_limit(p_user),
    case when exists (
      select 1 from public.space_tariffs t
      where t.owner_id = p_user and t.team_id is null and t.revoked_at is null
        and t.source = 'paid' and t.ends_on >= private.kyiv_today())
    then least(private.r2_spaces_owned(p_user) + 1,
               (select s.max_spaces from private.billing_settings s where s.id)) end);
$$;
revoke all on function private.r2_space_limit(uuid) from public, anon, authenticated;

-- That one space is created, not received: a space handed over takes no waiting plan, so it would
-- fill the paid place and run without a plan of its own.
do $transfer$
declare
  d text := pg_get_functiondef('public.transfer_ownership(uuid,uuid,text)'::regprocedure);
  found_at text := 'private.r2_space_limit(p_to_user)';
begin
  if array_length(string_to_array(d, found_at), 1) <> 2 then
    raise exception 'transfer_ownership is not the body this migration knows';
  end if;
  execute replace(d, found_at, 'private.r2_space_ordinary_limit(p_to_user)');
end $transfer$;

-- 20261206141000, plus a word to a person: only one plan waits at a time, so a space deleted while
-- another paid plan waits takes its own paid days with it.
create or replace function private.space_tariff_reference_lost()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.owner_id is not null and new.owner_id is null and new.revoked_at is null then
    new.revoked_at := private.tariff_now();
    new.updated_at := clock_timestamp();
    insert into public.space_tariff_events (tariff_id, team_id, kind, before, after)
    values (new.id, new.team_id, 'owner_deleted',
            jsonb_build_object('revokedAt', null), jsonb_build_object('revokedAt', new.revoked_at));
  end if;
  if old.team_id is not null and new.team_id is null and new.revoked_at is null
     and exists (
       select 1 from public.space_tariffs as other
       where other.id <> new.id and other.team_id is null and other.revoked_at is null
         and lower(other.owner_email::text) = lower(new.owner_email::text)
     ) then
    new.revoked_at := private.tariff_now();
    new.updated_at := clock_timestamp();
    with waiting as (
      update private.billing_invoices as i
         set attention = 'SPACE_DELETED', updated_at = clock_timestamp()
       where i.tariff_id = new.id and i.kind = 'plan' and i.status = 'paid' and i.given_at is not null
         and i.period_to > private.kyiv_today()
      returning i.id
    )
    insert into private.billing_journal (invoice_id, kind, outcome)
    select waiting.id, 'space_deleted', 'plan_stopped' from waiting;
  end if;
  return new;
end;
$$;

-- A pilot's space is made without looking for a tariff; one they paid for still takes its space,
-- or it would wait for ever and open one space after another. Everybody who signs up is such a
-- pilot (the guest space of 20270118120000), so a space beyond the pilot's own number must live by
-- its plan alone: as a pilot's space it would stay open after the plan ended or was refunded.
create function private.billing_bind_pilot_space()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  waiting uuid;
begin
  select t.id into waiting from public.space_tariffs as t
  where t.owner_id = new.owner_id and t.team_id is null and t.revoked_at is null
    and t.source = 'paid' and t.ends_on >= private.kyiv_today()
  order by t.ends_on, t.created_at limit 1 for update;
  if waiting is not null then
    update public.space_tariffs as t
       set team_id = new.id, bound_at = clock_timestamp(), updated_at = clock_timestamp()
     where t.id = waiting;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (waiting, new.id, new.owner_id, 'bound', jsonb_build_object('teamId', new.id));
    if private.r2_spaces_owned(new.owner_id) > private.r2_space_ordinary_limit(new.owner_id) then
      update public.teams as tm set storage_pilot = false where tm.id = new.id;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.billing_bind_pilot_space() from public, anon, authenticated;
create trigger teams_bind_paid_pilot_space
  after insert on public.teams for each row when (new.storage_pilot)
  execute function private.billing_bind_pilot_space();

-- ---------------------------------------------------------------------------------------------
-- H. Bought storage.

-- Bought storage belongs to the months it was paid for. A plan that stopped and is started again
-- by anything but a payment (a code, an administrator), or that became a plan without packs,
-- starts without it.
create function private.billing_drop_unpaid_storage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.extra_storage_gb > 0 and coalesce(current_setting('soty.billing', true), 'off') <> 'on'
     and (not private.billing_addons_allowed(new.plan_code)
       or (new.ends_on > old.ends_on and old.ends_on + 3 < private.kyiv_today())
       or (new.revoked_at is null and old.revoked_at is not null)) then
    new.extra_storage_gb := 0;
  end if;
  return new;
end;
$$;
create trigger space_tariffs_drop_unpaid_storage
  before update of plan_code, ends_on, revoked_at on public.space_tariffs
  for each row execute function private.billing_drop_unpaid_storage();

-- 20270201700000, plus the bought storage of the plan. A person's own limit still comes first, but
-- it cannot take away what was paid for: a guest's 300 MB (20270118120000) would.
create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when pilot.max_space_bytes is null then coalesce(live.bytes, 25000000000)
      when live.source = 'paid' then greatest(pilot.max_space_bytes, live.bytes)
      else pilot.max_space_bytes + coalesce(live.extra_bytes, 0) end
    from public.teams team
    left join public.storage_r2_pilots pilot on pilot.user_id = team.owner_id and pilot.removed_at is null
    left join lateral (
      select tariff.source, tariff.extra_storage_gb * 1000000000::bigint as extra_bytes,
             ((plan.storage_gb_per_seat::numeric * (plan.base_seats + tariff.extra_seats)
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
$$;

-- What the history keeps of a plan now includes the bought storage, and «undo» gives it back.
create or replace function private.space_tariff_snapshot(p_tariff public.space_tariffs)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'ownerId', p_tariff.owner_id,
    'ownerEmail', p_tariff.owner_email::text,
    'planCode', p_tariff.plan_code,
    'endsOn', p_tariff.ends_on::text,
    'extraSeats', p_tariff.extra_seats,
    'extraStorageGb', p_tariff.extra_storage_gb,
    'note', p_tariff.note,
    'externalRef', p_tariff.external_ref,
    'revokedAt', p_tariff.revoked_at,
    'teamId', p_tariff.team_id
  );
$$;

-- `admin_undo_space_tariff_event` (20261207110000) in two places: the storage, and the switch that
-- keeps the trigger above from dropping it as unpaid.
do $undo$
declare
  d text := pg_get_functiondef('public.admin_undo_space_tariff_event(uuid)'::regprocedure);
  storage_at text := $f$         extra_seats = (event.before ->> 'extraSeats')::integer,$f$;
  update_at text := $f$  update public.space_tariffs as tariff
     set plan_code = event.before ->> 'planCode',$f$;
  after_at text := $f$  update public.space_tariff_events set undone_at = clock_timestamp() where id = event.id;$f$;
begin
  if array_length(string_to_array(d, storage_at), 1) <> 2 or array_length(string_to_array(d, update_at), 1) <> 2
     or array_length(string_to_array(d, after_at), 1) <> 2 then
    raise exception 'admin_undo_space_tariff_event is not the body this migration knows';
  end if;
  d := replace(d, storage_at, storage_at || $f$
         extra_storage_gb = coalesce((event.before ->> 'extraStorageGb')::integer, tariff.extra_storage_gb),$f$);
  d := replace(d, update_at, $f$  perform set_config('soty.billing', 'on', true);
$f$ || update_at);
  d := replace(d, after_at, $f$  perform set_config('soty.billing', 'off', true);
$f$ || after_at);
  execute d;
end $undo$;

-- ---------------------------------------------------------------------------------------------
-- I. Who may call what.

do $acl$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'private' and (p.proname like 'billing\_%'
             or p.proname in ('record_tariff_payment', 'require_billing_person')))
       or (n.nspname = 'public' and p.proname in (
             'billing_overview', 'billing_quote', 'billing_invoice', 'billing_cancel',
             'service_billing_create', 'service_billing_attach', 'service_billing_apply_event',
             'admin_list_billing_invoices', 'admin_retry_billing_invoice', 'admin_mark_billing_refunded',
             'admin_close_billing_attention', 'admin_list_billing_orphans', 'admin_close_billing_orphan'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end $acl$;

grant execute on function public.billing_overview() to authenticated;
grant execute on function public.billing_quote(uuid, text, text, integer, integer, text, integer) to authenticated;
grant execute on function public.billing_invoice(uuid) to authenticated;
grant execute on function public.billing_cancel(uuid) to authenticated;
grant execute on function public.admin_list_billing_invoices(boolean) to authenticated;
grant execute on function public.admin_retry_billing_invoice(uuid) to authenticated;
grant execute on function public.admin_mark_billing_refunded(uuid, uuid) to authenticated;
grant execute on function public.admin_close_billing_attention(uuid) to authenticated;
grant execute on function public.admin_list_billing_orphans() to authenticated;
grant execute on function public.admin_close_billing_orphan(bigint) to authenticated;
grant execute on function public.service_billing_create(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, boolean, text) to service_role;
grant execute on function public.service_billing_attach(uuid, uuid, text, text) to service_role;
grant execute on function public.service_billing_apply_event(
  text, text, text, uuid, text, integer, text, timestamptz, text) to service_role;
