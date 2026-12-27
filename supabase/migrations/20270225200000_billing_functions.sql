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

set local lock_timeout = '250ms';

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
-- B. Prices, in cents. Every number comes from the price list (`billing_price_rules`,
-- `billing_storage_points`, `billing_cell_packs`) and from `tariff_plans.price_month_usd`.

-- Bought storage a month; null above what can be bought. Straight between two points of the list.
create function private.billing_storage_cents(p_gb integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_gb < 0 then null when above.gb = below.gb then above.cents
              else ceil(below.cents + (above.cents - below.cents)::numeric * (p_gb - below.gb) / (above.gb - below.gb))::integer end
  from (select coalesce(max(p.gb), 0) as gb, coalesce(max(p.cents), 0) as cents
        from private.billing_storage_points as p where p.gb <= p_gb) as below
  left join lateral (select p.gb, p.cents from private.billing_storage_points as p
                     where p.gb >= p_gb order by p.gb limit 1) as above on true;
$$;

create function private.billing_cells_cents(p_cells integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$ select p.cents from private.billing_cell_packs as p where p.cells = p_cells; $$;

-- What a month of these terms costs; null for a plan that has no price. `p_extra_seats` is every
-- seat beyond the plan's own and includes the helpers. A plan that sells seats (the lead's) starts
-- from its cabinet and every buyer is counted; the others start from the price of their one buyer.
create function private.billing_month_cents(
  p_plan text, p_extra_seats integer, p_helper_seats integer, p_storage_gb integer
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when plan.price_month_usd > 0 then
    case when people.buyers + p_helper_seats > 1
      then people.cents / rules.round_cents * rules.round_cents else people.cents end
    + private.billing_storage_cents(p_storage_gb) end
  from public.tariff_plans as plan
  cross join private.billing_price_rules as rules
  cross join lateral (select plan.base_seats + p_extra_seats - p_helper_seats as buyers) as seats
  cross join lateral (
    select seats.buyers, (round(plan.price_month_usd * 100)
      + case when plan.extra_seats_allowed then coalesce((
          select sum(greatest(rules.buyer_floor_cents, rules.buyer_first_cents - rules.buyer_step_cents * (k - 1)))
          from generate_series(1, seats.buyers) as k), 0) else 0 end
      + coalesce((
          select sum(greatest(rules.helper_floor_cents, rules.helper_first_cents - rules.helper_step_cents * (k - 1)))
          from generate_series(1, p_helper_seats) as k), 0))::integer as cents) as people
  where plan.code = p_plan;
$$;

-- Storage, helpers and cells are bought on top of these plans only.
create function private.billing_addons_allowed(p_plan text)
returns boolean
language sql
immutable
set search_path = ''
as $$ select coalesce(p_plan in ('solo', 'lead'), false); $$;

-- Storage is sold where Soty keeps the files. The files of a space on Google Drive are in Google's
-- storage; a space that is not there yet will be on Soty's.
create function private.billing_storage_sold(p_team uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_team is null or exists (
    select 1 from public.teams as t where t.id = p_team and t.storage_backend = 'r2');
$$;

create function private.billing_helpers_max(p_plan text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case p_plan when 'solo' then r.solo_helpers_max when 'lead' then r.team_helpers_max else 0 end
  from private.billing_price_rules as r;
$$;

-- The price list as a screen reads it. The sum to pay always comes from `billing_quote`.
create function private.billing_catalog()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'plans', (
      select jsonb_agg(jsonb_build_object(
        'code', p.code,
        'cents', round(p.price_month_usd * 100)::integer,
        'perBuyer', p.extra_seats_allowed,
        'buyersMin', p.base_seats,
        'buyersMax', case when p.extra_seats_allowed
          then least(r.team_buyers_max, p.base_seats + coalesce(p.max_extra_seats, r.team_buyers_max)) else p.base_seats end,
        'helpersMax', private.billing_helpers_max(p.code),
        'storageGb', p.storage_gb_per_seat,
        'cells', p.cells_per_seat,
        'addons', private.billing_addons_allowed(p.code)) order by p.price_month_usd, p.sort_order)
      from public.tariff_plans as p where p.active and p.is_public and p.price_month_usd > 0),
    'buyer', jsonb_build_object('first', r.buyer_first_cents, 'step', r.buyer_step_cents, 'floor', r.buyer_floor_cents),
    'helper', jsonb_build_object('first', r.helper_first_cents, 'step', r.helper_step_cents, 'floor', r.helper_floor_cents,
                                 'storageGb', r.helper_storage_gb, 'cells', r.helper_cells),
    'storage', (select jsonb_agg(jsonb_build_array(p.gb, p.cents) order by p.gb) from private.billing_storage_points as p),
    'storageFullCentsPerGb', r.storage_full_cents_per_gb,
    'cellPacks', (select jsonb_agg(jsonb_build_array(p.cells, p.cents) order by p.cells) from private.billing_cell_packs as p),
    'roundCents', r.round_cents,
    'yearMonths', r.year_months)
  from private.billing_price_rules as r;
$$;

-- The terms of a plan and its last day, as an invoice remembers them.
create function private.billing_basis(p_tariff public.space_tariffs)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_tariff.plan_code || '|' || p_tariff.extra_seats || '|' || p_tariff.helper_seats || '|'
    || p_tariff.extra_storage_gb || '|' || to_char(p_tariff.ends_on, 'YYYY-MM-DD');
$$;

-- The same without the last day: a renewal moves the day and leaves the terms.
create function private.billing_basis_terms(p_basis text)
returns text
language sql
immutable
set search_path = ''
as $$ select regexp_replace(p_basis, '\|[^|]*$', ''); $$;

-- The change that waits for the plan's last day, in the same words; null when there is none.
create function private.billing_next(p_tariff uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.plan_code || '|' || s.extra_seats || '|' || s.helper_seats || '|' || s.storage_gb || '|'
    || to_char(s.current_ends_on, 'YYYY-MM-DD')
  from private.billing_scheduled as s where s.tariff_id = p_tariff;
$$;

-- What the days of an invoice stand for: its own money and what it took over from earlier terms.
create function private.billing_nominal(p_invoice uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when i.given_at is not null then i.amount_cents else 0 end
    + coalesce((select sum(c.cents) from private.billing_credits as c
                where c.to_invoice = i.id and c.closed_at is null), 0)::integer
  from private.billing_invoices as i where i.id = p_invoice;
$$;

-- The term each payment an administrator recorded was for. The windows of a grant and of an edit
-- write the terms first and the money right after, so a payment belongs to the last change before
-- it; when that change is paid for already, or is older than a day (days given for free, say), and
-- days were added within a day after the payment, it was recorded ahead of them («the sum», then
-- «+1 month»). Otherwise it is one more payment for the same term (a part of the sum). The button
-- adds one month, so for two it is pressed twice: extensions of one day with no payment of their own
-- between them are one term. A change that was undone does not count, so a payment follows the change
-- that was made again.
--
-- A change that keeps the plan and adds days is a term of those days; any other one (a new plan, a
-- nearer last day, more seats, a stopped plan brought back) is a term from its own day. No term
-- begins before its money. No row: there was no such change, and the term is not known.
create function private.billing_recorded_terms(p_tariff uuid)
returns table (payment_id uuid, starts_on date, ends_on date)
language sql
stable
security definer
set search_path = ''
as $$
  with payments as (
    select p.id, p.paid_on, p.created_at, p.created_by
    from public.tariff_payments as p
    where p.tariff_id = p_tariff and p.billing_payment_id is null and p.voided_at is null
  ), changes as (
    select e.id, e.created_at, (e.after ->> 'endsOn')::date as ends_on,
           (e.after ->> 'endsOn')::date > (e.before ->> 'endsOn')::date as adds_days,
           case when (e.after ->> 'endsOn')::date > (e.before ->> 'endsOn')::date
                 and e.after ->> 'planCode' = e.before ->> 'planCode' and e.before ->> 'revokedAt' is null
             then greatest((e.before ->> 'endsOn')::date, private.kyiv_today(e.created_at))
             else private.kyiv_today(e.created_at) end as starts_on,
           lead(e.created_at) over (order by e.created_at, e.id) as next_at
    from public.space_tariff_events as e
    where e.tariff_id = p_tariff
      and e.kind in ('granted', 'extended', 'updated')
      and e.undone_at is null
      and not (e.after ? 'promo')
      and (exists (select 1 from public.admin_users as a where a.user_id = e.actor_id)
           or exists (select 1 from payments as p where p.created_by = e.actor_id))
      and (e.before is null
           or (e.after ->> 'endsOn', e.after ->> 'planCode', e.after ->> 'extraSeats', e.after ->> 'revokedAt')
              is distinct from
              (e.before ->> 'endsOn', e.before ->> 'planCode', e.before ->> 'extraSeats', e.before ->> 'revokedAt'))
  ), direct as (
    select p.id, p.paid_on, p.created_at, c.id as change_id, c.created_at as changed_at,
           row_number() over (partition by c.id order by p.created_at, p.id) as place
    from payments as p
    left join changes as c on c.created_at <= p.created_at and p.created_at < coalesce(c.next_at, 'infinity')
  )
  select d.id, greatest(coalesce(ahead.starts_on, back.starts_on, c.starts_on), d.paid_on),
         coalesce(ahead.ends_on, c.ends_on)
  from direct as d
  left join changes as c on c.id = d.change_id
  -- The extensions made after the payment, up to the first one that has a payment of its own.
  left join lateral (
    select min(n.starts_on) as starts_on, max(n.ends_on) as ends_on
    from changes as n
    where (d.change_id is null or d.place > 1 or d.changed_at < d.created_at - interval '1 day')
      and n.adds_days
      and n.created_at > d.created_at and n.created_at <= d.created_at + interval '1 day'
      and not exists (
        select 1 from direct as other join changes as m on m.id = other.change_id
        where m.created_at > d.created_at and m.created_at <= n.created_at)) as ahead on true
  -- The extensions of the same day right before the one that is paid for.
  left join lateral (
    select min(n.starts_on) as starts_on
    from changes as n
    where c.adds_days and n.adds_days
      and n.created_at <= c.created_at and n.created_at > c.created_at - interval '1 day'
      and not exists (
        select 1 from direct as other join changes as m on m.id = other.change_id
        where other.id <> d.id and m.created_at >= n.created_at and m.created_at <= c.created_at)
    ) as back on true
  where coalesce(ahead.ends_on, c.ends_on)
      > greatest(coalesce(ahead.starts_on, back.starts_on, c.starts_on), d.paid_on);
$$;

-- What of the plan is paid for and not used yet, by the money behind it: the invoices of the plan
-- in their order, the seats and storage bought until its last day, then the payments an
-- administrator recorded. Such a payment stands for its own term; days that another one already
-- stands for are not counted twice, its money is. One whose term is not known, or was cut since,
-- reaches as many months as its money is worth; five months' money or more on eleven months or more
-- is a year. Money that went back is not counted. Days of a code are in no row.
create function private.billing_unused(p_tariff uuid)
returns table (
  invoice_id uuid, payment_id uuid, cents integer, days integer, of_term boolean,
  period_from date, period_to date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  month integer;
  days_left integer;
  own integer;
  covered date;
  span integer;
  paid_months integer;
  reach integer;
  starts_on date;
  worth integer;
  src record;
begin
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  days_left := greatest(0, tariff.ends_on - today);
  for src in
    select i.* from private.billing_invoices as i
    where i.tariff_id = p_tariff and i.kind in ('plan', 'adjust') and i.period_to > today
    order by i.kind desc, i.period_from, i.created_at
  loop
    worth := private.billing_nominal(src.id);
    if src.given_at is not null then
      -- A part that went back while the plan stayed.
      worth := worth - src.amount_cents + least(src.amount_cents, private.billing_bonus_held(src.id) + coalesce((
        select sum(p.kept_cents) from private.billing_payments as p
        where p.invoice_id = src.id and p.currency = 'USD'), 0)::integer);
    end if;
    days := src.period_to - greatest(src.period_from, today);
    if src.kind = 'plan' then
      days := least(days_left, days);
      days_left := days_left - days;
    else
      days := least(days, greatest(0, tariff.ends_on - today));
    end if;
    continue when days <= 0;
    invoice_id := src.id;
    payment_id := null;
    cents := floor(worth::numeric * days / (src.period_to - src.period_from))::integer;
    of_term := src.kind = 'plan';
    period_from := src.period_from;
    period_to := src.period_to;
    return next;
  end loop;

  month := coalesce(private.billing_month_cents(
    tariff.plan_code, tariff.extra_seats, tariff.helper_seats, tariff.extra_storage_gb), 0);
  for src in
    select p.id, p.paid_on, round(p.amount_usd * 100)::integer as amount,
           term.starts_on as term_from, term.ends_on as term_to
    from public.tariff_payments as p
    left join private.billing_recorded_terms(p_tariff) as term on term.payment_id = p.id
    where p.tariff_id = p_tariff and p.billing_payment_id is null and p.voided_at is null
      -- Already a part of a later purchase.
      and not exists (select 1 from private.billing_credits as c
                      where c.from_payment = p.id and c.closed_at is null)
    order by coalesce(term.starts_on, p.paid_on), p.created_at
  loop
    starts_on := coalesce(src.term_from, greatest(covered, src.paid_on));
    span := coalesce(src.term_to, tariff.ends_on) - starts_on;
    if src.term_to is null or src.term_to > tariff.ends_on then
      paid_months := case when month > 0 then greatest(1, round(src.amount::numeric / month)::integer) else 1 end;
      reach := case when month > 0 and src.amount >= month * 5 and span > 330 then 366 else 31 * paid_months end;
      span := case when src.term_to is null
        then least(reach, 31 * greatest(1, ceil(span / 31.0)::integer))
        else least(span, greatest(reach, tariff.ends_on - starts_on)) end;
    end if;
    own := least(starts_on + span, tariff.ends_on) - greatest(starts_on, today);
    days := least(days_left, least(starts_on + span, tariff.ends_on) - greatest(starts_on, today, covered));
    covered := greatest(covered, starts_on + span);
    continue when own <= 0;
    invoice_id := null;
    payment_id := src.id;
    cents := floor(src.amount::numeric * own / span)::integer;
    of_term := days > 0;
    if of_term then
      days_left := days_left - days;
    else
      days := own;
    end if;
    period_from := null;
    period_to := null;
    return next;
  end loop;
end;
$$;

-- When terms bought now would start and what they take over (owner, 2026-12-23).
--
-- No plan, or a stopped one: today ('new'). The same terms: the last day ('extend'; the extra three
-- days are not a gift, as with an administrator's extension). Cheaper by the month: after the last
-- day, nothing is returned ('later'). Anything else: today ('now'), and the paid days that are left
-- become money off the price. Days nobody paid for (a code, a trial) are not money; `lost_days` says
-- how many, so the screen can say it before the payment.
create function private.billing_change(
  p_tariff uuid,
  p_plan text,
  p_extra_seats integer,
  p_helper_seats integer,
  p_storage_gb integer,
  out starts text,
  out base date,
  out credit_cents integer,
  out credit_days integer,
  out lost_days integer,
  out reason text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  wanted text := p_plan || '|' || p_extra_seats || '|' || p_helper_seats || '|' || p_storage_gb;
  held text;
  planned text;
  held_ends_on date;
  held_cents integer;
begin
  starts := 'new';
  base := today;
  credit_cents := 0;
  credit_days := 0;
  lost_days := 0;
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  if tariff.id is null or tariff.revoked_at is not null or tariff.ends_on + 3 < today then
    return;
  end if;
  held := private.billing_basis_terms(private.billing_basis(tariff));
  planned := private.billing_next(tariff.id);
  held_ends_on := coalesce(split_part(planned, '|', 5)::date, tariff.ends_on);
  if held_ends_on < today and planned is not null then
    -- The change is due and the job has not come yet.
    held := private.billing_basis_terms(planned);
    planned := null;
    held_ends_on := tariff.ends_on;
  end if;
  if wanted = coalesce(private.billing_basis_terms(planned), held) then
    starts := 'extend';
    base := tariff.ends_on;
    return;
  end if;
  held_cents := coalesce(private.billing_month_cents(split_part(held, '|', 1), split_part(held, '|', 2)::integer,
    split_part(held, '|', 3)::integer, split_part(held, '|', 4)::integer), 0);
  if held_ends_on > today
     and private.billing_month_cents(p_plan, p_extra_seats, p_helper_seats, p_storage_gb) < held_cents then
    if planned is not null then
      reason := 'CHANGE_SCHEDULED';
      return;
    end if;
    starts := 'later';
    base := tariff.ends_on;
    return;
  end if;
  starts := 'now';
  select coalesce(sum(u.cents), 0), coalesce(sum(u.days) filter (where u.of_term), 0)
    into credit_cents, credit_days
  from private.billing_unused(tariff.id) as u;
  lost_days := greatest(0, tariff.ends_on - today - credit_days);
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

-- What a choice costs and gives, or why it cannot be bought. Writes nothing. `p_buyers` and
-- `p_helpers` are the people the plan will have, not what is added.
create function private.billing_terms(
  p_user uuid,
  p_team uuid,
  p_kind text,
  p_plan text,
  p_buyers integer,
  p_helpers integer,
  p_storage_gb integer,
  p_period text,
  p_cells integer,
  out reason text,
  out tariff_id uuid,
  out plan_code text,
  out extra_seats integer,
  out helper_seats integer,
  out storage_gb integer,
  out months integer,
  out cells integer,
  out basis text,
  out next_before text,
  out price_cents integer,
  out credit_cents integer,
  out credit_days integer,
  out amount_cents integer,
  out starts text,
  out starts_on date,
  out ends_on date,
  out lost_days integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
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
    if not private.billing_people_fit(p_team, buyers + helper_seats, buyers) then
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

  if p_kind = 'cells' then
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
      where i.tariff_id = tariff.id and i.kind = 'plan' and i.status = 'paid'
      order by i.paid_at desc limit 1), false);
    price_cents := greatest(100, ceil(
      delta::numeric * greatest(1, tariff.ends_on - today) / 30
      * case when yearly then rules.year_months / 12.0 else 1 end)::integer);
    amount_cents := price_cents;
    return;
  end if;

  reason := 'KIND_INVALID';
end;
$$;

-- What the person saw, as one word: the plan it lands on and its terms, when the purchase starts,
-- the sum, the days taken over and the days that go. Two purchases of one price are not one purchase:
-- a renewal in one tab is a step down after a dearer plan was bought in the other.
create function private.billing_seen(
  p_tariff uuid, p_basis text, p_next text, p_starts text, p_amount integer, p_credit integer,
  p_credit_days integer, p_lost_days integer
)
returns text
language sql
immutable
set search_path = ''
as $$
  select md5(concat_ws('/', coalesce(p_tariff::text, '-'), coalesce(p_basis, '-'), coalesce(p_next, '-'),
    coalesce(p_starts, '-'), p_amount, p_credit, p_credit_days, p_lost_days));
$$;

-- What is left to pay. Under a dollar is not worth a payment (providers do not take it).
create function private.billing_after_credit(p_price integer, p_credit integer)
returns integer
language sql
immutable
set search_path = ''
as $$ select case when p_price - p_credit < 100 then 0 else p_price - p_credit end; $$;

-- The days a price buys: the calendar months for the whole price, in proportion for more or less.
create function private.billing_days(
  p_base date, p_months integer, p_price integer, p_value integer, p_amount integer
)
returns integer
language sql
immutable
set search_path = ''
as $$
  select floor(((p_base + make_interval(months => p_months))::date - p_base)::numeric
    * case when p_amount = 0 and p_price - p_value between 1 and 99 then p_price else p_value end / p_price)::integer;
$$;

-- ---------------------------------------------------------------------------------------------
-- B2. Whose seat it is. A plan with helpers' seats has two kinds: a buyer's, with everything the
-- plan gives, and a helper's, with less storage and fewer cells and without the running of the space.

-- How many buyers the space may have; null while its plan has no helpers' seats.
create function private.team_buyer_limit(p_team uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select plan.base_seats + tariff.extra_seats - tariff.helper_seats
  from public.space_tariffs as tariff
  join public.tariff_plans as plan on plan.code = tariff.plan_code
  where tariff.team_id = p_team and tariff.helper_seats > 0
    and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
    and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
    and not exists (
      select 1 from public.teams as team join public.admin_users as staff on staff.user_id = team.owner_id
      where team.id = p_team)
  limit 1;
$$;

-- Buyers there are, with the invitations on their way. `p_admins_only`: those who cannot be helpers.
create function private.team_buyers(p_team uuid, p_admins_only boolean default false)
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
         and (i.initial_role = 'admin' or (not p_admins_only and i.seat_kind = 'buyer')))::integer;
$$;

create function private.billing_people_fit(p_team uuid, p_people integer, p_buyers integer)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_team is null
    or (private.team_seats_used(p_team) <= p_people and private.team_buyers(p_team, true) <= p_buyers);
$$;

-- After a purchase with fewer buyers' seats: the invitations and the people who came last become
-- helpers until it fits. The owner of the space can change who.
create function private.billing_fit_seats(p_team uuid)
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
  update public.team_invitations as i set seat_kind = 'helper', updated_at = clock_timestamp()
   where i.id in (
     select x.id from public.team_invitations as x
     where x.team_id = p_team and x.state = 'pending' and x.expires_at > now()
       and x.initial_role <> 'admin' and x.seat_kind = 'buyer'
     order by x.created_at desc limit over);
  get diagnostics moved = row_count;
  update public.team_members as m set seat_kind = 'helper', updated_at = clock_timestamp()
   where m.id in (
     select x.id from public.team_members as x join public.teams as team on team.id = x.team_id
     where x.team_id = p_team and x.status = 'active' and x.user_id <> team.owner_id
       and x.base_role <> 'admin' and x.seat_kind = 'buyer'
       and not exists (select 1 from public.admin_users as staff where staff.user_id = x.user_id)
     order by x.joined_at desc limit over - moved);
end;
$$;

-- A new person takes a buyer's seat while there is one, else a helper's. Whether there is a seat at
-- all is `assert_team_seat_free`.
create function private.team_seat_kind_assign()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(new.team_id);
  is_admin boolean;
begin
  if tg_table_name = 'team_invitations' then
    is_admin := new.initial_role = 'admin';
    new.seat_kind := case when buyers is null or private.team_buyers(new.team_id) < buyers then 'buyer' else 'helper' end;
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
      new.seat_kind := case when buyers is null then 'buyer' else coalesce((
        select i.seat_kind from public.team_invitations as i
        where i.team_id = new.team_id
          and lower(i.target_email::text) = lower(private.team_confirmed_email(new.user_id)::text)
        order by i.created_at desc limit 1),
        case when private.team_buyers(new.team_id) < buyers then 'buyer' else 'helper' end) end;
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
create trigger team_members_seat_kind before insert or update of status, base_role on public.team_members
  for each row execute function private.team_seat_kind_assign();
create trigger team_invitations_seat_kind before insert on public.team_invitations
  for each row execute function private.team_seat_kind_assign();

-- Seats of a space by kind, for those who manage its people. `split` is false while the plan has no
-- helpers' seats, and then there is nothing to show.
create function public.team_seats(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(p_team);
  used integer;
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if buyers is null then
    return jsonb_build_object('split', false);
  end if;
  used := private.team_buyers(p_team);
  return jsonb_build_object(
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

create function public.set_team_seat(p_team uuid, p_kind text, p_user uuid default null, p_invitation uuid default null)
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
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('buyer', 'helper') or (p_user is null) = (p_invitation is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select tm.owner_id into owner from public.teams as tm where tm.id = p_team and tm.status = 'active' for update;
  buyers := private.team_buyer_limit(p_team);
  if owner is null or buyers is null then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  if p_user is not null then
    select m.seat_kind, case when m.user_id = owner then 'admin' else m.base_role end into held, role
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
    if p_kind = 'buyer' and private.team_buyers(p_team) >= buyers then
      raise exception 'SEATS_FULL' using errcode = '22023';
    end if;
    update public.team_members as m set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_user is not null and m.team_id = p_team and m.user_id = p_user and m.status = 'active';
    update public.team_invitations as i set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_invitation is not null and i.id = p_invitation;
  end if;
  return public.team_seats(p_team);
end;
$$;

-- 20261207110000, and while a smaller plan is bought ahead nobody new comes over its seats.
create or replace function private.team_seat_limit(p_team uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.teams as team
      join public.admin_users as owner_admin on owner_admin.user_id = team.owner_id
      where team.id = p_team
    ) then null
    else coalesce((
      select least(plan.base_seats + tariff.extra_seats, later_plan.base_seats + later.extra_seats)
      from public.space_tariffs as tariff
      join public.tariff_plans as plan on plan.code = tariff.plan_code
      left join private.billing_scheduled as later on later.tariff_id = tariff.id
      left join public.tariff_plans as later_plan on later_plan.code = later.plan_code
      where tariff.team_id = p_team
        and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
        and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
      limit 1
    ), 50)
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

-- What the bonus account can give to a new invoice: an open one gives its part back when the next
-- one is made.
create function private.billing_bonus_free(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0, private.billing_bonus_balance(p_user)
    + coalesce((select sum(private.billing_bonus_held(i.id)) from private.billing_invoices as i
                where i.user_id = p_user and i.status = 'open'), 0)::integer);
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

-- A cheaper plan bought ahead takes its place the day after the last day of the one before it.
-- True when it did. The caller holds the person's lock.
create function private.billing_switch_tariff(p_tariff uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  planned private.billing_scheduled%rowtype;
  was_allowed boolean;
begin
  select * into previous from public.space_tariffs as t where t.id = p_tariff for update;
  select * into planned from private.billing_scheduled as s where s.tariff_id = p_tariff;
  if planned.tariff_id is null then
    return false;
  end if;
  if previous.revoked_at is not null or previous.ends_on <= planned.current_ends_on then
    delete from private.billing_scheduled as s where s.tariff_id = p_tariff;
    return false;
  end if;
  if planned.current_ends_on >= private.kyiv_today() then
    return false;
  end if;
  if previous.team_id is not null then
    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
  was_allowed := private.team_workspace_allowed(previous.team_id);
  delete from private.billing_scheduled as s where s.tariff_id = p_tariff;
  perform set_config('soty.billing', 'on', true);
  update public.space_tariffs as t
     set plan_code = planned.plan_code, extra_seats = planned.extra_seats, helper_seats = planned.helper_seats,
         extra_storage_gb = planned.storage_gb, updated_at = clock_timestamp()
   where t.id = p_tariff
  returning * into tariff;
  perform set_config('soty.billing', 'off', true);
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, null, 'switched',
          private.space_tariff_snapshot(previous), private.space_tariff_snapshot(tariff));
  perform private.billing_fit_seats(tariff.team_id);
  perform private.queue_space_tariff_letter(tariff.id, 'renewed');
  perform private.after_space_tariff_change(tariff.team_id, was_allowed);
  return true;
end;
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
  change record;
  source record;
  worth integer;
  days integer;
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
    perform private.billing_switch_tariff(target);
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

  if inv.kind = 'adjust' then
    -- Priced against exact terms: a plan renewed or changed since would make it a gift.
    if previous.id is null or previous.ends_on < today
       or private.billing_basis(previous) is distinct from inv.basis
       or private.billing_next(previous.id) is not null then
      return 'TERMS_CHANGED';
    end if;
    perform set_config('soty.billing', 'on', true);
    update public.space_tariffs as t
       set extra_seats = t.extra_seats + inv.extra_seats,
           helper_seats = t.helper_seats + inv.helper_seats,
           extra_storage_gb = t.extra_storage_gb + inv.storage_gb,
           updated_at = clock_timestamp()
     where t.id = previous.id
    returning * into tariff;
    update private.billing_invoices as i
       set tariff_id = tariff.id, team_id = tariff.team_id, period_from = today, period_to = tariff.ends_on
     where i.id = inv.id;
  else
    select * into change from private.billing_change(
      previous.id, inv.plan_code, inv.extra_seats, inv.helper_seats, inv.storage_gb);
    if change.reason is not null then
      return change.reason;
    end if;
    -- An invoice the person had left behind must not undo what they chose after it. A renewal of the
    -- same terms harms nothing, and a plan that stopped has nothing to lose.
    if previous.id is not null and change.starts in ('now', 'later')
       and (private.billing_basis_terms(private.billing_basis(previous)) <> private.billing_basis_terms(inv.basis)
         or private.billing_next(previous.id) is distinct from inv.next_before) then
      return 'TERMS_CHANGED';
    end if;
    -- Paid for one more space, and by now every space this person may have is there.
    if previous.id is null and team is null
       and (select count(*) from public.teams as tm where tm.owner_id = inv.user_id and tm.status = 'active')
         >= (select s.max_spaces from private.billing_settings as s where s.id) then
      return 'SPACE_LIMIT';
    end if;
    select * into plan from public.tariff_plans as p where p.code = inv.plan_code;
    if not private.billing_people_fit(team, plan.base_seats + inv.extra_seats,
                                      plan.base_seats + inv.extra_seats - inv.helper_seats) then
      return 'SEATS_IN_USE';
    end if;
    -- The credit the person was promised holds while the plan is the one they saw, over a midnight
    -- too. Money that came later buys what is left of it by now.
    worth := inv.amount_cents + change.credit_cents;
    if change.starts = 'now' and inv.starts = 'now' and private.billing_basis(previous) = inv.basis
       and private.kyiv_today(inv.created_at) >= today - 1 then
      worth := greatest(worth, inv.amount_cents + inv.credit_cents);
    end if;
    days := private.billing_days(change.base, inv.months, inv.price_cents, worth, inv.amount_cents);
    if days < 1 then
      return 'TERMS_CHANGED';
    end if;

    if change.starts = 'now' then
      for source in select * from private.billing_unused(previous.id) loop
        insert into private.billing_credits (
          to_invoice, from_invoice, from_payment, cents, days, period_from, period_to
        ) values (
          inv.id, source.invoice_id, source.payment_id, source.cents, source.days, source.period_from, source.period_to
        );
      end loop;
    end if;
    if change.starts in ('new', 'now') then
      update private.billing_invoices as i
         set period_from = least(i.period_from, today), period_to = least(i.period_to, today)
       where i.tariff_id = previous.id and i.period_to > today;
      delete from private.billing_scheduled as s where s.tariff_id = previous.id;
    elsif change.starts = 'later' then
      insert into private.billing_scheduled (
        tariff_id, plan_code, extra_seats, helper_seats, storage_gb, current_ends_on
      ) values (
        previous.id, inv.plan_code, inv.extra_seats, inv.helper_seats, inv.storage_gb, change.base
      );
    end if;
    perform set_config('soty.billing', 'on', true);
    if previous.id is null then
      insert into public.space_tariffs (
        owner_email, owner_id, team_id, plan_code, extra_seats, helper_seats, extra_storage_gb, ends_on, source,
        claimed_at, bound_at
      ) values (
        email, inv.user_id, team, inv.plan_code, inv.extra_seats, inv.helper_seats, inv.storage_gb,
        change.base + days, 'paid',
        clock_timestamp(), case when team is not null then clock_timestamp() end
      ) returning * into tariff;
    elsif change.starts in ('new', 'now') then
      update public.space_tariffs as t
         set plan_code = inv.plan_code, extra_seats = inv.extra_seats, helper_seats = inv.helper_seats,
             extra_storage_gb = inv.storage_gb, ends_on = change.base + days, source = 'paid',
             updated_at = clock_timestamp()
       where t.id = previous.id
      returning * into tariff;
    else
      update public.space_tariffs as t
         set ends_on = change.base + days, source = 'paid', updated_at = clock_timestamp()
       where t.id = previous.id
      returning * into tariff;
    end if;
    update private.billing_invoices as i
       set tariff_id = tariff.id, team_id = tariff.team_id,
           period_from = change.base, period_to = tariff.ends_on, starts = change.starts,
           basis = case when previous.id is null then 'none' else private.billing_basis(previous) end,
           lost_days = change.lost_days,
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
  perform private.billing_fit_seats(tariff.team_id);
  if inv.kind = 'plan' then
    -- A plan bought ahead sends its letter when it starts.
    if change.starts <> 'later' then
      perform private.queue_space_tariff_letter(tariff.id, case when previous.id is null then 'granted' else 'renewed' end);
    end if;
  end if;
  perform private.after_space_tariff_change(tariff.team_id, was_allowed);
  return null;
end;
$$;

-- The money behind a part of an invoice's days is gone: `p_ratio` of its worth is left. Its days
-- become fewer, what comes after it moves earlier, and the purchases that took its unused days over
-- lose their part of the same money. The caller has locked the person and the tariff.
create function private.billing_shrink(p_invoice uuid, p_ratio numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  inv private.billing_invoices%rowtype;
  heir private.billing_invoices%rowtype;
  credit private.billing_credits%rowtype;
  tariff_end date;
  stays date;
  dropped integer;
  worth integer;
  kept integer;
  kept_days integer;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice for update;
  if inv.kind = 'plan' and inv.period_to > today then
    select t.ends_on into tariff_end from public.space_tariffs as t where t.id = inv.tariff_id;
    stays := greatest(today, inv.period_from,
      inv.period_from + floor((inv.period_to - inv.period_from) * p_ratio)::integer);
    -- Never more than there is: an administrator may have made the term shorter since.
    dropped := greatest(0, least(inv.period_to, tariff_end) - stays);
    update private.billing_invoices as i
       set period_from = i.period_from - dropped, period_to = i.period_to - dropped
     where i.tariff_id = inv.tariff_id and i.kind = 'plan' and i.id <> inv.id and i.period_from >= inv.period_to;
    update private.billing_invoices as i
       set period_to = greatest(i.period_from, i.period_to - dropped)
     where i.tariff_id = inv.tariff_id and i.kind = 'adjust' and i.period_to > today and i.period_to >= inv.period_to;
    update private.billing_scheduled as s
       set current_ends_on = s.current_ends_on - dropped
     where s.tariff_id = inv.tariff_id and s.current_ends_on >= inv.period_to;
    update private.billing_invoices as i set period_to = stays where i.id = inv.id;
    update public.space_tariffs as t
       set ends_on = t.ends_on - dropped, updated_at = clock_timestamp()
     where t.id = inv.tariff_id;
    delete from private.billing_scheduled as s
     using public.space_tariffs as t
     where s.tariff_id = inv.tariff_id and t.id = s.tariff_id and t.ends_on <= s.current_ends_on;
  end if;

  for credit in
    select * from private.billing_credits as c where c.from_invoice = p_invoice and c.closed_at is null
  loop
    select * into heir from private.billing_invoices as i where i.id = credit.to_invoice for update;
    worth := private.billing_nominal(heir.id);
    kept := floor(credit.cents * p_ratio)::integer;
    kept_days := floor(credit.days * p_ratio)::integer;
    if kept_days = 0 then
      kept := 0;
      update private.billing_credits as c set closed_at = clock_timestamp() where c.id = credit.id;
    else
      update private.billing_credits as c
         set cents = kept, days = kept_days, period_to = c.period_to - (credit.days - kept_days)
       where c.id = credit.id;
    end if;
    -- What a refund of the later purchase would bring back shrinks too.
    if inv.kind = 'plan' then
      update private.billing_credits as c
         set period_from = c.period_from - (credit.days - kept_days), period_to = c.period_to - (credit.days - kept_days)
        from private.billing_invoices as i
       where c.to_invoice = heir.id and c.closed_at is null and c.id <> credit.id
         and i.id = c.from_invoice and i.kind = 'plan' and c.period_from >= credit.period_to;
      update private.billing_invoices as i
         set basis = private.billing_basis_terms(i.basis) || '|'
           || to_char(split_part(i.basis, '|', 5)::date - (credit.days - kept_days), 'YYYY-MM-DD')
       where i.id = heir.id and i.basis <> 'none';
    elsif kept = 0 then
      update private.billing_invoices as i
         set basis = split_part(i.basis, '|', 1)
           || '|' || greatest(0, split_part(i.basis, '|', 2)::integer - inv.extra_seats)
           || '|' || greatest(0, split_part(i.basis, '|', 3)::integer - inv.helper_seats)
           || '|' || greatest(0, split_part(i.basis, '|', 4)::integer - inv.storage_gb)
           || '|' || split_part(i.basis, '|', 5)
       where i.id = heir.id and i.basis <> 'none';
    end if;
    if worth > 0 and kept < credit.cents then
      perform private.billing_shrink(heir.id, (worth - (credit.cents - kept))::numeric / worth);
    end if;
  end loop;
end;
$$;

-- Seats and storage paid for apart, after another purchase of the same plan was returned: whatever
-- of their paid days is gone, or stands on a plan that cannot hold them, waits for a person
-- (`PACK_CUT`), with the money of those days in the journal. `p_before` is their last days before
-- the return.
create function private.billing_packs_cut(p_tariff uuid, p_before jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  plan public.tariff_plans%rowtype;
  stopped boolean;
  pack record;
  days integer;
begin
  select t.revoked_at is not null into stopped from public.space_tariffs as t where t.id = p_tariff;
  select p.* into plan from public.tariff_plans as p
  join public.space_tariffs as t on t.plan_code = p.code where t.id = p_tariff;
  for pack in
    select i.*, (p_before ->> i.id::text)::date as before_to from private.billing_invoices as i
    where i.tariff_id = p_tariff and p_before ? i.id::text
    order by i.created_at
  loop
    days := pack.before_to - greatest(today, pack.period_from, case
      when stopped or not private.billing_addons_allowed(plan.code)
        or (pack.extra_seats > pack.helper_seats and not plan.extra_seats_allowed) then today
      else pack.period_to end);
    continue when days <= 0;
    update private.billing_invoices as i
       set attention = coalesce(i.attention, 'PACK_CUT'), updated_at = clock_timestamp()
     where i.id = pack.id;
    perform private.billing_log(pack.id, 'pack_cut', days || ' days', null, floor(
      pack.amount_cents::numeric * days / greatest(1, pack.before_to - pack.period_from))::integer);
  end loop;
end;
$$;

-- Takes back what a paid invoice gave. Null when done, else why a person has to finish it.
--
-- A dearer plan that is returned gives its place to the terms it replaced, with the days they would
-- have had by now. When that is not possible (something was bought after it, more people came), the
-- plan stays for the days that the money taken over from the earlier terms still pays for.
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
  taken_over integer;
  held_ends_on date;
  back_extra integer;
  back_helpers integer;
  back_storage integer;
  back_ends_on date;
  added record;
  packs jsonb;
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

  perform private.billing_switch_tariff(inv.tariff_id);
  select * into previous from public.space_tariffs as t where t.id = inv.tariff_id for update;
  if previous.id is null or previous.revoked_at is not null then
    return null;
  end if;
  if previous.team_id is not null then
    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
  was_allowed := private.team_workspace_allowed(previous.team_id);

  if inv.kind = 'adjust' and not exists (
    select 1 from private.billing_credits as c where c.from_invoice = inv.id and c.closed_at is null
  ) then
    held_ends_on := coalesce(split_part(private.billing_next(previous.id), '|', 5)::date, previous.ends_on);
    if held_ends_on < today then
      return null;
    end if;
    -- Renewed or changed since: the seats and the storage of today were paid by another invoice.
    if held_ends_on <> inv.period_to
       or exists (
         select 1 from private.billing_invoices as later
         where later.tariff_id = previous.id and later.kind = 'plan' and later.given_at > inv.given_at
           and later.starts <> 'later')
       or previous.extra_seats < inv.extra_seats or previous.helper_seats < inv.helper_seats
       or previous.extra_storage_gb < inv.storage_gb then
      return 'REFUND_TERMS_CHANGED';
    end if;
    select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
    back_extra := previous.extra_seats - inv.extra_seats;
    back_helpers := previous.helper_seats - inv.helper_seats;
    if not private.billing_people_fit(previous.team_id, plan.base_seats + back_extra,
                                      plan.base_seats + back_extra - back_helpers) then
      return 'REFUND_SEATS_IN_USE';
    end if;
    perform set_config('soty.billing', 'on', true);
    update public.space_tariffs as t
       set extra_seats = back_extra, helper_seats = back_helpers,
           extra_storage_gb = t.extra_storage_gb - inv.storage_gb,
           updated_at = clock_timestamp()
     where t.id = previous.id;
    update private.billing_invoices as i set period_to = least(i.period_to, greatest(i.period_from, today)) where i.id = inv.id;
  else
    select jsonb_object_agg(i.id, i.period_to) into packs from private.billing_invoices as i
    where i.tariff_id = previous.id and i.kind = 'adjust' and i.status = 'paid' and i.id <> inv.id
      and i.period_to > today;
    perform set_config('soty.billing', 'on', true);
    back_ends_on := case when inv.starts = 'now' and inv.basis <> 'none' then split_part(inv.basis, '|', 5)::date end;
    if back_ends_on > today and inv.period_to > today
       and not exists (
         select 1 from private.billing_credits as c where c.from_invoice = inv.id and c.closed_at is null)
       and not exists (
         select 1 from private.billing_invoices as i
         where i.tariff_id = previous.id and i.kind = 'plan' and i.id <> inv.id and i.period_to > today) then
      select * into plan from public.tariff_plans as p where p.code = split_part(inv.basis, '|', 1);
      -- What was bought on top of the returned plan is still paid for.
      select coalesce(sum(i.extra_seats - i.helper_seats) filter (where plan.extra_seats_allowed), 0) as buyers,
             coalesce(sum(i.helper_seats), 0) as helpers, coalesce(sum(i.storage_gb), 0) as storage
        into added
      from private.billing_invoices as i
      where i.tariff_id = previous.id and i.kind = 'adjust' and i.given_at is not null and i.period_to > today
        and private.billing_addons_allowed(plan.code);
      back_helpers := split_part(inv.basis, '|', 3)::integer + added.helpers;
      back_extra := split_part(inv.basis, '|', 2)::integer + added.buyers + added.helpers;
      back_storage := split_part(inv.basis, '|', 4)::integer + added.storage;
      if not private.billing_people_fit(previous.team_id, plan.base_seats + back_extra,
                                        plan.base_seats + back_extra - back_helpers) then
        back_ends_on := null;
      end if;
    else
      back_ends_on := null;
    end if;

    if back_ends_on is not null then
      update private.billing_invoices as i
         set period_from = c.period_from, period_to = c.period_to
        from private.billing_credits as c
       where c.to_invoice = inv.id and c.closed_at is null and i.id = c.from_invoice;
      update private.billing_credits as c set closed_at = clock_timestamp()
       where c.to_invoice = inv.id and c.closed_at is null;
      update private.billing_invoices as i set period_to = greatest(i.period_from, today) where i.id = inv.id;
      update private.billing_invoices as i set period_to = back_ends_on
       where i.tariff_id = previous.id and i.kind = 'adjust' and i.given_at > inv.given_at and i.period_to > today;
      update public.space_tariffs as t
         set plan_code = plan.code, extra_seats = back_extra, helper_seats = back_helpers,
             extra_storage_gb = back_storage, ends_on = back_ends_on, updated_at = clock_timestamp()
       where t.id = previous.id;
      if split_part(inv.next_before, '|', 5)::date < back_ends_on then
        insert into private.billing_scheduled (
          tariff_id, plan_code, extra_seats, helper_seats, storage_gb, current_ends_on
        ) values (
          previous.id, split_part(inv.next_before, '|', 1), split_part(inv.next_before, '|', 2)::integer,
          split_part(inv.next_before, '|', 3)::integer, split_part(inv.next_before, '|', 4)::integer,
          split_part(inv.next_before, '|', 5)::date);
      end if;
    else
      taken_over := private.billing_nominal(inv.id) - inv.amount_cents;
      perform private.billing_shrink(inv.id,
        case when taken_over > 0 then taken_over::numeric / (taken_over + inv.amount_cents) else 0 end);
    end if;
    update public.space_tariffs as t
       set -- Nothing else holds the plan: it closes now, without the extra three days.
           revoked_at = case when t.ends_on < previous.ends_on and t.ends_on <= today then now() end,
           -- The days that stay were not bought: the plan is again what it was before.
           source = case when exists (
               select 1 from private.billing_invoices as o
               where o.tariff_id = t.id and o.kind = 'plan' and o.period_to > today
                 and private.billing_nominal(o.id) > case when o.id = inv.id then inv.amount_cents else 0 end)
             then t.source else coalesce(inv.source_before, t.source) end
     where t.id = previous.id;
    perform private.billing_packs_cut(previous.id, packs);
  end if;
  perform set_config('soty.billing', 'off', true);
  perform private.billing_switch_tariff(previous.id);
  select * into tariff from public.space_tariffs as t where t.id = previous.id;

  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, null, 'refunded',
          private.space_tariff_snapshot(previous),
          private.space_tariff_snapshot(tariff) || jsonb_build_object('invoiceId', inv.id));
  perform private.billing_fit_seats(tariff.team_id);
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
                              when i.attention in ('CURRENCY', 'PACK_CUT') then i.attention end,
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
    -- A plan bought ahead of its space: the space it went to since.
    'teamId', coalesce(p_invoice.team_id, (
      select t.team_id from public.space_tariffs as t where t.id = p_invoice.tariff_id)),
    'kind', p_invoice.kind,
    'planCode', p_invoice.plan_code,
    -- For 'plan' the people it is for, for 'adjust' the people it adds.
    'buyers', p_invoice.extra_seats - p_invoice.helper_seats + case when p_invoice.kind = 'plan' then coalesce((
      select p.base_seats from public.tariff_plans as p where p.code = p_invoice.plan_code), 0) else 0 end,
    'helpers', p_invoice.helper_seats,
    'storageGb', p_invoice.storage_gb,
    'months', p_invoice.months,
    'cells', p_invoice.cells,
    'priceCents', p_invoice.price_cents,
    'creditCents', least(p_invoice.credit_cents, p_invoice.price_cents - p_invoice.amount_cents),
    'amountCents', p_invoice.amount_cents,
    'bonusCents', p_invoice.bonus_cents,
    'dueCents', p_invoice.amount_cents - p_invoice.bonus_cents,
    -- What is here already: «надійшло менше» asks for the rest only.
    'receivedCents', case when p_invoice.status in ('review', 'processing') then coalesce((
      select sum(p.kept_cents) from private.billing_payments as p
      where p.invoice_id = p_invoice.id and p.currency = 'USD'), 0) else 0 end,
    'method', (select p.kind from private.billing_providers as p where p.code = p_invoice.provider),
    'status', p_invoice.status,
    'reason', case when p_invoice.status = 'review' and p_invoice.attention = 'UNDERPAID' then 'UNDERPAID' end,
    'checkoutUrl', case when p_invoice.status in ('open', 'processing')
      or (p_invoice.status = 'review' and p_invoice.attention = 'UNDERPAID') then p_invoice.checkout_url end,
    'startsOn', case when p_invoice.status = 'paid' and p_invoice.starts = 'later'
      then (p_invoice.period_from + 1)::text end,
    'endsOn', case when p_invoice.status = 'paid' then p_invoice.period_to::text end,
    'createdAt', to_jsonb(p_invoice.created_at),
    'expiresAt', to_jsonb(p_invoice.expires_at),
    'paidAt', to_jsonb(p_invoice.paid_at),
    'refundedAt', to_jsonb(p_invoice.refunded_at)
  );
$$;

-- A plan as its owner sees it: the terms of today with their own last day, and the ones after them.
create function private.billing_subscription_json(p_tariff public.space_tariffs)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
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

create function private.billing_is_open()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.enabled from private.billing_settings as s where s.id), false)
    and exists (select 1 from private.billing_providers as p where p.enabled);
$$;

-- Everything the paying screens start from: whether paying is open, the price list, the ways to
-- pay, the bonus account, the person's spaces with their plans, and their invoices.
-- The price page has no session: whether paying is open, and the price list with it. Nothing about
-- a person, and nothing at all while the switch is off.
create function public.billing_open()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.billing_is_open()
    then jsonb_build_object('enabled', true, 'catalog', private.billing_catalog())
    else jsonb_build_object('enabled', false) end;
$$;

create function public.billing_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
begin
  if not private.billing_is_open() then
    return jsonb_build_object('enabled', false);
  end if;
  return jsonb_build_object(
    'enabled', true,
    'catalog', private.billing_catalog(),
    -- What the person may choose from, and the least each one takes.
    'methods', (
      select jsonb_agg(jsonb_build_object('kind', p.kind, 'minCents', p.min_cents) order by p.kind)
      from private.billing_providers as p where p.enabled),
    'bonusCents', greatest(0, private.billing_bonus_balance(uid)),
    'maxSpaces', (select s.max_spaces from private.billing_settings as s where s.id),
    'spaces', coalesce((
      select jsonb_agg(jsonb_build_object('id', tm.id, 'name', tm.name,
        'storage', private.billing_storage_sold(tm.id), 'subscription', (
        select private.billing_subscription_json(t) from public.space_tariffs as t
        where t.team_id = tm.id and t.revoked_at is null and t.ends_on + 3 >= private.kyiv_today()
        order by t.ends_on desc limit 1)) order by tm.created_at)
      from public.teams as tm where tm.owner_id = uid and tm.status = 'active'), '[]'::jsonb),
    -- Paid or given, and waiting for a space that is not created yet.
    'waiting', (
      select private.billing_subscription_json(t) from public.space_tariffs as t
      where t.id = private.billing_target_tariff(uid, null) and t.ends_on + 3 >= private.kyiv_today()),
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
  p_buyers integer default null,
  p_helpers integer default null,
  p_storage_gb integer default null,
  p_period text default null,
  p_cells integer default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_billing_person();
  terms record;
begin
  if not private.billing_is_open() then
    return jsonb_build_object('ok', false, 'code', 'BILLING_OFF');
  end if;
  select * into terms from private.billing_terms(
    uid, p_team, p_kind, p_plan, p_buyers, p_helpers, p_storage_gb, p_period, p_cells);
  if terms.reason is not null then
    return jsonb_build_object('ok', false, 'code', terms.reason);
  end if;
  return jsonb_build_object(
    'ok', true, 'priceCents', terms.price_cents,
    'creditCents', least(terms.credit_cents, terms.price_cents - terms.amount_cents),
    'creditDays', terms.credit_days, 'amountCents', terms.amount_cents,
    'starts', terms.starts, 'startsOn', terms.starts_on::text, 'endsOn', terms.ends_on::text,
    'lostDays', terms.lost_days, 'bonusCents', private.billing_bonus_free(uid),
    'seen', private.billing_seen(terms.tariff_id, terms.basis, terms.next_before, terms.starts,
      terms.amount_cents, terms.credit_cents, terms.credit_days, terms.lost_days));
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
  p_buyers integer,
  p_helpers integer,
  p_storage_gb integer,
  p_period text,
  p_cells integer,
  p_use_bonus boolean,
  p_method text,
  -- `seen` of the quote and the sum on the button. The edge function always names both.
  p_seen text default null,
  p_expected_due integer default null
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
  perform private.billing_switch_tariff(private.billing_target_tariff(p_user, p_team));
  select * into terms from private.billing_terms(
    p_user, p_team, p_kind, p_plan, p_buyers, p_helpers, p_storage_gb, p_period, p_cells);
  if terms.reason is not null then
    return jsonb_build_object('ok', false, 'code', terms.reason);
  end if;
  if p_expected_cents is distinct from terms.amount_cents
     or p_seen <> private.billing_seen(terms.tariff_id, terms.basis, terms.next_before, terms.starts,
          terms.amount_cents, terms.credit_cents, terms.credit_days, terms.lost_days) then
    return jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'amountCents', terms.amount_cents);
  end if;

  if coalesce(p_use_bonus, false) and terms.amount_cents > 0 then
    bonus := least(terms.amount_cents, private.billing_bonus_free(p_user));
    -- The rest has to be a sum the provider takes.
    if bonus < terms.amount_cents then
      bonus := least(bonus, terms.amount_cents - provider.min_cents);
    end if;
    if bonus < 100 then
      return jsonb_build_object('ok', false, 'code', 'BONUS_TOO_SMALL');
    end if;
  end if;
  if p_expected_due <> terms.amount_cents - bonus then
    -- The bonus account changed since: the button named another sum.
    return jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'amountCents', terms.amount_cents);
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
    user_id, request_id, team_id, kind, plan_code, extra_seats, helper_seats, storage_gb, months, cells,
    basis, next_before, starts, tariff_id, price_cents, credit_cents, credit_days, amount_cents, bonus_cents,
    provider, expires_at
  ) values (
    p_user, p_request, p_team, p_kind, terms.plan_code, terms.extra_seats, terms.helper_seats,
    terms.storage_gb, terms.months, terms.cells, terms.basis, terms.next_before, terms.starts,
    -- It goes to this very plan, wherever it is by then: a plan that waited may have its space.
    terms.tariff_id,
    terms.price_cents, terms.credit_cents, terms.credit_days, terms.amount_cents, bonus, provider.code,
    now() + make_interval(mins => settings.invoice_minutes)
  ) returning * into inv;
  if bonus > 0 then
    perform private.billing_hold_bonus(inv.id);
  end if;
  perform private.billing_log(inv.id, 'created', p_kind, p_user, inv.amount_cents);

  if bonus = terms.amount_cents then
    -- The bonus account or the plan before covers all of it: there is nothing to wait for.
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

-- Cheaper plans bought ahead, on the day after the last day of the plan before them.
create function private.billing_switch()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  due record;
  switched integer := 0;
begin
  for due in
    select s.tariff_id, t.owner_id from private.billing_scheduled as s
    join public.space_tariffs as t on t.id = s.tariff_id
    where s.current_ends_on < private.kyiv_today()
    order by s.current_ends_on, s.tariff_id limit 50
  loop
    perform private.billing_lock_person(due.owner_id);
    -- One that cannot must not keep the others waiting.
    begin
      if private.billing_switch_tariff(due.tariff_id) then
        switched := switched + 1;
      end if;
    exception when others then
      if sqlstate in ('40P01', '55P03') or left(sqlstate, 2) in ('08', '53', '57', '58') then
        raise;
      end if;
      raise warning 'billing_switch %: %', due.tariff_id, sqlerrm;
    end;
  end loop;
  return switched;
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
    if exists (select 1 from cron.job where jobname = 'soty-billing-switch') then
      perform cron.unschedule('soty-billing-switch');
    end if;
    -- Soon after midnight in Kyiv, summer and winter, and again for one that could not.
    perform cron.schedule('soty-billing-switch', '3-59/15 * * * *',
      $job$set statement_timeout = '60s'; select private.billing_switch()$job$);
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

-- The limit everybody gets on signing up (20270118120000), not one an administrator chose: setting
-- a limit by hand writes who did it. It opens a free space and never stands in the way of a plan.
create function private.has_guest_limit(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.storage_r2_pilots as p
    join private.guest_spaces as g on g.user_id = p.user_id
    where p.user_id = p_user and p.removed_at is null and p.added_by is null);
$$;
revoke all on function private.has_guest_limit(uuid) from public, anon, authenticated;

create or replace function private.r2_space_limit(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(
    private.r2_space_ordinary_limit(p_user),
    case when exists (
      select 1 from public.space_tariffs t
      where t.owner_id = p_user and t.team_id is null and t.revoked_at is null
        and (t.source = 'paid' or private.has_guest_limit(p_user)) and t.ends_on >= private.kyiv_today())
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

-- 20261206141000, except that a plan no longer burns with its space. Only one could wait for a
-- space, so a space deleted while another plan waited stopped its own at once, paid days and all,
-- though the window promised «it goes to your next space». Now a plan that had a space waits beside
-- the other one, and each takes a space of its own. Two that never had one are still refused.
drop index public.space_tariffs_unbound_email_idx;
create unique index space_tariffs_unbound_email_idx
  on public.space_tariffs (lower(owner_email::text))
  where revoked_at is null and team_id is null and bound_at is null;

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
  if old.team_id is not null and new.team_id is null and new.bound_at is null then
    new.bound_at := coalesce(old.bound_at, clock_timestamp());
  end if;
  return new;
end;
$$;

-- A pilot's space is made without looking for a tariff; one they paid for still takes its space,
-- or it would wait for ever and open one space after another. A guest's takes any plan: from an
-- administrator or a code it is a plan all the same. Everybody who signs up is such a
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
    and (t.source = 'paid' or private.has_guest_limit(new.owner_id)) and t.ends_on >= private.kyiv_today()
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
-- starts without it. Helpers' seats never outnumber the seats an administrator leaves. A change of
-- plan by anybody else replaces the cheaper one bought ahead; its days stay in the term.
create function private.billing_drop_unpaid_storage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('soty.billing', true), 'off') = 'on' then
    return new;
  end if;
  if new.extra_storage_gb > 0
     and (not private.billing_addons_allowed(new.plan_code)
       or (new.ends_on > old.ends_on and old.ends_on + 3 < private.kyiv_today())
       or (new.revoked_at is null and old.revoked_at is not null)) then
    new.extra_storage_gb := 0;
  end if;
  if new.helper_seats > 0 then
    new.helper_seats := least(new.helper_seats, new.extra_seats, private.billing_helpers_max(new.plan_code));
  end if;
  if new.plan_code <> old.plan_code or new.extra_seats <> old.extra_seats then
    delete from private.billing_scheduled as s where s.tariff_id = new.id;
  end if;
  return new;
end;
$$;
create trigger space_tariffs_drop_unpaid_storage
  before update of plan_code, extra_seats, ends_on, revoked_at on public.space_tariffs
  for each row execute function private.billing_drop_unpaid_storage();

-- An administrator who changes the day or the note of a plan with helpers leaves its terms as they
-- are; `checked_tariff_terms` knows no helpers and would refuse the ones the plan already has.
do $update$
declare
  d text := pg_get_functiondef('public.admin_update_space_tariff(uuid,text,date,integer,text,text)'::regprocedure);
  found_at text := '  plan := private.checked_tariff_terms(coalesce(p_plan, previous.plan_code), new_extra);';
begin
  if array_length(string_to_array(d, found_at), 1) <> 2 then
    raise exception 'admin_update_space_tariff is not the body this migration knows';
  end if;
  execute replace(d, found_at, $f$  if coalesce(p_plan, previous.plan_code) = previous.plan_code and new_extra = previous.extra_seats then
    select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
  else
    plan := private.checked_tariff_terms(coalesce(p_plan, previous.plan_code), new_extra);
  end if;$f$);
end $update$;

-- 20270201700000, plus the bought storage of the plan and the smaller share of a helper. A limit an
-- administrator set still comes first, but it cannot take away what was paid for; a guest's 300 MB
-- (20270118120000) yields to any plan, whoever gave it, and is back when the plan ends.
create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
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
$$;

-- 20270201700000, and a second subscription adds its cells (owner, 2026-12-23): what the person's own
-- plans give is a sum, the free days of a trial apart. In another's space it is that space's plan,
-- with a helper's share for a helper. The larger of the two.
create or replace function private.ai_daily_grant(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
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
    'helperSeats', p_tariff.helper_seats,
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
         helper_seats = coalesce((event.before ->> 'helperSeats')::integer,
           least(tariff.helper_seats, (event.before ->> 'extraSeats')::integer)),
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
             or p.proname in ('record_tariff_payment', 'require_billing_person', 'team_buyer_limit', 'team_buyers',
                              'team_seat_kind_assign')))
       or (n.nspname = 'public' and p.proname in (
             'team_seats', 'set_team_seat', 'billing_open', 'billing_overview', 'billing_quote', 'billing_invoice', 'billing_cancel',
             'service_billing_create', 'service_billing_attach', 'service_billing_apply_event',
             'admin_list_billing_invoices', 'admin_retry_billing_invoice', 'admin_mark_billing_refunded',
             'admin_close_billing_attention', 'admin_list_billing_orphans', 'admin_close_billing_orphan'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end $acl$;

grant execute on function public.billing_open() to anon, authenticated;
grant execute on function public.billing_overview() to authenticated;
grant execute on function public.billing_quote(uuid, text, text, integer, integer, integer, text, integer) to authenticated;
grant execute on function public.team_seats(uuid) to authenticated;
grant execute on function public.set_team_seat(uuid, text, uuid, uuid) to authenticated;
grant execute on function public.billing_invoice(uuid) to authenticated;
grant execute on function public.billing_cancel(uuid) to authenticated;
grant execute on function public.admin_list_billing_invoices(boolean) to authenticated;
grant execute on function public.admin_retry_billing_invoice(uuid) to authenticated;
grant execute on function public.admin_mark_billing_refunded(uuid, uuid) to authenticated;
grant execute on function public.admin_close_billing_attention(uuid) to authenticated;
grant execute on function public.admin_list_billing_orphans() to authenticated;
grant execute on function public.admin_close_billing_orphan(bigint) to authenticated;
grant execute on function public.service_billing_create(
  uuid, uuid, integer, uuid, text, text, integer, integer, integer, text, integer, boolean, text, text, integer) to service_role;
grant execute on function public.service_billing_attach(uuid, uuid, text, text) to service_role;
grant execute on function public.service_billing_apply_event(
  text, text, text, uuid, text, integer, text, timestamptz, text) to service_role;
