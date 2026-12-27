-- 099 «Приведи друга» with money out (owner, 2026-12-24), part 2 of 4: the money.
--
-- * A payment for a year earns its share month by month (decision 6): one row per month, each with
--   its own hold. Only the months that begin before the anniversary of the first payment count.
-- * The rate is the referrer's: the common one, or a partner's own (decisions 4, 16). It is written
--   into every row, so a new rate changes the payments after it and nothing before.
-- * Money that went back takes its share with it, from the last month backwards. What was paid out by
--   then is a debt the next accruals pay off; nobody ever owes SOTY money.
-- * A payout carries its number, the network's fee as shown before the request, the sum that was sent
--   and the hash of the transfer (decisions 13, 14). A transfer is made by hand.

-- It changes tables people pay through: rather fail and be run again than hold everyone up behind one lock.
set lock_timeout = '100ms';

alter table public.referral_settings
  add column payout_fee_usd numeric(10, 2) not null default 3,
  add column payout_every_days smallint not null default 30,
  add column partner_cells integer not null default 1000,
  add constraint referral_settings_payout_fee_check check (payout_fee_usd between 0 and 50),
  add constraint referral_settings_payout_every_check check (payout_every_days between 0 and 366),
  add constraint referral_settings_partner_cells_check check (partner_cells between 0 and 100000);

-- ---------------------------------------------------------------------------------------------
-- Partners: a school or an author with their own rate.

create table private.referral_partners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active boolean not null default true,
  percent numeric(5, 2) not null default 20,
  months smallint not null default 12,
  -- Students' codes made in any 30 days. The owner raises it by hand.
  student_limit integer not null default 30,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referral_partners_percent_check check (percent > 0 and percent <= 50),
  constraint referral_partners_months_check check (months between 1 and 36),
  constraint referral_partners_limit_check check (student_limit between 0 and 10000)
);
alter table private.referral_partners enable row level security;
alter table private.referral_partners force row level security;
revoke all on table private.referral_partners from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- One namespace for every code there is: a person's own, a partner's public ones, a school's codes for
-- students, promo codes. A name is taken once and for ever, also after its code is gone.

