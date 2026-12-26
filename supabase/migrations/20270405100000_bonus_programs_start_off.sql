-- The friend programme and the чарунки for a watched video start switched off (owner, 1.8.6:
-- «рефералку сховай»; payments are not open and the atlas has no videos yet).
--
-- * Three switches that were born `true` are `false` now, as a default and in the one row that
--   the migrations before this one wrote: referral_settings.accruals_enabled / payouts_enabled and
--   private.ai_settings.knowledge_reward_enabled. Nothing is deleted: codes, who brought whom,
--   shares, requests, cells given and what was watched stay as they are, and `?ref=` is still
--   written down.
-- * One statement turns the three back on, or off again:
--     select private.set_bonus_programs(true);
--   What was watched meanwhile is paid at the next opening of the atlas. A payment that came while
--   accruals were off brings no share later, and the welcome, which is for the first payment only,
--   does not come later either. Money out by USDT needs `cash_open` as well, which this leaves alone.
-- * `accruals_enabled` also covers the welcome of the person who was brought: until now they got
--   their cells while the one who brought them got nothing.
-- * A friend's code is not taken while the programme is off: the payment screen would promise cells
--   that nobody gives. Nor is a request to spend what was earned: it is a payout too. What is on the
--   bonus account still pays a tariff at the checkout.
-- * `billing_open()` says whether the friend programme is on, so the web does not offer it on the
--   day payments open and the programme does not.
begin;
set local lock_timeout = '950ms';

alter table public.referral_settings
  alter column accruals_enabled set default false,
  alter column payouts_enabled set default false;
alter table private.ai_settings
  alter column knowledge_reward_enabled set default false;

create function private.set_bonus_programs(p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_on is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.referral_settings as s
     set accruals_enabled = p_on, payouts_enabled = p_on
   where s.id;
  update private.ai_settings as s
     set knowledge_reward_enabled = p_on
   where s.id;
  return pg_catalog.jsonb_build_object('referral', p_on, 'payouts', p_on, 'atlasReward', p_on);
end;
$$;
revoke all on function private.set_bonus_programs(boolean)
  from public, anon, authenticated, service_role;

select private.set_bonus_programs(false);

-- As 20270326110000, and nothing while accruals are off.
create or replace function private.referral_give_welcome(p_user uuid, p_source text, p_plan_cells integer, p_on date)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.referral_settings%rowtype;
begin
  select * into settings from public.referral_settings as s where s.id;
  if settings.accruals_enabled is not true then
    return false;
  end if;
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

-- As 20270326120000, and nothing is taken while accruals are off.
create or replace function private.referral_code_refused(p_user uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  refusal text;
begin
  if not private.referral_cash_open()
     or not coalesce((select s.accruals_enabled from public.referral_settings as s where s.id), false) then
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

-- As 20270202200000, and refused while payouts are off.
create or replace function public.request_referral_spend(p_amount numeric, p_purpose text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  note text := nullif(btrim(coalesce(p_note, '')), '');
  created public.referral_requests%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 1 or p_amount > 100000 or p_amount <> round(p_amount, 2)
     or p_purpose is null or p_purpose not in ('plan', 'cells', 'storage')
     or (note is not null and char_length(note) > 200) then
    raise exception 'REFERRAL_AMOUNT_INVALID' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || uid::text, 717));
  if not coalesce((select s.payouts_enabled from public.referral_settings as s where s.id), false) then
    raise exception 'PAYOUT_DISABLED' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.referral_requests as r
             where r.user_id = uid and r.kind = 'soty' and r.status = 'requested') then
    raise exception 'REFERRAL_REQUEST_OPEN' using errcode = 'P0001';
  end if;
  if p_amount > private.referral_available(uid) then
    raise exception 'REFERRAL_BALANCE_LOW' using errcode = 'P0001';
  end if;
  insert into public.referral_requests (user_id, kind, amount_usd, purpose, user_note)
  values (uid, 'soty', p_amount, p_purpose, note)
  returning * into created;
  return jsonb_build_object('id', created.id, 'amountUsd', created.amount_usd,
                            'requestedAt', created.requested_at);
end;
$$;

-- As 20270225200000, and `referral`.
create or replace function public.billing_open()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.billing_is_open()
    then jsonb_build_object('enabled', true, 'catalog', private.billing_catalog(),
      'referral', coalesce((select s.accruals_enabled from public.referral_settings as s where s.id), false))
    else jsonb_build_object('enabled', false) end;
$$;

commit;
