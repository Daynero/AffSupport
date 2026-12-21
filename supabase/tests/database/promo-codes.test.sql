-- 093 W5: promo codes without an administrator, and the source of a person.
-- Disposable transaction, synthetic users only. Run with the other database tests.
-- Concurrency (two people on the last place) is guaranteed by the row lock on the code under
-- the per-person advisory lock; a single session cannot interleave, so the limit is tested
-- sequentially here and the lock order is argued in the report.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(54);

insert into auth.users (id, aud, role, email, email_confirmed_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data) values
  ('93500000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'promo-admin@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'promo-b@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'promo-c@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'promo-d@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'promo-e@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000006', 'authenticated', 'authenticated', 'promo-f@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000007', 'authenticated', 'authenticated', 'promo-g@test.invalid', now(), now(), '{}', '{}'),
  ('93500000-0000-4000-8000-000000000008', 'authenticated', 'authenticated', 'promo-h@test.invalid', now(), now(), '{}', '{}');
insert into public.admin_users (user_id) values ('93500000-0000-4000-8000-000000000001');

-- The grid ------------------------------------------------------------------------------------
select is((select count(*)::integer from public.tariff_plans where code in ('start', 'student') and active and not showcase), 2,
  'start and student exist and are not on the showcase');
select is((select name_uk from public.tariff_plans where code = 'lead'), 'Команда', 'lead is named Команда');
select is((select storage_gb_per_seat || '/' || cells_per_seat from public.tariff_plans where code = 'student'), '2/15',
  'the student quotas are in the reference grid');

-- Admin side ----------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.admin_create_promo_code('NOPE1234', 'student', 60, 5)$$, '42501',
  'PERMISSION_DENIED', 'a person cannot create a code');
select throws_ok($$select public.admin_list_promo_codes()$$, '42501', 'PERMISSION_DENIED', 'a person cannot list codes');

select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000001', true);
select is(public.admin_create_promo_code('student1', 'student', 60, 2, null, 'School A', 50) ->> 'code', 'STUDENT1',
  'the code is stored in upper case');
select throws_ok($$select public.admin_create_promo_code('STUDENT1', 'student', 60, 2)$$, 'P0001',
  'PROMO_CODE_EXISTS', 'a code is unique');
select throws_ok($$select public.admin_create_promo_code('BADPLAN1', 'platinum', 60, 2)$$, '22023',
  'INVALID_INPUT', 'an unknown plan is refused');
select throws_ok($$select public.admin_create_promo_code('BADDAYS1', 'student', 0, 2)$$, '22023',
  'INVALID_INPUT', 'days must be at least one');
select lives_ok($$select public.admin_create_promo_code('STUDENT2', 'student', 30, 5)$$, 'a second student code');
select lives_ok($$select public.admin_create_promo_code('SOLO30', 'solo', 30, 5)$$, 'a solo code');
select lives_ok($$select public.admin_create_promo_code('OFFCODE1', 'solo', 30, 5)$$, 'a code to switch off');
select is(public.admin_set_promo_code_active((select id from public.promo_codes where code = 'OFFCODE1'), false) ->> 'active', 'false',
  'a code can be switched off');

-- Activation ----------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000002', true);
select is(public.redeem_promo_code(' student1 ') ->> 'ok', 'true', 'B activates the student code (case and spaces ignored)');
select is((select source || '|' || external_ref || '|' || plan_code from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000002'),
  'trial|code:STUDENT1|student', 'the tariff is a trial from the code');
select is((select ends_on from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000002'),
  private.kyiv_today() + 60, 'the term is the code''s days');
select is(private.ai_bonus_balance('93500000-0000-4000-8000-000000000002'), 50, 'bonus cells are credited');
select is((select kind || ':' || value from public.acquisition_sources where user_id = '93500000-0000-4000-8000-000000000002'),
  'code:STUDENT1', 'the code becomes the source');
select is(public.redeem_promo_code('STUDENT1') ->> 'code', 'PROMO_ALREADY_USED', 'the same account twice is refused');
select is(public.redeem_promo_code('STUDENT2') ->> 'code', 'PROMO_ALREADY_USED', 'one student code per account for all time');

select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000003', true);
select is(public.redeem_promo_code('STUDENT1') ->> 'ok', 'true', 'C takes the second place');
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000004', true);
select is(public.redeem_promo_code('STUDENT1') ->> 'code', 'PROMO_EXHAUSTED', 'the limit is not exceeded');
select is((select count(*)::integer from public.promo_redemptions r join public.promo_codes c on c.id = r.code_id where c.code = 'STUDENT1'), 2,
  'exactly the limit of redemptions exist');
select is(public.redeem_promo_code('OFFCODE1') ->> 'code', 'PROMO_EXPIRED', 'a switched-off code is refused');
select is(public.redeem_promo_code('NOSUCH99') ->> 'code', 'PROMO_NOT_FOUND', 'an unknown code is refused');

-- A higher plan is never lowered; the code is not spent; the same plan is extended.
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'promo-e@test.invalid', 'plan', 'lead', 'endsOn', (private.kyiv_today() + 20)::text, 'extraSeats', 0))$$,
  'an administrator grants E a team tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'promo-f@test.invalid', 'plan', 'solo', 'endsOn', (private.kyiv_today() + 10)::text, 'extraSeats', 0))$$,
  'an administrator grants F a solo tariff');
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000005', true);
select is(public.redeem_promo_code('STUDENT2') ->> 'code', 'PROMO_LOWER_PLAN', 'a lower plan is refused for E');
select is((select count(*)::integer from public.promo_redemptions r join public.promo_codes c on c.id = r.code_id where c.code = 'STUDENT2'), 0,
  'the refused code is not spent');
