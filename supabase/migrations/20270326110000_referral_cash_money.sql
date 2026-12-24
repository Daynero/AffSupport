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
  add constraint referral_accruals_part_check check (part between 1 and parts and parts <= 40);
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
  select greatest(1, count(*))::integer from generate_series(1, 40) as n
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
  starts_on date not null,
  -- An administrator wrote it down without the months: they are those of the term below.
  by_term boolean not null default false,
  -- The change of the plan it is for, and the first and the last day that change gave. They are told once,
  -- when the money is written down: nothing that happens to the plan later tells them again.
  change_id uuid,
  term_from date,
  term_until date,
  -- The money came first and its extension within a day after it: it is for that one instead, until the
  -- extension is taken back.
  next_change_id uuid,
  next_from date,
  next_until date,
  -- It is known to be for the term above, whatever is added to the plan next.
  settled boolean not null default false,
  -- The extension it was for is taken back: it is for the one made in its place, whatever that is.
  loose boolean not null default false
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
        left join private.referral_shares as s on s.payment_id = p.id
        cross join lateral (
          select coalesce(x.period_from, greatest(p.paid_on, coalesce(s.next_from, s.term_from))) as day) as began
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

-- Where the months of every payment that stands are now. A refund, a dearer plan and what an
-- administrator does to the plan all move them, and a later one moves them back.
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
    select p.id, p.tariff_id, p.paid_on, i.id as invoice_id, i.period_from, i.period_to,
           coalesce(i.kind, 'plan') = 'plan' as of_plan, coalesce(s.by_term, false) as by_term,
           s.parts, s.starts_on, coalesce(s.next_from, s.term_from) as from_day,
           coalesce(s.next_until, s.term_until) as last_day
    from public.tariff_payments as p
    left join private.referral_shares as s on s.payment_id = p.id
    left join private.billing_payments as b on b.id = p.billing_payment_id
    left join private.billing_invoices as i on i.id = b.invoice_id
    where p.payer_id = p_payer and p.voided_at is null
  ), placed as (
    select t.*, greatest(t.paid_on, t.from_day) as own_from,
           case when t.last_day is null then 1
             else private.referral_months_between(greatest(t.paid_on, t.from_day), t.last_day, 15) end as months,
           m.starts_on as moved_from, m.ends_on as moved_until
    from live as t
    left join lateral private.referral_moved_term(t.invoice_id, t.id, greatest(t.paid_on, t.from_day)) as m
      on t.of_plan
  )
  select p.id, p.of_plan, coalesce(p.moved_from, at.starts_on), coalesce(p.moved_from, at.window_from),
         case when p.moved_from is not null then private.referral_months_between(p.moved_from, p.moved_until, 15)
              when p.by_term then p.months else p.parts end
  from placed as p
  cross join lateral (
    select case when p.by_term then p.own_from
                when p.of_plan and (p.period_to > p.period_from or p.starts_on is null)
                  then greatest(p.paid_on, p.period_from)
                else coalesce(p.starts_on, p.paid_on) end as starts_on,
           case when p.by_term then greatest(
                  least(p.own_from, (p.last_day - make_interval(months => p.months))::date), p.own_from - 3)
                when p.of_plan and (p.period_to > p.period_from or p.starts_on is null)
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
    select t.payment_id, s.referrer_id, s.percent, s.hold_days, t.parts, t.starts_on, n::integer as part,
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
         private.referral_part_day(d.starts_on, d.part) + d.hold_days, d.part, d.parts, d.starts_on,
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
-- What an administrator does to a plan moves the months of the payments written down for it

-- Before the plan's row: a payment by card holds the person first and the plan after.
create function private.lock_tariff_payer(p_tariff uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('referral_payer:' || who.id::text, 717))
  from (
    select coalesce(t.owner_id, u.id) as id from public.space_tariffs as t
    left join auth.users as u on t.owner_id is null and lower(u.email) = lower(t.owner_email::text)
    where t.id = p_tariff) as who
  where who.id is not null;
$$;

-- What administrators had made of the days of a plan by `p_at`. A change that adds days to the same plan
-- is a term of those days, `own_from` to `ends_on`. Any other one (a new plan, a nearer last day, more
-- seats, a stopped plan brought back) is a term from its own day. `moved`: the same plan has another last
-- day, and nothing else is changed.
create function private.referral_plan_changes(p_tariff uuid, p_at timestamptz)
returns table (id uuid, created_at timestamptz, adds_days boolean, moved boolean, own_from date, ends_on date)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.created_at, coalesce(at.ends_on > at.was_until, false),
         coalesce(at.ends_on <> at.was_until and at.same_plan, false),
         case when at.ends_on > at.was_until and at.same_plan
           then greatest(at.was_until, private.kyiv_today(e.created_at))
           else private.kyiv_today(e.created_at) end, at.ends_on
  from public.space_tariff_events as e
  -- A Google account confirmed together with the change wipes what was before it: that is in the event
  -- before this one.
  cross join lateral (
    select coalesce(e.before, case when e.kind <> 'granted' then (
      select b.after from public.space_tariff_events as b
      where b.tariff_id = e.tariff_id and b.after ? 'endsOn' and (b.created_at, b.id) < (e.created_at, e.id)
      order by b.created_at desc, b.id desc limit 1) end) as state) as was
  cross join lateral (
    select (e.after ->> 'endsOn')::date as ends_on, (was.state ->> 'endsOn')::date as was_until,
           e.after ->> 'planCode' = was.state ->> 'planCode' and was.state ->> 'revokedAt' is null as same_plan) as at
  where e.tariff_id = p_tariff and e.created_at <= p_at
    -- Only an administrator writes these; a code's have its name.
    and e.kind in ('granted', 'extended', 'updated') and not (e.after ? 'promo')
    and e.undone_at is null
    and (was.state is null
         or (e.after ->> 'endsOn', e.after ->> 'planCode', e.after ->> 'extraSeats', e.after ->> 'revokedAt')
            is distinct from
            (was.state ->> 'endsOn', was.state ->> 'planCode', was.state ->> 'extraSeats', was.state ->> 'revokedAt'));
$$;

-- The last of them, and the days it gave. The extensions of the same day right before it that no money
-- stands for are one with it: from `starts_on`. A nearer last day puts right the extension that gave the
-- days around it, so it is a term from where that one began.
create function private.referral_change_term(p_tariff uuid, p_at timestamptz)
returns table (
  change_id uuid, made_at timestamptz, adds_days boolean, moved boolean, own_from date, starts_on date, ends_on date
)
language sql
stable
security definer
set search_path = ''
as $$
  with changes as materialized (
    select * from private.referral_plan_changes(p_tariff, p_at)
  ), last as (
    select c.* from changes as c order by c.created_at desc, c.id desc limit 1
  )
  select l.id, l.created_at, l.adds_days, l.moved,
         case when l.adds_days then l.own_from else coalesce(least(cut.own_from, before.own_from), l.own_from) end,
         case when l.adds_days then least(l.own_from, before.own_from)
           else coalesce(least(cut.own_from, before.own_from), l.own_from) end, l.ends_on
  from last as l
  left join lateral (
    select n.own_from from changes as n
    where l.moved and not l.adds_days and n.adds_days and n.id <> l.id
      and n.own_from < l.ends_on and n.ends_on >= l.ends_on
    order by n.created_at desc, n.id desc limit 1) as cut on true
  left join lateral (
    select min(n.own_from) as own_from from changes as n
    where (l.adds_days or l.moved) and n.adds_days and n.id <> l.id
      and n.created_at > l.created_at - interval '1 day' and n.own_from < l.ends_on
      and not exists (
        select 1 from changes as m
        join private.referral_shares as s on coalesce(s.next_change_id, s.change_id) = m.id
        join public.tariff_payments as p on p.id = s.payment_id and p.voided_at is null
        where m.id <> l.id and m.created_at >= n.created_at)
      -- Money of before the switch has no share: it is for what was added within a day of it.
      and not exists (
        select 1 from public.tariff_payments as p
        where p.tariff_id = p_tariff and p.voided_at is null and p.billing_payment_id is null
          and p.created_at > n.created_at - interval '1 day' and p.created_at < l.created_at
          and not exists (select 1 from private.referral_shares as s where s.payment_id = p.id))) as before on true;
$$;

-- What every payment of a plan written down by hand is for, also of one that was taken back. One of before
-- the switch has no share, so its term is not kept: it is what the plan's history says of its day and of
-- the day after it, by the rules of `referral_take_extension` below.
create function private.referral_hand_terms(p_tariff uuid)
returns table (
  payment_id uuid, payer_id uuid, amount_usd numeric, paid_on date, created_at timestamptz, voided_at timestamptz,
  change_id uuid, term_from date, term_until date
)
language sql
stable
security definer
set search_path = ''
as $$
  with hand as materialized (
    select p.id, p.payer_id, p.amount_usd, p.paid_on, p.created_at, p.voided_at, s.payment_id is null as old, was.made_at,
           case when s.payment_id is null then was.change_id else coalesce(s.next_change_id, s.change_id) end as change_id,
           case when s.payment_id is null then was.starts_on else coalesce(s.next_from, s.term_from) end as term_from,
           case when s.payment_id is null then was.ends_on else coalesce(s.next_until, s.term_until) end as term_until
    from public.tariff_payments as p
    left join private.referral_shares as s on s.payment_id = p.id
    left join lateral private.referral_change_term(p.tariff_id, p.created_at) as was on s.payment_id is null
    where p.tariff_id = p_tariff and p.billing_payment_id is null and (s.payment_id is null or s.by_term)
  )
  select h.id, h.payer_id, h.amount_usd, h.paid_on, h.created_at, h.voided_at, coalesce(run.id, h.change_id),
         coalesce(run.starts_on, h.term_from), coalesce(run.ends_on, h.term_until)
  from hand as h
  left join lateral (
    select sum(x.amount_usd) / nullif(h.term_until - h.term_from, 0) as a_day from hand as x
    where x.voided_at is null and (x.created_at, x.id) < (h.created_at, h.id)
      and x.created_at >= h.made_at - interval '1 day') as paid on h.old
  left join lateral (
    select g.id, g.starts_on, g.ends_on
    from (
      select c.id, c.created_at, c.ends_on, row_number() over way as step,
             bool_and(c.ends_on - c.own_from <= 31) over way as by_month,
             first_value(c.own_from) over way as starts_on, first_value(c.created_at) over way as first_at
      from private.referral_plan_changes(p_tariff, h.created_at + interval '1 day') as c
      where c.adds_days and c.created_at >= h.created_at
      window way as (order by c.created_at, c.id)) as g
    where (g.step = 1 or g.by_month and not exists (
        select 1 from hand as x
        where x.id <> h.id and x.voided_at is null and x.created_at > g.first_at and x.created_at <= g.created_at))
      and case
        when h.change_id is null then true
        when paid.a_day is not null then h.amount_usd <= 2 * paid.a_day * (g.ends_on - g.starts_on)
        else h.made_at < h.created_at - interval '1 day'
          and g.ends_on - g.starts_on >= h.term_until - h.term_from - 4
      end
    order by g.step desc limit 1) as run on h.old;
$$;

-- What a payment written down by hand is for: the last change of the plan. One written again within a day
-- of being taken back is for the term of the first, when no other payment stands for that term by now; if
-- the last day of that term was put right since, it is up to the right one.
create function private.referral_tell_term(p_payment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  money record;
  given record;
  gone record;
  taken boolean;
begin
  select p.tariff_id, p.payer_id, p.amount_usd, p.paid_on, p.created_at into money
  from private.referral_shares as s join public.tariff_payments as p on p.id = s.payment_id
  where s.payment_id = p_payment and s.by_term and p.voided_at is null;
  if not found then
    return;
  end if;
  select * into given from private.referral_change_term(money.tariff_id, money.created_at);

  -- Money of the same day was taken to be for this extension, and here is the extension's own: the earlier
  -- one is for the term it had, if nothing else pays for that term and it is not a few free days. Money
  -- written down right after a dearer plan or more seats is for them, though the days are paid already, if
  -- it is not far too much for those days.
  update private.referral_shares as s
     set next_change_id = null, next_from = null, next_until = null, settled = true
    from public.tariff_payments as p
   where p.id = s.payment_id and p.tariff_id = money.tariff_id and p.voided_at is null
     and p.created_at > money.created_at - interval '1 day'
     and s.payment_id <> p_payment and s.next_change_id = given.change_id
     and (exists (
         select 1 from public.space_tariff_events as c
         where c.id = s.change_id and c.created_at >= p.created_at - interval '1 day'
           and c.before ->> 'endsOn' = c.after ->> 'endsOn')
         and p.amount_usd <= 2 * (s.term_until - s.term_from) * (
           select sum(o.amount_usd / (least(o.term_until, s.term_until) - o.term_from))
           from private.referral_hand_terms(money.tariff_id) as o
           where o.payment_id not in (p.id, p_payment) and o.voided_at is null
             and o.term_from < s.term_until and o.term_until >= s.term_until)
       or s.next_until - s.next_from <= s.term_until - s.term_from + 15
         and not exists (
           select 1 from private.referral_hand_terms(money.tariff_id) as o
           where o.payment_id <> p.id and o.voided_at is null
             and o.term_from < s.term_until and o.term_until >= s.term_until));

  taken := exists (
    select 1 from private.referral_hand_terms(money.tariff_id) as t
    where t.payment_id <> p_payment and t.voided_at is null
      and (t.change_id = given.change_id or t.term_from = given.starts_on and t.term_until >= given.ends_on));

  select t.change_id, t.term_from, t.term_until,
         -- The plan ends before that term does; or it was made much longer while less than half of the term
         -- had passed, and no other money was ever written down for that.
         coalesce(given.made_at > t.created_at and (
           given.ends_on < t.term_until
           or given.adds_days and given.ends_on - given.starts_on > t.term_until - t.term_from + 15
              and private.kyiv_today(given.made_at) - t.term_from <= (t.term_until - t.term_from) / 2
              and not exists (
                select 1 from private.referral_hand_terms(money.tariff_id) as o
                where o.payment_id not in (p_payment, t.payment_id)
                  and o.term_from < given.ends_on and o.term_until >= given.ends_on)), false) as put_right
    into gone
  from private.referral_hand_terms(money.tariff_id) as t
  where t.payment_id <> p_payment and t.payer_id = money.payer_id
    and t.voided_at > now() - interval '1 day' and t.term_until > money.paid_on
    -- A change made since then is what the new money is for, unless it only put the last day of that very
    -- term right, or moved no days and the sum is the same, or another payment stands for it (a dearer plan
    -- from before that term on may be paid in two sums).
    and (given.change_id is null or t.voided_at > given.made_at
         or given.moved and given.ends_on <= t.term_until
         or not taken and not given.adds_days and given.ends_on = t.term_until
            and abs(t.amount_usd - money.amount_usd) <= t.amount_usd / 10
         or taken and not (given.starts_on < t.term_from and given.ends_on >= t.term_until))
    -- Nothing is left of a term that was taken back, or that begins after the plan's last day.
    and (given.made_at > t.created_at and given.ends_on <= t.term_from) is not true
    and not exists (select 1 from public.space_tariff_events as e where e.id = t.change_id and e.undone_at is not null)
    and not exists (
      select 1 from private.referral_hand_terms(money.tariff_id) as o
      where o.payment_id <> p_payment and o.voided_at is null
        and (o.change_id = t.change_id or o.term_from = t.term_from and o.term_until >= t.term_until))
  -- Of two that were taken back it is the one with such a sum; of two such sums, the one of that day.
  order by abs(t.amount_usd - money.amount_usd) > money.amount_usd / 100, t.paid_on = money.paid_on desc,
           abs(t.amount_usd - money.amount_usd), t.voided_at desc, t.created_at desc limit 1;
  if found then
    update private.referral_shares as s
       set change_id = case when gone.put_right then given.change_id else gone.change_id end,
           term_from = gone.term_from,
           term_until = case when gone.put_right then given.ends_on else gone.term_until end,
           settled = gone.change_id is distinct from given.change_id
     where s.payment_id = p_payment;
  else
    update private.referral_shares as s
       set change_id = given.change_id, term_from = given.starts_on, term_until = given.ends_on, settled = false
     where s.payment_id = p_payment;
  end if;
end;
$$;

-- An extension, and the money written down for it up to a day before.
--
-- Money that is the first for its term is for that term, unless the plan was changed long before the money
-- and what is added now is longer (a year after a few free days), or as long and nobody else has paid.
-- Money for a term that is paid already is for the extension, unless it is far too much for those days:
-- then it is a part of the same sum, and the days are a gift. Months added one by one after the money are
-- one extension of all of them, until other money comes.
--
-- A term is paid already when its last day is among the days of another payment: more seats, or a last day
-- that went away and came back, do not make a term nobody has paid for.
create function private.referral_take_extension(p_change uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.referral_shares as s
     set next_change_id = g.change_id, next_from = run.starts_on, next_until = g.ends_on, loose = false
    from public.space_tariff_events as e
    cross join lateral private.referral_change_term(e.tariff_id, e.created_at) as g,
         public.tariff_payments as p
    cross join lateral (
      select bool_and(c.ends_on - c.own_from <= 31) and not exists (
               select 1 from public.tariff_payments as x
               where x.tariff_id = p.tariff_id and x.id <> p.id and x.voided_at is null
                 and x.created_at > min(c.created_at) and x.created_at <= e.created_at) as by_month,
             min(c.own_from) as starts_on
      from private.referral_plan_changes(e.tariff_id, e.created_at) as c
      where c.adds_days and c.created_at >= p.created_at) as steps
    cross join lateral (
      select case when steps.by_month then steps.starts_on else g.own_from end as starts_on) as run
    left join lateral (
      select sum(x.amount_usd / (least(x.term_until, mine.term_until) - x.term_from))
               filter (where (x.created_at, x.payment_id) < (p.created_at, p.id)) as a_day,
             count(*) as others
      from private.referral_shares as mine
      join private.referral_hand_terms(e.tariff_id) as x on x.voided_at is null and x.payment_id <> p.id
       and x.term_from < mine.term_until and x.term_until >= mine.term_until
      where mine.payment_id = p.id) as same on true
   where e.id = p_change and g.change_id = e.id and g.adds_days
     and p.id = s.payment_id and p.tariff_id = e.tariff_id and p.voided_at is null
     and p.created_at <= e.created_at and p.created_at > e.created_at - interval '1 day'
     and s.by_term and not s.settled and (s.next_change_id is null or steps.by_month)
     and case
       when s.change_id is null or s.loose then true
       when same.a_day is not null then p.amount_usd <= 2 * same.a_day * (g.ends_on - run.starts_on)
       else not exists (select 1 from public.space_tariff_events as c
                        where c.id = s.change_id and c.created_at >= p.created_at - interval '1 day')
         and (g.ends_on - run.starts_on > s.term_until - s.term_from + 15
              -- The same months are up to three days shorter or longer in another part of the year.
              or g.ends_on - run.starts_on >= s.term_until - s.term_from - 4 and same.others = 0)
     end;
$$;

create function private.referral_follow_terms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  payers uuid[];
  payer uuid;
  payment uuid;
begin
  select array_agg(distinct p.payer_id order by p.payer_id) into payers
  from public.tariff_payments as p
  join private.referral_shares as s on s.payment_id = p.id and s.by_term
  where p.tariff_id = new.tariff_id and p.voided_at is null and p.payer_id is not null;
  if payers is null then
    return null;
  end if;
  foreach payer in array payers loop
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || payer::text, 717));
  end loop;
  if new.undone_at is null then
    perform private.referral_take_extension(new.id);
  else
    update private.referral_shares as s
       set next_change_id = null, next_from = null, next_until = null, loose = true where s.next_change_id = new.id;
    for payment in
      select p.id from private.referral_shares as s join public.tariff_payments as p on p.id = s.payment_id
      where s.change_id = new.id and p.voided_at is null order by p.created_at, p.id
    loop
      perform private.referral_tell_term(payment);
      update private.referral_shares as s set loose = true
       where s.payment_id = payment and not s.settled
         and (new.after ->> 'endsOn')::date > (new.before ->> 'endsOn')::date;
    end loop;
    -- One of several months added one by one: the money is for those that stay.
    perform private.referral_take_extension(t.change_id)
    from private.referral_change_term(new.tariff_id, clock_timestamp()) as t;
  end if;
  foreach payer in array payers loop
    perform private.referral_lay_parts(payer);
  end loop;
  return null;
end;
$$;
create trigger space_tariff_events_follow_terms
  after insert or update of undone_at on public.space_tariff_events
  for each row when (new.kind in ('granted', 'extended', 'updated') and not (new.after ? 'promo'))
  execute function private.referral_follow_terms();

do $lock$
declare
  place record;
  d text;
begin
  for place in
    select * from (values
      ('public.admin_mutate_space_tariff(uuid,uuid,timestamptz,text,jsonb)'::regprocedure,
       ' select * into current_row from public.space_tariffs where id=p_id for update;',
       ' perform private.lock_tariff_payer(p_id);'),
      ('public.admin_undo_space_tariff_event(uuid)'::regprocedure,
       '  select * into previous from public.space_tariffs where id = event.tariff_id for update;',
       '  perform private.lock_tariff_payer(event.tariff_id);')) as v(fn, reads, locks)
  loop
    d := pg_get_functiondef(place.fn);
    if array_length(string_to_array(d, place.reads), 1) <> 2 then
      raise exception '% is not the body this migration knows', place.fn;
    end if;
    execute replace(d, place.reads, place.locks || chr(10) || place.reads);
  end loop;
end $lock$;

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

-- The payment it came with went back whole. Cells already spent are spent; nothing more is given for them.
create function private.referral_take_welcome(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.ai_credit_boosts as b where b.user_id = p_user and b.reason = 'referral';
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  delete from private.ai_credit_bonuses as b
   where b.user_id = p_user and b.source = 'partner'
     and not exists (select 1 from private.ai_credit_bonus_uses as u where u.bonus_id = b.id);
  update private.ai_credit_bonuses as b
     -- Past its day too: a spend that comes back later does not bring the cells back with it.
     set amount = used.amount, expires_on = private.kyiv_today() - 1
    from (select u.bonus_id, sum(u.amount)::integer as amount
          from private.ai_credit_bonus_uses as u where u.user_id = p_user group by u.bonus_id) as used
   where used.bonus_id = b.id and b.user_id = p_user and b.source = 'partner';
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
  -- How many months the money is for: the share comes in as many parts. Null: the term the
  -- administrator gave with this money, one month when that is not known.
  p_months integer default null,
  -- The day those months begin, when it is not the day the money came: a plan paid ahead.
  p_from date default null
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
begin
  if p_tariff is null or p_amount is null or p_paid_on is null
     or p_amount <= 0 or p_amount > 1000000
     or p_paid_on > today + 1 or p_paid_on < today - 800
     or p_months not between 1 and 40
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
            payment_id, referrer_id, percent, window_months, hold_days, parts, starts_on, by_term
          ) values (
            payment.id, attribution.referrer_id, share.percent, share.months, settings.hold_days,
            coalesce(p_months, 1), greatest(p_paid_on, coalesce(p_from, p_paid_on)),
            p_billing_payment is null and p_months is null
          );
          perform private.referral_tell_term(payment.id);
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
  p_months integer default null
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
  return private.record_tariff_payment(p_tariff, p_amount, p_paid_on, p_note, actor, null, p_months);
end;
$$;

-- 20270225200000, and the payments after the one taken back are looked at again.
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
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || p.payer_id::text, 717))
  from public.tariff_payments as p where p.id = p_payment;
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
  -- What was paid after it may be the first now.
  perform private.referral_lay_parts(payment.payer_id);
  return jsonb_build_object('id', payment.id, 'voidedAt', to_jsonb(payment.voided_at),
                            'accrualVoided', voided_rows > 0);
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
revoke all on function private.referral_plan_changes(uuid, timestamptz) from public, anon, authenticated;
revoke all on function private.referral_change_term(uuid, timestamptz) from public, anon, authenticated;
revoke all on function private.referral_hand_terms(uuid) from public, anon, authenticated;
revoke all on function private.referral_tell_term(uuid) from public, anon, authenticated;
revoke all on function private.referral_take_extension(uuid) from public, anon, authenticated;
revoke all on function private.referral_follow_terms() from public, anon, authenticated;
revoke all on function private.lock_tariff_payer(uuid) from public, anon, authenticated;
revoke all on function private.referral_code_owner(text) from public, anon, authenticated;
revoke all on function private.code_norm(text) from public, anon, authenticated;
revoke all on function private.code_look(text) from public, anon, authenticated;
revoke all on function private.claim_code_name() from public, anon, authenticated;
revoke all on function private.referral_code_refusal(uuid, text) from public, anon, authenticated;
revoke all on function private.referral_bind_paid(uuid) from public, anon, authenticated;
revoke all on function private.referral_give_welcome(uuid, text, integer, date) from public, anon, authenticated;
revoke all on function private.referral_take_welcome(uuid) from public, anon, authenticated;
revoke all on function private.plan_paid_since(uuid, uuid) from public, anon, authenticated;
revoke all on function private.record_tariff_payment(uuid, numeric, date, text, uuid, uuid, integer, date) from public, anon, authenticated;
revoke all on function private.tron_address_valid(text) from public, anon, authenticated;
revoke all on function private.referral_next_payout_on(uuid) from public, anon, authenticated;
revoke all on function public.admin_record_tariff_payment(uuid, numeric, date, text, integer) from public, anon;
revoke all on function public.request_referral_payout(text, numeric) from public, anon;
revoke all on function public.admin_decide_referral_request(uuid, text, text, text, numeric) from public, anon;
revoke all on function public.admin_set_referral_payout_fee(numeric) from public, anon;
grant execute on function public.admin_record_tariff_payment(uuid, numeric, date, text, integer) to authenticated;
grant execute on function public.request_referral_payout(text, numeric) to authenticated;
grant execute on function public.admin_decide_referral_request(uuid, text, text, text, numeric) to authenticated;
grant execute on function public.admin_set_referral_payout_fee(numeric) to authenticated;
