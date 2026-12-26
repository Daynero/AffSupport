-- 093 W6: referral program — codes, binding, payments, accruals, boosts, the cabinet.
-- Disposable transaction, synthetic users only. Accounting only: no payout is tested because none
-- exists.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(80);

insert into auth.users (id, aud, role, email, email_confirmed_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data, created_at) values
  ('93600000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ref-admin@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ref-r@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'ref-p@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'ref-q@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'ref-x@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000006', 'authenticated', 'authenticated', 'ref-o@test.invalid', now(), now(), '{}', '{}', now());
insert into public.admin_users (user_id) values ('93600000-0000-4000-8000-000000000001');
update public.profiles set display_name = 'Petro Ivanenko' where id = '93600000-0000-4000-8000-000000000003';

select private.set_bonus_programs(true);

-- Codes ----------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000002', true);
select matches(public.my_referral_code(), '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$', 'a code is eight signs of the safe alphabet');
select is(public.my_referral_code(), (select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002'),
  'asking again returns the same code');
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000003', true);
select isnt(public.my_referral_code(), (select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002'),
  'two people have two codes');

select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select throws_ok(format($$select public.admin_create_promo_code(%L, 'student', 30, 5)$$,
  (select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')),
  'P0001', 'PROMO_CODE_EXISTS', 'a promo code cannot take a referral code''s text');

-- Binding --------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000002', true);
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')) ->> 'code',
  'REFERRAL_SELF', 'your own code does not bind');
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000003')) ->> 'ok',
  'true', 'R binds to P (no one is bound to R yet)');
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000003', true);
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')) ->> 'code',
  'REFERRAL_MUTUAL', 'P cannot bind to R while R is bound to P');
-- Undo that pair so the rest of the test has R as the referrer.
reset role;
delete from public.referral_attributions where referred_id = '93600000-0000-4000-8000-000000000002';

select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000003', true);
select is(public.redeem_promo_code(' ' || lower((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')) || ' '),
  jsonb_build_object('ok', true, 'outcome', 'referral_bound'), 'P binds to R (case and spaces ignored)');
select is((select kind || ':' || value from public.acquisition_sources where user_id = '93600000-0000-4000-8000-000000000003'),
  'ref:' || (select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002'), 'the binding is the source');
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000005', true);
select public.my_referral_code();
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000003', true);
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000005')) ->> 'code',
  'REFERRAL_ALREADY_BOUND', 'a second binding is refused');
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')) ->> 'code',
  'REFERRAL_ALREADY_BOUND', 'the same code again is refused too');
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000004', true);
select is(public.redeem_promo_code((select code from public.referral_codes where user_id = '93600000-0000-4000-8000-000000000002')) ->> 'ok',
  'true', 'Q binds to R');
select is(public.redeem_promo_code('NOSUCH99') ->> 'code', 'PROMO_NOT_FOUND', 'an unknown text is still not found');

-- Payments (administrator only) -----------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'ref-p@test.invalid', 'plan', 'student', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$, 'P gets a tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'ref-q@test.invalid', 'plan', 'student', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$, 'Q gets a tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'ref-o@test.invalid', 'plan', 'student', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$, 'O gets a tariff');

-- P: the first payment is old, so the window (12 months) has closed for the later ones.
select is((public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-p@test.invalid'), 10.10,
  private.kyiv_today() - 400, 'first') -> 'accrual' ->> 'amountUsd')::numeric, 1.52, '15 % of 10.10 is 1.52 (rounded)');
select is((select a.amount_usd from public.referral_accruals a join public.tariff_payments p on p.id = a.payment_id
           where p.payer_id = '93600000-0000-4000-8000-000000000003'), 1.52, 'the accrual is stored');
select is(public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-p@test.invalid'), 20,
  private.kyiv_today() - 20, null) -> 'accrual', 'null'::jsonb, 'a payment in the 13th month accrues nothing');
select is((select count(*)::integer from public.referral_accruals where referred_id = '93600000-0000-4000-8000-000000000003'), 1,
  'P has one accrual');
select is((select extra_daily || ':' || starts_on || ':' || ends_on from private.ai_credit_boosts
           where user_id = '93600000-0000-4000-8000-000000000003'),
  '15:' || (private.kyiv_today() - 400) || ':' || (private.kyiv_today() - 340), 'P''s boost covers 60 days from the first payment');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000003'), 15,
  'an old boost adds nothing today: P (new account, student plan) has the plan''s 15');

-- The same payment twice is one payment.
select is((public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-p@test.invalid'), 10.10,
  private.kyiv_today() - 400, 'again') ->> 'duplicate')::boolean, true, 'a repeated payment is recognised');
