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
