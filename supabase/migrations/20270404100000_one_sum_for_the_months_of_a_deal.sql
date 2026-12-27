-- One sum for several months is counted the same way in whatever order it was written down (after 20270329100000).
--
-- The rule: what an administrator gives and writes down within a day is one deal. A sum of it is for the days
-- it names and for the days beside them that no other sum names, and each of those days costs the same. What
-- is left is the sum times the days that have not gone by over all of its days: never more than was paid,
-- never below zero.
--
-- Until now «+1 month» twice and then $40 was read as $20 for the last month, and the same $40 written down
-- before the two months as $40 for both. The two differ as soon as the months are not of the same length:
-- $19.33 or $19.01 with 29 days left of 30 + 31.
--
-- It replaces two functions and changes no row and no signature, so it is safe where 20270329100000 is applied
-- already. Rollback: supabase/rollback/20270404_one_sum_for_the_months_of_a_deal.sql, before the one of 20270329.

set lock_timeout = '1950ms';

-- The term each payment an administrator recorded was for. The windows of a grant and of an edit
-- write the terms first and the money right after, so a payment belongs to the last change before
-- it; when that change is paid for already, or is older than a day (days given for free, say), and
-- days were added within a day after the payment, it was recorded ahead of them («the sum», then
-- «+1 month»). Otherwise it is one more payment for the same term (a part of the sum). The button
-- adds one month, so for two it is pressed twice: extensions of one day with no payment of their own
-- between them are one term, and so are they with the grant of that day. A change that was undone does
-- not count, so a payment follows the change that was made again.
--
-- A change that keeps the plan and adds days is a term of those days; any other one (a new plan, a
-- nearer last day, more seats, a stopped plan brought back) is a term from its own day. No term
-- begins before its money. No row: there was no such change, and the term is not known.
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
           e.kind = 'granted' and e.before is null as begins,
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
  -- The extensions of the same day right before the one that is paid for, and the grant they follow.
  left join lateral (
    select min(n.starts_on) as starts_on
    from changes as n
    where c.adds_days and (n.adds_days or n.begins)
      and n.created_at <= c.created_at and n.created_at > c.created_at - interval '1 day'
      and not exists (
        select 1 from direct as other join changes as m on m.id = other.change_id
        -- Two sums right after one press are for the same days.
        where other.change_id <> d.change_id and m.created_at >= n.created_at and m.created_at <= c.created_at)
    ) as back on true
  where coalesce(ahead.ends_on, c.ends_on)
      > greatest(coalesce(ahead.starts_on, back.starts_on, c.starts_on), d.paid_on);
