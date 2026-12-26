-- 20270331110000: what the server answers whoever runs the pool of a team. Same order as
-- TEAM_POOL_ERROR_CODES in packages/shared/src/team/transport.ts; tests/team-contract.test.ts
-- compares the two. Additive: rows in public.team_error_codes only.

set local lock_timeout = '1950ms';

insert into public.team_error_codes (code) values
  ('HELPER_SEATS_FULL'),
  ('POOL_CHANGED'),
  ('POOL_EMPTY'),
  ('SHARE_IN_USE')
on conflict (code) do nothing;