select is((select count(*)::integer from public.tariff_payments where payer_id = '93600000-0000-4000-8000-000000000003'), 2,
  'and not stored twice');

-- Q: a fresh first payment is pending and doubles the cells once.
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-q@test.invalid'), 10.10, private.kyiv_today(), null)$$,
  'Q''s first payment');
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-q@test.invalid'), 5, private.kyiv_today(), 'second')$$,
  'Q''s second payment');
select is((select confirm_after from public.referral_accruals where referred_id = '93600000-0000-4000-8000-000000000004' and amount_usd = 1.52),
  private.kyiv_today() + 30, 'an accrual is held for the hold days');
select is((select count(*)::integer from private.ai_credit_boosts where user_id = '93600000-0000-4000-8000-000000000004'), 1,
  'the boost is given once');
select is((select starts_on || ':' || ends_on from private.ai_credit_boosts where user_id = '93600000-0000-4000-8000-000000000004'),
  private.kyiv_today() || ':' || (private.kyiv_today() + 60), 'the boost runs 60 days from the payment');
select is((select extra_daily from private.ai_credit_boosts where user_id = '93600000-0000-4000-8000-000000000004'), 15,
  'the boost is one plan''s cells a day, not multiplied by seats');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000004'), 30,
  'the person who entered the code gets the plan''s 15 plus the boost 15');

-- A payer nobody brought accrues nothing and gets no boost.
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-o@test.invalid'), 50, private.kyiv_today(), null)$$,
  'O pays');
select is((select count(*)::integer from public.referral_accruals where referred_id = '93600000-0000-4000-8000-000000000006'), 0, 'no accrual for O');
select is((select count(*)::integer from private.ai_credit_boosts where user_id = '93600000-0000-4000-8000-000000000006'), 0, 'no boost for O');

-- The cabinet -----------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'confirmed')::numeric, 1.52, 'confirmed: the old accrual');
select is((public.my_referrals() -> 'totals' ->> 'pending')::numeric, 2.27, 'pending: 1.52 + 0.75');
select is(jsonb_array_length(public.my_referrals() -> 'people'), 2, 'two people');
select is((public.my_referrals() -> 'people' -> 0 ->> 'name'), 'Petro', 'a first name only');
select is((public.my_referrals() -> 'people' -> 1 -> 'name'), 'null'::jsonb, 'no name: null, the web draws «Учасник n»');
select is((public.my_referrals() -> 'people' -> 1 ->> 'n'), '2', 'and the number');
select is((public.my_referrals() -> 'people' -> 0 ->> 'plan'), 'student', 'the plan code');
select is(position('test.invalid' in public.my_referrals()::text), 0, 'no address anywhere in the cabinet');
select is(public.my_referrals() ->> 'percent', '15.00', 'the terms come from the settings');

select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000006', true);
select is(jsonb_array_length(public.my_referrals() -> 'people'), 0, 'another person sees none of R''s people');
select is((public.my_referrals() -> 'totals' ->> 'confirmed')::numeric, 0::numeric, 'and none of R''s sums');

-- Voiding ----------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select is((public.admin_void_tariff_payment((select id from public.tariff_payments
  where payer_id = '93600000-0000-4000-8000-000000000004' and amount_usd = 5)) ->> 'accrualVoided')::boolean, true, 'a refund voids the accrual');
