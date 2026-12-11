begin;
select plan(11);
-- 1.8.2, owner (2026-12-10): a launch editor that rebased a field both it and the newer draft
-- changed asks whether ANOTHER person saved the launch's settings meanwhile. The same person's
-- own saves never count. (20261231980000)
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1980000-0000-4000-8000-000000000001','authenticated','authenticated','writers-owner@test.invalid','{}','{}'),
 ('c1980000-0000-4000-8000-000000000002','authenticated','authenticated','writers-member@test.invalid','{}','{}'),
 ('c1980000-0000-4000-8000-000000000003','authenticated','authenticated','writers-outsider@test.invalid','{}','{}');
-- An admin owner keeps the space open without a tariff, as in launch-archived-not-found.
insert into public.admin_users(user_id) values('c1980000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c1980000-0000-4000-8000-000000000011','Draft writers fixture','c1980000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c1980000-0000-4000-8000-000000000011','c1980000-0000-4000-8000-000000000001','admin'),
 ('c1980000-0000-4000-8000-000000000011','c1980000-0000-4000-8000-000000000002','admin')
 on conflict do nothing;

create function pg_temp.as_user(p_user text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_user, true),
         set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
create temp table saved(n integer primary key, launch uuid, version text);
create function pg_temp.save(p_n integer, p_launch uuid, p_version text, p_age integer) returns void language sql as $$
  insert into saved(n, launch, version)
  select p_n, (r->>'id')::uuid, r->>'version'
    from (select public.save_launch_draft('c1980000-0000-4000-8000-000000000011', p_launch, p_version,
      'draft-writers-' || p_n, jsonb_build_object('originalUrl', 'https://offer.example.invalid/', 'age', p_age), null) r) x;
$$;
create function pg_temp.others(p_after text) returns boolean language sql as $$
  select (public.get_launch_draft_other_writers('c1980000-0000-4000-8000-000000000011',
    (select launch from saved where n = 1), p_after) ->> 'others')::boolean;
$$;

-- The owner creates the launch and saves it again; the member then saves it once.
select pg_temp.as_user('c1980000-0000-4000-8000-000000000001');
select pg_temp.save(1, null, null, 30);
select pg_temp.save(2, (select launch from saved where n = 1), (select version from saved where n = 1), 35);
select is(pg_temp.others((select version from saved where n = 1)), false,
  'only the caller''s own saves after the version: no one else');
select pg_temp.as_user('c1980000-0000-4000-8000-000000000002');
select pg_temp.save(3, (select launch from saved where n = 1), (select version from saved where n = 2), 40);
select pg_temp.as_user('c1980000-0000-4000-8000-000000000001');
select is(pg_temp.others((select version from saved where n = 2)), true,
  'another member saved after the version: someone else');
select is(pg_temp.others((select version from saved where n = 1)), true,
  'and from an older version too');
select is(pg_temp.others((select version from saved where n = 3)), false,
  'nothing saved after the version: no one else');
select pg_temp.as_user('c1980000-0000-4000-8000-000000000002');
select is(pg_temp.others((select version from saved where n = 1)), true,
  'the member sees the owner''s save after the version as someone else''s');
select is(pg_temp.others((select version from saved where n = 2)), false,
  'and its own later save as nobody else''s');

select throws_ok($$select public.get_launch_draft_other_writers('c1980000-0000-4000-8000-000000000011',
  (select launch from saved where n = 1), 'abc')$$, '22023', 'INVALID_INPUT', 'a version that is not a number is refused');
select throws_ok($$select public.get_launch_draft_other_writers('c1980000-0000-4000-8000-000000000011', null, '1')$$,
  '22023', 'INVALID_INPUT', 'a missing launch is refused');

select pg_temp.as_user('c1980000-0000-4000-8000-000000000003');
select throws_ok($$select public.get_launch_draft_other_writers('c1980000-0000-4000-8000-000000000011',
  (select launch from saved where n = 1), '1')$$, '42501', 'PERMISSION_DENIED', 'someone outside the space is refused');

select ok(not has_function_privilege('anon',
  'public.get_launch_draft_other_writers(uuid,uuid,text)', 'execute'), 'anon cannot call it');
select ok(has_function_privilege('authenticated',
  'public.get_launch_draft_other_writers(uuid,uuid,text)', 'execute'), 'a signed-in person can');

select * from finish();
rollback;
