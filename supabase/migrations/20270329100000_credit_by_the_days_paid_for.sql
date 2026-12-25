-- What is left of a payment an administrator recorded, when the person buys a dearer plan by card, is
-- counted from the days the payment is for (`tariff_payments.covers_from`, `covers_until`; 20270326110000).
--
-- Until now it was guessed from the history of the plan alone. A second year paid three weeks before the
-- plan was extended was taken for more money for the first year, and the part of that year that had gone by
-- was gone from the second one too.
--
-- * A payment without days is counted as before, to the cent.
-- * Those with days are worth their unused days, and together never less than before: the guess is the floor.
-- * It does not depend on `referral_settings.cash_open`: the days are kept with the switch off too.
--
-- Rollback: supabase/rollback/20270329_credit_by_the_days_paid_for.sql, before the one of 20270326.

-- How many days from `p_from` the price of `p_prices` months buys: a year costs ten. Three years at most.
create function private.tariff_days_worth(p_from date, p_prices numeric)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (p_from + make_interval(months => floor(m.months)::integer))::date - p_from
         + round((m.months - floor(m.months)) * 30.4375)::integer
  from (select least(36, p_prices + 2 * floor(p_prices / 10)) as months) as m;
$$;
revoke all on function private.tariff_days_worth(date, numeric) from public, anon, authenticated, service_role;

-- What is left of the payments whose days are known: the money, the days, and which days ahead they are.
--
-- The journal is walked in its order. A paid day the plan had when the money came stands where it is. One it
-- did not have yet waits, and does not go by: the next days an administrator gives are the first ones that
-- wait, wherever they fall (days of a code or of a card may be between). The same day paid by two sums is one
-- day. Days taken away are gone; an edit that puts the last day back returns them, an extension gives new
-- ones. A plan an administrator ended keeps nothing waiting, as in `tariff_payment_days`.
--
-- The window offers the days of the last press, or a month ahead, whatever the sum is. So a sum of twice its
-- days or more, for a month ahead, or the price of a year for a shorter term, pays the days it names, then what
-- an administrator gave before and nobody paid for (that part is not counted: a plan extended twice and paid
-- once). From five months' money, a year with a discount as in `billing_unused`, the rest is for days ahead, as
-- many as it buys: they wait after the named ones. A smaller one is for the month it names: $60 is three
-- months, or one dear month, and only the first would wait. Several months ahead were told by hand, and the
-- whole sum is for them. Any other sum that big is only a price above the list: it is worth its days. A year
-- costs ten months. Whether a sum is a year's goes by the price of its own day, without the storage and the
-- helpers: a dearer plan later makes no month of a paid year. But a sum below two months of the dearest plan
-- an administrator then gave for the named days was for that plan, written down before the edit. A purchase
-- says nothing of it: it may be refunded. A payment said to be for more than ten years is a slip of the pen
-- and is left to the guess.
create function private.tariff_payment_left(p_tariff uuid)
returns table (payment_id uuid, cents integer, unused integer, ahead date[])
language plpgsql
stable
rows 20
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  -- One entry for each paid day of each payment: whose, which, and where it fell. Null waits,
  -- '-infinity' is gone.
  whose uuid[] := '{}';
  paid_day date[] := '{}';
  fell date[] := '{}';
  -- The plan as the journal has it so far.
  had date;
  plan text;
  seats integer;
  price integer;
  price_then integer;
  -- The month of the dearest plan an administrator gave after the payment and before its last day.
  dearest integer;
  -- The price of what an administrator gave so far without the money recorded so far.
  unpaid numeric := 0;
  -- What the cuts took off it below zero, and the last day the plan had before them: the edit that puts those
  -- days back makes no debt of them. Other terms, by an edit or by a card, are an exchange, and nothing cut
  -- before or by it comes back.
  cut numeric := 0;
  cut_from date;
  exchanged boolean;
  worth numeric;
  price_now integer;
  -- Of one payment: what its days cost, what is over for days ahead, and how many those are.
  months integer;
  cost numeric;
  rest numeric;
  days_more integer;
  ahead_of_plan boolean;
  worths jsonb := '{}';
  first_day date;
  room integer;
  given integer;
  gives boolean;
  returns_days boolean;
  step record;
