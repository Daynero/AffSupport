begin;
select plan(23);

-- Production 2026-12-04: a catalog's first videos were handed to the background work of a computer
-- that was then signed out. Nothing could stop them and nothing ever closed them.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0890000-0000-4000-8000-000000000001','authenticated','authenticated','first-videos-owner@test.invalid','{}','{}'),
 ('c0890000-0000-4000-8000-000000000002','authenticated','authenticated','first-videos-other@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0890000-0000-4000-8000-000000000001'),('c0890000-0000-4000-8000-000000000002');
insert into public.teams(id,name,owner_id) values
 ('c0890000-0000-4000-8000-000000000011','First videos','c0890000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000001','admin'),
 ('c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000002','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0890000-0000-4000-8000-000000000021','c0890000-0000-4000-8000-000000000001','first-videos','first-videos@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0890000-0000-4000-8000-000000000031','c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000021','first-root','Root','my_drive','connected',now());

-- A created catalog whose link is scheduled and whose first videos were handed to p_executor's
-- background work p_age ago. Nothing has started. The rows are written as the creation leaves
-- them; its own triggers are not what is under test.
create function pg_temp.first_videos(p_name text,p_age interval,p_executor uuid) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();intent uuid:=gen_random_uuid();vset uuid:=gen_random_uuid();
 target uuid;job uuid:=gen_random_uuid();team constant uuid:='c0890000-0000-4000-8000-000000000011';
 actor constant uuid:='c0890000-0000-4000-8000-000000000001';
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,team,'c0890000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0890000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',4,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 set local session_replication_role=replica;
 insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,result)
  values(intent,team,video,actor,'product-catalog:'||gen_random_uuid(),repeat('a',64),
   jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',true,'videoVariationCount',1,'videoPublication',jsonb_build_object('mode','scheduled'),'expectedExecutorId',p_executor),
   1,'registered',jsonb_build_object('materialId',sheet),jsonb_build_object('outcome','created','videoShared',false,'catalog',jsonb_build_object('materialId',sheet)));
 insert into private.catalog_video_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_version,settings_snapshot,settings_digest,requested_count,product_count,recipe_revision,assignment_seed,assignment_version,state,executor_id,epoch,created_at,updated_at)
  values(vset,team,actor,intent,video,'1','{}',repeat('b',64),1,4,1,repeat('c',64),1,'accepted',p_executor,1,clock_timestamp()-p_age,clock_timestamp()-p_age);
 insert into private.catalog_video_set_recipes(video_set_id,team_id,recipe_revision,product_count,assignment_seed,assignment_version)
  values(vset,team,1,4,repeat('c',64),1);
 insert into private.catalog_video_recipe_references(video_set_id,team_id,recipe_revision,catalog_intent_id,actor_id) values(vset,team,1,intent,actor);
 insert into private.catalog_video_variants(video_set_id,team_id,video_variant_index,request_id) values(vset,team,0,gen_random_uuid());
 insert into private.catalog_publication_targets(team_id,kind,video_set_id,recipe_revision) values(team,'video_set',vset,1) returning id into target;
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,due_at,time_zone,target_id)
  values(sheet,team,actor,1,'scheduled',clock_timestamp()+interval '1 hour','Europe/Kiev',target);
 insert into private.catalog_video_publication_jobs(id,catalog_material_id,team_id,actor_id,revision,command_id,target_id,state)
  values(job,sheet,team,actor,1,intent,target,'waiting');
 insert into private.catalog_initial_publication_checks(intent_id,team_id,actor_id,catalog_material_id,job_id,fence,file_id,connection_id,root_folder_id,state,verified_at)
  values(intent,team,actor,sheet,job,gen_random_uuid(),'s-'||p_name,'c0890000-0000-4000-8000-000000000031','first-root','verified',clock_timestamp());
 set local session_replication_role=origin;
 return sheet;
end $$;
create function pg_temp.vset(p_catalog uuid) returns uuid language sql as $$
 select s.id from private.catalog_video_sets s join private.catalog_generation_intents i on i.id=s.catalog_intent_id where i.checkpoint->>'materialId'=p_catalog::text;
$$;
create function pg_temp.state(p_catalog uuid) returns text language sql as $$
 select state from private.catalog_video_sets where id=pg_temp.vset(p_catalog);
$$;
create function pg_temp.registry(p_catalog uuid) returns jsonb language sql as $$
 select private.catalog_registry_video_generation('c0890000-0000-4000-8000-000000000011',p_catalog);
$$;
create function pg_temp.as_user(p_user uuid) returns void language sql as $$
 select set_config('request.jwt.claims',case when p_user is null then '' else jsonb_build_object('sub',p_user,'role','authenticated')::text end,true);
$$;

-- 1. The computer the videos were handed to has no background work any more.
create temporary table gone as select pg_temp.first_videos('gone',interval '2 hours','c0890000-0000-4000-8000-0000000000a1') id;
create temporary table fresh as select pg_temp.first_videos('fresh',interval '20 minutes','c0890000-0000-4000-8000-0000000000a1') id;
select is(pg_temp.registry((select id from gone))->>'waitReason','AGENT_REQUIRED','the row says first videos wait for a computer that has no background work');
select private.settle_catalog_unclaimed_initial_sets();
select is(pg_temp.state((select id from gone)),'canceled','first videos nothing can start are stopped after an hour');
select is(pg_temp.state((select id from fresh)),'accepted','within the hour they still wait');
select is((select mode from private.catalog_video_publication_policies where catalog_material_id=(select id from gone)),'held','the link that waited for them is held, not sent');
select is(pg_temp.registry((select id from gone))->>'state','canceled','the row reads the stopped set');
select is(pg_temp.registry((select id from gone))->>'cancelCode','AGENT_REQUIRED','and why it was stopped');
select is(private.catalog_round_publication_mode((select id from gone),'held'),'immediate','an update run afterwards publishes its own videos');

