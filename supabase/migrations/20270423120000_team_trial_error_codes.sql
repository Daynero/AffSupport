-- 20270423120000: what the server answers whoever shares a plan between the spaces of a team or goes
-- through the trial. Same order as TEAM_TRIAL_ERROR_CODES in packages/shared/src/team/transport.ts;
-- tests/team-contract.test.ts compares the two. Additive: rows in public.team_error_codes only.

set local lock_timeout = '1950ms';

insert into public.team_error_codes (code) values
  ('CREW_NO_ROOM'),
  ('CREW_NO_SEATS'),
  ('CREW_SHARE_IN_USE'),
  ('CREW_NOT_ALONE'),
  ('NO_ACTIVE_PLAN'),
  ('TRIAL_HAS_PAID')
on conflict (code) do nothing;