begin
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  for step in
    select e.created_at as happened, 0 as turn, row_number() over (order by e.created_at, e.id) as place,
           e.kind, e.after ? 'promo' as promo, (e.before ->> 'endsOn')::date as was,
           (e.after ->> 'endsOn')::date as until, e.after ->> 'planCode' as plan_code,
           (e.after ->> 'extraSeats')::integer as extra_seats,
           null::uuid as payment, null::integer as amount, false as taken, false as counted,
           null::date as told_from, null::date as covers_from, null::date as covers_until
    from public.space_tariff_events as e
    where e.tariff_id = p_tariff and e.undone_at is null and e.after ? 'endsOn'
    union all
    select p.created_at, 1, row_number() over (order by p.created_at, p.id), null, null, null, null, null, null,
           p.id, round(p.amount_usd * 100)::integer,
           used.taken, p.covers_until - p.covers_from <= 3660 and not used.taken,
           p.covers_from,
           -- No term begins before its money; money for days that were over by then is for those days.
           case when p.paid_on < p.covers_until then greatest(p.covers_from, p.paid_on) else p.covers_from end,
           p.covers_until
    from public.tariff_payments as p
    -- Already a part of a later purchase.
    cross join lateral (select exists (select 1 from private.billing_credits as c
                                       where c.from_payment = p.id and c.closed_at is null) as taken) as used
    where p.tariff_id = p_tariff and p.billing_payment_id is null and p.voided_at is null
    order by happened, turn, place
  loop
    if step.payment is not null then
      if step.counted then
        price := greatest(
          private.billing_month_cents(coalesce(plan, tariff.plan_code), coalesce(seats, tariff.extra_seats),
            tariff.helper_seats, tariff.extra_storage_gb),
          private.billing_month_cents(tariff.plan_code, tariff.extra_seats, tariff.helper_seats, tariff.extra_storage_gb));
        price_then := least(price, private.billing_month_cents(
          coalesce(plan, tariff.plan_code), coalesce(seats, tariff.extra_seats), 0, 0));
        select coalesce(max(private.billing_month_cents(
                 e.after ->> 'planCode', (e.after ->> 'extraSeats')::integer, 0, 0)), 0)
        into dearest
        from public.space_tariff_events as e
        where e.tariff_id = p_tariff and e.undone_at is null and e.kind in ('granted', 'extended', 'updated')
          and e.created_at > step.happened and private.kyiv_today(e.created_at) < step.covers_until;
        months := greatest(1, round((step.covers_until - step.told_from) / 30.4375));
        cost := price * (months - months / 12 * 2);
        rest := 0;
        days_more := 0;
        ahead_of_plan := step.covers_until > coalesce(had, tariff.ends_on);
        if step.amount >= 2 * cost and ahead_of_plan and months > 1 then
          -- The window offers one month ahead: more of them were told by hand, for this very money.
          rest := step.amount - cost;
        elsif step.amount >= 2 * greatest(cost, dearest)
              and (ahead_of_plan or (months < 12 and step.amount >= 10 * price_then)) then
          -- Days the plan had are among those given.
          rest := greatest(0, step.amount - cost - greatest(0,
            unpaid - case when ahead_of_plan then 0 else cost end));
          if rest > 0 and step.amount >= 5 * price_then then
            days_more := greatest(0, private.tariff_days_worth(step.covers_from, (cost + rest) / price)
                                     - (step.covers_until - step.covers_from));
          end if;
        end if;
        worths := worths || jsonb_build_object(step.payment::text,
          case when step.amount >= 2 * cost then cost + rest else step.amount end);
        select whose || array_agg(step.payment order by d), paid_day || array_agg(d order by d),
               fell || array_agg(case when d < coalesce(had, tariff.ends_on) then d end order by d)
        into whose, paid_day, fell
        from (select step.covers_from + n as d
              from generate_series(0, step.covers_until - step.covers_from - 1) as n) as x;
        if days_more > 0 then
          -- After every named day, and nobody else's.
          first_day := greatest(date '3000-01-01', (select max(d) + 1 from unnest(paid_day) as x(d)));
          select whose || array_agg(step.payment), paid_day || array_agg(first_day + n order by n),
                 fell || array_agg(null::date)
          into whose, paid_day, fell
          from generate_series(0, days_more - 1) as n;
        end if;
      end if;
      -- Money that a purchase took is not there for what is given later.
      unpaid := greatest(case when step.taken then least(unpaid, 0) end, unpaid - step.amount);
      continue;
    end if;

    -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
    first_day := coalesce(step.was, had, private.kyiv_today(step.happened));
    -- As an extension does: a plan that is over by more than its three extra days goes on from today.
    if step.until > first_day and first_day + 3 < private.kyiv_today(step.happened) then
      first_day := private.kyiv_today(step.happened);
    end if;
    exchanged := coalesce(step.plan_code <> plan or step.extra_seats <> seats, false);
    if exchanged then
      cut_from := null;
      cut := 0;
    end if;
    if step.kind in ('granted', 'extended', 'updated', 'ended_now', 'ended_today') and not step.promo then
      months := round((step.until - first_day) / 30.4375);
      price_now := coalesce(private.billing_month_cents(
        coalesce(step.plan_code, plan, tariff.plan_code), coalesce(step.extra_seats, seats, tariff.extra_seats),
        tariff.helper_seats, tariff.extra_storage_gb), 0);
      worth := (months - months / 12 * 2)::bigint * price_now;
      -- What is taken away is owed no more, and its money does not pay for what is given later. A plan that
      -- was ended has no money ahead either.
      if step.kind in ('ended_now', 'ended_today') then
        unpaid := greatest(0, unpaid + worth);
        cut_from := null;
      elsif worth < 0 then
        cut := cut + greatest(0, least(unpaid, 0) - unpaid - worth);
        cut_from := case when not exchanged then greatest(cut_from, first_day) end;
        unpaid := greatest(least(unpaid, 0), unpaid + worth);
      elsif step.kind = 'updated' and first_day < cut_from then
        months := round((least(step.until, cut_from) - first_day) / 30.4375);
        worth := (months - months / 12 * 2)::bigint * price_now;
        unpaid := unpaid + greatest(0, worth - cut);
        cut := greatest(0, cut - worth);
        if step.until > cut_from then
          -- The days after the old last day are new.
          months := round((step.until - cut_from) / 30.4375);
          unpaid := unpaid + (months - months / 12 * 2)::bigint * price_now;
          cut_from := null;
        end if;
      else
        unpaid := unpaid + worth;
        cut_from := null;
      end if;
      if cut_from is null then
        cut := 0;
      end if;
    end if;
    if step.kind in ('ended_now', 'ended_today') then
      first_day := least(step.until, private.kyiv_today(step.happened));
      select array_agg(case when d is null or d >= first_day then '-infinity' else d end order by i)
      into fell from unnest(fell) with ordinality as x(d, i);
    else
      room := step.until - first_day;
      if room > 0 then
        gives := step.kind in ('granted', 'extended', 'updated') and not step.promo;
        returns_days := step.kind not in ('granted', 'extended', 'paid') and not step.promo;
        select least(room, count(distinct x.day)) into given
        from unnest(paid_day, fell) as x(day, d) where gives and x.d is null;
        select array_agg(
          case when x.d is null then case when gives and x.turn <= room then first_day + x.turn - 1 end
               when x.d >= first_day and (not returns_days or x.d < first_day + given) then '-infinity'
               else x.d end order by x.i)
        into fell
        from (select w.d, w.i, dense_rank() over (partition by w.d is null order by w.day)::integer as turn
              from unnest(paid_day, fell) with ordinality as w(day, d, i)) as x;
      end if;
    end if;
    fell := coalesce(fell, '{}');
    had := step.until;
    plan := coalesce(step.plan_code, plan);
    seats := coalesce(step.extra_seats, seats);
  end loop;

  return query
  select s.id,
         floor((worths ->> s.id::text)::numeric * s.unused / s.total)::integer,
         s.unused, s.ahead
  from (
    select x.id, count(*) as total,
           (count(*) filter (where x.d is null or (x.d >= today and x.d < tariff.ends_on)))::integer as unused,
           coalesce(array_agg(x.d) filter (where x.d >= today and x.d < tariff.ends_on), '{}') as ahead
    from unnest(whose, fell) as x(id, d) group by x.id) as s;
