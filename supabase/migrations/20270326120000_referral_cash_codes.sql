-- 099 «Приведи друга» with money out (owner, 2026-12-24), part 3 of 4: the codes and the cabinet.
--
-- * A person's own code and a partner's public one are taken with the first payment for a plan and
--   nowhere else (decision 3): the code travels with the invoice and binds when the money comes.
-- * A school makes one-time codes for its students, 30 in any 30 days: «Старт» for two months, and the
--   student is the school's (decision 20). Such a code is a promo code with an owner.
-- * One cabinet, two states (decision 19): a partner's one has their codes too.

-- It changes tables people pay through: rather fail and be run again than hold everyone up behind one lock.
set lock_timeout = '600ms';

alter table public.referral_settings
  add column student_months smallint not null default 2,
  add column student_code_months smallint not null default 1,
  add constraint referral_settings_student_check
    check (student_months between 1 and 12 and student_code_months between 1 and 12);

create index promo_codes_referrer_idx on public.promo_codes (referrer_id, created_at) where referrer_id is not null;

-- Whether a code of any kind, there now or once, looks the same. The caller holds the `code_namespace` lock.
create function private.referral_code_taken(p_code text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.code_names as n where n.look = private.code_look(p_code));
$$;

create function private.referral_random_code(p_length integer)
returns text
language sql
volatile
set search_path = ''
as $$
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789',
           1 + get_byte(decode(md5(gen_random_uuid()::text || i::text), 'hex'), 0) % 31, 1), '')
  from generate_series(1, p_length) as i;
$$;

create or replace function private.issue_referral_code(p_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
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
    candidate := private.referral_random_code(8);
    if not private.referral_code_taken(candidate) then
      insert into public.referral_codes (user_id, code) values (p_user, candidate);
      return candidate;
    end if;
  end loop;
  raise exception 'FAILED' using errcode = 'P0001';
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
  if private.referral_code_taken(norm) then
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

create or replace function public.admin_list_promo_codes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(private.promo_code_json(c) order by c.created_at desc, c.id)
    from public.promo_codes as c
    -- Students' codes belong to their partner and are counted there.
    where c.referrer_id is null
  ), '[]'::jsonb);
end;
$$;

-- 20270201600000, and: other people's codes wait for the payment, a school's code binds its student.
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

  if private.referral_cash_open() then
    -- Typed with a space or in the other alphabet, it is the same code, as everywhere else.
    norm := coalesce((select c.code from public.promo_codes as c
                      where private.code_look(c.code) = private.code_look(p_code)
                      order by (c.code = norm) desc, c.created_at limit 1), norm);
  end if;
  if private.referral_cash_open() and not exists (select 1 from public.promo_codes as c where c.code = norm)
     and exists (select 1 from private.referral_code_owner(p_code)) then
    -- Decision 3: a person's or a partner's code is taken with the first payment for a plan, there only.
    return jsonb_build_object('ok', false, 'code', 'CODE_AT_PAYMENT');
  end if;
  if norm !~ '^[A-Z0-9]{4,24}$' then
    return private.promo_reject(uid, 'PROMO_NOT_FOUND');
  end if;
  select * into promo from public.promo_codes as c where c.code = norm for update;
  if promo.id is null and private.referral_cash_open() then
    return private.promo_reject(uid, 'PROMO_NOT_FOUND');
  end if;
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
  if promo.referrer_id is not null then
    -- A student's code of a school (decision 20): two calendar months from today.
    if promo.referrer_id = uid then
      return private.promo_reject(uid, 'REFERRAL_SELF');
    end if;
    if not exists (select 1 from private.referral_partners as p where p.user_id = promo.referrer_id and p.active) then
      return private.promo_reject(uid, 'PROMO_EXPIRED');
    end if;
    promo.days := (today + make_interval(months => (
      select s.student_months::integer from public.referral_settings as s where s.id)))::date - today;
  end if;
  -- One account, one activation of a code; one student code per account for all time, and one
  -- school's code too.
  if exists (select 1 from public.promo_redemptions as r where r.code_id = promo.id and r.user_id = uid)
     or (promo.plan_code = 'student' and exists (
           select 1 from public.promo_redemptions as r
           join public.promo_codes as c on c.id = r.code_id
           where r.user_id = uid and c.plan_code = 'student'))
     or (promo.referrer_id is not null and exists (
           select 1 from public.promo_redemptions as r
           join public.promo_codes as c on c.id = r.code_id
           where r.user_id = uid and c.referrer_id is not null)) then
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

  -- Bonus cells go the way an administrator's bonus does.
  if promo.bonus_credits is not null then
    perform private.ai_grant_bonus_cells(uid, promo.bonus_credits, 'promo ' || norm);
  end if;

  insert into public.promo_redemptions (code_id, user_id, plan_code, days, outcome, tariff_id, bonus_credits)
  values (promo.id, uid, new_plan.code, promo.days, outcome, tariff.id, promo.bonus_credits);

  -- The school brought this student, unless somebody did before, or they already paid by themselves.
  -- The activation stands either way.
  if promo.referrer_id is not null
     and private.plan_paid_since(uid) is null then
    insert into public.referral_attributions (referred_id, referrer_id, code, source)
    values (uid, promo.referrer_id, norm, 'student')
    on conflict do nothing;
  end if;

  insert into public.acquisition_sources (user_id, kind, value)
  values (uid, 'code', case when promo.referrer_id is not null then 'student' else norm end)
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

