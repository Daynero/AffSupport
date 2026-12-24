-- What is left of a payment an administrator recorded, when the person buys a dearer plan by card, is
-- counted from the days the payment is for (`tariff_payments.covers_from`, `covers_until`; 20270326110000).
--
-- Until now it was guessed from the history of the plan alone. A second year paid three weeks before the
-- plan was extended was taken for more money for the first year, and the part of that year that had gone by
-- was gone from the second one too.
--
-- * A payment without days is counted as before, to the cent.
-- * One with days is worth its unused days, and never less than before: the guess stays as the floor.
-- * It does not depend on `referral_settings.cash_open`: the days are kept with the switch off too.
--
-- Rollback: supabase/rollback/20270329_credit_by_the_days_paid_for.sql, before the one of 20270326.

-- 20270225200000, and the days a payment is for.
--
-- What of the plan is paid for and not used yet, by the money behind it: the invoices of the plan
-- in their order, the seats and storage bought until its last day, then the payments an
-- administrator recorded. Such a payment stands for its own term; days that another one already
-- stands for are not counted twice, its money is. One whose term is not known, or was cut since,
-- reaches as many months as its money is worth; five months' money or more on eleven months or more
-- is a year. Money that went back is not counted. Days of a code are in no row.
--
-- Of the days a payment is known to be for, unused are the ones ahead that the plan still has, and the
-- ones no administrator has given yet: those do not go by. The ones an administrator gave and took away
-- are neither, as before.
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
  -- The same for the days that were told.
  told_until date;
  told_covered date;
  ahead integer;
  unused integer;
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
           p.covers_from, p.covers_until,
           -- The furthest day an administrator has given since the money came.
           greatest(
             (select (e.after ->> 'endsOn')::date from public.space_tariff_events as e
              where e.tariff_id = p.tariff_id and e.created_at <= p.created_at and e.undone_at is null
                and e.after ? 'endsOn'
              order by e.created_at desc, e.id desc limit 1),
             (select max((e.after ->> 'endsOn')::date) from public.space_tariff_events as e
              where e.tariff_id = p.tariff_id and e.created_at > p.created_at and e.undone_at is null
                and e.kind in ('granted', 'extended', 'updated') and not (e.after ? 'promo')
                and (e.after ->> 'endsOn')::date > (e.before ->> 'endsOn')::date)) as given_until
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
    own := greatest(0, least(starts_on + span, tariff.ends_on) - greatest(starts_on, today));
    days := greatest(0, least(days_left, least(starts_on + span, tariff.ends_on) - greatest(starts_on, today, covered)));
    covered := greatest(covered, starts_on + span);
    days_left := days_left - days;
    cents := case when own > 0 then floor(src.amount::numeric * own / span)::integer else 0 end;

    unused := 0;
    if src.covers_until is not null then
      -- As above, no term begins before its money; money for days that were over by then is for those days.
      starts_on := case when src.paid_on < src.covers_until
        then greatest(src.covers_from, src.paid_on) else src.covers_from end;
      told_until := least(src.covers_until, src.given_until, tariff.ends_on);
      unused := greatest(0, told_until - greatest(starts_on, today))
        + greatest(0, src.covers_until - greatest(starts_on, coalesce(src.given_until, tariff.ends_on)));
      cents := greatest(cents, floor(src.amount::numeric * unused / (src.covers_until - starts_on))::integer);
      ahead := greatest(0, least(days_left, told_until - greatest(starts_on, today, covered, told_covered)));
      days := days + ahead;
      days_left := days_left - ahead;
      told_covered := greatest(told_covered, told_until);
    end if;
    continue when own = 0 and unused = 0;
    invoice_id := null;
    payment_id := src.id;
    of_term := days > 0;
    if not of_term then
      days := greatest(own, unused);
    end if;
    period_from := null;
    period_to := null;
    return next;
  end loop;
end;
$$;
revoke all on function private.billing_unused(uuid) from public, anon, authenticated;
