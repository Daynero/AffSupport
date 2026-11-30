begin;
select plan(17);

-- 057 T040/T041 (20261226400000): the dialog's read of an R2 creation whose answer was lost. A
-- creation without variations is read by its key: its result once registered, otherwise its
-- lease, so drive-ops can wait for it or continue it from its frozen request under the same key.
-- The Drive read of a Drive creation answers what it did.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05744000-0000-4000-8000-000000000001','authenticated','authenticated','lost-owner@test.invalid','{}','{}'),
 ('05744000-0000-4000-8000-000000000002','authenticated','authenticated','lost-outsider@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05744000-0000-4000-8000-000000000001',1000000000),('05744000-0000-4000-8000-000000000002',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05744000-0000-4000-8000-000000000011','Lost R2','05744000-0000-4000-8000-000000000001','r2',true);
insert into public.teams(id,name,owner_id) values
 ('05744000-0000-4000-8000-000000000012','Lost Drive','05744000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000001','admin'),
 ('05744000-0000-4000-8000-000000000012','05744000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
-- The creations' videos (…101 in the R2 space, …102 on Drive) are only named: nothing here reads them.

create function pg_temp.k(n integer) returns text language sql immutable as
 $$ select 'product-catalog:05744000-0000-4000-8000-'||lpad(n::text,12,'0') $$;
create function pg_temp.r2(n integer) returns jsonb language sql as
 $$ select public.service_read_space_catalog_variants('05744000-0000-4000-8000-000000000011',
      '05744000-0000-4000-8000-000000000001',pg_temp.k(n)) $$;

-- Plain R2 creations (their frozen request has no video protocol) in every state the read meets.
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,
  request_payload,variant,state,result,lease_owner,lease_expires_at,next_attempt_at) values
 ('05744000-0000-4000-8000-000000000201','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(1),'d1','{"teamId":"05744000-0000-4000-8000-000000000011","productCount":3}',1,
  'registered','{"outcome":"created","videoShared":true,"catalog":{"materialId":"05744000-0000-4000-8000-000000000301"}}',null,null,null),
 ('05744000-0000-4000-8000-000000000202','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(2),'d2','{"teamId":"05744000-0000-4000-8000-000000000011","productCount":3}',2,
  'create_started',null,gen_random_uuid(),clock_timestamp()+interval '3 minutes',clock_timestamp()+interval '30 seconds'),
 ('05744000-0000-4000-8000-000000000203','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(3),'d3','{"teamId":"05744000-0000-4000-8000-000000000011","productCount":3}',3,
  'interrupted',null,gen_random_uuid(),clock_timestamp(),clock_timestamp()+interval '30 seconds'),
 ('05744000-0000-4000-8000-000000000204','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(4),'d4','{"teamId":"05744000-0000-4000-8000-000000000011","productCount":4}',4,
  'create_started',null,gen_random_uuid(),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute'),
 ('05744000-0000-4000-8000-000000000205','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(5),'d5','{"teamId":"05744000-0000-4000-8000-000000000011","productCount":3}',5,
  'canceled',null,null,null,null),
 ('05744000-0000-4000-8000-000000000206','05744000-0000-4000-8000-000000000011','05744000-0000-4000-8000-000000000101',
  '05744000-0000-4000-8000-000000000001','launch:05744000-0000-4000-8000-000000000206:catalog','d6',
  '{"catalogVideoProtocolVersion":1}',6,'interrupted',null,null,null,null);

-- 1. The read --------------------------------------------------------------------------------
select is(pg_temp.r2(1)->'catalog'->>'materialId','05744000-0000-4000-8000-000000000301',
 'a registered creation answers its result');
select is(pg_temp.r2(2),jsonb_build_object('outcome','creating','catalogIntentId','05744000-0000-4000-8000-000000000202','state','leased'),
 'one still being made says so, under its intent');
select is(pg_temp.r2(3)->>'state','waiting','one whose failed attempt is not due again waits');
select is(pg_temp.r2(4)->>'state','resumable','one left unfinished by a pass that died can be continued');
select is(pg_temp.r2(5),null::jsonb,'a canceled creation reads nothing');
select is(pg_temp.r2(9),null::jsonb,'an unknown key reads nothing');
select is(public.service_read_space_catalog_variants('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000001','launch:05744000-0000-4000-8000-000000000206:catalog'),null::jsonb,
 'a Launch''s catalog is its Launch''s to read');
select throws_ok($$select public.service_read_space_catalog_variants('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000002',pg_temp.k(4))$$,'PERMISSION_DENIED','someone outside the space reads nothing under the key');

-- 2. The frozen request ---------------------------------------------------------------------
select is(public.service_read_space_catalog_request('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(4))->>'productCount','4',
 'the unfinished creation is continued from the request it was accepted with');
select throws_ok($$select public.service_read_space_catalog_request('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(5))$$,'WRONG_STATE','a canceled creation is never continued');
select throws_ok($$select public.service_read_space_catalog_request('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000001','launch:05744000-0000-4000-8000-000000000206:catalog')$$,
 'WRONG_STATE','nor a Launch''s catalog');
select throws_ok($$select public.service_read_space_catalog_request('05744000-0000-4000-8000-000000000011',
  '05744000-0000-4000-8000-000000000002',pg_temp.k(4))$$,'PERMISSION_DENIED','someone outside the space reads no request');
select ok(not has_function_privilege('authenticated','public.service_read_space_catalog_request(uuid,uuid,text)','execute'),
 'the request reader is the service''s only');

-- 3. Drive spaces ---------------------------------------------------------------------------
-- The Drive space is open through its owner (no tariff needed in a test).
insert into public.admin_users(user_id) values('05744000-0000-4000-8000-000000000001');
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,
  request_payload,variant,state,result,lease_owner,lease_expires_at,next_attempt_at) values
 ('05744000-0000-4000-8000-000000000211','05744000-0000-4000-8000-000000000012','05744000-0000-4000-8000-000000000102',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(11),'d11','{"catalogVideoProtocolVersion":1,"restitchEnabled":false}',1,
  'registered','{"outcome":"created","videoShared":true,"catalog":{"materialId":"05744000-0000-4000-8000-000000000311"}}',null,null,null),
 ('05744000-0000-4000-8000-000000000212','05744000-0000-4000-8000-000000000012','05744000-0000-4000-8000-000000000102',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(12),'d12','{"catalogVideoProtocolVersion":1,"restitchEnabled":false}',2,
  'create_started',null,gen_random_uuid(),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute');
select throws_ok($$select public.service_read_space_catalog_variants('05744000-0000-4000-8000-000000000012',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(12))$$,'STORAGE_BACKEND_MISMATCH','a Drive space is never read here');
select throws_ok($$select public.service_read_space_catalog_request('05744000-0000-4000-8000-000000000012',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(12))$$,'STORAGE_BACKEND_MISMATCH','nor its request');
select is(public.service_read_initial_catalog_video('05744000-0000-4000-8000-000000000012',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(11))->'catalog'->>'materialId','05744000-0000-4000-8000-000000000311',
 'the Drive read answers a registered Drive creation as before');
select is(public.service_read_initial_catalog_video('05744000-0000-4000-8000-000000000012',
  '05744000-0000-4000-8000-000000000001',pg_temp.k(12)),null::jsonb,'and an unfinished one without videos as before');

select * from finish();
rollback;
