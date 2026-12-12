-- 20261229410000: a person who already owns as many spaces on Soty storage as they may is refused
-- with SPACE_LIMIT_REACHED, on creating one or on being handed one. Same order as
-- SPACE_LIMIT_ERROR_CODES in packages/shared/src/team/space-storage.ts; tests/team-contract.test.ts
-- compares the two. Additive: a row in public.team_error_codes only.

insert into public.team_error_codes (code) values
  ('SPACE_LIMIT_REACHED')
on conflict (code) do nothing;
