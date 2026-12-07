begin;
select plan(33);

-- «Перезаписати оригінал» in an R2 space (20261231100000): a compression whose output takes its
-- source's place. Same material id and folder; the old object is released to the purge queue
-- (an orphan, due after a day); task attachments follow the material; usage drops at once; the
-- quota counts what the swap gives back; a source that moved on keeps its bytes.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05740000-0000-4000-8000-000000000001','authenticated','authenticated','owner40@test.invalid','{}','{}'),
 ('05740000-0000-4000-8000-000000000002','authenticated','authenticated','editor40@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05740000-0000-4000-8000-000000000001',1000),
 ('05740000-0000-4000-8000-000000000002',1000);

create temporary table seen(label text, value jsonb);
create function pg_temp.editor() returns uuid language sql as $$ select '05740000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p $$;
create function pg_temp.op(p text) returns uuid language sql as $$ select (value->>'operation_id')::uuid from seen where label=p $$;
create function pg_temp.cid(p text) returns text language sql as $$ select repeat(p,64) $$;
create function pg_temp.usage() returns text language sql as $$
  select coalesce(string_agg(category||'='||bytes||'/'||shared_bytes, ',' order by category),'') from public.space_storage_usage
   where team_id=pg_temp.team() and bytes>0 $$;
create function pg_temp.content_of(p uuid) returns text language sql as $$
  select object.content_id from public.team_materials material join public.space_objects object on object.id=material.space_object_id
   where material.id=p $$;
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
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$
  select pg_temp.complete((pg_temp.admit(p_key, p_content, p_bytes, p_name, p_ingress)->>'uploadId')::uuid, p_content) $$;
-- An overwrite run as /process/start opens it: the operation, its intent with the version, the
-- bound source content.
create function pg_temp.open_overwrite(p_label text, p_key text, p_name text) returns void language plpgsql as $$
begin
  insert into seen select p_label, to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.editor(),
    'process', p_key, 'request:'||p_key, pg_temp.v('source'), pg_temp.root(), lower(p_name), now()+interval '30 minutes', 400) op;
  perform public.service_set_team_operation_intent(pg_temp.op(p_label), pg_temp.editor(), p_name, 'video/mp4', null, null,
    pg_temp.v('source'), 'compressor', 3);
  perform public.service_bind_space_process_source(pg_temp.op(p_label), pg_temp.editor());
  perform public.service_transition_team_operation(pg_temp.op(p_label), 'running', 'awaiting_agent', 0, null, null, false);
end $$;