end;
$$;
revoke all on function private.tariff_payment_left(uuid) from public, anon, authenticated, service_role;

-- 20270225200000, and the days a payment is for.
--
-- What of the plan is paid for and not used yet, by the money behind it: the invoices of the plan
-- in their order, the seats and storage bought until its last day, then the payments an
-- administrator recorded. Such a payment stands for its own term; days that another one already
-- stands for are not counted twice, its money is. One whose term is not known, or was cut since,
-- reaches as many months as its money is worth; five months' money or more on eleven months or more
-- is a year. Money that went back is not counted. Days of a code are in no row.
--
-- The payments whose days are known are worth what `tariff_payment_left` says, when that is more for all of
-- them together: the term guessed for one takes days from another, so the two are not mixed.
create or replace function private.billing_unused(p_tariff uuid)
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
  -- The recorded payments, in their order: the guess for each, and what its days say (null without days).
  ids uuid[] := '{}';
  guessed integer[] := '{}';
  told integer[] := '{}';
  day_counts integer[] := '{}';
  of_terms boolean[] := '{}';
  seen date[] := '{}';
  more integer;
  by_days boolean;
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
           term.starts_on as term_from, term.ends_on as term_to,
           t.cents as told, coalesce(t.unused, 0) as unused, t.ahead
    from public.tariff_payments as p
    left join private.billing_recorded_terms(p_tariff) as term on term.payment_id = p.id
    left join private.tariff_payment_left(p_tariff) as t on t.payment_id = p.id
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
    own := greatest(0, least(starts_on + span, tariff.ends_on) - greatest(starts_on, today));
    days := greatest(0, least(days_left, least(starts_on + span, tariff.ends_on) - greatest(starts_on, today, covered)));
    covered := greatest(covered, starts_on + span);
    days_left := days_left - days;
    -- The days it is known to be for, and nothing above stands for.
    select least(days_left, count(distinct x.d))::integer into more
    from unnest(src.ahead) as x(d) where (covered is null or x.d >= covered) and x.d <> all (seen);
    seen := seen || src.ahead;
    days := days + more;
    days_left := days_left - more;
    continue when own = 0 and src.unused = 0;
    ids := ids || src.id;
    guessed := guessed || case when own > 0 then floor(src.amount::numeric * own / span)::integer else 0 end;
    told := told || src.told;
    of_terms := of_terms || (days > 0);
    day_counts := day_counts || case when days > 0 then days else greatest(own, src.unused) end;
  end loop;

  select coalesce(sum(x.told) >= sum(x.guess), false) into by_days
  from unnest(told, guessed) as x(told, guess) where x.told is not null;
  invoice_id := null;
  period_from := null;
  period_to := null;
  for i in 1 .. cardinality(ids) loop
    payment_id := ids[i];
    cents := case when by_days then coalesce(told[i], guessed[i]) else guessed[i] end;
    days := day_counts[i];
    of_term := of_terms[i];
    return next;
  end loop;
end;
$$;
revoke all on function private.billing_unused(uuid) from public, anon, authenticated;
