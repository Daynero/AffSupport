-- 20270324100000: a seat beyond the paid plan that the owner's budget does not let through, and a
-- seat that waits for the owner's payment. Same order as TEAM_EXPANSION_ERROR_CODES in
-- packages/shared/src/team/transport.ts; tests/team-contract.test.ts compares the two.
-- Additive: rows in public.team_error_codes only.

insert into public.team_error_codes (code) values
  ('SEATS_BUDGET'),
  ('SEAT_AWAITS_PAYMENT')
on conflict (code) do nothing;
