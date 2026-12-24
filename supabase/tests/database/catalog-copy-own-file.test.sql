begin;
select plan(33);

-- 20270324100000: what a catalog's re-stitch makes is a file of that catalog alone, even when the
-- folder already holds the same bytes; a receipt that cannot be written is a failed try.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05324000-0000-4000-8000-000000000001','authenticated','authenticated','twin-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05324000-0000-4000-8000-000000000001',1000000);
insert into public.teams(id,name,owner_id) values
 ('05324000-0000-4000-8000-000000000012','Spare Drive','05324000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05324000-0000-4000-8000-000000000012','05324000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05324000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.lease(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed' $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text, p_parent uuid)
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
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
    || jsonb_build_object('uploadId', v_upload);
end $$;
-- The run space-storage opens for a claimed spare, bound under its lease.
create function pg_temp.open_run(p_claim jsonb, p_lease bytea, p_n integer) returns uuid language plpgsql as $$
declare v_op uuid;
begin
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'updater-'||(p_claim->>'jobId')||'-lease'||p_n::text, 'request:updater-'||(p_claim->>'jobId')||'-lease'||p_n::text,
    (p_claim->>'videoMaterialId')::uuid, pg_temp.root(), 'clip restitched '||p_n::text||'.mp4',
    now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'Clip restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  if not public.service_bind_restitch_job_operation((p_claim->>'jobId')::uuid, p_lease, v_op) then
    raise exception 'BIND_REFUSED';
  end if;
  return v_op;
end $$;
create function pg_temp.finish_run(p_op uuid, p_content text) returns jsonb language plpgsql as $$
declare v_output jsonb;
begin
  v_output := pg_temp.upload('process_output_'||p_op::text, p_content, 150, 'Clip restitched.mp4', 'agent_output', pg_temp.root());
  return public.service_finalize_space_process_output(p_op, pg_temp.owner(), (v_output->>'uploadId')::uuid)
    || jsonb_build_object('outputId', v_output->>'id');
end $$;

-- A catalog of one video in an R2 space, with auto-update and re-stitch on.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Spare space','twin-space-key-1');
insert into seen select 'source', pg_temp.upload('twin-source-0001', repeat('a',64), 400, 'Clip.mp4', 'explorer', pg_temp.root());
insert into seen select 'sourcelink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')->>'id')::uuid);
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:twin-0324-1','catalog:twin-0324-1',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 1',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 1',1024);
select public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.catalog(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('7',32)||'.csv',
  'videoLink',pg_temp.v('sourcelink')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('7',32),'feedBytes',1024),pg_temp.owner());
update public.team_catalog_update_profiles set restitch = true where catalog_material_id = pg_temp.catalog();
insert into public.team_catalog_updaters(team_id,state,update_interval,restitch,started_at)
 values (pg_temp.team(),'running','1d',true,now())
 on conflict (team_id) do update set state='running', restitch=true, update_interval='1d';
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
 values (pg_temp.catalog(),pg_temp.team(),'1d',now()+interval '1 day')
 on conflict (catalog_material_id) do update set update_interval='1d';
select private.queue_restitch_jobs(pg_temp.team());

-- A second catalog of the same video, re-stitched by another member at the same time.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05324000-0000-4000-8000-000000000002','authenticated','authenticated','twin-member@test.invalid','{}','{}');
insert into public.team_members(team_id,user_id,base_role) values
 (pg_temp.team(),'05324000-0000-4000-8000-000000000002','admin') on conflict do nothing;