-- As a code is shown: no spaces, capitals. The Cyrillic letters by name, for a database whose locale
-- does not know them.
create function private.code_norm(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(upper(regexp_replace(coalesce(p_code, ''), '[[:space:]]', '', 'g')),
                   'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя', 'АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ');
$$;

-- As a code looks: Cyrillic «А» is Latin «A», «О» is zero, «І» is one. Two codes that look the same are
-- one code, whatever keyboard they were typed on.
create function private.code_look(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(private.code_norm(p_code), 'АВСЕНКМРТХУЗОІOI', 'ABCEHKMPTXY30101');
$$;

create table private.code_names (
  look text primary key,
  created_at timestamptz not null default now()
);
alter table private.code_names enable row level security;
alter table private.code_names force row level security;
revoke all on table private.code_names from public, anon, authenticated;
insert into private.code_names (look)
select private.code_look(r.code) from public.referral_codes as r
union
select private.code_look(c.code) from public.promo_codes as c
on conflict do nothing;

-- The key of `code_names` is what makes a code unique; the functions only word the refusal.
create function private.claim_code_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.code_names (look) values (private.code_look(new.code));
  return new;
end;
$$;
create trigger referral_codes_claim_name after insert or update of code on public.referral_codes
  for each row execute function private.claim_code_name();
create trigger promo_codes_claim_name after insert or update of code on public.promo_codes
  for each row execute function private.claim_code_name();

-- A partner changes the public code; every one they had goes on bringing people (owner, 2026-12-24).
create table private.referral_public_codes (
  code text primary key,
  look text not null generated always as (private.code_look(code)) stored,
  user_id uuid not null references private.referral_partners(user_id) on delete cascade,
  is_current boolean not null default false,
  -- Switched off by an administrator: brings nobody and is not shown as the partner's code.
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint referral_public_codes_code_check check (
    char_length(code) between 4 and 24
    and translate(code, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ', '') = ''),
  constraint referral_public_codes_current_check check (active or not is_current)
);
create unique index referral_public_codes_look_idx on private.referral_public_codes (look);
create unique index referral_public_codes_current_idx on private.referral_public_codes (user_id) where is_current;
create index referral_public_codes_user_idx on private.referral_public_codes (user_id, created_at);
alter table private.referral_public_codes enable row level security;
alter table private.referral_public_codes force row level security;
revoke all on table private.referral_public_codes from public, anon, authenticated;
create trigger referral_public_codes_claim_name after insert or update of code on private.referral_public_codes
  for each row execute function private.claim_code_name();

create function private.referral_share(p_referrer uuid)
returns table (percent numeric, months integer)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p.percent, s.percent), coalesce(p.months::integer, s.months::integer)
  from public.referral_settings as s
  left join private.referral_partners as p on p.user_id = p_referrer and p.active and s.cash_open
  where s.id;
$$;

-- ---------------------------------------------------------------------------------------------
-- The parts of a share

alter table public.referral_accruals
  add column part smallint not null default 1,
  add column parts smallint not null default 1,
  -- When a refund made it smaller. A payment that went back whole voids it instead.
  add column cut_at timestamptz,
  -- The day the first part's month begins. Null, in the rows before this file: the day of the payment.
  add column paid_from date,
  -- A plan may be paid 1 100 days ahead, and what is added to it is paid up to its last day.
  add constraint referral_accruals_part_check check (part between 1 and parts and parts <= 1200);
drop index public.referral_accruals_payment_idx;
create unique index referral_accruals_part_idx on public.referral_accruals (payment_id, part);

-- One part of the share of a payment of which `p_kept` stayed. The parts add up to the share to the
-- cent, and money that went back is taken from the last part first.
create function private.referral_part(
  p_paid numeric, p_kept numeric, p_percent numeric, p_part integer, p_parts integer
)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select least(
    round(whole.usd * p_part / p_parts, 2) - round(whole.usd * (p_part - 1) / p_parts, 2),
    greatest(0, round(p_kept * p_percent / 100, 2) - round(whole.usd * (p_part - 1) / p_parts, 2)))
  from (select round(p_paid * p_percent / 100, 2) as usd) as whole;
$$;

-- The day the month of a part begins.
create function private.referral_part_day(p_from date, p_part integer)
returns date
language sql
immutable
set search_path = ''
as $$
  select (p_from + make_interval(months => p_part - 1))::date;
$$;

-- The months a term is paid for. A tail of up to three days is not a month of its own: it is the extra
-- days of a late payment, or the 31st that moved to the 28th.
create function private.referral_months_between(p_from date, p_until date, p_tail integer default 3)
returns integer
language sql
immutable
set search_path = ''
as $$
  select greatest(1, count(*))::integer from generate_series(1, 1200) as n
  where private.referral_part_day(p_from, n::integer) < p_until - p_tail;
$$;

-- The months the money of an invoice is for. What is added to a plan is paid up to its last day.
create function private.referral_months_paid(p_invoice uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case i.kind
    when 'plan' then i.months
    when 'adjust' then private.referral_months_between(private.kyiv_today(), t.ends_on)
    else 1 end
  from private.billing_invoices as i
  left join public.space_tariffs as t on t.id = i.tariff_id
  where i.id = p_invoice;
$$;

-- ---------------------------------------------------------------------------------------------
-- Who brought the person, and what the person gets for it

alter table public.referral_attributions
  add column source text not null default 'personal',
  add constraint referral_attributions_source_check check (source in ('personal', 'partner', 'student'));

alter table private.billing_invoices
  add column referral_code text,
  add constraint billing_invoices_referral_code_check
    check (referral_code is null or char_length(referral_code) between 4 and 24);

-- The days an administrator said a payment is for: from the first one to the last day of the plan they
-- reach. They are told once, with the money, and nothing that happens to the plan moves them. A payment by
-- card has the period of its invoice instead, and one written down before this file has none.
alter table public.tariff_payments
  add column covers_from date,
  add column covers_until date,
  add constraint tariff_payments_covers_check
    check ((covers_from is null) = (covers_until is null) and covers_until > covers_from);
-- «The same payment again» is the same sum on the same day for the same days, while it stands: one taken
-- back is written down again with its days put right, and two months may be paid for on one day.
drop index public.tariff_payments_once_idx;
create unique index tariff_payments_once_idx
  on public.tariff_payments (tariff_id, paid_on, amount_usd, covers_from) nulls not distinct
  where billing_payment_id is null and voided_at is null;

-- What a payment promised to whoever brought the payer, on the day it came: also the months outside of
-- the window, which a refund of an earlier payment may bring into it. Only while the switch is on.
create table private.referral_shares (
  payment_id uuid primary key references public.tariff_payments(id) on delete cascade,
  referrer_id uuid references auth.users(id) on delete set null,
  percent numeric(5, 2) not null,
  window_months integer not null,
  hold_days integer not null,
  parts integer not null,
  -- The day its first month began by what was known then.
  starts_on date not null
);
create index referral_shares_referrer_idx on private.referral_shares (referrer_id);
alter table private.referral_shares enable row level security;
alter table private.referral_shares force row level security;
revoke all on table private.referral_shares from public, anon, authenticated;

-- Where the days of a payment went, when they had not begun by the day a dearer plan took them over;
-- no row: they are where they were. Days that had begun stay as they were promised.
--
-- A plan with money of its own on top runs as long as it was bought for, and all of the money in it
-- works all that time. One that cost nothing more runs as long as the money in it lasts, and that may be
-- years: there each payment has its own stretch, in their order. That plan may be taken over in turn.
create function private.referral_moved_term(p_invoice uuid, p_payment uuid, p_from date)
returns table (starts_on date, ends_on date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  source uuid := p_invoice;
  hop record;
  low date;
  high date;
begin
  loop
    select o.id, o.period_from as took_on, coalesce(c.period_from, p_from) as was_from, c.period_to as was_until,
           coalesce((select n.period_to from private.billing_credits as n
                     where n.from_invoice = o.id and n.closed_at is null limit 1), o.period_to) - o.period_from as days,
           case when o.amount_cents = 0 and whole.cents > 0 then whole.ahead::numeric / whole.cents else 0 end as low,
           case when o.amount_cents = 0 and whole.cents > 0
             then (whole.ahead + c.cents)::numeric / whole.cents else 1 end as high
      into hop
    from private.billing_credits as c
    join private.billing_invoices as o on o.id = c.to_invoice
    cross join lateral (
      select q.cents, q.ahead from (
        select x.id, sum(x.cents) over () as cents,
               coalesce(sum(x.cents) over (order by began.day, x.created_at, x.id
                 rows between unbounded preceding and 1 preceding), 0) as ahead
        from private.billing_credits as x
        left join public.tariff_payments as p on p.id = x.from_payment
        cross join lateral (select coalesce(x.period_from, p.covers_from, p.paid_on) as day) as began
        where x.to_invoice = o.id and x.closed_at is null) as q
      where q.id = c.id) as whole
    where c.closed_at is null and (c.from_invoice = source or (source is null and c.from_payment = p_payment))
    limit 1;
    exit when not found or coalesce(low, hop.was_from) < hop.took_on;
    if low is null then
      low := hop.took_on + floor(hop.days * hop.low)::integer;
      high := hop.took_on + floor(hop.days * hop.high)::integer;
    else
      -- Its stretch of what was left of the plan that is taken over now.
      select hop.took_on + floor(hop.days * (hop.low + (hop.high - hop.low) * at.first))::integer,
             hop.took_on + floor(hop.days * (hop.low + (hop.high - hop.low) * at.last))::integer
        into low, high
      from (select (low - hop.took_on)::numeric / greatest(1, hop.was_until - hop.took_on) as first,
                   least(1, (high - hop.took_on)::numeric / greatest(1, hop.was_until - hop.took_on)) as last) as at;
    end if;
    source := hop.id;
  end loop;
  if low is not null then
    starts_on := low;
    ends_on := high;
    return next;
  end if;
end;
$$;

-- Where the months of every payment that stands are now. A refund and a dearer plan move them, and a later
-- one moves them back. What an administrator wrote down is for the days they said.
--
-- `window_from` is the day the window would open if this payment were the first. A term paid in its
-- first three days opens it on the term's own day, or the thirteenth month would fit in.
create function private.referral_terms(p_payer uuid)
returns table (
  payment_id uuid, of_plan boolean, starts_on date, window_from date, parts integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with live as (
    select p.id, p.paid_on, i.id as invoice_id, i.period_from, i.period_to,
           coalesce(i.kind, 'plan') = 'plan' as of_plan, s.parts,
           coalesce(p.covers_from, s.starts_on) as starts_on, coalesce(p.covers_from, p.paid_on) as own_from
    from public.tariff_payments as p
    left join private.referral_shares as s on s.payment_id = p.id
    left join private.billing_payments as b on b.id = p.billing_payment_id
    left join private.billing_invoices as i on i.id = b.invoice_id
    where p.payer_id = p_payer and p.voided_at is null
  )
  select p.id, p.of_plan, coalesce(m.starts_on, at.starts_on), coalesce(m.starts_on, at.window_from),
         case when m.starts_on is not null then private.referral_months_between(m.starts_on, m.ends_on, 15)
              else p.parts end
  from live as p
  left join lateral private.referral_moved_term(p.invoice_id, p.id, p.own_from) as m on p.of_plan
  cross join lateral (
    select case when p.of_plan and (p.period_to > p.period_from or p.starts_on is null)
                  then greatest(p.paid_on, p.period_from)
                else coalesce(p.starts_on, p.paid_on) end as starts_on,
           case when p.of_plan and (p.period_to > p.period_from or p.starts_on is null)
                  then coalesce(p.period_from, p.paid_on)
                else coalesce(p.starts_on, p.paid_on) end as window_from) as at;
$$;

-- The day the first plan somebody paid for begins; null: they have paid for none. A pack of cells and
-- what is added to a plan are not a payment for one (decision 3). What an administrator records is.
-- Until the switch is on, it is the day of the first payment of any kind, as before.
create function private.plan_paid_since(p_user uuid, p_except uuid default null)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.referral_cash_open() then (
      select min(t.window_from) from private.referral_terms(p_user) as t
      where t.of_plan and t.payment_id is distinct from p_except)
    else (
      select min(p.paid_on) from public.tariff_payments as p
      where p.payer_id = p_user and p.voided_at is null and p.id is distinct from p_except) end;
$$;

-- Makes the parts what they should be by now, whatever happened and in whatever order: of a payment
-- that has just come, and of every other one it, a refund or a change of the plan has moved. A payment
-- that was taken back is not looked at, so nothing of it comes alive. The caller has locked the payer.
--
-- A part that is not due any more goes while it is only a promise. One whose hold is over was money
-- already: it is taken back in sight, as a refund does, and what was paid out of it is a debt.
--
-- A month is counted from the day it begins, not from the day it was paid: a year paid ahead, or the
-- thirteenth month paid three days early, is past the window. A plan that began on the 31st goes on from
-- the 28th, so its month within three days of the anniversary is the next year's. The switch does not
-- matter here: only what was promised while it was on has a share.
create function private.referral_lay_parts(p_payer uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  with terms as materialized (
    select t.*, min(t.window_from) filter (where t.of_plan) over () as first_from
    from private.referral_terms(p_payer) as t
  ), due as materialized (
    select t.payment_id, s.referrer_id, s.percent, s.hold_days, p.paid_on, t.parts, t.starts_on, n::integer as part,
           private.referral_part(p.amount_usd, stayed.usd, s.percent, n::integer, t.parts) as usd,
           private.referral_part(p.amount_usd, p.amount_usd, s.percent, n::integer, t.parts) as whole_usd
    from terms as t
    join private.referral_shares as s on s.payment_id = t.payment_id
    join public.tariff_payments as p on p.id = t.payment_id
    left join private.billing_payments as b on b.id = p.billing_payment_id
    left join private.billing_invoices as i on i.id = b.invoice_id
    cross join lateral (
      select case when b.id is null or i.amount_cents - private.billing_bonus_held(i.id) <= (
        select coalesce(sum(o.kept_cents), 0) from private.billing_payments as o
        where o.invoice_id = i.id and o.currency = 'USD')
        then p.amount_usd else least(p.amount_usd, b.kept_cents / 100.0) end as usd
    ) as stayed
    cross join lateral generate_series(1, t.parts) as n
    where s.referrer_id is not null
      and private.referral_part_day(t.starts_on, n::integer)
          <= (least(t.first_from, t.starts_on) + make_interval(months => s.window_months))::date
             - case when t.of_plan then 4 else 1 end
  ), late as (
    select a.id, private.kyiv_today() >= a.confirm_after as ripe
    from public.referral_accruals as a
    join private.referral_shares as s on s.payment_id = a.payment_id and s.referrer_id is not null
    join terms as t on t.payment_id = a.payment_id
    where a.voided_at is null
      and not exists (select 1 from due as d where d.payment_id = a.payment_id and d.part = a.part)
  ), dropped as (
    delete from public.referral_accruals as a using late where a.id = late.id and not late.ripe
  ), taken as (
    update public.referral_accruals as a set voided_at = now() from late where a.id = late.id and late.ripe
  )
  insert into public.referral_accruals as a (
    payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after, part, parts, paid_from, cut_at
  )
  select d.payment_id, d.referrer_id, p_payer, d.percent, d.usd,
         -- The hold guards the money: it does not begin before the money came.
         greatest(private.referral_part_day(d.starts_on, d.part), d.paid_on) + d.hold_days, d.part, d.parts, d.starts_on,
         case when d.usd < d.whole_usd then clock_timestamp() end
  from due as d
  on conflict (payment_id, part) do update
     set amount_usd = excluded.amount_usd, parts = excluded.parts, paid_from = excluded.paid_from,
         -- The hold moves with the month and stays as long as it was.
         confirm_after = private.referral_part_day(excluded.paid_from, a.part)
           + (a.confirm_after - private.referral_part_day(a.paid_from, a.part)),
         cut_at = case when excluded.cut_at is not null then coalesce(a.cut_at, excluded.cut_at) end,
         voided_at = null
   where a.voided_at is not null
      or (a.amount_usd, a.parts, a.paid_from) is distinct from (excluded.amount_usd, excluded.parts, excluded.paid_from);
$$;

-- ---------------------------------------------------------------------------------------------
-- The days a payment is for, as they are offered to the administrator who writes it down

-- `p_ends_on` and `p_changed` are what is about to be saved together with the money: the last day of the
-- plan, and whether the plan or its seats are other ones. No tariff: one that is being given.
--   Days are given or added: those days.
--   Only the plan or the seats are other ones: from today to the last day.
--   Nothing is changed: the days of the payment that has just been taken back; or the last days that were
--   given, when nobody has paid for them; or the month after everything that is paid.
create function private.tariff_payment_days(
  p_tariff uuid, p_ends_on date default null, p_changed boolean default false
)
returns table (covers_from date, covers_until date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  tariff public.space_tariffs%rowtype;
  given record;
  reopened timestamptz;
  goes_on date;
  last_day date;
begin
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  if tariff.id is null then
    covers_from := today;
    covers_until := p_ends_on;
    if covers_until > covers_from then return next; end if;
    return;
  end if;
  -- As an extension does: a plan that is over by more than its three extra days goes on from today.
  goes_on := case when tariff.revoked_at is not null or tariff.ends_on + 3 < today then today else tariff.ends_on end;
  if p_ends_on > tariff.ends_on and p_ends_on > goes_on then
    covers_from := goes_on;
    covers_until := p_ends_on;
    return next;
    return;
  end if;
  last_day := least(tariff.ends_on, p_ends_on);
  if p_changed and last_day > today then
    covers_from := today;
    covers_until := last_day;
    return next;
    return;
  end if;

  -- Taken back, and neither written down again nor followed by another last day of the plan.
  select p.covers_from, p.covers_until into covers_from, covers_until
  from public.tariff_payments as p
  where p.tariff_id = tariff.id and p.voided_at is not null and p.covers_from is not null
    and not exists (
      select 1 from public.tariff_payments as x
      where x.tariff_id = p.tariff_id and x.voided_at is null and x.created_at > p.voided_at
        and x.covers_from < p.covers_until and x.covers_until > p.covers_from)
    and not exists (
      select 1 from public.space_tariff_events as e
      where e.tariff_id = p.tariff_id and e.created_at > p.voided_at
        and e.after ->> 'endsOn' <> e.before ->> 'endsOn')
  order by p.voided_at desc, p.created_at desc
  limit 1;
  if last_day < tariff.ends_on then
    -- Fewer days are being saved with it.
    covers_until := least(covers_until, last_day);
  end if;
  if covers_until > covers_from then
    return next;
    return;
  end if;

  -- A plan taken away and given again starts anew: what was paid before that is not for its days now.
  select coalesce(max(e.created_at), '-infinity') into reopened
  from public.space_tariff_events as e
  where e.tariff_id = tariff.id and e.undone_at is null and e.kind <> 'undone'
    and e.before ->> 'revokedAt' is not null and e.after ->> 'revokedAt' is null;

  -- What gave the plan its last days. A code gives days nobody pays for, and a payment by card its own.
  -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
  select e.kind, e.created_at, (e.after ->> 'endsOn')::date as until, had.day as had into given
  from public.space_tariff_events as e
  cross join lateral (
    select coalesce(e.before ->> 'endsOn', (
      select x.after ->> 'endsOn' from public.space_tariff_events as x
      where x.tariff_id = e.tariff_id and x.after ? 'endsOn' and (x.created_at, x.id) < (e.created_at, e.id)
      order by x.created_at desc, x.id desc
      limit 1))::date as day) as had
  where e.tariff_id = tariff.id and e.undone_at is null and not (e.after ? 'promo')
    and e.kind in ('granted', 'extended', 'updated', 'paid', 'switched')
    and ((e.after ->> 'endsOn')::date > coalesce(had.day, '-infinity') or e.created_at = reopened)
  order by e.created_at desc, e.id desc
  limit 1;
  if given.kind in ('granted', 'extended', 'updated') then
    covers_from := private.kyiv_today(given.created_at);
    if given.created_at > reopened and given.had + 3 >= covers_from then
      covers_from := given.had;
    end if;
    covers_until := least(given.until, last_day);
    if covers_until > covers_from and not exists (
      select 1 from public.tariff_payments as p
      where p.tariff_id = tariff.id and p.voided_at is null and p.billing_payment_id is null
        and p.created_at >= reopened
        and case when p.covers_from is null
              -- Written down before the days were kept: for what had been given by then.
              then p.created_at >= given.created_at
              else p.covers_from < tariff_payment_days.covers_until
               and p.covers_until > tariff_payment_days.covers_from end
    ) then
      return next;
      return;
    end if;
  end if;

  if last_day < tariff.ends_on then
    goes_on := greatest(last_day, today);
  end if;
  select greatest(goes_on, max(p.covers_until)) into covers_from
  from public.tariff_payments as p
  where p.tariff_id = tariff.id and p.voided_at is null and p.created_at >= reopened;
  covers_until := (covers_from + interval '1 month')::date;
  return next;
end;
$$;

-- The same for the page, and the payments for the days that are about to go: the plan is to end on
-- `p_ends_on` instead of a later day. Ended today, it will not reach the days paid ahead either. Nothing
-- about those payments changes by itself.
create function public.admin_tariff_payment_days(
  p_tariff uuid default null, p_ends_on date default null, p_changed boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return jsonb_build_object(
    'days', (select jsonb_build_object('from', d.covers_from::text, 'until', d.covers_until::text)
             from private.tariff_payment_days(p_tariff, p_ends_on, coalesce(p_changed, false)) as d),
    'paid', coalesce((
      select jsonb_agg(jsonb_build_object('amountUsd', p.amount_usd, 'from', p.covers_from::text,
                                          'until', p.covers_until::text) order by p.covers_from, p.created_at)
      from public.space_tariffs as t
      join public.tariff_payments as p on p.tariff_id = t.id and p.voided_at is null
      where t.id = p_tariff and p.covers_until > p_ends_on
        and (p.covers_from < t.ends_on or p_ends_on <= private.kyiv_today())), '[]'::jsonb));
end;
$$;

-- Whose code it is, as the owner has it written: a person's own one, or any of a partner's public ones.
create function private.referral_code_owner(p_code text)
returns table (user_id uuid, source text, code text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.user_id, 'personal', r.code from public.referral_codes as r where r.code = private.code_look(p_code)
  union all
  select c.user_id, 'partner', c.code from private.referral_public_codes as c
  join private.referral_partners as p on p.user_id = c.user_id and p.active
  where c.look = private.code_look(p_code) and c.active
  limit 1;
$$;

-- Why a code cannot be taken with this person's payment. Null: it can. Decision 3: with the first
-- payment for a plan and never later.
create function private.referral_code_refusal(p_user uuid, p_code text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when owner.user_id is null then 'PROMO_NOT_FOUND'
    when owner.user_id = p_user then 'REFERRAL_SELF'
    when exists (select 1 from public.referral_attributions as a where a.referred_id = p_user)
      then 'REFERRAL_ALREADY_BOUND'
    when private.plan_paid_since(p_user) is not null then 'REFERRAL_NOT_FIRST'
    when exists (select 1 from public.referral_attributions as a
                 where a.referred_id = owner.user_id and a.referrer_id = p_user) then 'REFERRAL_MUTUAL'
  end
  from (select 1) as one
  left join private.referral_code_owner(p_code) as owner on true;
$$;

-- The code that came with the invoice binds when the money does. It never stops a payment: a code
-- that stopped fitting meanwhile is passed over. One that was taken binds even if the program was
-- switched off since. Whose code it was is in the attribution; the source keeps only its kind.
create function private.referral_bind_paid(p_invoice uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv private.billing_invoices%rowtype;
  owner record;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice;
  if inv.kind <> 'plan' or inv.user_id is null or inv.referral_code is null
     or private.referral_code_refusal(inv.user_id, inv.referral_code) is not null then
    return;
  end if;
  select * into owner from private.referral_code_owner(inv.referral_code);
  insert into public.referral_attributions (referred_id, referrer_id, code, source)
  values (inv.user_id, owner.user_id, owner.code, owner.source)
  on conflict do nothing;
  insert into public.acquisition_sources (user_id, kind, value)
  values (inv.user_id, 'ref', owner.source)
  on conflict (user_id) do nothing;
end;
$$;

-- What the person who was brought gets, in this one place (decisions 5, 17). Called by their first
-- payment; to give a partner's cells at once instead, call it where the code is taken.
create function private.referral_give_welcome(p_user uuid, p_source text, p_plan_cells integer, p_on date)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.referral_settings%rowtype;
begin
  select * into settings from public.referral_settings as s where s.id;
  if p_source = 'personal' and settings.bonus_days > 0 and p_plan_cells is not null then
    -- One plan's worth more every day for a while, once.
    insert into private.ai_credit_boosts (user_id, extra_daily, starts_on, ends_on, reason)
    values (p_user, p_plan_cells, p_on, p_on + settings.bonus_days, 'referral')
    on conflict do nothing;
    return found;
  end if;
  if p_source = 'partner' and settings.partner_cells > 0 then
    return private.ai_grant_bonus_cells(p_user, settings.partner_cells, 'partner', null, 'partner') is not null;
  end if;
  return false;
end;
$$;

-- The payment it came with went back whole, or was taken back. Cells already spent are spent. A welcome
-- that is over stays written down: it was given, and the next first payment brings no other.
create function private.referral_take_welcome(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.ai_credit_boosts as b
   where b.user_id = p_user and b.reason = 'referral' and b.ends_on > private.kyiv_today();
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  delete from private.ai_credit_bonuses as b
   where b.user_id = p_user and b.source = 'partner'
     and (b.expires_on is null or b.expires_on >= private.kyiv_today())
     and not exists (select 1 from private.ai_credit_bonus_uses as u where u.bonus_id = b.id);
  update private.ai_credit_bonuses as b
     -- Past its day too: a spend that comes back later does not bring the cells back with it.
     set amount = used.amount, expires_on = private.kyiv_today() - 1
    from (select u.bonus_id, sum(u.amount)::integer as amount
          from private.ai_credit_bonus_uses as u where u.user_id = p_user group by u.bonus_id) as used
   where used.bonus_id = b.id and b.user_id = p_user and b.source = 'partner'
     and (b.expires_on is null or b.expires_on >= private.kyiv_today());
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 20270225200000, and the share comes in parts at the referrer's own rate.

drop function private.record_tariff_payment(uuid, numeric, date, text, uuid, uuid);
create or replace function private.record_tariff_payment(
  p_tariff uuid,
  p_amount numeric,
  p_paid_on date,
  p_note text,
  p_actor uuid,
  p_billing_payment uuid,
  -- How many months the money is for: the share comes in as many parts. Null: one.
  p_months integer default null,
  -- The day those months begin, when it is not the day the money came: a plan paid ahead.
  p_from date default null,
  -- The money is for the days from `p_from` to this one: an administrator said so. Both are kept.
  p_until date default null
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
  cash boolean := private.referral_cash_open();
  first_plan boolean;
  first_from date;
  share record;
  accrual record;
  boost_given boolean := false;
  known boolean := false;
begin
  if p_tariff is null or p_amount is null or p_paid_on is null
     or p_amount <= 0 or p_amount > 1000000
     or p_paid_on > today + 1 or p_paid_on < today - 800
     or p_months not between 1 and 40
     or (p_until is not null and (p_from is null or p_until <= p_from or p_until > p_from + 36600
                                  or p_from < today - 3660 or p_from > today + 36600))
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

  if p_billing_payment is null then
    -- Money a purchase has taken stands in that purchase. The same sum of the same day, or for the same
    -- days, is that money again: it is not counted once more. With another day and other days it may be
    -- other money as well; there the window warns before it is written down.
    select x.* into payment from public.tariff_payments as x
    where x.tariff_id = tariff.id and x.billing_payment_id is null and x.amount_usd = amount
      and (x.paid_on = p_paid_on or (x.covers_from = p_from and x.covers_until = p_until))
      and exists (select 1 from private.billing_credits as c where c.from_payment = x.id and c.closed_at is null)
    order by x.created_at
    limit 1;
    known := found;
  end if;
  -- No target: both «the administrator recorded it twice» and «the provider told of it twice».
  if not known then
    insert into public.tariff_payments (
      tariff_id, payer_id, amount_usd, paid_on, note, created_by, billing_payment_id, covers_from, covers_until
    )
    select tariff.id, payer, amount, p_paid_on, nullif(btrim(p_note), ''), p_actor, p_billing_payment,
           case when p_until is not null then p_from end, p_until
    -- Until the switch is on, the same sum on the same day is the same payment, as before.
    where cash or p_billing_payment is not null or not exists (
      select 1 from public.tariff_payments as x
      where x.tariff_id = tariff.id and x.paid_on = p_paid_on and x.amount_usd = amount
        and x.billing_payment_id is null)
    on conflict do nothing
    returning * into payment;
  end if;
  if known or payment.id is null then
    -- The same payment again: the first one stands, nothing is accrued twice.
    if known then
      null;
    elsif p_billing_payment is null then
      select * into payment from public.tariff_payments as x
      where x.tariff_id = tariff.id and x.paid_on = p_paid_on and x.amount_usd = amount
        and x.billing_payment_id is null
        and (not cash or (x.voided_at is null
          and x.covers_from is not distinct from case when p_until is not null then p_from end))
      order by x.voided_at desc nulls first, x.created_at
      limit 1;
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
  select null::uuid as id, null::numeric as amount_usd, null::numeric as percent,
         null::date as confirm_after, 0 as parts into accrual;
  if payer is not null then
    select * into attribution from public.referral_attributions as a where a.referred_id = payer;
    first_from := private.plan_paid_since(payer, payment.id);
    first_plan := first_from is null and (not cash or p_billing_payment is null or exists (
      select 1 from private.billing_payments as b join private.billing_invoices as i on i.id = b.invoice_id
      where b.id = p_billing_payment and i.kind = 'plan'));

    if attribution.referred_id is not null then
      if first_plan then
        boost_given := private.referral_give_welcome(payer, attribution.source, plan.cells_per_seat, p_paid_on);
      end if;
      -- Every month that begins inside the window earns the referrer a share, at the rate of the day
      -- the money came.
      if settings.accruals_enabled and attribution.referrer_id is not null then
        select * into share from private.referral_share(attribution.referrer_id);
        if cash then
          insert into private.referral_shares (
            payment_id, referrer_id, percent, window_months, hold_days, parts, starts_on
          ) values (
            payment.id, attribution.referrer_id, share.percent, share.months, settings.hold_days,
            -- Days given on top of whole months are not a month of their own.
            case when p_until is not null then private.referral_months_between(p_from, p_until, 15)
                 else coalesce(p_months, 1) end,
            case when p_until is not null then p_from
                 else greatest(p_paid_on, coalesce(p_from, p_paid_on)) end
          );
        elsif p_paid_on <= (least(coalesce(first_from, p_paid_on), p_paid_on)
                            + make_interval(months => share.months))::date then
          -- Until the switch is on, a payment is one share on the day it came, as before.
          insert into public.referral_accruals (
            payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after, paid_from
          ) values (
            payment.id, attribution.referrer_id, payer, share.percent,
            round(amount * share.percent / 100, 2), p_paid_on + settings.hold_days, p_paid_on
          );
        end if;
      end if;
      if cash then
        -- Also without a share of its own: it may have opened the window of the others.
        perform private.referral_lay_parts(payer);
      end if;
      if settings.accruals_enabled and attribution.referrer_id is not null then
        select (array_agg(a.id order by a.part))[1] as id, sum(a.amount_usd) as amount_usd,
               max(a.percent) as percent, min(a.confirm_after) as confirm_after, count(*)::integer as parts
          into accrual
        from public.referral_accruals as a where a.payment_id = payment.id;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'payment', jsonb_build_object('id', payment.id, 'tariffId', payment.tariff_id,
      'amountUsd', payment.amount_usd, 'paidOn', payment.paid_on::text, 'note', payment.note),
    'accrual', case when accrual.id is null then null else jsonb_build_object(
      'id', accrual.id, 'amountUsd', accrual.amount_usd, 'percent', accrual.percent,
      'confirmAfter', accrual.confirm_after::text, 'parts', accrual.parts) end,
    'boostGranted', boost_given
  );
end;
$$;

drop function public.admin_record_tariff_payment(uuid, numeric, date, text);
create or replace function public.admin_record_tariff_payment(
  p_tariff uuid,
  p_amount numeric,
  p_paid_on date,
  p_note text default null,
  -- The days the money is for. Neither: those the server would offer now, when nothing is being changed.
  p_from date default null,
  p_until date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
begin
  if p_from is null and p_until is null then
    -- Sent twice, it is for the days it was for the first time.
    select p.covers_from, p.covers_until into p_from, p_until
    from public.tariff_payments as p
    where p.tariff_id = p_tariff and p.paid_on = p_paid_on and p.amount_usd = round(p_amount, 2)
      and p.billing_payment_id is null and p.voided_at is null
    order by p.created_at desc
    limit 1;
    if not found then
      select d.covers_from, d.covers_until into p_from, p_until
      from private.tariff_payment_days(p_tariff) as d;
    end if;
  elsif p_from is null or p_until is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_amount > 100000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return private.record_tariff_payment(p_tariff, p_amount, p_paid_on, p_note, actor, null, null, p_from, p_until);
end;
$$;

-- The purchase a recorded payment is a part of by now: the first one that took it over, how much of it was
-- taken, and how many days of the plan that is paid for last stand on it and have not gone by. No row: it
-- is in none, and what is left of it is counted on its own. Days an administrator has cut off since
-- count as these ones, so nobody is told to cut them off twice.
create function private.payment_in_purchase(p_payment uuid)
returns table (invoice_id uuid, cents integer, days integer)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive hop as (
    select c.to_invoice, c.cents::numeric as cents, 1 as step
    from private.billing_credits as c where c.from_payment = p_payment and c.closed_at is null
    union all
    -- That purchase was taken over in its turn, and its part of this money with it.
    select c.to_invoice, c.cents * least(1, hop.cents / nullif(private.billing_nominal(c.from_invoice), 0)), hop.step + 1
    from hop join private.billing_credits as c on c.from_invoice = hop.to_invoice and c.closed_at is null
    where hop.step < 100
  ), first_one as (
    select hop.* from hop order by hop.step limit 1
  ), last_one as (
    select hop.* from hop order by hop.step desc limit 1
  )
  select f.to_invoice, f.cents::integer,
         greatest(0, coalesce(least(
           round((i.period_to - i.period_from) * l.cents / nullif(private.billing_nominal(i.id), 0))::integer
             - greatest(0, sold.until - t.ends_on),
           least(i.period_to, t.ends_on) - greatest(i.period_from, private.kyiv_today())), 0))
  from first_one as f
  cross join last_one as l
  join private.billing_invoices as i on i.id = l.to_invoice
  left join public.space_tariffs as t on t.id = i.tariff_id and t.revoked_at is null
  -- The last day the purchases of this plan that stand were sold to.
  left join lateral (
    select max(x.period_to) as until from private.billing_invoices as x
    where x.tariff_id = i.tariff_id and x.kind = 'plan' and x.given_at is not null and x.status <> 'refunded') as sold
    on true;
$$;

-- 20270225200000, and the payments after the one taken back are looked at again. Money that is a part of a
-- purchase by card stays: its days were sold with it. The welcome goes with the only payment for a plan.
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
  -- As a purchase does: the person, then the plan. One that is going on takes the money first, or not at all.
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || p.payer_id::text, 717))
  from public.tariff_payments as p where p.id = p_payment;
  perform 1 from public.space_tariffs as t
  where t.id = (select p.tariff_id from public.tariff_payments as p where p.id = p_payment) for update;
  if exists (select 1 from public.tariff_payments as p
             where p.id = p_payment and p.billing_payment_id is not null) then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.tariff_payments as p
             join private.billing_credits as c on c.from_payment = p.id and c.closed_at is null
             where p.id = p_payment and p.voided_at is null) then
    raise exception 'PAYMENT_IN_PURCHASE' using errcode = 'P0001';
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
  if payment.payer_id is not null and private.plan_paid_since(payment.payer_id) is null then
    perform private.referral_take_welcome(payment.payer_id);
  end if;
  -- What was paid after it may be the first now.
  perform private.referral_lay_parts(payment.payer_id);
  return jsonb_build_object('id', payment.id, 'voidedAt', to_jsonb(payment.voided_at),
                            'accrualVoided', voided_rows > 0);
end;
$$;

-- The payments of a plan, for the window that changes it: the sum, its days, the purchase that took it over,
-- and what goes when it is taken back: the share of whoever brought the payer, with the part of it that was
-- paid out or asked for by now, and the welcome.
create function public.admin_tariff_payments(p_tariff uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id,
      'amountUsd', p.amount_usd,
      'paidOn', p.paid_on::text,
      'from', term.starts_on::text,
      'until', term.ends_on::text,
      'online', p.billing_payment_id is not null,
      'voided', p.voided_at is not null,
      'purchase', (
        select jsonb_build_object('on', private.kyiv_today(i.paid_at)::text, 'creditUsd', b.cents / 100.0, 'days', b.days)
        from private.payment_in_purchase(p.id) as b join private.billing_invoices as i on i.id = b.invoice_id),
      'share', case when share.usd > 0 then jsonb_build_object(
        'name', coalesce(nullif(btrim(share.name), ''), share.email), 'amountUsd', share.usd,
        'paidOutUsd', greatest(0, share.ripe - greatest(0, private.billing_bonus_balance(share.referrer_id)) / 100.0)) end,
      'welcome', p.voided_at is null and p.billing_payment_id is null
        and private.plan_paid_since(p.payer_id, p.id) is null and (
          exists (select 1 from private.ai_credit_boosts as g
                  where g.user_id = p.payer_id and g.reason = 'referral' and g.ends_on > today)
          or exists (select 1 from private.ai_credit_bonuses as g
                     where g.user_id = p.payer_id and g.source = 'partner' and g.expires_on >= today
                       and g.amount > (select coalesce(sum(u.amount), 0) from private.ai_credit_bonus_uses as u
                                       where u.bonus_id = g.id)))
      ) order by p.created_at desc, p.id)
    from public.tariff_payments as p
    left join private.billing_payments as b on b.id = p.billing_payment_id
    left join private.billing_invoices as i on i.id = b.invoice_id
    left join lateral (
      select d.starts_on, d.ends_on from (select
        case when p.billing_payment_id is null then p.covers_from else i.period_from end as starts_on,
        case when p.billing_payment_id is null then p.covers_until else i.period_to end as ends_on) as d
      where d.ends_on > d.starts_on) as term on true
    left join lateral (
      select a.referrer_id, u.email, r.display_name as name, sum(a.amount_usd) as usd,
             coalesce(sum(a.amount_usd) filter (where today >= a.confirm_after), 0) as ripe
      from public.referral_accruals as a
      left join auth.users as u on u.id = a.referrer_id
      left join public.profiles as r on r.id = a.referrer_id
      where a.payment_id = p.id and a.voided_at is null
      group by a.referrer_id, u.email, r.display_name) as share on true
    where p.tariff_id = p_tariff), '[]'::jsonb);
end;
$$;

-- The share follows the money that stayed: down from the last month with a partial return, up again
-- when a dispute is won. A second payment that went back changes nothing, the invoice is still covered.
create or replace function private.billing_fit_accruals(p_invoice uuid, p_covered boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.referral_accruals as a
     set amount_usd = private.referral_part(p.amount_usd, stayed.usd, a.percent, a.part, a.parts),
         cut_at = case when private.referral_part(p.amount_usd, stayed.usd, a.percent, a.part, a.parts)
                            < private.referral_part(p.amount_usd, p.amount_usd, a.percent, a.part, a.parts)
                       then coalesce(a.cut_at, clock_timestamp()) end
    from public.tariff_payments as p
    join private.billing_payments as b on b.id = p.billing_payment_id
    cross join lateral (
      select case when p_covered then p.amount_usd else least(p.amount_usd, b.kept_cents / 100.0) end as usd
    ) as stayed
   where b.invoice_id = p_invoice and a.payment_id = p.id and a.voided_at is null;
$$;

-- 20270225200000, and the code of the invoice binds before the first payment is written down.
create or replace function private.billing_settle(p_invoice uuid)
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
    perform private.referral_lay_parts(inv.user_id);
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
    -- The welcome came with the first payment for a plan and goes with it.
    if inv.user_id is not null and private.plan_paid_since(inv.user_id) is null then
      perform private.referral_take_welcome(inv.user_id);
    end if;
    -- What was paid after it takes its place, and its months with it.
    perform private.referral_lay_parts(inv.user_id);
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
  perform private.referral_bind_paid(inv.id);
  for pay in
    select p.id, p.kept_cents as net from private.billing_payments as p
    where p.invoice_id = inv.id and p.currency = 'USD' and p.kept_cents > 0 order by p.created_at, p.id
  loop
    part := least(rest, pay.net);
    exit when part <= 0;
    perform private.record_tariff_payment(
      inv.tariff_id, part / 100.0, private.kyiv_today(), 'billing ' || inv.id::text, null, pay.id,
      private.referral_months_paid(inv.id), inv.period_from);
    rest := rest - part;
  end loop;
  -- Also when nothing was due: the days it took over have moved.
  perform private.referral_lay_parts(inv.user_id);
  perform private.billing_log(inv.id, 'granted', 'done', null, received);
  return 'paid';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Payouts

create sequence private.referral_payout_number start with 1001;
revoke all on sequence private.referral_payout_number from public, anon, authenticated;

alter table public.referral_requests
  add column number bigint,
  add column fee_usd numeric(10, 2),
  add column sent_usd numeric(10, 2),
  add column tx_hash text,
  add constraint referral_requests_fee_check check (fee_usd is null or (fee_usd >= 0 and fee_usd < amount_usd)),
  add constraint referral_requests_sent_check check (sent_usd is null or (sent_usd > 0 and sent_usd <= amount_usd)),
  add constraint referral_requests_hash_check check (tx_hash is null or tx_hash ~ '^[0-9a-f]{64}$');
update public.referral_requests as r
   set number = nextval('private.referral_payout_number') where r.kind = 'usdt';
create unique index referral_requests_number_idx on public.referral_requests (number);
create unique index referral_requests_hash_idx on public.referral_requests (tx_hash);

-- A TRON address carries its own check: four bytes of the double SHA-256 of the rest. One wrong
-- letter would send the money where nobody can return it from.
create function private.tron_address_valid(p_address text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  alphabet constant text := '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  number numeric := 0;
  raw bytea := ''::bytea;
begin
  if p_address is null or p_address !~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then
    return false;
  end if;
  for i in 1..34 loop
    number := number * 58 + position(substr(p_address, i, 1) in alphabet) - 1;
  end loop;
  for i in 1..25 loop
    raw := set_byte('\x00'::bytea, 0, mod(number, 256)::integer) || raw;
    number := div(number, 256);
  end loop;
  return number = 0 and get_byte(raw, 0) = 65
    and substr(sha256(sha256(substr(raw, 1, 21))), 1, 4) = substr(raw, 22, 4);
end;
$$;

-- The first day the next payout can be asked for. Null: there was none, or it was turned down.
create function private.referral_next_payout_on(p_user uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select max(private.kyiv_today(r.requested_at)) + (select s.payout_every_days::integer from public.referral_settings as s where s.id)
  from public.referral_requests as r
  where r.user_id = p_user and r.kind = 'usdt' and r.status in ('requested', 'done');
$$;

drop function public.request_referral_payout(text);
-- 20270202200000, and: the fee is written into the request as the person saw it, the address is
-- checked, one payout in 30 days.
create function public.request_referral_payout(p_wallet text, p_expected_fee numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  wallet text := btrim(coalesce(p_wallet, ''));
  settings public.referral_settings%rowtype;
  total numeric(10, 2);
  created public.referral_requests%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The lock the payment recorder takes for a payer, and the spend function takes too.
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || uid::text, 717));
  select * into settings from public.referral_settings as s where s.id;
  if not settings.payouts_enabled or not settings.cash_open then
    raise exception 'PAYOUT_DISABLED' using errcode = 'P0001';
  end if;
  if not private.tron_address_valid(wallet) then
    raise exception 'PAYOUT_WALLET_INVALID' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.referral_requests as r
             where r.user_id = uid and r.kind = 'usdt' and r.status = 'requested') then
    raise exception 'REFERRAL_REQUEST_OPEN' using errcode = 'P0001';
  end if;
  if private.kyiv_today() < private.referral_next_payout_on(uid) then
    raise exception 'PAYOUT_TOO_SOON' using errcode = 'P0001';
  end if;
  total := private.referral_available(uid);
  if total <= 0 or total < settings.min_payout_usd or total <= settings.payout_fee_usd then
    raise exception 'PAYOUT_BELOW_MINIMUM' using errcode = 'P0001';
  end if;
  if p_expected_fee is distinct from settings.payout_fee_usd and p_expected_fee is not null then
    raise exception 'PAYOUT_FEE_CHANGED' using errcode = 'P0001';
  end if;
  insert into public.referral_requests (user_id, kind, amount_usd, wallet, network, number, fee_usd)
  values (uid, 'usdt', total, wallet, 'TRC20', nextval('private.referral_payout_number'), settings.payout_fee_usd)
  returning * into created;
  return jsonb_build_object('id', created.id, 'number', created.number, 'amountUsd', created.amount_usd,
                            'feeUsd', created.fee_usd, 'requestedAt', created.requested_at);
end;
$$;

-- 20270202200000, and a payout closes with the hash of its transfer and the sum that was sent.
drop function public.admin_decide_referral_request(uuid, text, text);
create or replace function public.admin_decide_referral_request(p_id uuid, p_decision text, p_note text default null,
  p_tx_hash text default null, p_sent_usd numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  request public.referral_requests%rowtype;
  hash text := lower(nullif(btrim(coalesce(p_tx_hash, '')), ''));
  sent numeric(10, 2);
begin
  if p_id is null or p_decision is null or p_decision not in ('done', 'rejected')
     or (p_note is not null and char_length(btrim(p_note)) > 500) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into request from public.referral_requests as r where r.id = p_id for update;
  if request.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if request.status <> 'requested' then
    raise exception 'REFERRAL_REQUEST_CLOSED' using errcode = 'P0001';
  end if;
  if p_decision = 'done' and request.kind = 'usdt' then
    if hash is null or hash !~ '^[0-9a-f]{64}$' then
      raise exception 'REFERRAL_HASH_REQUIRED' using errcode = 'P0001';
    end if;
    sent := coalesce(p_sent_usd, request.amount_usd - coalesce(request.fee_usd, 0));
    if sent <= 0 or sent > request.amount_usd or sent <> coalesce(p_sent_usd, sent) then
      raise exception 'REFERRAL_AMOUNT_INVALID' using errcode = 'P0001';
    end if;
  elsif hash is not null or p_sent_usd is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- A payment refunded while the request waited may have taken its money away: «done» is refused
  -- unless what the person has earned past the hold still covers everything already done plus
  -- this request. The administrator rejects such a request instead.
  -- A transfer with a hash has happened: refusing it would hide money that left. The list says
  -- beforehand whether the account still covers a request, and what it does not cover is a debt the
  -- next accruals pay off.
  if p_decision = 'done' and request.kind <> 'usdt' and request.user_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || request.user_id::text, 717));
    if request.amount_usd > coalesce((
         select sum(a.amount_usd) from public.referral_accruals as a
         where a.referrer_id = request.user_id and a.voided_at is null
           and private.kyiv_today() >= a.confirm_after), 0)
       - coalesce((
         select sum(r.amount_usd) from public.referral_requests as r
         where r.user_id = request.user_id and r.status = 'done'), 0) then
      raise exception 'REFERRAL_BALANCE_LOW' using errcode = 'P0001';
    end if;
  end if;
  begin
    update public.referral_requests as r
       set status = p_decision, decided_at = now(), decided_by = actor,
           admin_note = nullif(btrim(p_note), ''), tx_hash = hash, sent_usd = sent
     where r.id = request.id;
  exception when unique_violation then
    -- One transfer closes one request.
    raise exception 'REFERRAL_HASH_USED' using errcode = 'P0001';
  end;
  return jsonb_build_object('id', request.id, 'status', p_decision);
end;
$$;

-- 20270201600000: a payment for a year is one line with its parts counted.
create or replace function public.admin_list_referrals()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
begin
  perform private.require_tariff_admin();
  return jsonb_build_object(
    'referrers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'referrerId', r.referrer_id,
        'name', coalesce(nullif(btrim(pr.display_name), ''), u.email),
        'email', u.email,
        'code', c.code,
        'people', r.people,
        'pending', r.pending,
        'confirmed', r.confirmed) order by r.confirmed desc, r.people desc)
      from (
        select att.referrer_id,
               count(*) as people,
               coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                         where a.referrer_id = att.referrer_id and a.voided_at is null
                           and today < a.confirm_after), 0) as pending,
               coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                         where a.referrer_id = att.referrer_id and a.voided_at is null
                           and today >= a.confirm_after), 0) as confirmed
        from public.referral_attributions as att
        group by att.referrer_id
      ) as r
      left join auth.users as u on u.id = r.referrer_id
      left join public.profiles as pr on pr.id = r.referrer_id
      left join public.referral_codes as c on c.user_id = r.referrer_id
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'referredId', att.referred_id,
        'referredEmail', ru.email,
        'referredName', nullif(btrim(rp.display_name), ''),
        'referrerId', att.referrer_id,
        'referrerName', coalesce(nullif(btrim(fp.display_name), ''), fu.email),
        'code', att.code,
        'since', att.created_at::date::text,
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', p.id,
            'tariffId', p.tariff_id,
            'amountUsd', p.amount_usd,
            'paidOn', p.paid_on::text,
            'note', p.note,
            'voidedAt', to_jsonb(p.voided_at),
            'accrual', case when a.id is null then null else jsonb_build_object(
              'amountUsd', a.amount_usd,
              'percent', a.percent,
              'confirmAfter', a.confirm_after::text,
              'parts', a.parts,
              'state', a.state) end) order by p.paid_on desc)
          from public.tariff_payments as p
          -- A payment for a year has a part for each month: here they are one line.
          left join lateral (
            select (array_agg(x.id))[1] as id, sum(x.amount_usd) as amount_usd, max(x.percent) as percent,
                   count(*)::integer as parts,
                   coalesce(min(x.confirm_after) filter (where today < x.confirm_after),
                            max(x.confirm_after)) as confirm_after,
                   case when bool_and(x.voided_at is not null) then 'void'
                        when bool_or(today < x.confirm_after) then 'pending' else 'confirmed' end as state
            from public.referral_accruals as x where x.payment_id = p.id
          ) as a on a.id is not null
          where p.payer_id = att.referred_id), '[]'::jsonb)
      ) order by att.created_at desc)
      from (select * from public.referral_attributions order by created_at desc limit 1000) as att
      left join auth.users as ru on ru.id = att.referred_id
      left join public.profiles as rp on rp.id = att.referred_id
      left join auth.users as fu on fu.id = att.referrer_id
      left join public.profiles as fp on fp.id = att.referrer_id
    ), '[]'::jsonb),
    -- For the «Привів» column of the tariffs list: owner id → who brought them.
    'byOwner', coalesce((
      select jsonb_agg(jsonb_build_object(
        'ownerId', att.referred_id,
        'referrerName', coalesce(nullif(btrim(fp.display_name), ''), fu.email)))
      from public.referral_attributions as att
      left join auth.users as fu on fu.id = att.referrer_id
      left join public.profiles as fp on fp.id = att.referrer_id
      where exists (select 1 from public.space_tariffs as t where t.owner_id = att.referred_id)
    ), '[]'::jsonb)
  );
