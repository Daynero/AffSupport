-- 093 W6 (2/3): referral program — codes, binding, payments, accruals, the cabinet and the
-- administrator's list. Accounting only: no payout, no balance debit, no USDT.
--
-- Who may do what:
--   * a person: read their own code and their own people (`my_referrals`), and enter a code in the
--     "Маю код" field (`redeem_promo_code`). A person can never write a payment, an accrual or a
--     boost: those rows are written only by `admin_record_tariff_payment`, which needs an admin.
--   * the cabinet answer holds a first name or "Учасник N", the plan code and the person's own
--     accruals — never an address, a space or another person's payment.
--
-- `redeem_promo_code` and `admin_create_promo_code` are re-created whole (the earlier files of
-- this wave are not edited): the first learns to bind a referral code when the text is not a
-- promo code, the second refuses a text that is already somebody's referral code.

-- ---------------------------------------------------------------------------------------------
-- Codes

create function private.issue_referral_code(p_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  found_code text;
  candidate text;
  attempt integer;
begin
  select r.code into found_code from public.referral_codes as r where r.user_id = p_user;
  if found_code is not null then
    return found_code;
  end if;
  -- Promo codes and referral codes share one namespace; the lock is the same one
  -- `admin_create_promo_code` takes.
  perform pg_advisory_xact_lock(hashtextextended('code_namespace', 716));
  select r.code into found_code from public.referral_codes as r where r.user_id = p_user;
  if found_code is not null then
    return found_code;
  end if;
  for attempt in 1..30 loop
    select string_agg(
             substr(alphabet, 1 + get_byte(decode(md5(gen_random_uuid()::text || i::text), 'hex'), 0) % length(alphabet), 1),
             '')
      into candidate
    from generate_series(1, 8) as i;
    if not exists (select 1 from public.promo_codes as c where c.code = candidate)
       and not exists (select 1 from public.referral_codes as r where r.code = candidate) then
      insert into public.referral_codes (user_id, code) values (p_user, candidate);
      return candidate;
    end if;
  end loop;
  raise exception 'FAILED' using errcode = 'P0001';
end;
$$;

create function public.my_referral_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return private.issue_referral_code(uid);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Binding. Called by `redeem_promo_code` only, under the person's own lock.

create function private.referral_bind(p_user uuid, p_referrer uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user = p_referrer then
    return private.promo_reject(p_user, 'REFERRAL_SELF');
  end if;
  if exists (select 1 from public.referral_attributions as a where a.referred_id = p_user) then
    return private.promo_reject(p_user, 'REFERRAL_ALREADY_BOUND');
  end if;
  -- A brought B, so B's code cannot bring A.
  if exists (select 1 from public.referral_attributions as a
             where a.referred_id = p_referrer and a.referrer_id = p_user) then
    return private.promo_reject(p_user, 'REFERRAL_MUTUAL');
  end if;
  begin
    insert into public.referral_attributions (referred_id, referrer_id, code)
    values (p_user, p_referrer, p_code);
  exception when unique_violation then
    return private.promo_reject(p_user, 'REFERRAL_ALREADY_BOUND');
  end;
  insert into public.acquisition_sources (user_id, kind, value)
  values (p_user, 'ref', p_code)
  on conflict (user_id) do nothing;
  return jsonb_build_object('ok', true, 'outcome', 'referral_bound');
end;
$$;

revoke all on function private.issue_referral_code(uuid) from public, anon, authenticated;
revoke all on function private.referral_bind(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.my_referral_code() from public, anon;
grant execute on function public.my_referral_code() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Re-created functions (bodies copied from 20270201200000 with the lines marked 093 W6 added).

create or replace function public.redeem_promo_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  norm text := upper(btrim(coalesce(p_code, '')));
  email text;
  promo public.promo_codes%rowtype;
  new_plan public.tariff_plans%rowtype;
  existing public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  today date := private.kyiv_today();
  recent integer;
  stopped boolean;
  code_rank integer;
  existing_rank integer;
  team uuid;
  candidates integer;
  capacity integer;
  new_ends date;
  new_extra integer := 0;
  outcome text;
  was_allowed boolean := false;
  event_kind text;
  referrer uuid;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  email := private.team_confirmed_email(uid)::text;
  if email is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  -- Lock order is fixed: the person first, then the code. Two people on one code only meet on
  -- the code's row lock; one person on two codes is serialised by the first lock.
  perform pg_advisory_xact_lock(hashtextextended('promo_user:' || uid::text, 715));

  delete from public.promo_attempts where user_id = uid and created_at < now() - interval '1 day';
  select count(*) into recent from public.promo_attempts
  where user_id = uid and created_at > now() - interval '1 hour';
  if recent >= 5 then
    return jsonb_build_object('ok', false, 'code', 'PROMO_RATE_LIMITED');
  end if;

  if norm !~ '^[A-Z0-9]{4,24}$' then
    return private.promo_reject(uid, 'PROMO_NOT_FOUND');
  end if;
  select * into promo from public.promo_codes as c where c.code = norm for update;
  if promo.id is null then
    -- Not a promo code: a person's own referral code binds, it does not activate a plan.
    select r.user_id into referrer from public.referral_codes as r where r.code = norm;
    if referrer is null then
      return private.promo_reject(uid, 'PROMO_NOT_FOUND');
    end if;
    return private.referral_bind(uid, referrer, norm);
  end if;
  select * into new_plan from public.tariff_plans as p where p.code = promo.plan_code and p.active;
  if not promo.active
     or (promo.expires_at is not null and promo.expires_at <= now())
     or new_plan.code is null
     or private.tariff_plan_rank(promo.plan_code) is null then
    return private.promo_reject(uid, 'PROMO_EXPIRED');
  end if;
  -- One account, one activation of a code; and one student code per account for all time.
  if exists (select 1 from public.promo_redemptions as r where r.code_id = promo.id and r.user_id = uid)
     or (promo.plan_code = 'student' and exists (
           select 1 from public.promo_redemptions as r
           join public.promo_codes as c on c.id = r.code_id
           where r.user_id = uid and c.plan_code = 'student')) then
    return private.promo_reject(uid, 'PROMO_ALREADY_USED');
  end if;
  if (select count(*) from public.promo_redemptions as r where r.code_id = promo.id) >= promo.max_redemptions then
    return private.promo_reject(uid, 'PROMO_EXHAUSTED');
  end if;

  perform private.claim_space_tariffs(uid);
  code_rank := private.tariff_plan_rank(promo.plan_code);

  select * into existing from public.space_tariffs as t
  where t.owner_id = uid and t.revoked_at is null
  order by t.ends_on desc, t.created_at desc
  limit 1
  for update;

  if existing.id is not null then
    stopped := existing.ends_on + 3 < today;
    -- A plan outside the four known ones is never replaced by a code.
    existing_rank := coalesce(private.tariff_plan_rank(existing.plan_code), 99);
    if not stopped and code_rank < existing_rank then
      -- The code is not spent: the refusal records an attempt, not a redemption.
      return private.promo_reject(uid, 'PROMO_LOWER_PLAN');
    end if;
    team := existing.team_id;
    if stopped then
      outcome := 'restarted';
      new_ends := today + promo.days;
      new_extra := 0;
      event_kind := 'extended';
    elsif code_rank > existing_rank then
      -- A paid (administrator's) tariff of another plan is never touched by a code, and a trial's
      -- remaining days are never converted into a higher plan: the code replaces the trial.
      if existing.source <> 'trial' then
        return private.promo_reject(uid, 'PROMO_HAS_PLAN');
      end if;
      outcome := 'upgraded';
      new_ends := today + promo.days;
      new_extra := 0;
      event_kind := 'updated';
    else
      outcome := 'extended';
      new_ends := greatest(existing.ends_on, today) + promo.days;
      new_extra := existing.extra_seats;
      event_kind := 'extended';
    end if;
    capacity := new_plan.base_seats + new_extra;
    if team is not null then
      if capacity < private.team_seats_used(team) then
        return private.promo_reject(uid, 'PROMO_SEATS_IN_USE');
      end if;
      was_allowed := private.team_workspace_allowed(team);
    end if;
    update public.space_tariffs as t
       set plan_code = new_plan.code,
           ends_on = new_ends,
           extra_seats = new_extra,
           external_ref = coalesce(t.external_ref, 'code:' || norm),
           updated_at = clock_timestamp()
     where t.id = existing.id
    returning * into tariff;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
    values (tariff.id, tariff.team_id, uid, event_kind,
            private.space_tariff_snapshot(existing),
            private.space_tariff_snapshot(tariff) || jsonb_build_object('promo', norm));
  else
    -- No live tariff. A person with exactly one space of their own and no tariff on it gets the
    -- tariff on that space; otherwise it waits for the space they create (the same path an
    -- administrator's grant to an address takes).
    select count(*), min(tm.id::text)::uuid into candidates, team
    from public.teams as tm
    where tm.owner_id = uid and tm.status = 'active'
      and not exists (select 1 from public.space_tariffs as o
                      where o.team_id = tm.id and o.revoked_at is null);
    if candidates <> 1 then
      team := null;
    elsif new_plan.base_seats < private.team_seats_used(team) then
      return private.promo_reject(uid, 'PROMO_SEATS_IN_USE');
    else
      was_allowed := private.team_workspace_allowed(team);
    end if;
    outcome := 'granted';
    insert into public.space_tariffs (
      owner_email, owner_id, team_id, plan_code, extra_seats, ends_on, source, external_ref,
      claimed_at, bound_at
    ) values (
      email, uid, team, new_plan.code, 0, today + promo.days, 'trial', 'code:' || norm,
      clock_timestamp(), case when team is not null then clock_timestamp() end
    ) returning * into tariff;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (tariff.id, tariff.team_id, uid, 'granted',
            private.space_tariff_snapshot(tariff) || jsonb_build_object('promo', norm));
  end if;

  -- Bonus cells go the way an administrator's bonus does: a row in the bonus ledger, under the
  -- same per-person lock.
  if promo.bonus_credits is not null then
    perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || uid::text, 0));
    insert into private.ai_credit_bonuses (user_id, amount, note)
    values (uid, promo.bonus_credits, 'promo ' || norm);
  end if;

  insert into public.promo_redemptions (code_id, user_id, plan_code, days, outcome, tariff_id, bonus_credits)
  values (promo.id, uid, new_plan.code, promo.days, outcome, tariff.id, promo.bonus_credits);

  insert into public.acquisition_sources (user_id, kind, value)
  values (uid, 'code', norm)
  on conflict (user_id) do nothing;

  perform private.after_space_tariff_change(tariff.team_id, was_allowed);

  return jsonb_build_object(
    'ok', true,
    'outcome', outcome,
    'planCode', tariff.plan_code,
    'endsOn', tariff.ends_on::text,
    'teamId', tariff.team_id,
    'bonusCredits', promo.bonus_credits
  );
end;
$$;

create or replace function public.admin_create_promo_code(
  p_code text,
  p_plan text,
  p_days integer,
  p_max_redemptions integer,
  p_expires_at timestamptz default null,
  p_owner_label text default null,
  p_bonus_credits integer default null,
  p_then_plan text default null,
  p_then_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  norm text := upper(btrim(coalesce(p_code, '')));
  created public.promo_codes%rowtype;
begin
  if norm = '' then
    norm := upper(substr(md5(gen_random_uuid()::text), 1, 8));
  end if;
  -- Promo codes and referral codes share one namespace.
  perform pg_advisory_xact_lock(hashtextextended('code_namespace', 716));
  if norm !~ '^[A-Z0-9]{4,24}$'
     or private.tariff_plan_rank(p_plan) is null
     or not exists (select 1 from public.tariff_plans as p where p.code = p_plan and p.active)
     or p_days is null or p_days not between 1 and 366
     or p_max_redemptions is null or p_max_redemptions not between 1 and 100000
     or (p_bonus_credits is not null and p_bonus_credits not between 1 and 100000)
     or (p_owner_label is not null and char_length(btrim(p_owner_label)) > 120)
     or (p_then_plan is null) <> (p_then_days is null)
     or (p_then_plan is not null and (
           private.tariff_plan_rank(p_then_plan) is null
           or p_then_days not between 1 and 366
           or not exists (select 1 from public.tariff_plans as p where p.code = p_then_plan and p.active))) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if exists (select 1 from public.referral_codes as r where r.code = norm) then
    raise exception 'PROMO_CODE_EXISTS' using errcode = 'P0001';
  end if;
  begin
    insert into public.promo_codes (
      code, plan_code, days, then_plan_code, then_days, bonus_credits, max_redemptions,
      expires_at, owner_label, created_by
    ) values (
      norm, p_plan, p_days, p_then_plan, p_then_days, p_bonus_credits, p_max_redemptions,
      p_expires_at, nullif(btrim(p_owner_label), ''), actor
    ) returning * into created;
  exception when unique_violation then
    raise exception 'PROMO_CODE_EXISTS' using errcode = 'P0001';
  end;
  return private.promo_code_json(created);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Daily cells: the sum of boosts in force is added to the grant. Behaviour without a boost is the
-- one of 20261223100000 exactly. A boost covers [starts_on, ends_on) in Kyiv days.

create or replace function private.ai_daily_grant(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select g.daily_grant from private.ai_credit_grants g where g.user_id = p_user),
    (select s.base_daily_grant from private.ai_settings s where s.id)
  ) + coalesce((
    select sum(b.extra_daily)::integer
    from private.ai_credit_boosts b
    where b.user_id = p_user
      and private.kyiv_today() >= b.starts_on
      and private.kyiv_today() < b.ends_on
  ), 0);
$$;

-- ---------------------------------------------------------------------------------------------
-- Payments and accruals (administrator only).

create function public.admin_record_tariff_payment(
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
     or p_amount <= 0 or p_amount > 100000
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

  insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on, note, created_by)
  values (tariff.id, payer, amount, p_paid_on, nullif(btrim(p_note), ''), actor)
  on conflict (tariff_id, paid_on, amount_usd) do nothing
  returning * into payment;
  if payment.id is null then
    -- The same payment again: the first one stands, nothing is accrued twice.
    select * into payment from public.tariff_payments as x
    where x.tariff_id = tariff.id and x.paid_on = p_paid_on and x.amount_usd = amount;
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

-- A refunded payment: its accrual stops counting. Safe to repeat.
create function public.admin_void_tariff_payment(p_payment uuid)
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
-- The cabinet of the person who brought others. Their own code, their own people, their own sums.

create function public.my_referrals()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  today date := private.kyiv_today();
  my_code text;
  settings public.referral_settings%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  my_code := private.issue_referral_code(uid);
  select * into settings from public.referral_settings as s where s.id;
  return jsonb_build_object(
    'code', my_code,
    'percent', settings.percent,
    'months', settings.months,
    'totals', (
      select jsonb_build_object(
        'pending', coalesce(sum(a.amount_usd) filter (where a.voided_at is null and today < a.confirm_after), 0),
        'confirmed', coalesce(sum(a.amount_usd) filter (where a.voided_at is null and today >= a.confirm_after), 0))
      from public.referral_accruals as a
      where a.referrer_id = uid
    ),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'n', q.n,
        -- No name: null. The web draws «Учасник {n}» / «Member {n}» in the person's language.
        'name', case
          when q.display_name is not null and btrim(q.display_name) <> '' and q.display_name not like '%@%'
            then split_part(btrim(q.display_name), ' ', 1)
          else null end,
        'plan', q.plan,
        'since', q.since,
        'pending', q.pending,
        'confirmed', q.confirmed) order by q.n)
      from (
        select
          row_number() over (order by att.created_at, att.referred_id) as n,
          pr.display_name,
          (select t.plan_code from public.space_tariffs as t
           where t.owner_id = att.referred_id and t.revoked_at is null and t.ends_on + 3 >= today
           order by t.ends_on desc limit 1) as plan,
          att.created_at::date::text as since,
          coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                    where a.referrer_id = uid and a.referred_id = att.referred_id
                      and a.voided_at is null and today < a.confirm_after), 0) as pending,
          coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                    where a.referrer_id = uid and a.referred_id = att.referred_id
                      and a.voided_at is null and today >= a.confirm_after), 0) as confirmed
        from public.referral_attributions as att
        left join public.profiles as pr on pr.id = att.referred_id
        where att.referrer_id = uid
      ) as q
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Administrator: who brought whom, the payments, the accruals, each referrer's balance.

create function public.admin_list_referrals()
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
              'state', case when a.voided_at is not null then 'void'
                            when today < a.confirm_after then 'pending'
                            else 'confirmed' end) end) order by p.paid_on desc)
          from public.tariff_payments as p
          left join public.referral_accruals as a on a.payment_id = p.id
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

revoke all on function public.admin_record_tariff_payment(uuid, numeric, date, text) from public, anon;
revoke all on function public.admin_void_tariff_payment(uuid) from public, anon;
revoke all on function public.my_referrals() from public, anon;
revoke all on function public.admin_list_referrals() from public, anon;
grant execute on function public.admin_record_tariff_payment(uuid, numeric, date, text) to authenticated;
grant execute on function public.admin_void_tariff_payment(uuid) to authenticated;
grant execute on function public.my_referrals() to authenticated;
grant execute on function public.admin_list_referrals() to authenticated;