insert into seen select 'feedop2', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:twin-0324-2','catalog:twin-0324-2',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 2',now()+interval '1 hour',null) op;
insert into seen select 'feed2', public.service_commit_space_catalog_feed((pg_temp.v('feedop2')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 2',1024);
create function pg_temp.second() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed2' $$;
select public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.second(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=2','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('8',32)||'.csv',
  'videoLink',pg_temp.v('sourcelink')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',2,'feedId',repeat('8',32),'feedBytes',1024),pg_temp.owner());
update public.team_catalog_update_profiles set restitch = true where catalog_material_id = pg_temp.second();
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
 values (pg_temp.second(),pg_temp.team(),'1d',now()+interval '1 day')
 on conflict (catalog_material_id) do update set update_interval='1d';
select private.queue_restitch_jobs(pg_temp.team());

create function pg_temp.member() returns uuid language sql as $$ select '05324000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.run(p_actor uuid, p_n integer) returns jsonb language plpgsql as $$
declare v_claim jsonb; v_op uuid;
begin
  v_claim := public.service_claim_space_restitch_job(pg_temp.team(), p_actor, pg_temp.lease(p_n), 120);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), p_actor, 'process',
    'updater-'||(v_claim->>'jobId')||'-lease'||p_n::text, 'request:updater-'||(v_claim->>'jobId')||'-lease'||p_n::text,
    (v_claim->>'videoMaterialId')::uuid, pg_temp.root(), 'clip restitched '||p_n::text||'.mp4', now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, p_actor, 'Clip restitched '||p_n::text||'.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  if not public.service_bind_restitch_job_operation((v_claim->>'jobId')::uuid, pg_temp.lease(p_n), v_op) then raise exception 'BIND_REFUSED'; end if;
  return jsonb_build_object('catalog', v_claim->>'jobId', 'op', v_op);
end $$;
create function pg_temp.admit(p_actor uuid, p_key text, p_ingress text, p_content text, p_bytes text, p_name text) returns jsonb language sql as $$
  select public.service_admit_space_upload(p_actor, jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4')) $$;
create function pg_temp.finalize(p_actor uuid, p_op text) returns jsonb language sql as $$
  select public.service_finalize_space_process_output(p_op::uuid, p_actor,
    (select id from public.space_uploads where idempotency_key='process_output_'||p_op)) $$;

-- 1. A person's own file already holds the bytes both runs are about to make -----------------------
insert into seen select 'person', pg_temp.upload('twin-person-0001', repeat('b',64), 150, 'Mine.mp4', 'explorer', pg_temp.root());
-- One transaction gives every file one created_at; the person's is the older one.
update public.team_materials set created_at = now() - interval '1 hour' where id = (pg_temp.v('person')->>'id')::uuid;
insert into seen select 'used', to_jsonb(private.space_used_bytes(pg_temp.team()));
insert into seen select 'run1', pg_temp.run(pg_temp.owner(), 1);
insert into seen select 'run2', pg_temp.run(pg_temp.member(), 2);
select isnt(pg_temp.v('run1')->>'catalog', pg_temp.v('run2')->>'catalog','two catalogs are re-stitched at once');
insert into seen select 'file1', pg_temp.admit(pg_temp.owner(),'process_output_'||(pg_temp.v('run1')->>'op'),'agent_output',repeat('b',64),'150','Clip restitched 1.mp4');
insert into seen select 'file2', pg_temp.admit(pg_temp.member(),'process_output_'||(pg_temp.v('run2')->>'op'),'agent_output',repeat('b',64),'150','Clip restitched 2.mp4');
select is((pg_temp.v('file1')->>'kind')||(pg_temp.v('file2')->>'kind'),'existsexists','the bytes are here already: none are uploaded');
select is((select count(distinct id)::integer from public.team_materials where id in ((pg_temp.v('person')->>'id')::uuid,
  (pg_temp.v('file1')->>'materialId')::uuid,(pg_temp.v('file2')->>'materialId')::uuid)),3,'each run has a file of its own, apart from the person''s');
select is((select count(distinct space_object_id)::integer from public.team_materials where id in ((pg_temp.v('person')->>'id')::uuid,
  (pg_temp.v('file1')->>'materialId')::uuid,(pg_temp.v('file2')->>'materialId')::uuid)),1,'the three share one stored object');
select is(pg_temp.finalize(pg_temp.owner(), pg_temp.v('run1')->>'op')->>'state','succeeded','the first run finalizes');
select is(pg_temp.finalize(pg_temp.member(), pg_temp.v('run2')->>'op')->>'state','succeeded','and so does the second');
select is((select count(*)::integer from public.team_catalog_restitch_copies copy where copy.role='spare'
  and (copy.catalog_material_id, copy.material_id) in (((pg_temp.v('run1')->>'catalog')::uuid,(pg_temp.v('file1')->>'materialId')::uuid),
   ((pg_temp.v('run2')->>'catalog')::uuid,(pg_temp.v('file2')->>'materialId')::uuid))),2,'each catalog has its own spare');
select ok(not 'output_receipt_missing' = any(private.catalog_restitch_job_blockers(pg_temp.catalog())
  || private.catalog_restitch_job_blockers(pg_temp.second())),'both can be re-stitched again');
select is(private.space_used_bytes(pg_temp.team()), (pg_temp.v('used')#>>'{}')::bigint,'the space is not charged for the shared bytes again');

-- 2. The copy is ready: both catalogs are told ----------------------------------------------------
select is((select count(distinct shared_link)::integer from public.team_catalog_restitch_copies where team_id=pg_temp.team() and role='spare'),1,
 'both sheets will carry the one public copy of these bytes');
select ok(private.catalog_has_usable_spare(pg_temp.catalog()) and private.catalog_has_usable_spare(pg_temp.second()),'and each spare counts as usable');
create function pg_temp.copy() returns uuid language sql as $$ select id from private.catalog_video_r2_copies
  where team_id=pg_temp.team() and source_version=repeat('b',64) and state not in ('deleted','failed') $$;
create function pg_temp.standing(p_label text) returns boolean language sql as $$
  select exists (select 1 from public.team_materials where id=(pg_temp.v(p_label)->>'materialId')::uuid and lifecycle='active') $$;
create temporary table told as select coalesce(max(id),0) as id from public.team_catalog_events;
update private.catalog_video_r2_copies set state='ready', ready_at=now(), full_hash_verified=true where id=pg_temp.copy();
select is((select count(distinct material_id)::integer from public.team_catalog_events where id>(select id from told)
  and material_id in (pg_temp.catalog(),pg_temp.second())),2,'each catalog hears that its video is ready');

-- 3. An ordinary upload is answered as before ------------------------------------------------------
select is(pg_temp.admit(pg_temp.owner(),'twin-person-0002','explorer',repeat('b',64),'150','Mine again.mp4')->>'materialId',
  pg_temp.v('person')->>'id','the same bytes of a person are the same file');

-- 4. The file the public copy was planned for goes, the other catalog's video stays ----------------
create function pg_temp.retire(p_label text) returns void language plpgsql as $$ begin
  update public.team_catalog_restitch_copies set role='retired', retired_at=now()-interval '30 days', next_delete_at=now()-interval '10 years'
   where material_id=(pg_temp.v(p_label)->>'materialId')::uuid;
  perform public.service_retire_space_restitch_copies(1);
end $$;
select is((select source_material_id from private.catalog_video_r2_copies where id=pg_temp.copy()),(pg_temp.v('file1')->>'materialId')::uuid,
 'the public copy stands on the first run''s file');
insert into seen select 'copy', to_jsonb(pg_temp.copy());
select pg_temp.retire('file1');
select ok(not pg_temp.standing('file1'),'the first catalog''s file goes');
select ok(private.catalog_has_usable_spare(pg_temp.second()) and exists (select 1 from private.catalog_video_r2_uses use
  join private.catalog_video_r2_copies copy on copy.id=use.copy_id and copy.state='ready'
  where use.catalog_material_id=pg_temp.second() and copy.id=(pg_temp.v('copy')#>>'{}')::uuid
    and copy.source_material_id=(pg_temp.v('file2')->>'materialId')::uuid),'the second''s keeps the same address, now on its own file');
select is((select count(*)::integer from private.catalog_video_r2_uses where source_material_id=(pg_temp.v('file1')->>'materialId')::uuid),0,
 'and what the first gave up holds nothing');
select is((select lifecycle::text from public.team_materials where id=(pg_temp.v('person')->>'id')::uuid),'active','the person''s file stays');
select is((select object.state::text from public.space_objects object join public.team_materials material on material.space_object_id=object.id
  where material.id=(pg_temp.v('file2')->>'materialId')::uuid),'committed','and so do the bytes');

-- 5. A receipt that cannot be written is a failed try ------------------------------------------------
select private.queue_restitch_jobs(pg_temp.team());
insert into seen select 'run3', pg_temp.run(pg_temp.member(), 3);
select is(private.settle_shared_restitch_outputs(),0,'nothing to settle while the run is under way');
select is(public.service_record_restitch_output((pg_temp.v('run3')->>'op')::uuid,(pg_temp.v('file2')->>'materialId')::uuid,'space:x','https://videos.test/v/x.mp4'),
  'shared','another catalog''s copy is not taken for a spare');
create function pg_temp.job3() returns text language sql as $$
  select state||' '||last_error_code||' '||failed_tries::text from private.catalog_restitch_jobs where catalog_material_id=(pg_temp.v('run3')->>'catalog')::uuid $$;
select is(pg_temp.job3(),'queued OUTPUT_SHARED 1','the job is made again and the try is counted');
select is(public.service_record_restitch_output((pg_temp.v('run3')->>'op')::uuid,(pg_temp.v('file2')->>'materialId')::uuid,'space:x','https://videos.test/v/x.mp4')||' '||pg_temp.job3(),
  'shared queued OUTPUT_SHARED 1','told twice, it is counted once');
select is((select catalog_material_id::text||' '||role from public.team_catalog_restitch_copies where material_id=(pg_temp.v('file2')->>'materialId')::uuid),
  (pg_temp.v('run2')->>'catalog')||' spare','the owner keeps its receipt');

-- 6. The runs left behind before this migration ------------------------------------------------------
update public.team_operations set state='succeeded', stage='completed', finished_at=now(), result_material_id=(pg_temp.v('file2')->>'materialId')::uuid
 where id=(pg_temp.v('run3')->>'op')::uuid;
update private.catalog_restitch_operations set output_recorded_at=null where operation_id=(pg_temp.v('run3')->>'op')::uuid;
update private.catalog_restitch_jobs set state='leased', lease_token_hash=pg_temp.lease(9), lease_expires_at=now()+interval '5 minutes'
 where catalog_material_id=(pg_temp.v('run3')->>'catalog')::uuid;
select is(private.settle_shared_restitch_outputs(),0,'a job somebody holds is left alone');
update private.catalog_restitch_jobs set state='queued', lease_token_hash=null, lease_expires_at=null where catalog_material_id=(pg_temp.v('run3')->>'catalog')::uuid;
select is(private.settle_shared_restitch_outputs(),1,'one nobody holds is settled');

-- 7. The variations of a creation ------------------------------------------------------------------
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant) values
 ('05324000-0000-4000-8000-0000000000a1',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:05324000-0000-4000-8000-0000000000a1','d1','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',3);
select public.service_admit_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 '05324000-0000-4000-8000-0000000000a1','05324000-0000-4000-8000-0000000000b1',(pg_temp.v('source')->>'id')::uuid,
 array['05324000-0000-4000-8000-0000000000c0','05324000-0000-4000-8000-0000000000c1']::uuid[],
 public.service_space_catalog_variant_defaults(pg_temp.team(), pg_temp.owner()), repeat('d',64));
create function pg_temp.variation(p_index integer) returns uuid language plpgsql as $$
declare v_claim jsonb; v_op uuid;
begin
  v_claim := public.service_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(), '05324000-0000-4000-8000-0000000000b1', p_index);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:'||(v_claim->>'requestId')||':1', 'request:space-variant:'||(v_claim->>'requestId')||':1',
    (v_claim->>'sourceMaterialId')::uuid, pg_temp.root(), 'clip variation '||p_index||'.mp4', now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'Clip variation '||p_index||'.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  perform public.service_bind_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(), '05324000-0000-4000-8000-0000000000b1', p_index, 1, v_op);
  perform pg_temp.admit(pg_temp.owner(),'process_output_'||v_op,'agent_output',repeat('b',64),'150','Clip variation '||p_index||'.mp4');
  perform pg_temp.finalize(pg_temp.owner(), v_op::text);
  return (select output_material_id from private.space_catalog_variants where set_id='05324000-0000-4000-8000-0000000000b1' and ordinal=p_index);
end $$;
insert into seen select 'var0', jsonb_build_object('materialId',pg_temp.variation(0));
insert into seen select 'var1', jsonb_build_object('materialId',pg_temp.variation(1));
select is((select count(distinct id)::integer from public.team_materials where id in ((pg_temp.v('person')->>'id')::uuid,(pg_temp.v('file2')->>'materialId')::uuid,
  (pg_temp.v('var0')->>'materialId')::uuid,(pg_temp.v('var1')->>'materialId')::uuid)),4,'each variation has a file of its own too');
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('var0')->>'materialId')::uuid);
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('var1')->>'materialId')::uuid);
insert into seen select 'feedop3', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:twin-0324-3','catalog:twin-0324-3',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 3',now()+interval '1 hour',null) op;
insert into seen select 'feed3', public.service_commit_space_catalog_feed((pg_temp.v('feedop3')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 3',1024);
select public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,(pg_temp.v('feed3')->>'materialId')::uuid,null,
 jsonb_build_object('sourceLink','https://offer.test/?s=3','productCount',4,'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('9',32)||'.csv',
  'videoLink','https://videos.test/v/x.mp4','settingsSnapshot','{}'::jsonb,'createdBy',pg_temp.owner(),'variant',3,
  'feedId',repeat('9',32),'feedBytes',1024,'spaceVariantSetId','05324000-0000-4000-8000-0000000000b1'),pg_temp.owner());
select is(jsonb_array_length(public.service_space_catalog_variant_links((pg_temp.v('feed3')->>'materialId')::uuid)),2,'the updater reads an address for each');

-- 8. A catalog is deleted for good -----------------------------------------------------------------
create function pg_temp.purge(p_catalog uuid) returns void language plpgsql as $$ begin
  perform public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',jsonb_build_array(p_catalog)));
  perform public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[p_catalog]);
end $$;
select pg_temp.purge(pg_temp.second());
select ok(not pg_temp.standing('file2'),'the second catalog takes its own file, the one the copy stood on');
select is((select state||' '||(source_material_id in ((pg_temp.v('var0')->>'materialId')::uuid,(pg_temp.v('var1')->>'materialId')::uuid))::text
  from private.catalog_video_r2_copies where id=(pg_temp.v('copy')#>>'{}')::uuid),'ready true','the third keeps the address');
select pg_temp.purge((pg_temp.v('feed3')->>'materialId')::uuid);
select ok(not pg_temp.standing('var0') and not pg_temp.standing('var1'),'the last one takes its variations');
select is((select count(*)::integer from private.catalog_video_r2_copies where id=(pg_temp.v('copy')#>>'{}')::uuid and state='ready'),0,
 'and the public copy nobody links');
select is((select material.lifecycle::text||' '||object.state::text from public.team_materials material join public.space_objects object on object.id=material.space_object_id
  where material.id=(pg_temp.v('person')->>'id')::uuid),'active committed','the person''s file is not touched');

select * from finish();
rollback;