insert into seen select 'space', public.service_create_r2_space('05740000-0000-4000-8000-000000000001','Overwrite space','overwrite-space-key-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.editor(),'editor');
insert into seen select 'source', pg_temp.upload('source-key-000000001',pg_temp.cid('a'),400,'Clip.mp4','explorer');
insert into seen select 'other', pg_temp.upload('other-key-0000000001',pg_temp.cid('e'),500,'Other.mp4','explorer');
with t as (insert into public.team_tasks(team_id,created_by,title) values (pg_temp.team(),'05740000-0000-4000-8000-000000000001','Brief') returning id)
insert into seen select 'task', jsonb_build_object('id', id) from t;
insert into public.team_task_attachments(team_id,task_id,material_id,position,attached_by)
values (pg_temp.team(),pg_temp.v('task'),pg_temp.v('source'),0,'05740000-0000-4000-8000-000000000001');
insert into seen select 'source-object', jsonb_build_object('id', space_object_id) from public.team_materials where id=pg_temp.v('source');

-- 1. Start ------------------------------------------------------------------------------------
select is((public.service_space_process_source(pg_temp.team(),pg_temp.v('source'),null,pg_temp.editor())->>'parentFolderId')::uuid,
 pg_temp.root(),'the source answers its own folder');
select pg_temp.open_overwrite('op1','overwrite-run-key-0001','Clip.mp4');
select is((select expected_source_version from private.team_operation_intents where operation_id=pg_temp.op('op1')),
 pg_temp.cid('a'),'the run binds the content it reads');
select is(public.service_bind_space_process_source(pg_temp.op('op1'),pg_temp.editor()),pg_temp.cid('a'),'binding again is the same');
select is(pg_temp.usage(),'materials=900/400','before: the source (shared with its attachment) and another file');

-- 2. Quota: the swap gives the original's 400 back --------------------------------------------
select is(pg_temp.admit('plain-key-0000000001',pg_temp.cid('f'),150,'Plain.mp4','explorer')->>'kind','quota',
 'a plain upload of 150 does not fit in the 100 left');
insert into seen select 'out1', pg_temp.admit('process_output_'||pg_temp.op('op1'),pg_temp.cid('b'),150,'Clip.mp4','agent_output');
select is((select value->>'kind' from seen where label='out1'),'session','the overwrite does: it frees what it replaces');

-- 3. A failed or unfinished run changes nothing ------------------------------------------------
select is(pg_temp.content_of(pg_temp.v('source')),pg_temp.cid('a'),'while the output uploads, the original is intact');
select is((select state from public.space_objects where id=pg_temp.v('source-object')),'committed','and so are its bytes');

-- 4. The commit swaps ------------------------------------------------------------------------
insert into seen select 'done1', pg_temp.complete((select (value->>'uploadId')::uuid from seen where label='out1'),pg_temp.cid('b'));
select is((select (value->>'id')::uuid from seen where label='done1'),pg_temp.v('source'),'the commit answers the source itself');
select is(pg_temp.content_of(pg_temp.v('source')),pg_temp.cid('b'),'which now holds the compressed bytes');
select is((select size_bytes||':'||mime_type||':'||name||':'||parent_folder_id from public.team_materials where id=pg_temp.v('source')),
 '150:video/mp4:Clip.mp4:'||pg_temp.root(),'same name and folder, the new size');
select ok((select material_revision from public.team_materials where id=pg_temp.v('source'))>0,'the material revision moved');
select is((select count(*)::integer from public.team_materials where team_id=pg_temp.team() and kind='file' and lifecycle='active'),
 2,'no second file appeared');
select is((select state from public.space_objects where id=pg_temp.v('source-object')),'purge_pending','the old object is released');
select ok((select reason='orphan' and due_at>now()+interval '23 hours' from public.space_object_purges
 where object_id=pg_temp.v('source-object')),'and deleted from R2 only after a day');
select is(pg_temp.usage(),'materials=650/150','usage counts the compressed file, not the original');
select is((select o.content_id from public.space_object_refs r join public.space_objects o on o.id=r.object_id
 where r.owner_kind='task_attachment'),pg_temp.cid('b'),'the task attachment follows the material to its new bytes');
select is((select provider_thumbnail_state from public.team_materials where id=pg_temp.v('source')),'pending',
 'its preview is made again for the new bytes');

-- 5. Finalize ---------------------------------------------------------------------------------
insert into seen select 'final1', public.service_finalize_space_process_output(pg_temp.op('op1'),pg_temp.editor(),
 (select (value->>'uploadId')::uuid from seen where label='done1'));
select is((select (value->>'materialId')::uuid from seen where label='final1'),pg_temp.v('source'),'the run result is its source');
select is((select state||':'||result_material_id from public.team_operations where id=pg_temp.op('op1')),
 'succeeded:'||pg_temp.v('source'),'the operation succeeded on the source');
select ok(not exists(select 1 from public.team_material_links where derivative_material_id=pg_temp.v('source')
 and relation='processed_from'),'no processed_from link to itself');

-- 6. Two runs over the same file: the second replaces nothing ----------------------------------
select pg_temp.open_overwrite('op2','overwrite-run-key-0002','Clip_2.mp4');
select pg_temp.open_overwrite('op3','overwrite-run-key-0003','Clip_3.mp4');
insert into seen select 'out2', pg_temp.admit('process_output_'||pg_temp.op('op2'),pg_temp.cid('c'),120,'Clip_2.mp4','agent_output');
insert into seen select 'out3', pg_temp.admit('process_output_'||pg_temp.op('op3'),pg_temp.cid('d'),110,'Clip_3.mp4','agent_output');
insert into seen select 'done2', pg_temp.complete((select (value->>'uploadId')::uuid from seen where label='out2'),pg_temp.cid('c'));
select is(pg_temp.content_of(pg_temp.v('source'))||':'||(select name from public.team_materials where id=pg_temp.v('source')),
 pg_temp.cid('c')||':Clip_2.mp4','the first to commit replaces, under the name it planned');
insert into seen select 'done3', pg_temp.complete((select (value->>'uploadId')::uuid from seen where label='out3'),pg_temp.cid('d'));
select is((select value->>'kind'||':'||(value->>'code') from seen where label='done3'),'rejected:SOURCE_CHANGED',
 'the second finds its source moved on');
select is(pg_temp.content_of(pg_temp.v('source')),pg_temp.cid('c'),'and the file keeps the first result');
select is((select u.state||':'||r.state from public.space_uploads u join public.space_storage_reservations r on r.id=u.reservation_id
 where u.id=(select (value->>'uploadId')::uuid from seen where label='out3')),'rejected:released',
 'the rejection sticks and frees its reservation');
select ok((select o.state='purge_pending' and p.reason='orphan' from public.space_objects o join public.space_object_purges p on p.object_id=o.id
 where o.team_id=pg_temp.team() and o.content_id=pg_temp.cid('d')),'its bytes, held by nobody, are queued for deletion');
select throws_ok($$select public.service_complete_space_upload((select (value->>'uploadId')::uuid from seen where label='out3'),
 pg_temp.team(),pg_temp.editor(),'{}'::jsonb)$$,'55000','WRONG_STATE','a rejected commit is not retried into a swap');

-- 7. A trashed source is never replaced ---------------------------------------------------------
select pg_temp.open_overwrite('op4','overwrite-run-key-0004','Clip.mp4');
select public.service_mutate_space_materials('05740000-0000-4000-8000-000000000001', pg_temp.team(),
 jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.v('source'))));
select throws_ok($$select pg_temp.admit('process_output_'||pg_temp.op('op4'),pg_temp.cid('9'),100,'Clip.mp4','agent_output')$$,
 '55000','SOURCE_CHANGED','an output for a trashed source is refused before a byte moves');
select is(pg_temp.content_of(pg_temp.v('source')),pg_temp.cid('c'),'the trashed file keeps its bytes');

-- 8. Only its own source, only once bound -------------------------------------------------------
select throws_ok($$select public.service_set_team_operation_intent(pg_temp.op('op4'),pg_temp.editor(),'Clip.mp4','video/mp4',null,null,
 pg_temp.v('other'),'compressor',3)$$,'22023','INVALID_INPUT','an overwrite names only the run''s own source');
select is((select count(*)::integer from private.space_upload_replacement(pg_temp.team(),'explorer','process_output_'||pg_temp.op('op1'))),
 0,'an upload that is not an agent output is never an overwrite');

-- 9. What later migrations added to the replaced bodies is still there ---------------------------
select ok(strpos(pg_get_functiondef('public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure),
 'r2_restitch_md5') > 0, 'the commit still records a one-part upload''s md5 (20261226950000)');
select ok(strpos(pg_get_functiondef('public.service_finalize_space_process_output(uuid,uuid,uuid)'::regprocedure),
 'space_catalog_spare_finalized') > 0, 'the finalize still hands a catalog updater''s spare to its catalog (20261227200000)');

select * from finish();
rollback;
