begin;
select plan(20);
select ok(not has_table_privilege('authenticated', 'private.quick_catalog_rows', 'select,insert,update,delete'),
  'frozen commands are private');
select ok(not has_function_privilege('authenticated', 'public.service_claim_quick_catalog_rows(uuid,integer,uuid,integer,integer)', 'execute'),
  'only the worker can claim commands');
select ok(private.task_cleanup_coverage_verified(), 'catalog batch command storage retains cleanup coverage');

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
values ('c0791000-0000-4000-8000-000000000001','authenticated','authenticated','quick-catalog@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes)
values ('c0791000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot)
values ('c0791000-0000-4000-8000-000000000002','Quick catalogs','c0791000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role)
values ('c0791000-0000-4000-8000-000000000002','c0791000-0000-4000-8000-000000000001','admin')
on conflict do nothing;

create function pg_temp.admit_quick() returns jsonb language sql as $$
  select public.service_admit_quick_catalogs(
    'c0791000-0000-4000-8000-000000000002','c0791000-0000-4000-8000-000000000001',
    'c0791000-0000-4000-8000-000000000003',
    '[{"teamId":"c0791000-0000-4000-8000-000000000002","sourceLink":"https://example.invalid/","productCount":1}]'
  )
$$;
insert into private.launch_name_templates(team_id,catalog) values (
  'c0791000-0000-4000-8000-000000000002','[{"kind":"text","text":"original"}]');
select is(pg_temp.admit_quick()#>>'{rows,0,state}','pending','a batch begins with a durable pending row');
select is(pg_temp.admit_quick(), pg_temp.admit_quick(), 'replay returns the same attempt and receipt');
update private.launch_name_templates set catalog = null
  where team_id = 'c0791000-0000-4000-8000-000000000002';
select is((select request#>>'{nameSnapshot,catalog,0,text}' from private.quick_catalog_rows
  where attempt_id = (pg_temp.admit_quick()->>'id')::uuid),'original','a replay preserves the accepted name template');
select throws_ok($$select public.service_admit_quick_catalogs(
    'c0791000-0000-4000-8000-000000000002','c0791000-0000-4000-8000-000000000001',
    'c0791000-0000-4000-8000-000000000003',
    '[{"teamId":"c0791000-0000-4000-8000-000000000002","sourceLink":"https://other.invalid/","productCount":1}]'
  )$$,'PT409','REQUEST_REUSE_CONFLICT','a retry cannot replace the frozen command');
select is(jsonb_array_length(public.service_claim_quick_catalog_rows(
  'c0791000-0000-4000-8000-000000000004',4,(pg_temp.admit_quick()->>'id')::uuid)),
  1,'a worker leases the pending row');
select is(jsonb_array_length(public.service_claim_quick_catalog_rows(
  'c0791000-0000-4000-8000-000000000005',4,(pg_temp.admit_quick()->>'id')::uuid)),
  0,'another worker cannot claim the same lease');
select ok(public.service_settle_quick_catalog_row(
  (pg_temp.admit_quick()->>'id')::uuid, 1, 'c0791000-0000-4000-8000-000000000004', null, true, true),
  'a step waiting for its video copies settles as a yield');
select is((select state || ':' || claims from private.quick_catalog_rows
  where attempt_id = (pg_temp.admit_quick()->>'id')::uuid),'pending:0',
  'a yield comes back without spending a claim');
update private.quick_catalog_rows set state = 'running', claims = 24, lease_owner = gen_random_uuid(),
  lease_until = clock_timestamp() - interval '1 second'
  where attempt_id = (pg_temp.admit_quick()->>'id')::uuid;
select is(jsonb_array_length(public.service_claim_quick_catalog_rows(
  'c0791000-0000-4000-8000-000000000005',4,(pg_temp.admit_quick()->>'id')::uuid)),
  0,'a row whose workers kept dying is not claimed again');
select is((select state from private.quick_catalog_rows
  where attempt_id = (pg_temp.admit_quick()->>'id')::uuid),'failed',
  'it ends failed instead of staying due');
select ok(not has_table_privilege('authenticated', 'public.analytics_quick_catalog_rows', 'select'),
  'end users cannot query the diagnostic projection');
set local role authenticated;
set local "request.jwt.claim.sub" = 'c0791000-0000-4000-8000-000000000001';
select is(public.cancel_quick_catalog_attempt(
  'c0791000-0000-4000-8000-000000000002','c0791000-0000-4000-8000-000000000006',
  'c0791000-0000-4000-8000-000000000001')->>'canceled','true',
  'cancel before admission leaves a durable tombstone');
reset role;
set local "request.jwt.claim.sub" = '';
select is(public.service_admit_quick_catalogs(
  'c0791000-0000-4000-8000-000000000002','c0791000-0000-4000-8000-000000000001',
  'c0791000-0000-4000-8000-000000000006',
  '[{"teamId":"c0791000-0000-4000-8000-000000000002","sourceLink":"https://example.invalid/","productCount":1}]'
)->'rows','[]'::jsonb,'late admission cannot create rows for a canceled key');
set local role authenticated;
set local "request.jwt.claim.sub" = 'c0791000-0000-4000-8000-000000000001';
select is(public.list_quick_catalog_attempts('c0791000-0000-4000-8000-000000000002')#>>'{items,0,attemptKey}',
  'c0791000-0000-4000-8000-000000000003','a batch is listed once among the launches');
select throws_ok($$select public.cancel_quick_catalog_row('c0791000-0000-4000-8000-000000000002',
  'c0791000-0000-4000-8000-000000000003',9,'c0791000-0000-4000-8000-000000000001')$$,
  'P0002','NOT_FOUND','a row that does not exist cannot be canceled');
select is(public.cancel_quick_catalog_row('c0791000-0000-4000-8000-000000000002',
  'c0791000-0000-4000-8000-000000000003',1,'c0791000-0000-4000-8000-000000000001')#>>'{rows,0,state}',
  'canceled','one row is taken away on its own');
select is(jsonb_array_length(public.list_quick_catalog_attempts('c0791000-0000-4000-8000-000000000002')->'items'),
  0,'a batch with every row taken away leaves the list');
reset role;
select * from finish();
rollback;