end;
$$;

-- The network's fee as people see it before they ask. The administrator keeps it true.
create function public.admin_set_referral_payout_fee(p_fee numeric)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  if p_fee is null or p_fee < 0 or p_fee > 50 or p_fee <> round(p_fee, 2) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.referral_settings as s set payout_fee_usd = p_fee where s.id;
  return jsonb_build_object('payoutFeeUsd', p_fee);
end;
$$;

revoke all on function private.referral_share(uuid) from public, anon, authenticated;
revoke all on function private.referral_part(numeric, numeric, numeric, integer, integer) from public, anon, authenticated;
revoke all on function private.referral_part_day(date, integer) from public, anon, authenticated;
revoke all on function private.referral_months_between(date, date, integer) from public, anon, authenticated;
revoke all on function private.referral_months_paid(uuid) from public, anon, authenticated;
revoke all on function private.referral_lay_parts(uuid) from public, anon, authenticated;
revoke all on function private.referral_moved_term(uuid, uuid, date) from public, anon, authenticated;
revoke all on function private.referral_terms(uuid) from public, anon, authenticated;
revoke all on function private.tariff_payment_days(uuid, date, boolean) from public, anon, authenticated;
revoke all on function private.referral_code_owner(text) from public, anon, authenticated;
revoke all on function private.code_norm(text) from public, anon, authenticated;
revoke all on function private.code_look(text) from public, anon, authenticated;
revoke all on function private.claim_code_name() from public, anon, authenticated;
revoke all on function private.referral_code_refusal(uuid, text) from public, anon, authenticated;
revoke all on function private.referral_bind_paid(uuid) from public, anon, authenticated;
revoke all on function private.referral_give_welcome(uuid, text, integer, date) from public, anon, authenticated;
revoke all on function private.referral_take_welcome(uuid) from public, anon, authenticated;
revoke all on function private.plan_paid_since(uuid, uuid) from public, anon, authenticated;
revoke all on function private.record_tariff_payment(uuid, numeric, date, text, uuid, uuid, integer, date, date) from public, anon, authenticated;
revoke all on function private.payment_in_purchase(uuid) from public, anon, authenticated;
revoke all on function public.admin_tariff_payments(uuid) from public, anon;
grant execute on function public.admin_tariff_payments(uuid) to authenticated;
revoke all on function private.tron_address_valid(text) from public, anon, authenticated;
revoke all on function private.referral_next_payout_on(uuid) from public, anon, authenticated;
revoke all on function public.admin_record_tariff_payment(uuid, numeric, date, text, date, date) from public, anon;
revoke all on function public.admin_tariff_payment_days(uuid, date, boolean) from public, anon;
revoke all on function public.request_referral_payout(text, numeric) from public, anon;
revoke all on function public.admin_decide_referral_request(uuid, text, text, text, numeric) from public, anon;
revoke all on function public.admin_set_referral_payout_fee(numeric) from public, anon;
grant execute on function public.admin_record_tariff_payment(uuid, numeric, date, text, date, date) to authenticated;
grant execute on function public.admin_tariff_payment_days(uuid, date, boolean) to authenticated;
grant execute on function public.request_referral_payout(text, numeric) to authenticated;
grant execute on function public.admin_decide_referral_request(uuid, text, text, text, numeric) to authenticated;
grant execute on function public.admin_set_referral_payout_fee(numeric) to authenticated;

reset lock_timeout;
