-- 099 «Приведи друга» with money out (owner, 2026-12-24), part 1 of 4: bonus cells with a last day.
--
-- Bonus cells given from now on burn three months after they were given (decision 18). Cells a person
-- bought, and bonus cells given earlier, keep no last day. The order of spending: the day's cells,
-- then the bonus cells that burn first, then the ones that never do.
--
-- `referral_settings.cash_open` is the one switch of the whole feature. While it is off, every file of
-- this wave behaves as the program did before: bonus cells get no last day, codes bind as they did,
-- nobody can ask for money.

-- It changes tables people pay through: rather fail and be run again than hold everyone up behind one lock.
set lock_timeout = '350ms';

alter table public.referral_settings
  add column cash_open boolean not null default false,
  add column cells_months smallint not null default 3,
  add constraint referral_settings_cells_months_check check (cells_months between 1 and 24);

create function private.referral_cash_open()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.cash_open from public.referral_settings as s where s.id), false);
$$;

alter table private.ai_credit_bonuses
  -- The last day the cells work, in Kyiv. Null: they never burn.
  add column expires_on date,
  add column source text,
  add constraint ai_credit_bonuses_expiry_check check (expires_on is null or amount > 0),
  add constraint ai_credit_bonuses_source_check check (source is null or source = 'partner');
-- One welcome per person, however many payments and refunds there are.
create unique index ai_credit_bonuses_partner_once_idx on private.ai_credit_bonuses (user_id)
  where source = 'partner';

