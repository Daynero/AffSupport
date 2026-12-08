begin;
select plan(21);

-- «Перезаписати оригінал» never replaces a video a live catalog needs (20261231400000): its
-- catalog links a public copy of the content it has now. A run that reaches the commit after a
-- catalog took the video keeps its output beside it as a copy; the original keeps its bytes.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05750000-0000-4000-8000-000000000001','authenticated','authenticated','owner41@test.invalid','{}','{}'),
 ('05750000-0000-4000-8000-000000000002','authenticated','authenticated','editor41@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05750000-0000-4000-8000-000000000001',1000),
 ('05750000-0000-4000-8000-000000000002',1000);

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '05750000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '05750000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p $$;
create function pg_temp.op(p text) returns uuid language sql as $$ select (value->>'operation_id')::uuid from seen where label=p $$;
create function pg_temp.cid(p text) returns text language sql as $$ select repeat(p,64) $$;
create function pg_temp.content_of(p uuid) returns text language sql as $$
  select object.content_id from public.team_materials material join public.space_objects object on object.id=material.space_object_id
   where material.id=p $$;
create function pg_temp.in_catalog() returns boolean language sql as $$
  select public.service_space_material_in_live_catalog(pg_temp.team(), pg_temp.v('source'), pg_temp.editor()) $$;
