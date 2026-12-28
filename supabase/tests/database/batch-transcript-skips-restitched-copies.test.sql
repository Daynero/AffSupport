begin;
select plan(20);

-- 20270411200000: the batch window «Transcribe» over the whole space leaves out the copies that
-- Soty's own re-stitching made. A person who picks the copy itself gets its transcript, as before.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('0411b000-0000-4000-8000-000000000001','authenticated','authenticated','batch-owner@test.invalid','{}','{}'),
 ('0411b000-0000-4000-8000-000000000002','authenticated','authenticated','batch-editor@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('0411b000-0000-4000-8000-000000000001',100000),('0411b000-0000-4000-8000-000000000002',100000);

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label $$;
create function pg_temp.owner() returns uuid language sql as $$ select '0411b000-0000-4000-8000-000000000001'::uuid $$;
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
-- A variation's run, opened and bound as `/catalog-variants/run` does, then made by «the agent».
create function pg_temp.open_run(p_set uuid, p_index integer, p_label text) returns uuid language plpgsql as $$
declare v_claim jsonb; v_op uuid;
begin
  v_claim := public.service_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(), p_set, p_index);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
    'request:space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
    (v_claim->>'sourceMaterialId')::uuid, pg_temp.root(), 'clip restitched '||p_index||' '||(v_claim->>'attempt')||'.mp4',
    now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'Clip restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  insert into seen values (p_label, public.service_bind_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(), p_set, p_index,
    (v_claim->>'attempt')::integer, v_op));
  return v_op;
end $$;
create function pg_temp.finish_run(p_op uuid, p_content text, p_label text) returns jsonb language plpgsql as $$
declare v_output jsonb;
begin
  v_output := pg_temp.upload('process_output_'||p_op::text, p_content, 150, 'Clip restitched.mp4', 'agent_output', pg_temp.root());
  insert into seen values (p_label, v_output);
  return public.service_finalize_space_process_output(p_op, pg_temp.owner(), (v_output->>'uploadId')::uuid);
end $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Batch space','batch-copies-space-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'0411b000-0000-4000-8000-000000000002','editor');
insert into seen select 'source', pg_temp.upload('batch-copies-src-01', repeat('a',64), 400, 'Clip.mp4', 'explorer', pg_temp.root());
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant) values
 ('0411b000-0000-4000-8000-0000000000a1',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411b000-0000-4000-8000-0000000000a1','d1','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',1),
 ('0411b000-0000-4000-8000-0000000000a2',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411b000-0000-4000-8000-0000000000a2','d2','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',2),
 ('0411b000-0000-4000-8000-0000000000a3',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411b000-0000-4000-8000-0000000000a3','d3','{"catalogVideoProtocolVersion":1,"restitchEnabled":false}',3);

-- 1. Settings and admission -----------------------------------------------------------------
insert into seen select 'defaults', public.service_space_catalog_variant_defaults(pg_temp.team(), pg_temp.owner());
insert into seen select 'admitted', public.service_admit_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 '0411b000-0000-4000-8000-0000000000a1','0411b000-0000-4000-8000-0000000000b1',(pg_temp.v('source')->>'id')::uuid,
 array['0411b000-0000-4000-8000-0000000000c0','0411b000-0000-4000-8000-0000000000c1']::uuid[],
 pg_temp.v('defaults'), repeat('d',64));

-- 2. Handing a variation over -------------------------------------------------------------
insert into seen select 'claim0', public.service_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(),'0411b000-0000-4000-8000-0000000000b1',0);
insert into seen select 'op0', to_jsonb(pg_temp.open_run('0411b000-0000-4000-8000-0000000000b1',0,'bind0')::text);

-- 3. The output -----------------------------------------------------------------------------
insert into seen select 'final0', pg_temp.finish_run((pg_temp.v('op0')#>>'{}')::uuid, repeat('b',64), 'out0');

-- A run that failed: the next hand-over opens the next one.
insert into seen select 'op1a', to_jsonb(pg_temp.open_run('0411b000-0000-4000-8000-0000000000b1',1,'bind1a')::text);
select public.service_transition_team_operation((pg_temp.v('op1a')#>>'{}')::uuid,'failed','failed',0,null,'PROCESS_FAILED',false);
insert into seen select 'op1b', to_jsonb(pg_temp.open_run('0411b000-0000-4000-8000-0000000000b1',1,'bind1b')::text);
insert into seen select 'final1', pg_temp.finish_run((pg_temp.v('op1b')#>>'{}')::uuid, repeat('c',64), 'out1');
insert into seen select 'read', public.service_read_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 'product-catalog:0411b000-0000-4000-8000-0000000000a1');

-- 4. The catalog of variations --------------------------------------------------------------
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('out0')->>'id')::uuid);
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('out1')->>'id')::uuid);
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:batch-copies-1','catalog:batch-copies-1',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 1',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 1',1024);
insert into seen select 'linked', public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,
 (pg_temp.v('feed')->>'materialId')::uuid,null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',4,'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('9',32)||'.csv',
  'videoLink','https://videos.test/v/x.mp4','settingsSnapshot','{}'::jsonb,'createdBy',pg_temp.owner(),'variant',1,
  'feedId',repeat('9',32),'feedBytes',1024,'spaceVariantSetId','0411b000-0000-4000-8000-0000000000b1'),pg_temp.owner());