select is((public.admin_void_tariff_payment((select id from public.tariff_payments
  where payer_id = '93600000-0000-4000-8000-000000000004' and amount_usd = 5)) ->> 'accrualVoided')::boolean, false, 'voiding twice changes nothing');
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'pending')::numeric, 1.52, 'the voided amount is gone from the cabinet');

-- The days a payment is for ----------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select is(public.admin_tariff_payment_days((select id from public.space_tariffs where lower(owner_email::text) = 'ref-o@test.invalid'),
    private.kyiv_today() + 330) -> 'days',
  jsonb_build_object('from', (private.kyiv_today() + 300)::text, 'until', (private.kyiv_today() + 330)::text),
  'the days a longer plan adds are offered');
select throws_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-o@test.invalid'), 30, private.kyiv_today(), null, private.kyiv_today())$$,
  '22023', 'INVALID_INPUT', 'one day without the other is refused');
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'ref-o@test.invalid'), 30, private.kyiv_today(), null,
  private.kyiv_today() + 100, private.kyiv_today() + 200)$$, 'a payment with its days');
select is(public.admin_tariff_payment_days((select id from public.space_tariffs where lower(owner_email::text) = 'ref-o@test.invalid'),
    private.kyiv_today() + 150) -> 'paid' @> jsonb_build_array(jsonb_build_object('amountUsd', 30,
    'from', (private.kyiv_today() + 100)::text, 'until', (private.kyiv_today() + 200)::text)), true,
  'and it is named when the plan is to end sooner');

-- The administrator's list -----------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select is((public.admin_list_referrals() -> 'referrers' -> 0 ->> 'confirmed')::numeric, 1.52, 'the referrer''s balance');
select is(jsonb_array_length(public.admin_list_referrals() -> 'people'), 2, 'who brought whom');
select is((public.admin_list_referrals() -> 'byOwner' -> 0 ->> 'referrerName') is not null, true, 'the tariffs list can show «Привів»');

-- Nobody else ------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.admin_record_tariff_payment(gen_random_uuid(), 10, private.kyiv_today(), null)$$, '42501',
  'PERMISSION_DENIED', 'a person cannot record a payment');
select throws_ok($$select public.admin_tariff_payment_days()$$, '42501', 'PERMISSION_DENIED', 'a person is not told the days of a payment');
select throws_ok($$select public.admin_void_tariff_payment(gen_random_uuid())$$, '42501', 'PERMISSION_DENIED', 'a person cannot void');
select throws_ok($$select public.admin_list_referrals()$$, '42501', 'PERMISSION_DENIED', 'a person cannot list everyone');
select is((select count(*)::integer from unnest(array['anon', 'authenticated']) as r
  where has_function_privilege(r, 'private.close_student_code()', 'execute')), 0, 'the trigger of a school''s code is nobody''s to call');
set local role authenticated;
select throws_ok($$select count(*) from public.referral_accruals$$, '42501', null, 'accruals are not readable directly');
select throws_ok($$select count(*) from public.tariff_payments$$, '42501', null, 'payments are not readable directly');
select throws_ok($$select count(*) from public.referral_attributions$$, '42501', null, 'bindings are not readable directly');
select throws_ok($$insert into public.referral_accruals (payment_id, percent, amount_usd, confirm_after) values (gen_random_uuid(), 15, 1, current_date)$$,
  '42501', null, 'a person cannot write an accrual');
reset role;

-- W7: daily cells follow the plan, storage follows the plan ----------------------------------------
reset role;
insert into auth.users (id, aud, role, email, email_confirmed_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data, created_at) values
  ('93600000-0000-4000-8000-000000000011', 'authenticated', 'authenticated', 'cell-new@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000012', 'authenticated', 'authenticated', 'cell-old@test.invalid', now(), now(), '{}', '{}', now() - interval '10 days'),
  ('93600000-0000-4000-8000-000000000013', 'authenticated', 'authenticated', 'cell-start@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000014', 'authenticated', 'authenticated', 'cell-oldsolo@test.invalid', now(), now(), '{}', '{}', now() - interval '10 days'),
  ('93600000-0000-4000-8000-000000000015', 'authenticated', 'authenticated', 'cell-lead@test.invalid', now(), now(), '{}', '{}', now()),
  ('93600000-0000-4000-8000-000000000016', 'authenticated', 'authenticated', 'cell-member@test.invalid', now(), now(), '{}', '{}', now());
