-- 20270428090000: what the server answers when a space has no product picture left to give a catalog.
-- Same as CATALOG_IMAGE_POOL_ERROR_CODES in packages/shared/src/team/transport.ts;
-- tests/team-contract.test.ts compares the two. Additive: one row in public.team_error_codes.

set local lock_timeout = '1950ms';

insert into public.team_error_codes (code) values
  ('CATALOG_IMAGE_POOL_EMPTY')
on conflict (code) do nothing;
