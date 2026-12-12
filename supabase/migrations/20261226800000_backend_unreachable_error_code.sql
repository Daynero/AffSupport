-- A miss of Soty's own server (no connection, timeout, gateway page) as the computer saw it.
-- Background work used to report it as DRIVE_UNAVAILABLE and burn its retry budget on it
-- (production 2026-11-26..12-03: 263 of 316 exhausted requests). Same order as
-- TEAM_BACKEND_REACH_ERROR_CODES in packages/shared/src/team/transport.ts;
-- tests/team-contract.test.ts compares the two. Additive: agents up to 1.7.x still send
-- DRIVE_UNAVAILABLE, which stays registered.

insert into public.team_error_codes (code) values
  ('BACKEND_UNREACHABLE')
on conflict (code) do nothing;