update private.ai_settings set legacy_accounts_before = now() - interval '1 day', legacy_until = null, base_daily_grant = 100, no_plan_daily_grant = 5 where id;
select set_config('request.jwt.claim.sub', '93600000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object('email', 'cell-start@test.invalid', 'plan', 'start', 'endsOn', (private.kyiv_today() + 30)::text, 'extraSeats', 0))$$, 'a start tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object('email', 'cell-oldsolo@test.invalid', 'plan', 'solo', 'endsOn', (private.kyiv_today() + 30)::text, 'extraSeats', 0))$$, 'a solo tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object('email', 'cell-lead@test.invalid', 'plan', 'lead', 'endsOn', (private.kyiv_today() + 30)::text, 'extraSeats', 0))$$, 'a team tariff');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000011'), 5, 'a new account without a plan: 5');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000013'), 30, 'a new account on start: 30');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000012'), 100, 'a current account without a plan: 100');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000014'), 100, 'a current account on solo keeps at least 100');
-- A member of the team space has the plan's cells.
insert into public.teams (id, name, owner_id, status, storage_backend) values
  ('93600000-0000-4000-8000-000000000101', 'cap lead', '93600000-0000-4000-8000-000000000015', 'active', 'r2'),
  ('93600000-0000-4000-8000-000000000102', 'cap solo', '93600000-0000-4000-8000-000000000014', 'active', 'r2'),
  ('93600000-0000-4000-8000-000000000103', 'cap none', '93600000-0000-4000-8000-000000000011', 'active', 'r2');
update public.space_tariffs set team_id = '93600000-0000-4000-8000-000000000101', bound_at = now() where lower(owner_email::text) = 'cell-lead@test.invalid';
update public.space_tariffs set team_id = '93600000-0000-4000-8000-000000000102', bound_at = now() where lower(owner_email::text) = 'cell-oldsolo@test.invalid';
insert into public.team_members (team_id, user_id, base_role, status) values
  ('93600000-0000-4000-8000-000000000101', '93600000-0000-4000-8000-000000000016', 'viewer', 'active');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000016'), 60, 'a member of a team space: the plan''s 60');
-- The grace for current accounts ends on a date.
update private.ai_settings set legacy_until = private.kyiv_today() - 1 where id;
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000014'), 60, 'after the grace a current account on solo has the plan''s 60');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000012'), 5, 'and one without a plan has 5');
update private.ai_settings set legacy_until = null where id;
-- An administrator's override comes first; a boost is added to whatever applies.
insert into private.ai_credit_grants (user_id, daily_grant) values ('93600000-0000-4000-8000-000000000011', 40);
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000011'), 40, 'the override wins');
insert into private.ai_credit_boosts (user_id, extra_daily, starts_on, ends_on, reason)
  values ('93600000-0000-4000-8000-000000000011', 7, private.kyiv_today(), private.kyiv_today() + 1, 'test');
select is(private.ai_daily_grant('93600000-0000-4000-8000-000000000011'), 47, 'a boost is added');
-- Storage follows the plan.
select is(private.space_capacity_bytes('93600000-0000-4000-8000-000000000102'), 30000000000::bigint, 'solo: 30 GB');
select is(private.space_capacity_bytes('93600000-0000-4000-8000-000000000101'),
  (30::numeric * (select base_seats from public.tariff_plans where code = 'lead') * 1000000000)::bigint, 'team: 30 GB x the plan''s base seats');
select is(private.space_capacity_bytes('93600000-0000-4000-8000-000000000101'), 60000000000::bigint, 'the team plan''s two base seats: 60 GB');
select is(private.space_capacity_bytes('93600000-0000-4000-8000-000000000103'), 25000000000::bigint, 'no tariff: 25 GB as before');

select * from finish();
rollback;
