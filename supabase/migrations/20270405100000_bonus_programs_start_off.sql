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
--   accruals were off brings no share later.
-- * `accruals_enabled` also covers the welcome of the person who was brought: until now they got
--   their cells while the one who brought them got nothing.
-- * `billing_open()` says whether the friend programme is on, so the web does not offer it on the
--   day payments open and the programme does not.
begin;
set local lock_timeout = '2s';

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
