-- Auto-inserts: the folder pick is paid in чарунки (064).
--
-- 1. 'video_inserts' joins the features a credit may be spent on: the ledger's check and the
--    debit's list are widened, nothing else in the debit changes (body of 20261223170000).
-- 2. private.video_inserts_plans keeps one row per paid job key, so a client that lost the answer
--    gets the same plan back for free, and a key whose money came back can never run again
--    (a debit replayed under a refunded key would otherwise be a free call).

set local lock_timeout = '950ms';

alter table private.ai_credit_ledger drop constraint ai_credit_ledger_feature_check;
alter table private.ai_credit_ledger add constraint ai_credit_ledger_feature_check
  check (feature in ('transcript_translation', 'launch_assistant', 'video_inserts'));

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
     or p_feature not in ('transcript_translation', 'launch_assistant', 'video_inserts') then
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
  insert into private.ai_month_holds (op_key, month, subject_id, usd_upper)
  values (p_op_key, v_month, p_subject, p_usd_upper)
  on conflict (op_key) do nothing;
  return jsonb_build_object('replayed', false, 'credits', private.ai_credits_snapshot(p_user));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- One row per paid auto-inserts job key.

create table private.video_inserts_plans (
  op_key text primary key check (op_key ~ '^video_inserts:[A-Za-z0-9:_-]{8,120}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  state text not null check (state in ('running', 'done', 'failed')),
  price integer not null check (price > 0 and price <= 100000),
  plan jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((state = 'done') = (plan is not null))
);
create index video_inserts_plans_user on private.video_inserts_plans (user_id, created_at);

-- jsonb puts the plan in the attachment-cleanup inventory; without the fence the coverage check
-- turns false and attachment cleanup stops for the whole base.
create trigger task_cleanup_reference_fence before insert or update on private.video_inserts_plans
  for each row execute function private.guard_task_cleanup_reference();

alter table private.video_inserts_plans enable row level security;
alter table private.video_inserts_plans force row level security;
revoke all on table private.video_inserts_plans from public, anon, authenticated;

-- Claims a key before anything is charged. 'claimed': a new job, go on and charge it. 'done': the
-- plan this key already paid for. 'running': another request holds the key now. 'spent': the key
-- failed (its money came back, or a run died and is refunded now) and cannot run again.
create function public.service_video_inserts_plan_claim(p_user uuid, p_op_key text, p_price integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.video_inserts_plans;
begin
  if p_user is null or p_op_key is null or p_price is null or p_price <= 0 then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('video_inserts_plan:' || p_op_key, 0));
  select * into v_row from private.video_inserts_plans p where p.op_key = p_op_key;
  if not found then
    insert into private.video_inserts_plans (op_key, user_id, state, price)
    values (p_op_key, p_user, 'running', p_price);
    return jsonb_build_object('state', 'claimed');
  end if;
  if v_row.user_id <> p_user or v_row.price <> p_price then
    raise exception 'KEY_REUSED' using errcode = 'PT409';
  end if;
  if v_row.state = 'done' then
    return jsonb_build_object('state', 'done', 'plan', v_row.plan);
  end if;
  if v_row.state = 'running' and v_row.updated_at > now() - interval '5 minutes' then
    return jsonb_build_object('state', 'running');
  end if;
  if v_row.state = 'running' then
    -- The run that held the key died before it could finish or give the money back.
    update private.video_inserts_plans set state = 'failed', updated_at = now() where op_key = p_op_key;
    perform public.service_ai_credit_refund(p_user, p_op_key);
  end if;
  return jsonb_build_object('state', 'spent');
end;
$$;

-- The pick came back: keep it for a replay of the same key.
create function public.service_video_inserts_plan_finish(p_op_key text, p_plan jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_op_key is null or p_plan is null or jsonb_typeof(p_plan) <> 'object' then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  update private.video_inserts_plans set state = 'done', plan = p_plan, updated_at = now()
  where op_key = p_op_key and state = 'running';
end;
$$;

-- The call failed after the charge: the money goes back and the key is spent.
create function public.service_video_inserts_plan_fail(p_user uuid, p_op_key text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user is null or p_op_key is null then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  update private.video_inserts_plans set state = 'failed', updated_at = now()
  where op_key = p_op_key and user_id = p_user and state = 'running';
  return public.service_ai_credit_refund(p_user, p_op_key);
end;
$$;

-- Nothing was charged (the debit refused): the key is free for another try once there is money.
create function public.service_video_inserts_plan_release(p_user uuid, p_op_key text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user is null or p_op_key is null then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  delete from private.video_inserts_plans p
  where p.op_key = p_op_key and p.user_id = p_user and p.state = 'running'
    and not exists (
      select 1 from private.ai_credit_ledger l
      where l.user_id = p_user and l.op_key = p_op_key and l.kind = 'debit'
    );
end;
$$;

revoke all on function public.service_video_inserts_plan_claim(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.service_video_inserts_plan_finish(text, jsonb) from public, anon, authenticated;
revoke all on function public.service_video_inserts_plan_fail(uuid, text) from public, anon, authenticated;
revoke all on function public.service_video_inserts_plan_release(uuid, text) from public, anon, authenticated;
grant execute on function public.service_video_inserts_plan_claim(uuid, text, integer) to service_role;
grant execute on function public.service_video_inserts_plan_finish(text, jsonb) to service_role;
grant execute on function public.service_video_inserts_plan_fail(uuid, text) to service_role;
grant execute on function public.service_video_inserts_plan_release(uuid, text) to service_role;