create function pg_temp.id(p_label text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p_label $$;
create function pg_temp.scan(p_commit boolean, p_pick uuid[] default null) returns integer language sql as $$
  select (public.scan_library_requirements(pg_temp.team(),'uk',p_pick,p_commit,array['transcription'])#>>'{missing,transcription}')::integer $$;
create function pg_temp.queue(p_label text) returns text language sql as $$
  select coalesce(string_agg(state, ',' order by created_at),'none') from public.team_library_requirements where source_material_id=pg_temp.id(p_label) $$;
create function pg_temp.claim(p_pick uuid[] default null) returns uuid language sql as $$
  select (public.claim_library_job(pg_temp.team(),'0411b000-0000-4000-8000-0000000000e1',array['transcription'],'uk',p_pick)->>'sourceMaterialId')::uuid $$;
select set_config('request.jwt.claim.sub', pg_temp.owner()::text, true);

-- 5. The whole space ------------------------------------------------------------------------
select is((select count(*) from public.team_materials where team_id=pg_temp.team() and category='video' and lifecycle='active'), 3::bigint,
 'the space holds one video of the person and two copies');
select is(pg_temp.scan(false), 1, 'the window counts the person''s video alone');
select is(pg_temp.scan(true), 1, 'and so does the press that starts it');
select is(pg_temp.queue('source'), 'pending', 'the video is in the queue');
select is(pg_temp.queue('out0')||' '||pg_temp.queue('out1'), 'none none', 'its copies are not');

-- What an older build left in the queue is not handed out, nor tried again.
insert into public.team_library_requirements(team_id,source_material_id,source_version,kind,variant,state)
 select team_id, id, (select content_id from public.space_objects o where o.id=m.space_object_id), 'transcription','original',
   case when id=pg_temp.id('out0') then 'pending' else 'failed' end
 from public.team_materials m where id in (pg_temp.id('out0'),pg_temp.id('out1'));
select is(pg_temp.scan(true), 1, 'a copy that waits already is not counted');
select is(pg_temp.claim(), pg_temp.id('source'), 'a computer gets the person''s video');
select throws_ok($$select pg_temp.claim()$$, 'P0002', 'NO_WORK', 'and then nothing');
select is(public.retry_failed_library_jobs(pg_temp.team(), null), 0, 'a failed copy is not tried again with the whole space');
select is(pg_temp.queue('out0')||' '||pg_temp.queue('out1'), 'pending failed', 'neither copy moved');

-- 6. The copy itself is picked ---------------------------------------------------------------
select is(pg_temp.scan(false, array[pg_temp.id('out0')]), 1, 'a copy the person picked is counted');
update public.team_library_requirements set state='stale' where source_material_id in (pg_temp.id('out0'),pg_temp.id('out1'));
select is(pg_temp.scan(true, array[pg_temp.id('out0')]), 1, 'a request that was put aside is asked again');
select is(pg_temp.queue('out0')||' '||pg_temp.queue('out1'), 'pending stale', 'for the picked copy alone');
select is(pg_temp.claim(array[pg_temp.id('out0')]), pg_temp.id('out0'), 'and a computer gets it');

-- 7. Only copies are left, and the name says nothing -----------------------------------------
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('source');
select is(pg_temp.scan(false), 0, 'a space with nothing but copies has nothing to transcribe');
insert into seen select 'named', pg_temp.upload('batch-copies-named-1', repeat('f',64), 100, 'Clip restitched 7.mp4', 'explorer', pg_temp.root());
select is(pg_temp.scan(false), 1, 'a person''s own file is counted whatever its name');
update public.team_materials set name='My best one.mp4' where id=pg_temp.id('out1');
select is(pg_temp.scan(false), 1, 'and a copy under another name is still a copy');

-- 8. The variation set is gone, the run is remembered ------------------------------------------
update private.space_catalog_variants set output_material_id=null where set_id='0411b000-0000-4000-8000-0000000000b1';
select ok(private.restitch_output(pg_temp.team(), pg_temp.id('out1')), 'a copy whose set is gone is known by the run that made it');
select ok(not private.restitch_output(pg_temp.team(), pg_temp.id('named')), 'the person''s file is not');
select ok(not has_function_privilege('authenticated','private.restitch_output(uuid,uuid)','execute'), 'and nobody calls it from outside');

select * from finish();
rollback;
