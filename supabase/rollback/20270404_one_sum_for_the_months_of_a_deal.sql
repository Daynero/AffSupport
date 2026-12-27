-- Takes 20270404100000_one_sum_for_the_months_of_a_deal back: the bodies are the ones of 20270225200000 and
-- 20270329100000.
--
-- Nothing is stored by it, so nothing is lost: invoices that are paid keep what they took over. It goes before
-- 20270329_credit_by_the_days_paid_for.sql, which drops one of the two functions.

begin;
set local lock_timeout = '10s';

create or replace function private.billing_recorded_terms(p_tariff uuid)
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

create or replace function private.tariff_payment_left(p_tariff uuid)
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
        months := greatest(1, round((step.covers_until - step.told_from) / 30.4375));
        cost := price * (months - months / 12 * 2);
        rest := 0;
        days_more := 0;
        ahead_of_plan := step.covers_until > coalesce(had, tariff.ends_on);
        if step.amount >= 2 * cost and ahead_of_plan and months > 1 then
          -- The window offers one month ahead: more of them were told by hand, for this very money.
          rest := step.amount - cost;
        elsif step.amount >= 2 * cost and (ahead_of_plan or (months < 12 and step.amount >= 10 * price_then)) then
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

delete from supabase_migrations.schema_migrations where version = '20270404100000';
commit;