select is((select plan_code from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000005'), 'lead',
  'E keeps the team plan');
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000006', true);
select is(public.redeem_promo_code('SOLO30') ->> 'outcome', 'extended', 'the same plan is extended');
select is((select ends_on from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000006'),
  private.kyiv_today() + 40, 'the extension adds the code''s days to the end date');

-- A paid lower plan is not replaced by a higher code; a trial is replaced, not converted.
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_create_promo_code('SOLO90', 'solo', 90, 5)$$, 'a higher code');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'promo-h@test.invalid', 'plan', 'start', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$,
  'an administrator grants H a paid start tariff');
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000008', true);
select is(public.redeem_promo_code('SOLO90') ->> 'code', 'PROMO_HAS_PLAN', 'a paid lower plan is not replaced');
select is((select count(*)::integer from public.promo_redemptions r join public.promo_codes c on c.id = r.code_id where c.code = 'SOLO90'), 0,
  'the refused code is not spent');
select is((select plan_code || ':' || ends_on from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000008'),
  'start:' || (private.kyiv_today() + 300), 'the paid tariff is untouched');
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000003', true);
select is(public.redeem_promo_code('SOLO90') ->> 'outcome', 'upgraded', 'a trial is replaced by a higher code');
select is((select plan_code || ':' || ends_on from public.space_tariffs where owner_id = '93500000-0000-4000-8000-000000000003'),
  'solo:' || (private.kyiv_today() + 90), 'the term is today plus the code''s days, nothing carried over');
-- A code on a plan outside the four is refused before any change.
insert into public.tariff_plans (code, name_uk, name_en, base_seats) values ('custom', 'Особливий', 'Custom', 1);
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000001', true);
select throws_ok($$select public.admin_create_promo_code('CUSTOM01', 'custom', 30, 5)$$, '22023', 'INVALID_INPUT',
  'a plan without a rank cannot be given by a code');
insert into public.promo_codes (code, plan_code, days, max_redemptions) values ('CUSTOM02', 'custom', 30, 5);
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000004', true);
select is(public.redeem_promo_code('CUSTOM02') ->> 'code', 'PROMO_EXPIRED', 'a code on an unknown plan is refused');

-- Limit of failed attempts ----------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000007', true);
select lives_ok($$select public.redeem_promo_code('WRONG' || g) from generate_series(1, 5) g$$, 'five wrong codes');
select is(public.redeem_promo_code('SOLO30') ->> 'code', 'PROMO_RATE_LIMITED', 'the sixth try within the hour is refused, even with a right code');

-- Source, once ------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93500000-0000-4000-8000-000000000004', true);
select is(public.record_acquisition_source('src', 'chat-arbitrage-ua') ->> 'recorded', 'true', 'the first source is recorded');
select is(public.record_acquisition_source('ref', 'someone') ->> 'recorded', 'false', 'a second call changes nothing');
select is((select value from public.acquisition_sources where user_id = '93500000-0000-4000-8000-000000000004'), 'chat-arbitrage-ua',
  'the first source stays');
select throws_ok($$select public.record_acquisition_source('src', 'bad value!')$$, '22023', 'INVALID_INPUT', 'a label is cleaned');

-- Nobody reads the tables directly --------------------------------------------------------------
set local role authenticated;
select throws_ok($$select count(*) from public.promo_codes$$, '42501', null, 'codes are not readable by a signed-in person');
select throws_ok($$select count(*) from public.acquisition_sources$$, '42501', null, 'sources are not readable by a signed-in person');
reset role;

-- Capacity follows a small plan; everything else is as before ------------------------------------
insert into public.teams (id, name, owner_id, status, storage_backend) values
  ('93500000-0000-4000-8000-000000000101', 'cap student', '93500000-0000-4000-8000-000000000002', 'active', 'r2'),
  ('93500000-0000-4000-8000-000000000102', 'cap start', '93500000-0000-4000-8000-000000000008', 'active', 'r2'),
  ('93500000-0000-4000-8000-000000000103', 'cap solo', '93500000-0000-4000-8000-000000000006', 'active', 'r2'),
  ('93500000-0000-4000-8000-000000000104', 'cap none', '93500000-0000-4000-8000-000000000007', 'active', 'r2');
update public.space_tariffs set team_id = '93500000-0000-4000-8000-000000000101', bound_at = now()
 where owner_id = '93500000-0000-4000-8000-000000000002';
update public.space_tariffs set team_id = '93500000-0000-4000-8000-000000000102', bound_at = now()
 where owner_id = '93500000-0000-4000-8000-000000000008';
update public.space_tariffs set team_id = '93500000-0000-4000-8000-000000000103', bound_at = now()
 where owner_id = '93500000-0000-4000-8000-000000000006';
select is(private.space_capacity_bytes('93500000-0000-4000-8000-000000000101'), 2000000000::bigint, 'a student space holds 2 GB');
select is(private.space_capacity_bytes('93500000-0000-4000-8000-000000000102'), 5000000000::bigint, 'a start space holds 5 GB');
select is(private.space_capacity_bytes('93500000-0000-4000-8000-000000000103'), 30000000000::bigint, 'a solo space holds 30 GB (the plan''s figure)');
select is(private.space_capacity_bytes('93500000-0000-4000-8000-000000000104'), 25000000000::bigint, 'a space without a tariff holds 25 GB as before');
insert into public.storage_r2_pilots (user_id, max_space_bytes) values ('93500000-0000-4000-8000-000000000002', 40000000000);
select is(private.space_capacity_bytes('93500000-0000-4000-8000-000000000101'), 40000000000::bigint, 'an administrator''s override wins over the plan');

select * from finish();
rollback;