-- 2. Background work that is live waits a day, and only while it is silent.
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at) values
 ('c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000001','c0890000-0000-4000-8000-0000000000b1',decode(repeat('ab',32),'hex'),clock_timestamp()-interval '30 hours'),
 ('c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000001','c0890000-0000-4000-8000-0000000000b2',decode(repeat('cd',32),'hex'),clock_timestamp()-interval '2 minutes'),
 ('c0890000-0000-4000-8000-000000000011','c0890000-0000-4000-8000-000000000001','c0890000-0000-4000-8000-0000000000b3',decode(repeat('ef',32),'hex'),clock_timestamp()-interval '8 hours');
create temporary table idle20h as select pg_temp.first_videos('idle20h',interval '20 hours','c0890000-0000-4000-8000-0000000000b1') id;
create temporary table idle30h as select pg_temp.first_videos('idle30h',interval '30 hours','c0890000-0000-4000-8000-0000000000b1') id;
create temporary table busy30h as select pg_temp.first_videos('busy30h',interval '30 hours','c0890000-0000-4000-8000-0000000000b2') id;
create temporary table night as select pg_temp.first_videos('night',interval '10 hours','c0890000-0000-4000-8000-0000000000b3') id;
select private.settle_catalog_unclaimed_initial_sets();
select is(pg_temp.state((select id from idle20h)),'accepted','live background work is given a day');
select is(pg_temp.state((select id from idle30h)),'canceled','after a silent day the videos are stopped');
select is(pg_temp.registry((select id from idle30h))->>'cancelCode','AGENT_STALLED','as background work that never took them');
select is(pg_temp.state((select id from busy30h)),'accepted','background work that is claiming is not interrupted');
select is(pg_temp.state((select id from night)),'accepted','a computer shut for the night keeps its videos');

-- 3. Videos an open window makes are not the sweep's.
create temporary table windowed as select pg_temp.first_videos('windowed',interval '2 hours','c0890000-0000-4000-8000-0000000000a2') id;
set local session_replication_role=replica;
insert into private.catalog_video_foreground_authorities(enrollment_id,video_set_id,team_id,actor_id,session_id,source_material_id,source_version,settings_digest,consumer_kind,original_key,expected_version,canonical_key,original_request_id,native_instance_id,execution_native_instance_id,proof_hash,token_hash,challenge_until,expires_at)
 select gen_random_uuid(),s.id,s.team_id,s.actor_id,gen_random_uuid(),s.source_material_id,s.source_version,s.settings_digest,'create','k','1','k',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),decode(repeat('01',32),'hex'),decode(repeat('02',32),'hex'),clock_timestamp()+interval '1 minute',clock_timestamp()+interval '1 hour'
 from private.catalog_video_sets s where s.id=pg_temp.vset((select id from windowed));
set local session_replication_role=origin;
select private.settle_catalog_unclaimed_initial_sets();
select is(pg_temp.state((select id from windowed)),'accepted','a set with a window''s own executor is left to that window');
select is(pg_temp.registry((select id from windowed))->>'waitReason',null,'and the row does not say nobody will make it');

-- 4. The manager's stop.
create temporary table mine as select pg_temp.first_videos('mine',interval '5 minutes','c0890000-0000-4000-8000-0000000000a3') id;
select is(pg_temp.registry((select id from mine))->>'canStop',null,'a reader with no person behind it is offered no stop');
select pg_temp.as_user('c0890000-0000-4000-8000-000000000002');
select is(pg_temp.registry((select id from mine))->>'canStop',null,'another member''s row offers no stop');
select throws_ok($$select public.cancel_team_catalog_initial_video_as_actor('c0890000-0000-4000-8000-000000000011',(select id from mine),pg_temp.vset((select id from mine)),gen_random_uuid(),'c0890000-0000-4000-8000-000000000002')$$,
 '42501','PERMISSION_DENIED','another member cannot stop videos made in the creator''s name');
select pg_temp.as_user('c0890000-0000-4000-8000-000000000001');
select is(pg_temp.registry((select id from mine))->>'canStop','true','the creator''s row offers the stop');
select is(public.cancel_team_catalog_initial_video_as_actor('c0890000-0000-4000-8000-000000000011',(select id from mine),gen_random_uuid(),gen_random_uuid(),'c0890000-0000-4000-8000-000000000001'),
 false,'a set the row did not show stops nothing');
select is(public.cancel_team_catalog_initial_video_as_actor('c0890000-0000-4000-8000-000000000011',(select id from mine),pg_temp.vset((select id from mine)),gen_random_uuid(),'c0890000-0000-4000-8000-000000000001'),
 true,'the creator stops the first videos from the manager');
select is(pg_temp.state((select id from mine)),'canceled','they are stopped');
select is(pg_temp.registry((select id from mine))->>'cancelCode',null,'a stop a person pressed carries no automatic reason');
select is(pg_temp.registry((select id from mine))->>'canStop',null,'stopped videos offer no stop');
select pg_temp.as_user(null);

select * from finish();
rollback;
