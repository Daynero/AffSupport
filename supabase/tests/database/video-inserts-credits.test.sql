-- Auto-inserts paid in чарунки: one charge per job key, the plan comes back free on a replay,
-- a refunded key never runs again, and a key nothing was charged for can try again. Synthetic users.
begin;
select plan(11);
-- 093 W7: accounts of these tests count as "current" accounts (the base grant), not new ones.
update private.ai_settings set legacy_accounts_before = now() + interval '1 day' where id;

insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('64900000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'inserts-a@test.invalid', now(), '{}', '{}'),
  ('64900000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'inserts-b@test.invalid', now(), '{}', '{}');
delete from private.ai_month_holds;
update private.ai_settings set base_daily_grant = 100, price_version = 'v1';
insert into private.ai_budget_months (month, limit_usd)
values (private.ai_month_of(private.kyiv_today()), 100)
on conflict (month) do update set limit_usd = 100;

select is(public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000001', 4) ->> 'state', 'claimed', 'a new key is claimed');
select is(public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000001', 4) ->> 'state', 'running', 'a second request waits for the first');
select lives_ok($$select public.service_ai_credit_debit('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000001', 'video_inserts', 4, 'v1', null, 0.01)$$, 'the job is charged as video_inserts');
select lives_ok($$select public.service_video_inserts_plan_finish('video_inserts:job-00000001',
  '{"slots": []}'::jsonb)$$, 'the pick is kept');
select is(public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000001', 4), '{"state": "done", "plan": {"slots": []}}'::jsonb,
  'a replay gets the kept pick');
select throws_ok($$select public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000002',
  'video_inserts:job-00000001', 4)$$, 'PT409', 'KEY_REUSED', 'another person cannot read the key');

select is(public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000002', 2) ->> 'state', 'claimed', 'a second job');
select lives_ok($$select public.service_ai_credit_debit('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000002', 'video_inserts', 2, 'v1', null, 0.01)$$, 'charged');
select lives_ok($$select public.service_video_inserts_plan_fail('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000002')$$, 'the call failed: money back');
select is(public.service_video_inserts_plan_claim('64900000-0000-4000-8000-000000000001',
  'video_inserts:job-00000002', 2) ->> 'state', 'spent', 'a refunded key never runs again');

select is((private.ai_credits_snapshot('64900000-0000-4000-8000-000000000001') ->> 'daily')::integer, 96,
  'only the finished job is paid');

select * from finish();
rollback;
