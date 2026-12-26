-- 093 W6 follow-up: the bonus account — 30-day hold, spend in Soty, USDT payout from the minimum,
-- one open request per kind, done / rejected, refunds, privacy. Disposable transaction, synthetic
-- users only. Nothing is sent anywhere: the administrator does the work by hand.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(55);

insert into auth.users (id, aud, role, email, email_confirmed_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data, created_at) values
  ('94200000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'pay-admin@test.invalid', now(), now(), '{}', '{}', now()),
  ('94200000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'pay-r@test.invalid', now(), now(), '{}', '{}', now()),
  ('94200000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'pay-p@test.invalid', now(), now(), '{}', '{}', now()),
  ('94200000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'pay-q@test.invalid', now(), now(), '{}', '{}', now()),
  ('94200000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'pay-x@test.invalid', now(), now(), '{}', '{}', now());
insert into public.admin_users (user_id) values ('94200000-0000-4000-8000-000000000001');
insert into public.referral_codes (user_id, code) values ('94200000-0000-4000-8000-000000000002', 'PAYTEST2');
insert into public.referral_attributions (referred_id, referrer_id, code) values
  ('94200000-0000-4000-8000-000000000003', '94200000-0000-4000-8000-000000000002', 'PAYTEST2'),
  ('94200000-0000-4000-8000-000000000004', '94200000-0000-4000-8000-000000000002', 'PAYTEST2');
-- 099: money out waits for the switch of the whole feature.
update public.referral_settings set cash_open = true;

-- Settings ---------------------------------------------------------------------------------------
select is((select hold_days from public.referral_settings), 30, 'the hold is 30 days');
select is((select min_payout_usd from public.referral_settings), 20.00, 'the minimum payout is $20');
select is((select accruals_enabled or payouts_enabled from public.referral_settings), false,
  'accruals and payouts start off');
select is((select private.set_bonus_programs(true) ->> 'payouts'), 'true', 'one statement turns them on');

-- Payments, each for the month that began on the day it came ---------------------------------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'pay-p@test.invalid', 'plan', 'student', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$, 'P gets a tariff');
select lives_ok($$select public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
  'email', 'pay-q@test.invalid', 'plan', 'student', 'endsOn', (private.kyiv_today() + 300)::text, 'extraSeats', 0))$$, 'Q gets a tariff');
-- P: $20 forty days ago -> $3, available. Q: $100 five days ago -> $15, held.
select is((public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'pay-p@test.invalid'), 20,
  private.kyiv_today() - 40, null, private.kyiv_today() - 40, private.kyiv_today() - 10) -> 'accrual' ->> 'confirmAfter')::date, private.kyiv_today() - 10,
  'an accrual waits 30 days after the payment');
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'pay-q@test.invalid'), 100, private.kyiv_today() - 5, null, private.kyiv_today() - 5, private.kyiv_today() + 25)$$,
  'Q pays five days ago');

-- The account with $3 available ----------------------------------------------------------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 3.00, 'available: $3');
select is((public.my_referrals() -> 'totals' ->> 'onHold')::numeric, 15.00, 'on hold: $15');
select is((public.my_referrals() -> 'totals' ->> 'accrued')::numeric, 18.00, 'accrued: $18');
select is((public.my_referrals() ->> 'minPayoutUsd')::numeric, 20.00, 'the minimum comes from the server');
select is((public.my_referrals() ->> 'holdDays')::integer, 30, 'and so do the hold days');
select is(public.my_referrals() -> 'openRequests', '[]'::jsonb, 'no open request yet');

select throws_ok($$select public.request_referral_payout('abc')$$, 'P0001', 'PAYOUT_WALLET_INVALID', 'a short wallet is refused');
select throws_ok($$select public.request_referral_payout('0QKUBKBkNT5XwdCSe3dTtBZfNF3HrSGk4Q')$$, 'P0001', 'PAYOUT_WALLET_INVALID', 'a wallet not starting with T is refused');
select throws_ok($$select public.request_referral_payout('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')$$, 'P0001', 'PAYOUT_BELOW_MINIMUM', '$3 is under the minimum');
select throws_ok($$select public.request_referral_spend(0.5, 'plan', null)$$, 'P0001', 'REFERRAL_AMOUNT_INVALID', 'under $1 is refused');
select throws_ok($$select public.request_referral_spend(2.005, 'plan', null)$$, 'P0001', 'REFERRAL_AMOUNT_INVALID', 'a third decimal is refused');
select throws_ok($$select public.request_referral_spend(2, 'gold', null)$$, 'P0001', 'REFERRAL_AMOUNT_INVALID', 'an unknown purpose is refused');
select throws_ok($$select public.request_referral_spend(3.01, 'plan', null)$$, 'P0001', 'REFERRAL_BALANCE_LOW', 'more than available is refused');

-- Spending $3 of $3 -----------------------------------------------------------------------------------
select is((public.request_referral_spend(3, 'cells', 'for the team') ->> 'amountUsd')::numeric, 3.00, 'any amount from $1 can be spent: all $3');
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 0.00, 'the account is empty');
select is((public.my_referrals() -> 'totals' ->> 'requested')::numeric, 3.00, 'and $3 is in a request');
select throws_ok($$select public.request_referral_spend(1, 'plan', null)$$, 'P0001', 'REFERRAL_REQUEST_OPEN', 'one open Soty request per person');