-- What was spent out of the cells that have a last day. The ledger says how many bonus cells a
-- charge took; this says out of which grant. The rest of the charge came from the cells that never burn.
create table private.ai_credit_bonus_uses (
  id bigint generated always as identity primary key,
  bonus_id bigint not null references private.ai_credit_bonuses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The charge. Null: an administrator took unspent cells back.
  op_key text,
  amount integer not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index ai_credit_bonus_uses_bonus_idx on private.ai_credit_bonus_uses (bonus_id);
create index ai_credit_bonus_uses_op_idx on private.ai_credit_bonus_uses (user_id, op_key);
alter table private.ai_credit_bonus_uses enable row level security;
alter table private.ai_credit_bonus_uses force row level security;
revoke all on table private.ai_credit_bonus_uses from public, anon, authenticated;

-- The grants that still work today and still hold something.
create function private.ai_bonus_lots(p_user uuid)
returns table (bonus_id bigint, left_amount integer, expires_on date)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, (b.amount - used.amount)::integer, b.expires_on
  from private.ai_credit_bonuses as b
  cross join lateral (
    select coalesce(sum(u.amount), 0) as amount from private.ai_credit_bonus_uses as u where u.bonus_id = b.id
  ) as used
  where b.user_id = p_user and b.expires_on >= private.kyiv_today() and b.amount > used.amount;
$$;

-- Cells that never burn: everything given without a last day, less the bonus part of every charge,
-- plus the part of those charges the burning cells paid. Below zero it is a debt: a refunded pack
-- whose cells were spent.
create function private.ai_bonus_lasting(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select (
    coalesce((select sum(b.amount) from private.ai_credit_bonuses b
              where b.user_id = p_user and b.expires_on is null), 0)
    - coalesce((
        select sum(case l.kind when 'debit' then l.bonus_amount else -l.bonus_amount end)
        from private.ai_credit_ledger l where l.user_id = p_user and l.bonus_amount > 0
      ), 0)
    + coalesce((select sum(u.amount) from private.ai_credit_bonus_uses u where u.user_id = p_user), 0)
  )::integer;
$$;

create or replace function private.ai_bonus_balance(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0, private.ai_bonus_lasting(p_user)
    + coalesce((select sum(l.left_amount) from private.ai_bonus_lots(p_user) l), 0))::integer;
$$;

-- Takes cells out of the grants that burn, the nearest day first. What they do not cover comes from
-- the rest by itself. The caller holds the person's `ai_credits` lock.
create function private.ai_bonus_allocate(p_user uuid, p_op_key text, p_amount integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  rest integer := coalesce(p_amount, 0);
  lot record;
begin
  for lot in
    select l.bonus_id, l.left_amount from private.ai_bonus_lots(p_user) as l order by l.expires_on, l.bonus_id
  loop
    exit when rest <= 0;
    insert into private.ai_credit_bonus_uses (bonus_id, user_id, op_key, amount)
    values (lot.bonus_id, p_user, p_op_key, least(rest, lot.left_amount));
    rest := rest - lot.left_amount;
  end loop;
end;
$$;

-- Burning cells pay a debt for good, whichever of the two came first. Were it only covered by them,
-- it would be back the day they burn and be paid a second time.
create function private.ai_bonus_settle_debt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || new.user_id::text, 0));
  perform private.ai_bonus_allocate(new.user_id, null, -private.ai_bonus_lasting(new.user_id));
  return null;
end;
$$;
create trigger ai_credit_bonuses_settle_debt after insert on private.ai_credit_bonuses
  for each row execute function private.ai_bonus_settle_debt();

-- The one way bonus cells are given: by an administrator, by a promo code, by a partner's code.
-- Cells that were bought do not come here. A partner's welcome burns with the switch off too: its code was
-- taken while the switch was on, and only what is spent of cells that burn is known when it is taken back.
create function private.ai_grant_bonus_cells(
  p_user uuid, p_amount integer, p_note text, p_actor uuid default null, p_source text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  given bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  insert into private.ai_credit_bonuses (user_id, amount, note, granted_by, source, expires_on)
  select p_user, p_amount, p_note, p_actor, p_source,
         case when s.cash_open or p_source = 'partner'
           then (private.kyiv_today() + make_interval(months => s.cells_months))::date end
  from public.referral_settings as s where s.id
  on conflict do nothing
  returning id into given;
  return given;
end;
$$;

-- 20270110100000, and the bonus part is written down against the grants it came from.
create or replace function public.service_ai_credit_debit(
  p_user uuid,
  p_op_key text,
  p_feature text,
  p_amount integer,
  p_price_version text,
  p_subject uuid,
  p_usd_upper numeric
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_day date := private.kyiv_today();
  v_month date := private.ai_month_of(private.kyiv_today());
  v_prior private.ai_credit_ledger;
  v_available integer;
  v_bonus integer;
  v_version text := (select s.price_version from private.ai_settings s where s.id);
begin
  if p_user is null or p_op_key is null or p_amount is null or p_amount <= 0
     or p_usd_upper is null or p_usd_upper < 0 or p_usd_upper > 10
     or not exists (select 1 from private.ai_features f where f.id = p_feature) then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  select * into v_prior from private.ai_credit_ledger l
  where l.user_id = p_user and l.op_key = p_op_key and l.kind = 'debit';
  if found then
    if v_prior.amount <> p_amount or v_prior.feature <> p_feature then
      raise exception 'KEY_REUSED' using errcode = 'PT409';
    end if;
    return jsonb_build_object('replayed', true, 'credits', private.ai_credits_snapshot(p_user));
  end if;
  if p_price_version is distinct from v_version then
    raise exception 'PRICE_CHANGED' using errcode = 'PT409',
      detail = jsonb_build_object('priceVersion', v_version)::text;
  end if;
  -- The day's grant first, then bonus credits for what it does not cover.
  v_available := greatest(0, private.ai_daily_grant(p_user) - private.ai_credits_spent(p_user, v_day));
  v_bonus := private.ai_bonus_balance(p_user);
  if v_available + v_bonus < p_amount then
    raise exception 'INSUFFICIENT_CREDITS' using errcode = 'PT409', detail = jsonb_build_object(
      'needed', p_amount,
      'available', v_available + v_bonus,
      'resetsAt', to_char(private.kyiv_day_end(v_day) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    )::text;
  end if;
  -- Second lock, shared by everybody: the month's free money is read and reduced in one step.
  perform pg_advisory_xact_lock(hashtextextended('ai_month:' || v_month::text, 0));
  if private.ai_month_free_usd(v_month) < p_usd_upper then
    raise exception 'AI_MONTH_EXHAUSTED' using errcode = 'PT409';
  end if;
  insert into private.ai_credit_ledger (user_id, op_key, kind, kyiv_day, feature, amount, price_version, bonus_amount)
  values (p_user, p_op_key, 'debit', v_day, p_feature, p_amount, p_price_version, greatest(0, p_amount - v_available));
  -- Which of the bonus cells: the ones that burn first.
  perform private.ai_bonus_allocate(p_user, p_op_key, p_amount - v_available);
  insert into private.ai_month_holds (op_key, month, subject_id, usd_upper)
  values (p_op_key, v_month, p_subject, p_usd_upper)
  on conflict (op_key) do nothing;
  return jsonb_build_object('replayed', false, 'credits', private.ai_credits_snapshot(p_user));
end;
$$;

-- 20261223170000, and the bonus part goes back to those grants.
create or replace function public.service_ai_credit_refund(p_user uuid, p_op_key text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_debit private.ai_credit_ledger;
begin
  if p_user is null or p_op_key is null then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  select * into v_debit from private.ai_credit_ledger l
  where l.user_id = p_user and l.op_key = p_op_key and l.kind = 'debit';
  if found then
    insert into private.ai_credit_ledger (user_id, op_key, kind, kyiv_day, feature, amount, price_version, bonus_amount)
    values (p_user, p_op_key, 'refund', v_debit.kyiv_day, v_debit.feature, v_debit.amount, v_debit.price_version,
      v_debit.bonus_amount)
    on conflict (user_id, op_key, kind) do nothing;
    -- Each cell goes back where it came from, with the day it burns on.
    delete from private.ai_credit_bonus_uses as u where u.user_id = p_user and u.op_key = p_op_key;
  end if;
  perform public.service_ai_credit_settle(p_op_key);
  return private.ai_credits_snapshot(p_user);
end;
$$;

-- 20261223170000, and the days the bonus cells burn on.
create or replace function private.ai_credits_snapshot(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_day date := private.kyiv_today();
  v_grant integer := private.ai_daily_grant(p_user);
  v_daily integer := greatest(0, private.ai_daily_grant(p_user) - private.ai_credits_spent(p_user, private.kyiv_today()));
  v_bonus integer := private.ai_bonus_balance(p_user);
  v_smallest numeric := (select s.credit_usd from private.ai_settings s where s.id);
begin
  return jsonb_build_object(
    'grant', v_grant,
    'daily', v_daily,
    'bonus', v_bonus,
    -- The bonus cells that have a last day, the nearest first.
    'bonusExpires', coalesce((
      select jsonb_agg(jsonb_build_object('amount', d.amount, 'on', d.expires_on::text) order by d.expires_on)
      from (select l.expires_on, sum(l.left_amount)::integer as amount
            from private.ai_bonus_lots(p_user) as l group by l.expires_on
            order by l.expires_on limit 5) as d), '[]'::jsonb),
    'available', v_daily + v_bonus,
    'day', to_char(v_day, 'YYYY-MM-DD'),
    'resetsAt', to_char(private.kyiv_day_end(v_day) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'paidOpen', private.ai_month_free_usd(private.ai_month_of(v_day)) >= v_smallest * 2,
    'recent', '[]'::jsonb
  );
end;
$$;

-- 20261223170000 over the one way of giving; taking back starts with the cells that burn first.
create or replace function public.admin_ai_grant_bonus(p_email text, p_amount integer, p_note text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_ai_admin();
  v_user uuid;
  v_before integer;
begin
  if p_email is null or p_amount is null or p_amount = 0 or abs(p_amount) > 1000000
     or (p_note is not null and char_length(p_note) > 200) then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  select u.id into v_user from auth.users u
  where lower(u.email) = lower(btrim(p_email)) and u.email_confirmed_at is not null;
  if v_user is null then
    raise exception 'NOT_FOUND' using errcode = 'PT409';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || v_user::text, 0));
  v_before := private.ai_bonus_balance(v_user);
  if p_amount < 0 and -p_amount > v_before then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  if p_amount > 0 then
    perform private.ai_grant_bonus_cells(v_user, p_amount, nullif(btrim(coalesce(p_note, '')), ''), v_actor);
  else
    perform private.ai_bonus_allocate(v_user, null, -p_amount);
    insert into private.ai_credit_bonuses (user_id, amount, note, granted_by)
    values (v_user, p_amount, nullif(btrim(coalesce(p_note, '')), ''), v_actor);
  end if;
  insert into private.ai_admin_events (actor_id, kind, subject_id, before, after)
  values (v_actor, 'bonus', v_user, to_jsonb(v_before), to_jsonb(v_before + p_amount));
  return public.admin_ai_budget_overview();
end;
$$;

revoke all on function private.referral_cash_open() from public, anon, authenticated;
revoke all on function private.ai_bonus_lots(uuid) from public, anon, authenticated;
revoke all on function private.ai_bonus_lasting(uuid) from public, anon, authenticated;
revoke all on function private.ai_bonus_settle_debt() from public, anon, authenticated;
revoke all on function private.ai_bonus_allocate(uuid, text, integer) from public, anon, authenticated;
revoke all on function private.ai_grant_bonus_cells(uuid, integer, text, uuid, text) from public, anon, authenticated;

reset lock_timeout;
