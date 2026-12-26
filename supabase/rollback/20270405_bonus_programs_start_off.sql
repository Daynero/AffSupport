-- Undoes 20270405100000. The three switches keep the position they are in now: the rows are not
-- touched, so undoing the migration does not start paying anybody.
begin;
set local lock_timeout = '5s';

alter table public.referral_settings
  alter column accruals_enabled set default true,
  alter column payouts_enabled set default true;
alter table private.ai_settings
  alter column knowledge_reward_enabled set default true;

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

create or replace function private.referral_code_refused(p_user uuid, p_code text)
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

create or replace function public.billing_open()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.billing_is_open()
    then jsonb_build_object('enabled', true, 'catalog', private.billing_catalog())
    else jsonb_build_object('enabled', false) end;
$$;

drop function if exists private.set_bonus_programs(boolean);

delete from supabase_migrations.schema_migrations where version = '20270405100000';
commit;