-- Rejection gives it back ------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select is(jsonb_array_length(public.admin_list_referral_requests()), 1, 'the list holds the request');
select is(public.admin_list_referral_requests() -> 0 ->> 'purpose', 'cells', 'with what it is for');
select is(public.admin_decide_referral_request((select id from public.referral_requests limit 1), 'rejected', 'no') ->> 'status', 'rejected', 'rejected');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 3.00, 'a rejected request gives its amount back');

-- A second accrual becomes available: $21 in total -------------------------------------------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'pay-q@test.invalid'), 120, private.kyiv_today() - 35, null, private.kyiv_today() - 35, private.kyiv_today() - 5)$$,
  'Q pays $120 thirty-five days ago');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 21.00, 'available: $21');

-- Two kinds together never exceed the account ------------------------------------------------------
select lives_ok($$select public.request_referral_spend(10, 'plan', null)$$, 'spend $10');
select throws_ok($$select public.request_referral_payout('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')$$, 'P0001', 'PAYOUT_BELOW_MINIMUM',
  'the $11 left is under the minimum');
select throws_ok($$select public.request_referral_spend(11.01, 'storage', null)$$, 'P0001', 'REFERRAL_REQUEST_OPEN', 'a second Soty request waits for the first');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select is(public.admin_decide_referral_request((select id from public.referral_requests where status = 'requested' limit 1), 'done', null) ->> 'status', 'done', 'done');
select throws_ok(format($$select public.admin_decide_referral_request(%L, 'rejected', null)$$,
  (select id from public.referral_requests where status = 'done' limit 1)), 'P0001', 'REFERRAL_REQUEST_CLOSED', 'a decided request is closed');

-- USDT from the minimum --------------------------------------------------------------------------------------
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'pay-p@test.invalid'), 60, private.kyiv_today() - 31, null, private.kyiv_today() - 31, private.kyiv_today() - 1)$$,
  'P pays $60 thirty-one days ago: $9 more');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.request_referral_payout(' TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE ') ->> 'amountUsd')::numeric, 20.00, 'at $20 the payout takes everything available');
select throws_ok($$select public.request_referral_payout('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')$$, 'P0001', 'REFERRAL_REQUEST_OPEN', 'one open payout per person');
select is(position('TQn9Y2' in public.my_referrals()::text), 0, 'the cabinet never repeats the wallet');
select is(position('test.invalid' in public.my_referrals()::text), 0, 'and carries no address');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select throws_ok(format($$select public.admin_decide_referral_request(%L, 'done', 'sent')$$,
  (select id from public.referral_requests where kind = 'usdt')), 'P0001', 'REFERRAL_HASH_REQUIRED',
  'a payout does not close without the hash of its transfer');
select is(public.admin_decide_referral_request((select id from public.referral_requests where kind = 'usdt'), 'done', 'sent', repeat('a', 64)) ->> 'status', 'done', 'the payout is marked done');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is(public.my_referrals() -> 'payouts' -> 0 ->> 'txHash', repeat('a', 64), 'the person sees the hash');
select throws_ok($$select public.request_referral_payout('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')$$, 'P0001', 'PAYOUT_TOO_SOON',
  'one payout in 30 days');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);

-- A refund after a done request: 0, never below ---------------------------------------------------------
select lives_ok($$select public.admin_void_tariff_payment((select id from public.tariff_payments where payer_id = '94200000-0000-4000-8000-000000000004' and amount_usd = 120))$$,
  'a payment behind a done request can be refunded');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 0.00, 'the account shows 0, not a minus');
select is((public.my_referrals() -> 'totals' ->> 'paid')::numeric, 20.00, 'paid (USDT done): $20');

-- A payment refunded while a request waits: «done» is refused, «rejected» still works --------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_record_tariff_payment(
  (select id from public.space_tariffs where lower(owner_email::text) = 'pay-q@test.invalid'), 200, private.kyiv_today() - 33, null, private.kyiv_today() - 33, private.kyiv_today() - 3)$$,
  'Q pays $200 thirty-three days ago: $30 more');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select is((public.my_referrals() -> 'totals' ->> 'available')::numeric, 12.00, 'available: $12 after the earlier refund');
select lives_ok($$select public.request_referral_spend(12, 'storage', null)$$, 'spend $12');
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.admin_void_tariff_payment((select id from public.tariff_payments where payer_id = '94200000-0000-4000-8000-000000000004' and amount_usd = 200))$$,
  'the $200 payment is refunded while the request waits');
select throws_ok(format($$select public.admin_decide_referral_request(%L, 'done', null)$$,
  (select id from public.referral_requests where status = 'requested')), 'P0001', 'REFERRAL_BALANCE_LOW',
  '«done» is refused when the earned money no longer covers it');
select is(public.admin_decide_referral_request((select id from public.referral_requests where status = 'requested'), 'rejected', null) ->> 'status',
  'rejected', 'and the request can still be rejected');

-- Nobody else --------------------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '94200000-0000-4000-8000-000000000002', true);
select throws_ok(format($$select public.admin_decide_referral_request(%L, 'done', null)$$,
  (select id from public.referral_requests limit 1)), '42501', 'PERMISSION_DENIED', 'a person cannot decide');

select * from finish();
rollback;