-- 20270201200000, and a person's code does not get into the sources.
create or replace function public.record_acquisition_source(p_kind text, p_value text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  clean text := coalesce(btrim(p_value), '');
  written integer;
begin
  if uid is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('code', 'ref', 'src', 'direct') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- Whose code it was is no matter of the source: only whether a person's, a partner's or a school's.
  -- What no source may look like is not looked up: the answer would tell whether there is such a code.
  if p_kind in ('code', 'ref') and clean ~ '^[A-Za-z0-9_-]{1,64}$' and private.referral_cash_open() then
    clean := coalesce(
      (select owner.source from private.referral_code_owner(clean) as owner),
      (select 'student' from public.promo_codes as c
        where c.code = private.code_norm(clean) and c.referrer_id is not null),
      clean);
  end if;
  if p_kind = 'direct' then
    clean := '';
  elsif clean !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  elsif p_kind = 'code' and clean not in ('personal', 'partner', 'student') then
    clean := upper(clean);
  end if;
  insert into public.acquisition_sources (user_id, kind, value)
  values (uid, p_kind, clean)
  on conflict (user_id) do nothing;
  get diagnostics written = row_count;
  return jsonb_build_object('recorded', written > 0);
end;
$$;

-- A school that is gone leaves no plans to hand out: its code is not an administrator's one.
create function private.close_student_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.active := false;
  return new;
end;
$$;
revoke all on function private.close_student_code() from public, anon, authenticated;
create trigger promo_codes_close_student before update of referrer_id on public.promo_codes
  for each row when (old.referrer_id is not null and new.referrer_id is null)
  execute function private.close_student_code();

-- What a person is told about a code that cannot be taken; null: it can. A wrong code counts
-- against the same five an hour as a promo code, wherever it is typed.
create function private.referral_code_refused(p_user uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  refusal text;
begin
  if not private.referral_cash_open() then
    return jsonb_build_object('ok', false, 'code', 'REFERRAL_OFF');
  end if;
  if (select count(*) from public.promo_attempts as a
      where a.user_id = p_user and a.created_at > now() - interval '1 hour') >= 5 then
    return jsonb_build_object('ok', false, 'code', 'PROMO_RATE_LIMITED');
  end if;
  refusal := private.referral_code_refusal(p_user, p_code);
  if refusal = 'PROMO_NOT_FOUND' then
    if exists (select 1 from public.promo_codes as c where private.code_look(c.code) = private.code_look(p_code)) then
      -- A code with a plan in it is not a wrong one: `redeem_promo_code` takes it, and counts it.
      return jsonb_build_object('ok', false, 'code', 'CODE_IS_PLAN');
    end if;
    return private.promo_reject(p_user, refusal);
  end if;
  return case when refusal is not null then jsonb_build_object('ok', false, 'code', refusal) end;
end;
$$;

-- Asked by the payment screen, so the person sees what the code gives before they pay.
create function public.referral_code_check(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  norm text := private.code_norm(p_code);
  refused jsonb;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The same lock as in `redeem_promo_code`: tries sent at once are counted one after another.
  perform pg_advisory_xact_lock(hashtextextended('promo_user:' || uid::text, 715));
  refused := private.referral_code_refused(uid, norm);
  if refused is not null then
    return refused;
  end if;
  return (select jsonb_build_object('ok', true, 'code', owner.code, 'source', owner.source,
                   'bonusDays', case when owner.source = 'personal' then s.bonus_days else 0 end,
                   'cells', case when owner.source = 'partner' then s.partner_cells else 0 end)
          from private.referral_code_owner(norm) as owner, public.referral_settings as s where s.id);
end;
$$;

-- 20270225200000, and the code goes with the invoice.
drop function public.service_billing_create(uuid, uuid, integer, uuid, text, text, integer, integer, integer, text, integer, boolean, text, text, integer);
create or replace function public.service_billing_create(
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
  p_expected_due integer default null,
  -- The code of the person or the partner who brought the payer.
  p_referral text default null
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
  referral text := nullif(private.code_norm(p_referral), '');
  refused jsonb;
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

  if referral is not null then
    refused := case when p_kind is distinct from 'plan'
                    then jsonb_build_object('ok', false, 'code', 'REFERRAL_NOT_FIRST')
                    else private.referral_code_refused(p_user, referral) end;
    if refused is not null then
      return refused;
    end if;
    select owner.code into referral from private.referral_code_owner(referral) as owner;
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
    provider, expires_at, referral_code
  ) values (
    p_user, p_request, p_team, p_kind, terms.plan_code, terms.extra_seats, terms.helper_seats,
    terms.storage_gb, terms.months, terms.cells, terms.basis, terms.next_before, terms.starts,
    -- It goes to this very plan, wherever it is by then: a plan that waited may have its space.
    terms.tariff_id,
    terms.price_cents, terms.credit_cents, terms.credit_days, terms.amount_cents, bonus, provider.code,
    now() + make_interval(mins => settings.invoice_minutes), referral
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

-- ---------------------------------------------------------------------------------------------
-- A school's codes for its students

-- A school takes its codes at once: all of them, or none when they do not fit the 30 days.
create function public.create_referral_student_codes(p_count integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  partner private.referral_partners%rowtype;
  settings public.referral_settings%rowtype;
  candidate text;
  last_day date;
  made text[] := '{}';
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_count is null or p_count not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The row lock makes two presses at once count one after the other.
  select * into partner from private.referral_partners as p where p.user_id = uid and p.active for update;
  if partner.user_id is null or not private.referral_cash_open() then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if (select count(*) from public.promo_codes as c
      where c.referrer_id = uid and c.created_at > now() - interval '30 days') + p_count > partner.student_limit then
    raise exception 'STUDENT_CODES_LIMIT' using errcode = 'P0001';
  end if;
  select * into settings from public.referral_settings as s where s.id;
  last_day := (private.kyiv_today() + make_interval(months => settings.student_code_months))::date;
  perform pg_advisory_xact_lock(hashtextextended('code_namespace', 716));
  for step in 1..p_count loop
    loop
      candidate := private.referral_random_code(10);
      exit when not private.referral_code_taken(candidate);
    end loop;
    -- The days are counted when the code is used; these are only their usual number.
    insert into public.promo_codes (code, plan_code, days, max_redemptions, expires_at, referrer_id, created_by)
    values (candidate, 'start', settings.student_months * 30, 1, private.kyiv_day_end(last_day), uid, uid);
    made := made || candidate;
  end loop;
  return jsonb_build_object('codes', to_jsonb(made), 'validUntil', last_day::text);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- A partner's public code

-- A code that would pass its partner off as SOTY. Digits that stand for letters are read as letters.
create function private.referral_code_reserved(p_code text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1
    from unnest(array['SOTY', 'ADMIN', 'АДМІН', 'АДМИН', 'SUPPORT', 'САПОРТ', 'ПІДТРИМК', 'ПОДДЕРЖК',
                      'OFFICIAL', 'ОФІЦІЙН', 'ОФИЦИАЛ', 'MODERATOR', 'МОДЕРАТОР', 'СОТІ', 'СОТИ']) as word
    cross join lateral (select strpos(translate(private.code_look(p_code), '457', 'AST'),
                                      translate(private.code_look(word), '457', 'AST')) as place) as found
    -- «ВИСОТИ» is an ordinary word: these two only pass for SOTY at the beginning.
    where case when word in ('СОТІ', 'СОТИ') then place = 1 else place > 0 end);
$$;

create function private.referral_public_codes_of(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
          select jsonb_agg(jsonb_build_object('code', c.code, 'current', c.is_current, 'active', c.active,
                   'people', (select count(*) from public.referral_attributions as a
                              where a.referrer_id = c.user_id and a.code = c.code))
                 order by c.is_current desc, c.created_at desc, c.code)
          from private.referral_public_codes as c where c.user_id = p_user), '[]'::jsonb);
$$;

-- The code a partner shows from now on. The ones before it go on bringing people; one of them can be
-- shown again and takes no new place. The limit counts every
-- code they ever had, the first one included.
create function private.set_referral_public_code(p_user uuid, p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  norm text := private.code_norm(p_code);
  mine private.referral_public_codes%rowtype;
begin
  -- Two changes at once count one after the other. The namespace lock comes second everywhere.
  perform 1 from private.referral_partners as p where p.user_id = p_user for update;
  select * into mine from private.referral_public_codes as c
  where c.user_id = p_user and c.look = private.code_look(norm);
  if mine.code is not null then
    if not mine.active then
      raise exception 'PUBLIC_CODE_OFF' using errcode = 'P0001';
    end if;
  else
    if char_length(norm) not between 4 and 24
       or translate(norm, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ', '') <> '' then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    if private.referral_code_reserved(norm) then
      raise exception 'PUBLIC_CODE_RESERVED' using errcode = 'P0001';
    end if;
    if (select count(*) from private.referral_public_codes as c where c.user_id = p_user)
       >= private.referral_public_limit() then
      raise exception 'PUBLIC_CODES_LIMIT' using errcode = 'P0001';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('code_namespace', 716));
    if private.referral_code_taken(norm) then
      raise exception 'PUBLIC_CODE_TAKEN' using errcode = 'P0001';
    end if;
    insert into private.referral_public_codes (code, user_id) values (norm, p_user);
    mine.code := norm;
  end if;
  update private.referral_public_codes as c set is_current = false
   where c.user_id = p_user and c.is_current and c.code <> mine.code;
  update private.referral_public_codes as c set is_current = true
   where c.code = mine.code and not c.is_current;
end;
$$;

create function private.referral_public_limit()
returns integer
language sql
immutable
set search_path = ''
as $$ select 20; $$;

create function public.set_referral_public_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not private.team_profile_active(uid) or not private.referral_cash_open()
     or not exists (select 1 from private.referral_partners as p where p.user_id = uid and p.active) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform private.set_referral_public_code(uid, p_code);
  return jsonb_build_object(
    'publicCode', (select c.code from private.referral_public_codes as c where c.user_id = uid and c.is_current),
    'publicCodes', private.referral_public_codes_of(uid),
    'publicLimit', private.referral_public_limit());
end;
$$;

-- One code of a partner off, or on again. People it brought stay theirs.
create function public.admin_set_referral_public_code_active(p_code text, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
begin
  perform private.require_tariff_admin();
  if p_active is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select c.user_id into owner from private.referral_public_codes as c where c.look = private.code_look(p_code);
  if owner is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform 1 from private.referral_partners as p where p.user_id = owner for update;
  update private.referral_public_codes as c
     set active = p_active, is_current = c.is_current and p_active
   where c.look = private.code_look(p_code);
  -- The partner is never left without a code to show while one of theirs works.
  if not exists (select 1 from private.referral_public_codes as c where c.user_id = owner and c.is_current) then
    update private.referral_public_codes as c set is_current = true
     where c.code = (select x.code from private.referral_public_codes as x
                     where x.user_id = owner and x.active order by x.created_at desc, x.code limit 1);
  end if;
  return jsonb_build_object('publicCodes', private.referral_public_codes_of(owner));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The cabinet

create or replace function public.my_referrals()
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
  partner private.referral_partners%rowtype;
  share record;
  next_payout date;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  my_code := private.issue_referral_code(uid);
  select * into settings from public.referral_settings as s where s.id;
  select * into partner from private.referral_partners as p where p.user_id = uid and p.active;
  select * into share from private.referral_share(uid);
  next_payout := private.referral_next_payout_on(uid);
  return (
    with accrued as materialized (
      select a.referred_id, a.payment_id, a.amount_usd, a.parts,
             a.voided_at is null as stands,
             today >= a.confirm_after as ripe,
             private.referral_part_day(coalesce(a.paid_from, p.paid_on), a.part) as month_from,
             private.referral_part_day(coalesce(a.paid_from, p.paid_on), a.part + 1) as month_to,
             private.referral_part(p.amount_usd, p.amount_usd, a.percent, a.part, a.parts) as whole_usd,
             coalesce(a.voided_at, a.cut_at) as removed_at,
             p.billing_payment_id is not null as by_provider,
             coalesce(i.kind, 'plan') as bought
      from public.referral_accruals as a
      join public.tariff_payments as p on p.id = a.payment_id
      left join private.billing_payments as b on b.id = p.billing_payment_id
      left join private.billing_invoices as i on i.id = b.invoice_id
      where a.referrer_id = uid
    ),
    people as (
      select row_number() over (order by att.created_at, att.referred_id) as n,
             att.referred_id, att.source, att.created_at,
             -- No name: null. The web draws «Учасник {n}» / «Member {n}» in the person's language.
             case when pr.display_name is not null and btrim(pr.display_name) <> '' and pr.display_name not like '%@%'
                  then split_part(btrim(pr.display_name), ' ', 1) end as name
      from public.referral_attributions as att
      left join public.profiles as pr on pr.id = att.referred_id
      where att.referrer_id = uid
    )
    select jsonb_build_object(
      'code', my_code,
      'percent', share.percent,
      'months', share.months,
      'holdDays', settings.hold_days,
      'minPayoutUsd', settings.min_payout_usd,
      'payoutsEnabled', settings.payouts_enabled and settings.cash_open,
      'payoutFeeUsd', settings.payout_fee_usd,
      -- Set only while the next payout has to wait.
      'nextPayoutOn', case when today < next_payout then next_payout::text end,
      'totals', jsonb_build_object(
        -- `pending` and `confirmed` are the older pair: held, and past the hold.
        'pending', coalesce((select sum(a.amount_usd) from accrued as a where a.stands and not a.ripe), 0),
        'confirmed', coalesce((select sum(a.amount_usd) from accrued as a where a.stands and a.ripe), 0),
        'accrued', coalesce((select sum(a.amount_usd) from accrued as a where a.stands), 0),
        'onHold', coalesce((select sum(a.amount_usd) from accrued as a where a.stands and not a.ripe), 0),
        'available', private.referral_available(uid),
        -- Paid out and then refunded. The next accruals cover it; the person never pays it.
        'debt', greatest(0, -private.billing_bonus_balance(uid)) / 100.0,
        -- What the plans people hold now bring in a month. Packs of cells are bought once.
        'monthly', coalesce((select sum(a.amount_usd) from accrued as a
          where a.stands and a.bought <> 'cells' and today >= a.month_from and today < a.month_to), 0),
        'requested', coalesce((select sum(r.amount_usd) from public.referral_requests as r
          where r.user_id = uid and r.status = 'requested'), 0),
        'paid', coalesce((select sum(r.amount_usd) from public.referral_requests as r
          where r.user_id = uid and r.status = 'done' and r.kind = 'usdt'), 0),
        'spent', coalesce((select sum(r.amount_usd) from public.referral_requests as r
          where r.user_id = uid and r.status = 'done' and r.kind = 'soty'), 0)
      ),
      'openRequests', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', r.kind, 'number', r.number, 'amountUsd', r.amount_usd, 'feeUsd', r.fee_usd,
          'purpose', r.purpose, 'requestedAt', r.requested_at) order by r.requested_at)
        from public.referral_requests as r
        where r.user_id = uid and r.status = 'requested'
      ), '[]'::jsonb),
      'lastDecided', (
        select jsonb_build_object('kind', r.kind, 'status', r.status, 'amountUsd', r.amount_usd,
                                  'decidedAt', r.decided_at)
        from public.referral_requests as r
        where r.user_id = uid and r.status <> 'requested'
        order by r.decided_at desc nulls last, r.requested_at desc
        limit 1
      ),
      -- Every payout with its hash (decision 13). The address stays out of the answer.
      'payouts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'number', r.number, 'status', r.status, 'amountUsd', r.amount_usd, 'feeUsd', r.fee_usd,
          'sentUsd', r.sent_usd, 'txHash', r.tx_hash, 'requestedAt', r.requested_at,
          'decidedAt', r.decided_at) order by r.requested_at desc)
        from (select * from public.referral_requests as q
              where q.user_id = uid and q.kind = 'usdt' order by q.requested_at desc limit 50) as r
      ), '[]'::jsonb),
      -- What a refund took away, and whose (decision 10).
      'removed', coalesce((
        select jsonb_agg(jsonb_build_object('n', q.n, 'name', q.name, 'amountUsd', q.usd,
          'on', q.on_day::text, 'reason', case when q.by_provider then 'refund' else 'void' end)
          order by q.on_day desc)
        from (
          select who.n, who.name, a.by_provider, max(private.kyiv_today(a.removed_at)) as on_day,
                 sum(a.whole_usd - case when a.stands then a.amount_usd else 0 end) as usd
          from accrued as a left join people as who on who.referred_id = a.referred_id
          where a.removed_at is not null
          group by a.payment_id, who.n, who.name, a.by_provider
          order by on_day desc limit 50
        ) as q where q.usd > 0
      ), '[]'::jsonb),
      'people', coalesce((
        select jsonb_agg(jsonb_build_object(
          'n', who.n, 'name', who.name, 'source', who.source,
          'plan', (select t.plan_code from public.space_tariffs as t
                   where t.owner_id = who.referred_id and t.revoked_at is null and t.ends_on + 3 >= today
                   order by t.ends_on desc limit 1),
          'since', who.created_at::date::text,
          'pending', sums.pending,
          'confirmed', sums.confirmed,
          'monthly', sums.monthly,
          -- A plan paid for a year: which of its months counts now, and how many bring a share. Not
          -- always twelve: the ones after the anniversary of the first payment bring none.
          'year', year.parts) order by who.n)
        from people as who
        cross join lateral (
          select coalesce(sum(a.amount_usd) filter (where not a.ripe), 0) as pending,
                 coalesce(sum(a.amount_usd) filter (where a.ripe), 0) as confirmed,
                 coalesce(sum(a.amount_usd) filter (
                   where a.bought <> 'cells' and today >= a.month_from and today < a.month_to), 0) as monthly
          from accrued as a where a.referred_id = who.referred_id and a.stands
        ) as sums
        left join lateral (
          select jsonb_build_object('done', count(*) filter (where today >= a.month_from), 'total', count(*)) as parts
          from accrued as a
          where a.stands and a.amount_usd > 0 and a.payment_id = (
            select x.payment_id from accrued as x
            where x.referred_id = who.referred_id and x.stands and x.parts = 12 and x.amount_usd > 0
              and x.bought = 'plan' and today >= x.month_from and today < x.month_to
            order by x.month_from desc, x.payment_id limit 1)
          having count(*) > 0
        ) as year on true
      ), '[]'::jsonb),
      'partner', case when partner.user_id is not null then jsonb_build_object(
        'publicCode', (select c.code from private.referral_public_codes as c where c.user_id = uid and c.is_current),
        'publicCodes', private.referral_public_codes_of(uid),
        'publicLimit', private.referral_public_limit(),
        'cells', settings.partner_cells,
        'studentLimit', partner.student_limit,
        'studentMonths', settings.student_months,
        'issued30', (select count(*) from public.promo_codes as c
                     where c.referrer_id = uid and c.created_at > now() - interval '30 days'),
        'issued', (select count(*) from public.promo_codes as c where c.referrer_id = uid),
        'activated', (select count(*) from public.promo_codes as c
                      join public.promo_redemptions as r on r.code_id = c.id where c.referrer_id = uid),
        'paying', (select count(*) from people as who where who.source = 'student' and exists (
                     select 1 from public.tariff_payments as p
                     where p.payer_id = who.referred_id and p.voided_at is null)),
        'codes', coalesce((
          select jsonb_agg(jsonb_build_object(
            'code', q.code, 'validUntil', q.last_day::text, 'usedOn', q.used_on::text,
            'state', case when q.used_on is not null then 'used' when q.expires_at <= now() then 'expired' else 'free' end)
            order by q.created_at desc)
          from (
            select c.code, c.expires_at, c.created_at,
                   private.kyiv_today(c.expires_at - interval '1 second') as last_day,
                   (select private.kyiv_today(r.created_at) from public.promo_redemptions as r where r.code_id = c.id limit 1) as used_on
            from public.promo_codes as c where c.referrer_id = uid order by c.created_at desc limit 90
          ) as q
        ), '[]'::jsonb)
      ) end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Administrator: who is a partner

