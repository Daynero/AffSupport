-- 20270430090000: what the server answers the lead of a team who adds a person already asked, or adds to
-- a plan that was paid for. Same order as TEAM_PEOPLE_ERROR_CODES in packages/shared/src/team/transport.ts;
-- tests/team-contract.test.ts compares the two. Additive: rows in public.team_error_codes only.

set local lock_timeout = '1950ms';

insert into public.team_error_codes (code) values
  ('CREW_ASKED'),
  ('CREW_PLAN_BOUGHT')
on conflict (code) do nothing;
