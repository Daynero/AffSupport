begin;
select plan(14);

-- 057 (20261226410000): the drive-ops cron lane also finishes an R2 creation without variations
-- that nobody reopens in the dialog. service_list_space_catalog_creations lists the unfinished
-- creations of an R2 space with no variation set and no re-stitch, once no pass holds them and
-- their paced attempt is due; the lane continues each from service_read_space_catalog_request.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05745000-0000-4000-8000-000000000001','authenticated','authenticated','bg-owner@test.invalid','{}','{}'),
 ('05745000-0000-4000-8000-000000000002','authenticated','authenticated','bg-left@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05745000-0000-4000-8000-000000000001',1000000000),('05745000-0000-4000-8000-000000000002',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05745000-0000-4000-8000-000000000011','Bg R2','05745000-0000-4000-8000-000000000001','r2',true);
insert into public.teams(id,name,owner_id) values
 ('05745000-0000-4000-8000-000000000012','Bg Drive','05745000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000001','admin'),
 ('05745000-0000-4000-8000-000000000012','05745000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.admin_users(user_id) values('05745000-0000-4000-8000-000000000001');

create function pg_temp.k(n integer) returns text language sql immutable as
 $$ select 'product-catalog:05745000-0000-4000-8000-'||lpad(n::text,12,'0') $$;
create function pg_temp.listed() returns text[] language sql as
 $$ select coalesce(array_agg(e->>'idempotencyKey' order by e->>'idempotencyKey'),'{}')
      from jsonb_array_elements(public.service_list_space_catalog_creations(3)) e $$;

-- R2: 1 left by a pass that died (lease gone, attempt due), 2 still leased, 3 paced, 4 registered,
-- 5 canceled, 6 a Launch's catalog, 7 re-stitched (its variation set is the other listing's),
-- 8 a scheduled link without re-stitch (no set: this lane's), 9 a member who left the space.
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,
  request_payload,variant,state,result,lease_owner,lease_expires_at,next_attempt_at) values
 ('05745000-0000-4000-8000-000000000201','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(1),'d1','{"productCount":3}',1,
  'create_started',null,gen_random_uuid(),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute'),
 ('05745000-0000-4000-8000-000000000202','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(2),'d2','{"productCount":3}',2,
  'create_started',null,gen_random_uuid(),clock_timestamp()+interval '3 minutes',clock_timestamp()+interval '30 seconds'),
 ('05745000-0000-4000-8000-000000000203','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(3),'d3','{"productCount":3}',3,
  'interrupted',null,gen_random_uuid(),clock_timestamp(),clock_timestamp()+interval '5 minutes'),
 ('05745000-0000-4000-8000-000000000204','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(4),'d4','{"productCount":3}',4,
  'registered','{"outcome":"created"}',null,null,null),
 ('05745000-0000-4000-8000-000000000205','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(5),'d5','{"productCount":3}',5,
  'canceled',null,null,null,null),
 ('05745000-0000-4000-8000-000000000206','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001','launch:05745000-0000-4000-8000-000000000206:catalog','d6',
  '{"productCount":3}',6,'interrupted',null,null,null,null),
 ('05745000-0000-4000-8000-000000000207','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(7),'d7','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',7,
  'interrupted',null,null,null,null),
 ('05745000-0000-4000-8000-000000000208','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(8),'d8',
  '{"catalogVideoProtocolVersion":1,"restitchEnabled":false,"videoPublication":{"mode":"scheduled"}}',8,
  'planning',null,gen_random_uuid(),clock_timestamp()-interval '1 second',null),
 ('05745000-0000-4000-8000-000000000209','05745000-0000-4000-8000-000000000011','05745000-0000-4000-8000-000000000101',
  '05745000-0000-4000-8000-000000000002',pg_temp.k(9),'d9','{"productCount":3}',9,
  'interrupted',null,null,null,null);
-- Drive: the same unfinished plain creation is never this lane's.
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,
  request_payload,variant,state,result,lease_owner,lease_expires_at,next_attempt_at) values
 ('05745000-0000-4000-8000-000000000211','05745000-0000-4000-8000-000000000012','05745000-0000-4000-8000-000000000102',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(11),'d11','{"productCount":3}',1,
  'create_started',null,gen_random_uuid(),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute');

select is(pg_temp.listed(),array[pg_temp.k(1),pg_temp.k(8)],
 'only the unfinished R2 creations without variations that no pass holds and that are due are listed');
select is(jsonb_array_elements(public.service_list_space_catalog_creations(1)),
 jsonb_build_object('teamId','05745000-0000-4000-8000-000000000011','actorId','05745000-0000-4000-8000-000000000001',
   'idempotencyKey',pg_temp.k(8)),
 'the oldest-due first, named by space, actor and key (a never-paced one before a paced one)');
select ok(not (pg_temp.k(2) = any(pg_temp.listed())),'one still being made is left to its pass');
select ok(not (pg_temp.k(3) = any(pg_temp.listed())),'a paced failure waits for its turn');
select ok(not (pg_temp.k(7) = any(pg_temp.listed())),'a re-stitched creation is the variations lane''s');
select ok(not (pg_temp.k(9) = any(pg_temp.listed())),'a member who left the space is not acted for');
select ok(not (pg_temp.k(11) = any(pg_temp.listed())),'a Drive creation is never listed here');

-- Beta acceptance 2026-11-28: the minute's catalog-updater dispatch calls drive-ops
-- `/launches/recover` only while private.launch_catalog_recovery_due() says so, and it asked
-- neither R2 listing, so on a quiet stack nothing ever finished an R2 creation in the background.
select ok(private.launch_catalog_recovery_due(),'a waiting R2 creation makes the recovery dispatch due');
-- 20261226660000 wraps the check (quick rows and their cleanup); the R2 listings stay in
-- the wrapped body.
select ok(strpos(pg_get_functiondef('private.launch_catalog_recovery_due()'::regprocedure)
    || pg_get_functiondef('private.launch_catalog_recovery_due_before_quick_wake()'::regprocedure),'service_list_space_catalog_creations') > 0,
 'the dispatch asks the plain R2 listing');
select ok(strpos(pg_get_functiondef('private.launch_catalog_recovery_due()'::regprocedure)
    || pg_get_functiondef('private.launch_catalog_recovery_due_before_quick_wake()'::regprocedure),'service_list_space_catalog_completions') > 0,
 'and the R2 variations listing');

-- The pacing the lane asks for after a failure takes it off the list.
select is(public.service_defer_initial_catalog_recovery('05745000-0000-4000-8000-000000000011',
  '05745000-0000-4000-8000-000000000001',pg_temp.k(1),'STORAGE_UNAVAILABLE'),'deferred','a failed pass is paced');
select is(pg_temp.listed(),array[pg_temp.k(8)],'and not listed again before its turn');

select throws_ok($$select public.service_list_space_catalog_creations(4)$$,'INVALID_INPUT','the page is at most three');
select ok(not has_function_privilege('authenticated','public.service_list_space_catalog_creations(integer)','execute'),
 'the listing is the service''s only');

select * from finish();
rollback;
