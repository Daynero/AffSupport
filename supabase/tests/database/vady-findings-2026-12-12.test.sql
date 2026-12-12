begin;
select plan(7);

-- Vady 2026-12-12: (#10) an intent whose video set has a failed variation is parked,
-- (#7) an R2 bulk trash whose items are all r2_confirmed reads confirmed.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1212000-0000-4000-8000-000000000001','authenticated','authenticated','vady-fix@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c1212000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c1212000-0000-4000-8000-000000000011','Vady fixes','c1212000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c1212000-0000-4000-8000-000000000011','c1212000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c1212000-0000-4000-8000-000000000190','c1212000-0000-4000-8000-000000000011','Vady fixes','folder');
update public.teams set storage_root_material_id='c1212000-0000-4000-8000-000000000190' where id='c1212000-0000-4000-8000-000000000011';
insert into public.team_materials(id,team_id,parent_folder_id,name,kind)
select ('c1212000-0000-4000-8000-0000000001'||lpad(n::text,2,'0'))::uuid,'c1212000-0000-4000-8000-000000000011','c1212000-0000-4000-8000-000000000190','m'||n,'folder'
from generate_series(1,5) n;

-- intents
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,next_attempt_at)
select ('c1212000-0000-4000-8000-0000000003'||lpad(n::text,2,'0'))::uuid,'c1212000-0000-4000-8000-000000000011',
 gen_random_uuid(),'c1212000-0000-4000-8000-000000000001','k'||n,'d','{}',n,'interrupted',
 case n when 1 then '{"videoPreparationPending":true,"safeErrorCode":null}'::jsonb
        when 2 then '{"videoPreparationPending":false,"variantsFailed":true,"safeErrorCode":"PROCESS_FAILED"}'::jsonb
        else '{"videoPreparationPending":false,"safeErrorCode":"NOT_FOUND"}'::jsonb end,
 now()+interval '30 seconds'
from generate_series(1,3) n;
select ok((select next_attempt_at<'infinity' from private.catalog_generation_intents where request_key='k1'),'a waiting set keeps its 30 s poll');
select is((select next_attempt_at from private.catalog_generation_intents where request_key='k2'),'infinity'::timestamptz,'variantsFailed intent is parked at insert');
select ok((select next_attempt_at<'infinity' from private.catalog_generation_intents where request_key='k3'),'other failures are untouched');
update private.catalog_generation_intents set next_attempt_at=now()+interval '30 seconds',
 checkpoint=checkpoint||'{"variantsFailed":true,"safeErrorCode":"PROCESS_FAILED","videoPreparationPending":false}' where request_key='k1';
select is((select next_attempt_at from private.catalog_generation_intents where request_key='k1'),'infinity'::timestamptz,'and at update (a checkpoint)');

-- bulk trash
insert into private.team_bulk_trash_groups(id,team_id,actor_id,source_ids) values
 ('c1212000-0000-4000-8000-000000000051','c1212000-0000-4000-8000-000000000011','c1212000-0000-4000-8000-000000000001',array['c1212000-0000-4000-8000-000000000101'::uuid]),
 ('c1212000-0000-4000-8000-000000000052','c1212000-0000-4000-8000-000000000011','c1212000-0000-4000-8000-000000000001',array['c1212000-0000-4000-8000-000000000103'::uuid]);
insert into private.team_bulk_trash_items(group_id,material_id,idempotency_key,requested_at,r2_confirmed_at) values
 ('c1212000-0000-4000-8000-000000000051','c1212000-0000-4000-8000-000000000101','vf-1',now(),now()),
 ('c1212000-0000-4000-8000-000000000051','c1212000-0000-4000-8000-000000000102','vf-2',now(),now()),
 ('c1212000-0000-4000-8000-000000000052','c1212000-0000-4000-8000-000000000103','vf-3',now(),now()),
 ('c1212000-0000-4000-8000-000000000052','c1212000-0000-4000-8000-000000000104','vf-4',now(),null);
select is((select state||':'||item_count||':'||confirmed_count from public.analytics_workspace_operations where id='c1212000-0000-4000-8000-000000000051'),'confirmed:2:2','all items R2-confirmed: the group is confirmed');
select is((select state||':'||confirmed_count from public.analytics_workspace_operations where id='c1212000-0000-4000-8000-000000000052'),'unknown:1','one item unconfirmed: still unknown');
select ok(has_table_privilege('service_role','public.analytics_workspace_operations','select') and not has_table_privilege('authenticated','public.analytics_workspace_operations','select'),'grants kept');

select * from finish();
rollback;
