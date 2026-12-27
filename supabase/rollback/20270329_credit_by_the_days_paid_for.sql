-- Takes 20270329100000_credit_by_the_days_paid_for back: the body is the one of 20270225200000.
--
-- Nothing is stored by it, so nothing is lost: invoices that are paid keep what they took over, and an open
-- one keeps for a day the credit its person was shown. It goes before 20270326_referral_cash.sql, which
-- drops the days this function reads.

begin;
set local lock_timeout = '10s';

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

drop function private.tariff_payment_left(uuid);
drop function private.tariff_days_worth(date, numeric);

delete from supabase_migrations.schema_migrations where version = '20270329100000';
commit;
