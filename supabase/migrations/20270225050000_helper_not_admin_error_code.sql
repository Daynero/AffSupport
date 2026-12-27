-- 20270225200000: a person on a helper's place cannot be made an administrator of the space
-- while every buyer's place is taken. Same order as TEAM_SEAT_ERROR_CODES in
-- packages/shared/src/team/transport.ts; tests/team-contract.test.ts compares the two.
-- Additive: a row in public.team_error_codes only.

set local lock_timeout = '1950ms';

insert into public.team_error_codes (code) values
  ('HELPER_NOT_ADMIN')
on conflict (code) do nothing;
