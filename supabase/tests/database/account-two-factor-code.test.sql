begin;

select plan(9);

-- 20270228120000: the code of a social account is worked out here, so it has to be the code every
-- authenticator shows. The vectors are RFC 6238's own for SHA-1, cut to six digits, with its key
-- "12345678901234567890" in Base32 (as in tests/totp.test.ts).
select is(
  private.totp_code('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', to_timestamp(vector.at)),
  vector.code,
  'RFC 6238 at ' || vector.at
)
from (values
  (59::bigint, '287082'),
  (1111111109, '081804'),
  (1111111111, '050471'),
  (1234567890, '005924'),
  (2000000000, '279037'),
  (20000000000, '353130')
) as vector(at, code);

select is(
  private.totp_code('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', to_timestamp(59.999)), '287082',
  'the last instant of a step is still that step'
);

select throws_ok(
  $$ select private.totp_code('JBSWY3DPEHPK3PX1', now()) $$,
  '22023', 'TWO_FACTOR_SECRET_INVALID',
  'a character outside the alphabet is refused, not computed'
);

select is_empty(
  $$
    select p.proname
    from pg_catalog.pg_proc p
    where p.oid = any(array[
      'private.totp_code(text, timestamptz)'::regprocedure,
      'public.get_team_account_two_factor_code(uuid, uuid)'::regprocedure,
      'public.get_team_account_two_factor_seed(uuid, uuid)'::regprocedure,
      'public.list_team_account_two_factor_accounts(uuid)'::regprocedure
    ]::oid[]) and has_function_privilege('anon', p.oid, 'execute')
  $$,
  'a signed-out visitor may call none of them'
);

select * from finish();

rollback;