$$;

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
-- helpers: a dearer plan later makes no month of a paid year. So a month of a dearer plan written down before
-- the edit looks like a year of the cheap one, and leaves something when the plan is cheap again: the journal
-- cannot tell the two apart, and the doubt is the buyer's. A payment said to be for more than ten years is a
-- slip of the pen and is left to the guess.
--
-- What an administrator gives (a plan, «+1 month») and writes down within a day is one deal, in whatever order: a
-- sum of it is for the days it names and, evenly, for the days of the deal beside them that no other sum
-- names. So «+1 month» twice and $40 is two months at $20, whether the money came first, last or between, and
-- a day of them costs the same. A cut, an end and other terms close the deal.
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
  -- Not named: a day of the same deal, until another sum of it names the day.
  joined boolean[] := '{}';
  -- What was given in the deal that goes on, and the last sum of it.
  deal_from date[] := '{}';
  deal_until date[] := '{}';
  deal_at timestamptz[] := '{}';
  last_sum uuid;
  last_sum_at timestamptz;
  -- The first of the days a sum takes beside its own, and what they cost.
  joins_from date;
  joins_cost numeric;
  takes integer;
  spares jsonb;
  -- How many months' money is more than a price above the list.
  in_deal integer;
  -- The first day of the deal that goes on: only its days can still change hands.
  open_from date;
  -- Of the last sum, when more is given: all its days are gone, and one stands right before the new ones.
  over boolean;
  beside boolean;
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
  sums jsonb := '{}';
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
           null::uuid as payment, null::date as paid_on, null::integer as amount, false as taken, false as counted,
           null::date as told_from, null::date as covers_from, null::date as covers_until
    from public.space_tariff_events as e
    where e.tariff_id = p_tariff and e.undone_at is null and e.after ? 'endsOn'
    union all
    select p.created_at, 1, row_number() over (order by p.created_at, p.id), null, null, null, null, null, null,
           p.id, p.paid_on, round(p.amount_usd * 100)::integer,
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
        select min(x.d) into open_from from unnest(deal_from, deal_at) as x(d, given_at)
        where x.given_at > step.happened - interval '1 day';
        -- The days it names are its own from now on.
        select coalesce(array_agg(x.id order by x.i), '{}'), coalesce(array_agg(x.day order by x.i), '{}'),
               coalesce(array_agg(x.d order by x.i), '{}'), coalesce(array_agg(x.j order by x.i), '{}')
        into whose, paid_day, fell, joined
        from unnest(whose, paid_day, fell, joined) with ordinality as x(id, day, d, j, i)
        where not coalesce(x.j and x.d >= open_from and x.d >= step.covers_from and x.d < step.covers_until
          -- A sum that has no other day keeps them too.
          and exists (select 1 from unnest(whose, fell) as o(id, d) where o.id = x.id
                      and (o.d is null or o.d < step.covers_from or o.d >= step.covers_until)), false);
        -- And the ones right before them that were given in the deal and nobody paid for.
        joins_from := step.covers_from;
        takes := 0;
        -- In a deal the sum may come before «+1 month» or after it: the same five months as for days ahead.
        in_deal := case when open_from is null and step.covers_until > private.kyiv_today(step.happened)
          then 10 else 5 end;
        if not ahead_of_plan then
          for i in reverse cardinality(deal_from) .. 1 loop
            if deal_at[i] > step.happened - interval '1 day' and deal_until[i] >= joins_from then
              joins_from := least(joins_from, deal_from[i]);
            end if;
          end loop;
          select greatest(joins_from, step.paid_on, max(x.d) + 1) into joins_from
          from unnest(fell) as x(d) where x.d < step.covers_from;
          joins_from := least(joins_from, step.covers_from);
        end if;
        joins_cost := price * round((step.covers_from - joins_from) / 30.4375);
        if step.amount >= 2 * cost and ahead_of_plan and months > 1 then
          -- The window offers one month ahead: more of them were told by hand, for this very money.
          rest := step.amount - cost;
        elsif step.amount >= 2 * cost and (ahead_of_plan or (months < 12 and step.amount >= in_deal * price_then)) then
          -- Days the plan had are among those given.
          rest := greatest(0, step.amount - cost - greatest(0,
            unpaid - case when ahead_of_plan then 0 else cost end));
          if rest > 0 and step.amount >= 5 * price_then then
            joins_cost := least(joins_cost, step.amount - cost - rest);
            days_more := greatest(0, private.tariff_days_worth(joins_from, (cost + joins_cost + rest) / price)
                                     - (step.covers_until - joins_from));
          end if;
        end if;
        sums := sums || jsonb_build_object(step.payment::text, step.amount);
        worths := worths || jsonb_build_object(step.payment::text,
          case when step.amount >= 2 * cost then cost + case when days_more > 0 then joins_cost else 0 end + rest
               else step.amount end);
        if ahead_of_plan and months = 1 and step.amount < 5 * price_then and open_from is not null then
          -- The window offers the next month while days of the deal have no sum of their own: it is for those,
          -- as many months of them as it buys.
          -- A sum gives only the days that its money does not cover.
          select coalesce(jsonb_object_agg(o.id, o.spare), '{}'), coalesce(sum(o.spare), 0) into spares, takes
          from (select x.id, least(count(*) filter (where x.j and x.d >= open_from),
                       31 * greatest(0, round(count(*) / 30.4375)
                         - greatest(1, round((sums ->> x.id::text)::numeric / price))))::integer as spare
                from unnest(whose, fell, joined) as x(id, d, j) group by x.id) as o;
          room := greatest(1, round(step.amount / price)) * (step.covers_until - step.covers_from);
          if takes > room + 3 then
            takes := room;
          end if;
        end if;
        if takes > 0 then
          select array_agg(case when x.mine then step.payment else x.id end order by x.i),
                 array_agg(x.j and not x.mine order by x.i)
          into whose, joined
          from (select w.id, w.j, w.i, w.spare and row_number() over (partition by w.spare order by w.d desc) <= takes
                       as mine
                from (select v.*, coalesce(v.free and row_number() over (partition by v.id, v.free order by v.d desc)
                               <= (spares ->> v.id::text)::integer, false) as spare
                      from (select u.*, coalesce(u.j and u.d >= open_from, false) as free
                            from unnest(whose, fell, joined) with ordinality as u(id, d, j, i)) as v) as w) as x;
          worths := worths || jsonb_build_object(step.payment::text, step.amount);
          -- What it buys beside them still waits, a month at the most.
          joins_from := step.covers_until - case when room - takes <= 3 then 0
            else least(room - takes, step.covers_until - step.covers_from) end;
        end if;
        select whose || coalesce(array_agg(step.payment order by d), '{}'), paid_day || coalesce(array_agg(d order by d), '{}'),
               fell || coalesce(array_agg(case when d < coalesce(had, tariff.ends_on) then d end order by d), '{}'),
               joined || coalesce(array_agg(d < step.covers_from and days_more = 0 order by d), '{}')
        into whose, paid_day, fell, joined
        from (select joins_from + n as d
              from generate_series(0, step.covers_until - joins_from - 1) as n) as x;
        if days_more > 0 then
          -- After every named day, and nobody else's.
          first_day := greatest(date '3000-01-01', (select max(d) + 1 from unnest(paid_day) as x(d)));
          select whose || array_agg(step.payment), paid_day || array_agg(first_day + n order by n),
                 fell || array_agg(null::date), joined || array_agg(false)
          into whose, paid_day, fell, joined
          from generate_series(0, days_more - 1) as n;
        end if;
        last_sum := step.payment;
        last_sum_at := step.happened;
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
    -- Other terms and fewer days close the deal.
    if exchanged or (step.until < first_day and step.kind <> 'undone') or step.kind in ('ended_now', 'ended_today') then
      deal_from := '{}';
      deal_until := '{}';
      deal_at := '{}';
      last_sum := null;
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
        fell := coalesce(fell, '{}');
        if step.kind in ('granted', 'extended') and not step.promo then
          deal_from := deal_from || first_day;
          deal_until := deal_until || step.until;
          deal_at := deal_at || step.happened;
          -- Given right after the money and paid for by nobody else: days of the same sum. When the days it
          -- names were over by then, it is for the new ones alone.
          if last_sum is not null and last_sum_at > step.happened - interval '1 day' and room - given between 1 and 3660 then
            select bool_and(coalesce(x.d < private.kyiv_today(step.happened), false)),
                   bool_or(x.d = first_day + given - 1)
            into over, beside
            from unnest(whose, fell) as x(id, d) where x.id = last_sum;
          else
            over := false;
            beside := false;
          end if;
          if over then
            select coalesce(array_agg(x.id order by x.i), '{}'), coalesce(array_agg(x.day order by x.i), '{}'),
                   coalesce(array_agg(x.d order by x.i), '{}'), coalesce(array_agg(x.j order by x.i), '{}')
            into whose, paid_day, fell, joined
            from unnest(whose, paid_day, fell, joined) with ordinality as x(id, day, d, j, i)
            where x.id <> last_sum;
          end if;
          if over or beside then
            select whose || array_agg(last_sum), paid_day || array_agg(first_day + n order by n),
                   fell || array_agg(first_day + n order by n), joined || array_agg(true)
            into whose, paid_day, fell, joined
            from generate_series(given, room - 1) as n;
          end if;
        end if;
      end if;
    end if;
    fell := coalesce(fell, '{}');
    had := step.until;
    plan := coalesce(step.plan_code, plan);
    seats := coalesce(step.extra_seats, seats);
  end loop;

  return query
  select s.id,
         -- A price above the list is for the days it names; with more days beside them it is the price of all.
         floor(((case when s.joins then sums else worths end) ->> s.id::text)::numeric * s.unused / s.total)::integer,
         s.unused, s.ahead
  from (
    select x.id, count(*) as total, bool_or(x.j) as joins,
           (count(*) filter (where x.d is null or (x.d >= today and x.d < tariff.ends_on)))::integer as unused,
           coalesce(array_agg(x.d) filter (where x.d >= today and x.d < tariff.ends_on), '{}') as ahead
    from unnest(whose, fell, joined) as x(id, d, j) group by x.id) as s;
end;
$$;
revoke all on function private.tariff_payment_left(uuid) from public, anon, authenticated, service_role;
