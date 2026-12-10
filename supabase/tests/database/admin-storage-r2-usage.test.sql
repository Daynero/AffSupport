begin;
select plan(23);

-- 20261231900000: admin_list_storage_r2_pilots_v2() and admin_set_storage_r2_pilot() -- the admin
-- card of Soty storage limits. Admin only, definer with an empty search_path, granted to signed-in
-- people only, and the list reads while the setter writes the override and its event, nothing else.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05294100-0000-4000-8000-000000000001','authenticated','authenticated','usage-admin@test.invalid','{}','{}'),
 ('05294100-0000-4000-8000-000000000002','authenticated','authenticated','usage-owner@test.invalid','{}','{}'),
 ('05294100-0000-4000-8000-000000000003','authenticated','authenticated','usage-plain@test.invalid','{}','{}'),
 ('05294100-0000-4000-8000-000000000004','authenticated','authenticated','usage-pilot@test.invalid','{}','{}');
insert into public.admin_users(user_id) values ('05294100-0000-4000-8000-000000000001');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05294100-0000-4000-8000-000000000004',2000000000);
-- The owner holds two active R2 spaces (300 and 500 bytes) and a deleted one that must not count.
insert into public.teams(id,name,owner_id,storage_backend,status) values
 ('05294100-0000-4000-8000-000000000021','Usage a','05294100-0000-4000-8000-000000000002','r2','active'),
 ('05294100-0000-4000-8000-000000000022','Usage b','05294100-0000-4000-8000-000000000002','r2','active'),
 ('05294100-0000-4000-8000-000000000023','Usage gone','05294100-0000-4000-8000-000000000002','r2','archived');
insert into public.space_storage_usage(team_id,category,bytes) values
 ('05294100-0000-4000-8000-000000000021','materials',100),
 ('05294100-0000-4000-8000-000000000021','catalogs',200),
 ('05294100-0000-4000-8000-000000000022','materials',500),
 ('05294100-0000-4000-8000-000000000023','materials',9000);

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_user::text, true), set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- Shape and grants.
select is((select prosecdef from pg_proc where oid='public.admin_list_storage_r2_pilots_v2()'::regprocedure), true, 'list is security definer');
select is((select prosecdef from pg_proc where oid='public.admin_set_storage_r2_pilot(uuid,bigint,integer)'::regprocedure), true, 'setter is security definer');
select is((select proconfig from pg_proc where oid='public.admin_list_storage_r2_pilots_v2()'::regprocedure), array['search_path=""'], 'list has an empty search_path');
select is((select proconfig from pg_proc where oid='public.admin_set_storage_r2_pilot(uuid,bigint,integer)'::regprocedure), array['search_path=""'], 'setter has an empty search_path');
select is((select provolatile from pg_proc where oid='public.admin_list_storage_r2_pilots_v2()'::regprocedure), 's', 'the list is stable, it only reads');
select ok(has_function_privilege('authenticated','public.admin_list_storage_r2_pilots_v2()','execute')
  and has_function_privilege('authenticated','public.admin_set_storage_r2_pilot(uuid,bigint,integer)','execute'), 'signed-in people may call both');
select ok(not has_function_privilege('anon','public.admin_list_storage_r2_pilots_v2()','execute')
  and not has_function_privilege('anon','public.admin_set_storage_r2_pilot(uuid,bigint,integer)','execute'), 'anon may call neither');
select ok((select not exists (select 1 from information_schema.routine_privileges where routine_schema='public'
  and routine_name in ('admin_list_storage_r2_pilots_v2','admin_set_storage_r2_pilot') and grantee='PUBLIC')), 'nothing is granted to public');

-- Not an admin: refused. Anon: refused.
set local role authenticated;
select pg_temp.as_user('05294100-0000-4000-8000-000000000003');
select throws_ok($$select * from public.admin_list_storage_r2_pilots_v2()$$, '42501', 'Administrator access required', 'a plain person cannot list');
select throws_ok($$select public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-000000000003', 1000, 1)$$, '42501', 'Administrator access required', 'a plain person cannot set');
reset role;
set local role anon;
select throws_ok($$select * from public.admin_list_storage_r2_pilots_v2()$$, '42501', null, 'anon cannot list');
select throws_ok($$select public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-000000000003', 1000, 1)$$, '42501', null, 'anon cannot set');
reset role;
select is((select count(*)::integer from public.storage_r2_pilots where user_id='05294100-0000-4000-8000-000000000003'), 0, 'the refused set left no override');

-- The admin.
set local role authenticated;
select pg_temp.as_user('05294100-0000-4000-8000-000000000001');
select is((select used_bytes||'/'||largest_space_bytes||'/'||owned_spaces||'/'||pilot::text||'/'||max_space_bytes||'/'||max_spaces
  from public.admin_list_storage_r2_pilots_v2() where user_id='05294100-0000-4000-8000-000000000002'),
  '800/500/2/false/25000000000/1', 'the owner without an override: ledger sums of active spaces, the default limit');
select is((select pilot::text||'/'||max_space_bytes||'/'||used_bytes||'/'||owned_spaces
  from public.admin_list_storage_r2_pilots_v2() where user_id='05294100-0000-4000-8000-000000000004'),
  'true/2000000000/0/0', 'a pilot with no space is listed with its override');
select is((select count(*)::integer from public.admin_list_storage_r2_pilots_v2() where user_id='05294100-0000-4000-8000-000000000003'), 0,
  'someone with neither is not listed');
select is((select user_id from public.admin_list_storage_r2_pilots_v2() limit 1), '05294100-0000-4000-8000-000000000002'::uuid, 'the biggest holder comes first');
select throws_ok($$select public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-000000000003', 0, 1)$$, '22023', 'INVALID_INPUT', 'a zero size is refused');
select throws_ok($$select public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-000000000003', 1000, 51)$$, '22023', 'INVALID_INPUT', 'more than fifty spaces is refused');
select throws_ok($$select public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-0000000000ff', 1000, 1)$$, 'P0002', 'STORAGE_R2_PILOT_UNKNOWN_EMAIL', 'an unknown account is refused');
select is(public.admin_set_storage_r2_pilot('05294100-0000-4000-8000-000000000002', 3000000000, 4), '05294100-0000-4000-8000-000000000002'::uuid,
  'the admin sets the owner''s limit by account');
reset role;
select is((select max_space_bytes||'/'||max_spaces||'/'||(removed_at is null)::text from public.storage_r2_pilots where user_id='05294100-0000-4000-8000-000000000002'),
  '3000000000/4/true', 'the override is written, and only for that person');
select is((select count(*)::integer from public.storage_r2_pilots), 2, 'exactly one row was added, the refused calls added none')
  ;

select * from finish();
rollback;