create function public.admin_set_referral_partner(
  p_email text,
  p_active boolean,
  p_percent numeric default 20,
  p_months integer default 12,
  p_public_code text default null,
  p_student_limit integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  person uuid;
begin
  perform private.require_tariff_admin();
  if p_email is null or p_active is null
     or p_percent is null or p_percent <= 0 or p_percent > 50 or p_percent <> round(p_percent, 2)
     or p_months is null or p_months not between 1 and 36
     or p_student_limit is null or p_student_limit not between 0 and 10000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select u.id into person from auth.users as u
  where lower(u.email) = lower(btrim(p_email)) and u.email_confirmed_at is not null;
  if person is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into private.referral_partners as p (user_id, active, percent, months, student_limit)
  values (person, p_active, p_percent, p_months, p_student_limit)
  on conflict (user_id) do update
    set active = excluded.active, percent = excluded.percent, months = excluded.months,
        student_limit = excluded.student_limit, updated_at = now();
  -- No code given: the ones the partner has stay as they are.
  if private.code_norm(p_public_code) <> '' then
    perform private.set_referral_public_code(person, p_public_code);
  end if;
  return jsonb_build_object('userId', person);
end;
$$;

create function public.admin_list_referral_partners()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return jsonb_build_object(
    'cashOpen', private.referral_cash_open(),
    'payoutFeeUsd', (select s.payout_fee_usd from public.referral_settings as s where s.id),
    'partners', coalesce((
      select jsonb_agg(jsonb_build_object(
        'userId', p.user_id,
        'name', coalesce(nullif(btrim(pr.display_name), ''), u.email),
        'email', u.email,
        'active', p.active,
        'percent', p.percent,
        'months', p.months,
        'publicCode', (select c.code from private.referral_public_codes as c where c.user_id = p.user_id and c.is_current),
        'publicCodes', private.referral_public_codes_of(p.user_id),
        'studentLimit', p.student_limit,
        'issued30', (select count(*) from public.promo_codes as c
                     where c.referrer_id = p.user_id and c.created_at > now() - interval '30 days'),
        'activated', (select count(*) from public.promo_codes as c
                      join public.promo_redemptions as r on r.code_id = c.id where c.referrer_id = p.user_id),
        'people', (select count(*) from public.referral_attributions as a where a.referrer_id = p.user_id),
        'paying', (select count(*) from public.referral_attributions as a where a.referrer_id = p.user_id
                     and exists (select 1 from public.tariff_payments as x
                                 where x.payer_id = a.referred_id and x.voided_at is null)),
        'accruedUsd', coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                                where a.referrer_id = p.user_id and a.voided_at is null), 0)
      ) order by p.active desc, p.created_at desc)
      from private.referral_partners as p
      join auth.users as u on u.id = p.user_id
      left join public.profiles as pr on pr.id = p.user_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.referral_code_taken(text) from public, anon, authenticated;
revoke all on function private.referral_random_code(integer) from public, anon, authenticated;
revoke all on function private.referral_code_reserved(text) from public, anon, authenticated;
revoke all on function private.referral_public_codes_of(uuid) from public, anon, authenticated;
revoke all on function private.referral_public_limit() from public, anon, authenticated;
revoke all on function private.set_referral_public_code(uuid, text) from public, anon, authenticated;
revoke all on function public.set_referral_public_code(text) from public, anon;
revoke all on function public.admin_set_referral_public_code_active(text, boolean) from public, anon;
grant execute on function public.set_referral_public_code(text) to authenticated;
grant execute on function public.admin_set_referral_public_code_active(text, boolean) to authenticated;
revoke all on function private.referral_code_refused(uuid, text) from public, anon, authenticated;
revoke all on function public.referral_code_check(text) from public, anon;
revoke all on function public.create_referral_student_codes(integer) from public, anon;
revoke all on function public.admin_set_referral_partner(text, boolean, numeric, integer, text, integer) from public, anon;
revoke all on function public.admin_list_referral_partners() from public, anon;
revoke all on function public.service_billing_create(uuid, uuid, integer, uuid, text, text, integer, integer, integer, text, integer, boolean, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.referral_code_check(text) to authenticated;
grant execute on function public.create_referral_student_codes(integer) to authenticated;
grant execute on function public.admin_set_referral_partner(text, boolean, numeric, integer, text, integer) to authenticated;
grant execute on function public.admin_list_referral_partners() to authenticated;
grant execute on function public.service_billing_create(uuid, uuid, integer, uuid, text, text, integer, integer, integer, text, integer, boolean, text, text, integer, text) to service_role;

reset lock_timeout;
