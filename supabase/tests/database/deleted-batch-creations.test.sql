begin;
select plan(18);
-- 20270330100000: a deleted quick batch ends the creations that have made nothing, frees their
-- video, and touches no other creation. The two-session race is in
-- tests/quick-catalog-delete-race-postgres.test.ts.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('0c5cd5b0-0000-4000-8000-000000000001','authenticated','authenticated','quick-owner@test.invalid','{}','{}'),
 ('0c5cd5b0-0000-4000-8000-000000000002','authenticated','authenticated','quick-stranger@test.invalid','{}','{}'),
 ('0c5cd5b0-0000-4000-8000-000000000003','authenticated','authenticated','quick-editor@test.invalid','{}','{}');
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('0c5cd5b0-0000-4000-8000-000000000001',1000000);
create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '0c5cd5b0-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.upload_in(p_parent uuid, p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', p_parent, 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$ select pg_temp.upload_in(pg_temp.root(), p_key, p_content, p_bytes, p_name, p_ingress) $$;
create function pg_temp.catalog_in(p_n integer, p_source uuid, p_parent uuid) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_link jsonb;
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), p_source);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
    'catalog:quick-0272-'||p_n::text,'catalog:quick-0272-'||p_n::text,p_source,p_parent,'clip catalog '||p_n::text,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'clip catalog '||p_n::text,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),p_source,(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n::text,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
create function pg_temp.catalog(p_n integer, p_source uuid) returns uuid language sql as $$ select pg_temp.catalog_in(p_n, p_source, pg_temp.root()) $$;
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Quick space','quick-space-key-1');

create function pg_temp.key(p_n integer) returns uuid language sql as $$ select ('0c5cd5b0-0000-4000-8000-0000000001'||lpad(p_n::text,2,'0'))::uuid $$;
create function pg_temp.child(p_n integer, p_row integer) returns uuid language sql as $$ select ('0c5cd5b0-0000-4000-8000-0000000'||lpad((p_n*100+p_row)::text,5,'0'))::uuid $$;
-- A batch: a failed row and its creation for every state named.
create function pg_temp.batch(p_n integer, p_states text[], p_video uuid) returns void language plpgsql as $$
declare v_attempt uuid; n integer;
begin
  insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key,command_digest)
   values (pg_temp.team(),pg_temp.owner(),pg_temp.key(p_n),repeat('d',64)) returning id into v_attempt;
  for n in 1..cardinality(p_states) loop
    insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)
     values (v_attempt,pg_temp.team(),n,pg_temp.child(p_n,n),'{}','failed');
    insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state,next_attempt_at)
     values (pg_temp.team(),pg_temp.owner(),p_video,'product-catalog:'||pg_temp.child(p_n,n)::text,repeat('a',64),'{"productCount":3}',p_n*10+n,p_states[n],now()-interval '1 minute');
  end loop;
end $$;
create function pg_temp.states(p_n integer) returns text language sql as $$
  select string_agg(i.state,' ' order by i.request_key) from private.catalog_generation_intents i
   where i.request_key like 'product-catalog:0c5cd5b0-0000-4000-8000-0000000'||lpad(p_n::text,3,'0')||'%' $$;
create function pg_temp.listed(p_n integer) returns integer language sql as $$
  select count(*)::integer from jsonb_array_elements(public.service_list_space_catalog_creations(3)) e
   where e->>'idempotencyKey' like 'product-catalog:0c5cd5b0-0000-4000-8000-0000000'||lpad(p_n::text,3,'0')||'%' $$;
create function pg_temp.waits(p_video text) returns text language sql as $$
  select coalesce((select string_agg(blocker,',') from private.catalog_reinsert_targets(pg_temp.team(),pg_temp.id(p_video)) where blocker='creating'),'free') $$;
select set_config('request.jwt.claims', jsonb_build_object('sub',pg_temp.owner(),'role','authenticated','aal','aal2')::text, true) is not null as signed \gset
insert into seen select 'V', pg_temp.upload('deleted-v-0000001', repeat('a',64), 400, 'V.mp4', 'explorer');
insert into seen select 'W', pg_temp.upload('deleted-w-0000001', repeat('b',64), 400, 'W.mp4', 'explorer');

select pg_temp.batch(1, array['interrupted'], pg_temp.id('V'));
select pg_temp.batch(2, array['interrupted'], pg_temp.id('W'));
select is(pg_temp.listed(1),1,'the recovery takes a failed creation again');
select is(pg_temp.waits('V'),'creating','and its video is busy meanwhile');
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),pg_temp.owner()))->>'canceled','true','the batch is deleted');
select is(pg_temp.states(1),'canceled','its creation ends');
select is(pg_temp.listed(1),0,'the recovery has nothing to take');
select is(pg_temp.waits('V'),'free','the video can be replaced at once');
select is(pg_temp.states(2)||' '||pg_temp.waits('W')||' '||pg_temp.listed(2)::text,'interrupted creating 1','another batch is not touched');

select pg_temp.batch(3, array['interrupted','interrupted','planned'], pg_temp.id('V'));
select is(public.cancel_quick_catalog_row(pg_temp.team(),pg_temp.key(3),1,pg_temp.owner()) is not null,true,'one row is deleted');
select is(pg_temp.states(3),'canceled interrupted planned','it ends alone');
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(3),pg_temp.owner()))->>'canceled','true','then the whole batch');
select is(pg_temp.states(3)||' '||pg_temp.waits('V'),'canceled canceled canceled free','and nothing is left');

select pg_temp.batch(4, array['create_started','registered'], pg_temp.id('V'));
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(4),pg_temp.owner()))->>'canceled','true','a batch whose sheet is being made is deleted');
select is(pg_temp.states(4),'create_started registered','what may exist already is left to finish and be cleaned');
update private.catalog_generation_intents set state='interrupted' where request_key='product-catalog:'||pg_temp.child(4,1)::text;
select is(public.service_defer_initial_catalog_recovery(pg_temp.team(),pg_temp.owner(),'product-catalog:'||pg_temp.child(4,1)::text,'UNKNOWN'),'canceled','refused after all, it ends with the recovery''s next pass');
select is(has_function_privilege('service_role','private.end_deleted_quick_creation(uuid)','execute'),false,'nobody calls it from outside');

select pg_temp.batch(5, array['interrupted','planned'], pg_temp.id('V'));
update private.quick_catalog_attempts set canceled_at=clock_timestamp() where attempt_key=pg_temp.key(5);
select is(private.sweep_deleted_quick_creations(),2,'what a delete could not end, the sweep ends');
select is(pg_temp.states(5)||' '||pg_temp.states(2),'canceled canceled interrupted','and only that');
select is((select count(*)::integer from cron.job where jobname='soty-deleted-quick-creations'),1,'it runs by itself');

select * from finish();
rollback;