create function pg_temp.admit(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$
  select public.service_admit_space_upload(pg_temp.editor(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4')) $$;
create function pg_temp.complete(p_upload uuid, p_content text) returns jsonb language plpgsql as $$
begin
  perform public.service_attach_space_upload(p_upload, pg_temp.editor(), 'r2-upload-' || p_upload::text);
  perform public.service_mark_space_upload_completing(p_upload, pg_temp.team(), pg_temp.editor(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(p_upload, pg_temp.team(), pg_temp.editor(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
    || jsonb_build_object('uploadId', p_upload);
end $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text)
returns jsonb language sql as $$
  select pg_temp.complete((pg_temp.admit(p_key, p_content, p_bytes, p_name, 'explorer')->>'uploadId')::uuid, p_content) $$;
-- An overwrite run as /process/start opened it before any catalog needed the video.
create function pg_temp.open_overwrite(p_label text, p_key text, p_name text) returns void language plpgsql as $$
begin
  insert into seen select p_label, to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.editor(),
    'process', p_key, 'request:'||p_key, pg_temp.v('source'), pg_temp.root(), lower(p_name), now()+interval '30 minutes', 100) op;
  perform public.service_set_team_operation_intent(pg_temp.op(p_label), pg_temp.editor(), p_name, 'video/mp4', null, null,
    pg_temp.v('source'), 'compressor', 3);
  perform public.service_bind_space_process_source(pg_temp.op(p_label), pg_temp.editor());
  perform public.service_transition_team_operation(pg_temp.op(p_label), 'running', 'awaiting_agent', 0, null, null, false);
end $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Catalog overwrite space','catalog-overwrite-space-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.editor(),'editor');
insert into seen select 'source', pg_temp.upload('source-key-000000001',pg_temp.cid('a'),100,'Clip.mp4');
insert into seen select 'other', pg_temp.upload('other-key-0000000001',pg_temp.cid('e'),500,'Other.mp4');
insert into seen select 'feed', pg_temp.upload('feed-key-00000000001',pg_temp.cid('f'),10,'Feed.mp4');

-- 1. What counts as a live catalog --------------------------------------------------------------
select is(pg_temp.in_catalog(),false,'a video no catalog needs may be overwritten');
insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
values (pg_temp.team(),pg_temp.v('source'),pg_temp.editor(),'catalog-overwrite-intent-1',repeat('0',64),'{}',1,'planning');
select is(pg_temp.in_catalog(),true,'a catalog being made from it needs it');
update private.catalog_generation_intents set state='registered' where request_key='catalog-overwrite-intent-1';
select is(pg_temp.in_catalog(),false,'a made one needs it only through what it links');
select throws_ok($$select public.service_space_material_in_live_catalog(pg_temp.team(),pg_temp.v('source'),
 '05750000-0000-4000-8000-000000000009')$$,'42501',null,'only a member who may process asks');

-- 2. A catalog took the video while the run compressed: the output is kept beside it -----------
select pg_temp.open_overwrite('op1','overwrite-run-key-0001','Clip.mp4');
insert into private.catalog_video_r2_copies(team_id,source_material_id,requested_by_catalog,source_version,size_bytes,part_bytes,state,ready_at)
values (pg_temp.team(),pg_temp.v('source'),pg_temp.v('feed'),pg_temp.cid('a'),100,5242880,'ready',now());
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
select pg_temp.v('feed'),pg_temp.v('source'),id,pg_temp.team() from private.catalog_video_r2_copies where source_version=pg_temp.cid('a');
select is(pg_temp.in_catalog(),true,'a catalog linking a copy of it needs it');
select is(private.space_replacement_credit(pg_temp.team(),pg_temp.v('source'),pg_temp.cid('a')),100::bigint,
 'the swap would give 100 back');
insert into seen select 'room', jsonb_build_object('free', private.space_capacity_bytes(pg_temp.team())
 - private.space_used_bytes(pg_temp.team()) - private.space_reserved_bytes(pg_temp.team()));
select is(pg_temp.admit('process_output_'||pg_temp.op('op1'),pg_temp.cid('c'),
 (select (value->>'free')::bigint + 50 from seen where label='room'),'Clip.mp4','agent_output')->>'kind','quota',
 'kept beside, the output gets no credit for bytes it will not free');
insert into seen select 'out1', pg_temp.admit('process_output_'||pg_temp.op('op1'),pg_temp.cid('c'),80,'Clip.mp4','agent_output');
select is((select value->>'kind' from seen where label='out1'),'session','an output that fits uploads');
insert into seen select 'done1', pg_temp.complete((select (value->>'uploadId')::uuid from seen where label='out1'),pg_temp.cid('c'));
insert into seen select 'copy1', jsonb_build_object('id', (select value->>'id' from seen where label='done1'));
select isnt(pg_temp.v('copy1'),pg_temp.v('source'),'the commit answers a new file');
select is((select name||':'||parent_folder_id from public.team_materials where id=pg_temp.v('copy1')),
 'Clip (2).mp4:'||pg_temp.root(),'beside the source, under a free name');
select is(pg_temp.content_of(pg_temp.v('copy1')),pg_temp.cid('c'),'holding the compressed bytes');
select is(pg_temp.content_of(pg_temp.v('source'))||':'||(select name from public.team_materials where id=pg_temp.v('source')),
 pg_temp.cid('a')||':Clip.mp4','the original keeps its bytes and its name');
select is((select state from private.catalog_video_r2_copies where source_version=pg_temp.cid('a')),'ready',
 'the catalog''s copy is untouched');
insert into seen select 'final1', public.service_finalize_space_process_output(pg_temp.op('op1'),pg_temp.editor(),
 (select (value->>'uploadId')::uuid from seen where label='done1'));
select is((select state||':'||result_material_id from public.team_operations where id=pg_temp.op('op1')),
 'succeeded:'||pg_temp.v('copy1'),'the run succeeds as the copy it became');
select ok(exists(select 1 from public.team_material_links where source_material_id=pg_temp.v('source')
 and derivative_material_id=pg_temp.v('copy1') and relation='processed_from'),'linked to its source as a copy');

-- 3. Known content is kept beside too ----------------------------------------------------------
select pg_temp.open_overwrite('op2','overwrite-run-key-0002','Clip_2.mp4');
select is(pg_temp.admit('process_output_'||pg_temp.op('op2'),pg_temp.cid('e'),500,'Clip_2.mp4','agent_output')->>'materialId',
 pg_temp.v('other')::text,'an output the folder already holds answers that file');
select is(pg_temp.content_of(pg_temp.v('source')),pg_temp.cid('a'),'and the original is still not replaced');

-- 4. Once no catalog needs it, the overwrite replaces again ------------------------------------
select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
 jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.v('feed'))));
select is(pg_temp.in_catalog(),false,'a trashed catalog needs nothing');
select pg_temp.open_overwrite('op3','overwrite-run-key-0003','Clip_3.mp4');
insert into seen select 'done3', pg_temp.complete((pg_temp.admit('process_output_'||pg_temp.op('op3'),pg_temp.cid('d'),90,'Clip_3.mp4',
 'agent_output')->>'uploadId')::uuid,pg_temp.cid('d'));
select is((select (value->>'id')::uuid from seen where label='done3'),pg_temp.v('source'),'the commit swaps the source');

-- 5. Free names, and the later patches of the same bodies --------------------------------------
select is(private.space_free_material_name(pg_temp.team(),pg_temp.root(),'other.MP4'),'other (2).MP4',
 'a free name skips every taken one, whatever the case');
select ok(strpos(pg_get_functiondef('public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure),'r2_restitch_md5') > 0
 and strpos(pg_get_functiondef('public.service_finalize_space_process_output(uuid,uuid,uuid)'::regprocedure),'space_catalog_spare_finalized') > 0,
 'the bodies keep what 20261226950000 and 20261227200000 put in them');

select * from finish();
rollback;
