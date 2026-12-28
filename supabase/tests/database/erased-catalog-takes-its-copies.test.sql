begin;
select plan(40);

-- 20270411210000: a catalog erased for good takes the copies Soty re-stitched for it, also the ones
-- the batch window «Transcribe» once asked about. Emptying the trash says what a task holds.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('0411c000-0000-4000-8000-000000000001','authenticated','authenticated','erased-owner@test.invalid','{}','{}'),
 ('0411c000-0000-4000-8000-000000000002','authenticated','authenticated','erased-editor@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('0411c000-0000-4000-8000-000000000001',100000),('0411c000-0000-4000-8000-000000000002',100000);

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label $$;
create function pg_temp.owner() returns uuid language sql as $$ select '0411c000-0000-4000-8000-000000000001'::uuid $$;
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

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Erased space','erased-copies-space1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'0411c000-0000-4000-8000-000000000002','editor');
insert into seen select 'source', pg_temp.upload('erased-copies-src1', repeat('a',64), 400, 'Clip.mp4', 'explorer', pg_temp.root());
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant) values
 ('0411c000-0000-4000-8000-0000000000a1',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411c000-0000-4000-8000-0000000000a1','d1','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',1),
 ('0411c000-0000-4000-8000-0000000000a2',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411c000-0000-4000-8000-0000000000a2','d2','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',2),
 ('0411c000-0000-4000-8000-0000000000a3',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  'product-catalog:0411c000-0000-4000-8000-0000000000a3','d3','{"catalogVideoProtocolVersion":1,"restitchEnabled":false}',3);

-- 1. Settings and admission -----------------------------------------------------------------
insert into seen select 'defaults', public.service_space_catalog_variant_defaults(pg_temp.team(), pg_temp.owner());
insert into seen select 'admitted', public.service_admit_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 '0411c000-0000-4000-8000-0000000000a1','0411c000-0000-4000-8000-0000000000b1',(pg_temp.v('source')->>'id')::uuid,
 array['0411c000-0000-4000-8000-0000000000c0','0411c000-0000-4000-8000-0000000000c1']::uuid[],
 pg_temp.v('defaults'), repeat('d',64));

-- 2. Handing a variation over -------------------------------------------------------------
insert into seen select 'claim0', public.service_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(),'0411c000-0000-4000-8000-0000000000b1',0);
insert into seen select 'op0', to_jsonb(pg_temp.open_run('0411c000-0000-4000-8000-0000000000b1',0,'bind0')::text);

-- 3. The output -----------------------------------------------------------------------------
insert into seen select 'final0', pg_temp.finish_run((pg_temp.v('op0')#>>'{}')::uuid, repeat('b',64), 'out0');

-- A run that failed: the next hand-over opens the next one.
insert into seen select 'op1a', to_jsonb(pg_temp.open_run('0411c000-0000-4000-8000-0000000000b1',1,'bind1a')::text);
select public.service_transition_team_operation((pg_temp.v('op1a')#>>'{}')::uuid,'failed','failed',0,null,'PROCESS_FAILED',false);
insert into seen select 'op1b', to_jsonb(pg_temp.open_run('0411c000-0000-4000-8000-0000000000b1',1,'bind1b')::text);
insert into seen select 'final1', pg_temp.finish_run((pg_temp.v('op1b')#>>'{}')::uuid, repeat('c',64), 'out1');
insert into seen select 'read', public.service_read_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 'product-catalog:0411c000-0000-4000-8000-0000000000a1');

-- 4. The catalog of variations --------------------------------------------------------------
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('out0')->>'id')::uuid);
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('out1')->>'id')::uuid);
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:erased-copies-1','catalog:erased-copies-1',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 1',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 1',1024);
insert into seen select 'linked', public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,
 (pg_temp.v('feed')->>'materialId')::uuid,null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',4,'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('9',32)||'.csv',
  'videoLink','https://videos.test/v/x.mp4','settingsSnapshot','{}'::jsonb,'createdBy',pg_temp.owner(),'variant',1,
  'feedId',repeat('9',32),'feedBytes',1024,'spaceVariantSetId','0411c000-0000-4000-8000-0000000000b1'),pg_temp.owner());

create function pg_temp.id(p_label text) returns uuid language sql as $$ select coalesce(value->>'id',value->>'materialId')::uuid from seen where label=p_label $$;
create function pg_temp.life(p_label text) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=pg_temp.id(p_label)),'erased') $$;
create function pg_temp.ask(p_label text) returns void language sql as $$
  insert into public.team_library_requirements(team_id,source_material_id,source_version,kind,variant)
   values (pg_temp.team(),pg_temp.id(p_label),'v1','transcription','original') $$;
-- «kind ok», not «ok»: psql prints the answer, and a line that begins with «ok» is a test to pgTAP.
create function pg_temp.trash(p_label text) returns text language sql as $$
  select 'kind '||(public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.id(p_label))))->>'kind') $$;
create function pg_temp.empty(p_label text) returns text language sql as $$
  select (answer->>'deleted')||' gone, '||(answer->>'held')||' held, '||coalesce(answer->>'heldByTasks','0')||' by tasks'
    from public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id(p_label)]) answer $$;
select set_config('request.jwt.claim.sub', pg_temp.owner()::text, true);

-- 5. The complaint: the copies were in the batch window ----------------------------------------
select pg_temp.ask('out0');
select pg_temp.ask('out1');
savepoint asked;
select is(pg_temp.trash('feed'), 'kind ok', 'the catalog is deleted');
select is(pg_temp.life('source'), 'active', 'the person''s video is not touched');
select is(pg_temp.empty('feed'), '1 gone, 0 held, 0 by tasks', 'the trash lets the catalog go');
select is(pg_temp.life('feed'), 'erased', 'the catalog is gone');
select is(pg_temp.life('out0')||' '||pg_temp.life('out1'), 'erased erased', 'and its copies with it');
select is((select count(*) from public.team_library_requirements where team_id=pg_temp.team()), 0::bigint, 'with what the queue asked about them');
select is(pg_temp.life('source'), 'active', 'the person''s video is still there');
rollback to asked;

-- 6. A computer is working on a copy this minute -------------------------------------------------
with held as (
  update public.team_library_requirements set state='leased' where source_material_id=pg_temp.id('out0') returning id)
insert into private.team_library_attempts(requirement_id,team_id,actor_id,agent_instance_id,lease_token_hash,lease_expires_at)
 select id, pg_temp.team(), pg_temp.owner(), '0411c000-0000-4000-8000-0000000000e1', extensions.digest('t','sha256'), clock_timestamp()+interval '90 seconds' from held;
select pg_temp.trash('feed');
-- Its copies lie in the trash with it (20270411110000), so the one in work is counted among what stays.
select is(pg_temp.empty('feed'), '1 gone, 1 held, 0 by tasks', 'the catalog goes all the same');
select is(pg_temp.life('out0')||' '||pg_temp.life('out1'), 'trashed erased', 'the copy in work waits in the trash, not among the files');
select is((select count(*) from private.team_library_attempts where state='leased'), 1::bigint, 'the work is not torn');
update private.team_library_attempts set lease_expires_at=clock_timestamp()-interval '1 second';
select is(pg_temp.empty('out0'), '1 gone, 0 held, 0 by tasks', 'once the work is over the copy leaves');
rollback to asked;
-- The same, when the copy went to the trash under its catalog.
with held as (
  update public.team_library_requirements set state='leased' where source_material_id=pg_temp.id('out0') returning id)
insert into private.team_library_attempts(requirement_id,team_id,actor_id,agent_instance_id,lease_token_hash,lease_expires_at)
 select id, pg_temp.team(), pg_temp.owner(), '0411c000-0000-4000-8000-0000000000e1', extensions.digest('t','sha256'), clock_timestamp()+interval '90 seconds' from held;
select pg_temp.trash('feed');
update public.team_materials set lifecycle='trashed', trashed_at=now(), folder_trash_root=pg_temp.id('feed') where id in (pg_temp.id('out0'),pg_temp.id('out1'));
select pg_temp.empty('feed');
select is(pg_temp.life('feed')||' '||pg_temp.life('out0')||' '||pg_temp.life('out1'), 'erased trashed erased', 'a copy in work does not hold its catalog');
rollback to asked;

-- 7. A task stands on a copy ------------------------------------------------------------------------
insert into public.team_tasks(id,team_id,title,created_by) values ('0411c000-0000-4000-8000-0000000000f1',pg_temp.team(),'Check it',pg_temp.owner());
insert into public.team_task_attachments(team_id,task_id,material_id,position,attached_by)
 values (pg_temp.team(),'0411c000-0000-4000-8000-0000000000f1',pg_temp.id('out0'),0,pg_temp.owner());
select pg_temp.trash('feed');
select is(pg_temp.empty('feed'), '1 gone, 0 held, 0 by tasks', 'the catalog goes');
select is(pg_temp.life('out0')||' '||pg_temp.life('out1'), 'active erased', 'the copy the task shows stays where it is');
insert into public.team_task_attachments(team_id,task_id,material_id,position,attached_by)
 values (pg_temp.team(),'0411c000-0000-4000-8000-0000000000f1',pg_temp.id('source'),1,pg_temp.owner());
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('source');
select is(pg_temp.empty('source'), '0 gone, 1 held, 1 by tasks', 'the trash says that a task holds the file');

rollback to asked;

-- 7b. A copy someone made theirs, or needs, stays among the files; the other one leaves ---------------
create function pg_temp.erase_after(p_change text) returns text language plpgsql as $$
begin
  execute p_change;
  perform pg_temp.trash('feed');
  return pg_temp.empty('feed')||': '||pg_temp.life('out0')||' '||pg_temp.life('out1');
end $$;
savepoint touched;
select is(pg_temp.erase_after($q$update public.team_materials set name='Best one.mp4' where id=pg_temp.id('out0')$q$),
 '1 gone, 0 held, 0 by tasks: active erased', 'a renamed copy stays');
rollback to touched;
select is(pg_temp.erase_after($q$update public.team_materials set note='keep' where id=pg_temp.id('out0')$q$),
 '1 gone, 0 held, 0 by tasks: active erased', 'a copy with a note stays');
rollback to touched;
select is(pg_temp.erase_after($q$insert into public.team_materials(id,team_id,parent_folder_id,name,kind,placement_state)
   values ('0411c000-0000-4000-8000-0000000000d1',pg_temp.team(),pg_temp.root()::text,'Mine','folder','ready');
  update public.team_materials set parent_folder_id='0411c000-0000-4000-8000-0000000000d1' where id=pg_temp.id('out0')$q$),
 '1 gone, 0 held, 0 by tasks: active erased', 'a copy moved to another folder stays');
rollback to touched;
select is(pg_temp.erase_after($q$insert into public.space_share_links(team_id,material_id,token,created_by)
   values (pg_temp.team(),pg_temp.id('out0'),repeat('s',43),pg_temp.owner())$q$),
 '1 gone, 0 held, 0 by tasks: active erased', 'a copy with an open link stays');
rollback to touched;
select is(pg_temp.erase_after($q$update public.team_materials set name='Best one.mp4', lifecycle='trashed', trashed_at=now() where id=pg_temp.id('out0')$q$),
 '1 gone, 0 held, 0 by tasks: erased erased', 'a copy the person put in the trash does not stay for its name');
rollback to touched;
insert into public.team_labels(id,team_id,created_by,name,color,scope) values
 ('0411c000-0000-4000-8000-000000000a01',pg_temp.team(),pg_temp.owner(),'Of the video','green','material'),
 ('0411c000-0000-4000-8000-000000000a02',pg_temp.team(),pg_temp.owner(),'Of the copy','green','material');
insert into public.team_material_label_links(team_id,material_id,label_id,attached_by)
 values (pg_temp.team(),pg_temp.id('source'),'0411c000-0000-4000-8000-000000000a01',pg_temp.owner());
select private.copy_material_labels(pg_temp.id('source'),pg_temp.id('out0')), private.copy_material_labels(pg_temp.id('source'),pg_temp.id('out1'));
savepoint labelled;
select is(pg_temp.erase_after('select 1'), '1 gone, 0 held, 0 by tasks: erased erased', 'the labels of the original do not hold its copies');
rollback to labelled;
delete from public.team_material_label_links where material_id=pg_temp.id('source');
select is(pg_temp.erase_after('select 1'), '1 gone, 0 held, 0 by tasks: erased erased', 'nor when the original lost them later');
rollback to labelled;
delete from public.team_material_label_links where material_id=pg_temp.id('source');
delete from public.team_material_links where derivative_material_id in (pg_temp.id('out0'),pg_temp.id('out1'));
select is(pg_temp.erase_after('select 1'), '1 gone, 0 held, 0 by tasks: erased erased', 'nor when the original is gone with its links');
rollback to labelled;
select is(pg_temp.erase_after($q$insert into public.team_material_label_links(team_id,material_id,label_id,attached_by,attached_at)
   values (pg_temp.team(),pg_temp.id('out0'),'0411c000-0000-4000-8000-000000000a02',pg_temp.owner(),now()+interval '1 minute')$q$),
 '1 gone, 0 held, 0 by tasks: active erased', 'a label a person put on the copy itself does');
rollback to touched;
-- The batch window transcribed a copy to the end: the queue's own answer, with its link.
create function pg_temp.transcribed() returns text language plpgsql as $$
declare v_attempt uuid; v_text jsonb;
begin
  v_text := pg_temp.upload('erased-copies-text1', repeat('9',64), 10, 'Clip.txt', 'agent_output', pg_temp.root());
  insert into seen values ('text', v_text);
  update public.team_materials set category='transcript' where id=pg_temp.id('text');
  with held as (
    update public.team_library_requirements r set state='leased',
      source_version=(select o.content_id from public.team_materials m join public.space_objects o on o.id=m.space_object_id where m.id=r.source_material_id)
     where source_material_id=pg_temp.id('out0') returning id)
  insert into private.team_library_attempts(requirement_id,team_id,actor_id,agent_instance_id,lease_token_hash,lease_expires_at)
   select id, pg_temp.team(), pg_temp.owner(), '0411c000-0000-4000-8000-0000000000e1', extensions.digest('t','sha256'), clock_timestamp()+interval '90 seconds' from held
   returning id into v_attempt;
  return public.service_accept_library_result(pg_temp.team(), v_attempt, pg_temp.owner(), '0411c000-0000-4000-8000-0000000000e1', 't',
    pg_temp.id('text'), (select source_version from public.team_library_requirements where source_material_id=pg_temp.id('out0')))->>'state';
end $$;
select is(pg_temp.transcribed(), 'accepted', 'a copy is transcribed');
select ok(exists(select 1 from public.team_material_links where source_material_id=pg_temp.id('out0')), 'which links the text to the copy');
select is(pg_temp.erase_after('select 1'), '1 gone, 0 held, 0 by tasks: erased erased', 'its text does not hold the copy');
select is(pg_temp.life('text'), 'trashed', 'the text waits in the trash');
select is(pg_temp.life('source'), 'active', 'and the person''s video stays');
rollback to touched;
-- Rows Soty keeps for itself.
alter table private.catalog_name_aliases disable trigger unused_catalog_alias_skipped;
select is(pg_temp.erase_after($q$insert into private.catalog_name_aliases(team_id,material_id,name) values (pg_temp.team(),pg_temp.id('feed'),'Old name')$q$),
 '1 gone, 0 held, 0 by tasks: erased erased', 'a former name does not hold a catalog');
rollback to touched;
insert into seen select 'plain', pg_temp.upload('erased-copies-plain', repeat('8',64), 100, 'Plain.mp4', 'explorer', pg_temp.root());
insert into seen select 'replaceop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'process',
 'replace:1','request:replace:1',pg_temp.id('plain'),pg_temp.root(),'plain new.mp4',now()+interval '1 hour',100) op;
select public.service_set_team_operation_intent((pg_temp.v('replaceop')->>'operation_id')::uuid, pg_temp.owner(), 'Plain.mp4', 'video/mp4', null, null, pg_temp.id('plain'), 'convert', 1);
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('plain');
select is((select version_of_material_id from private.team_operation_intents where operation_id=(pg_temp.v('replaceop')->>'operation_id')::uuid), pg_temp.id('plain'), 'a run was to replace a file');
select is(pg_temp.empty('plain'), '0 gone, 1 held, 0 by tasks', 'while it goes on the file stays');
update public.team_operations set state='failed', finished_at=now() where id=(pg_temp.v('replaceop')->>'operation_id')::uuid;
select is(pg_temp.empty('plain'), '1 gone, 0 held, 0 by tasks', 'once it is over the file leaves');
rollback to touched;
insert into seen select 'plain', pg_temp.upload('erased-copies-plain', repeat('8',64), 100, 'Plain.mp4', 'explorer', pg_temp.root());
insert into private.launch_creative_images(team_id,material_id,source_version,source_checksum,object_key,attempt_id,state)
 values (pg_temp.team(),pg_temp.id('plain'),'v1',repeat('8',32),'c1/0411c000-0000-4000-8000-0000000000aa',gen_random_uuid(),'purged');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('plain');
select is(pg_temp.empty('plain'), '1 gone, 0 held, 0 by tasks', 'a public picture that is gone does not hold its file');
rollback to touched;
select is(pg_temp.erase_after($q$insert into public.team_materials(team_id,parent_folder_id,name,kind,category,companion_of,companion_kind,space_object_id,placement_state)
   select team_id,parent_folder_id,'Clip.txt','file','transcript',id,'transcript',space_object_id,'ready' from public.team_materials where id=pg_temp.id('out0')$q$),
 '2 gone, 0 held, 0 by tasks: erased erased', 'a transcript does not hold a copy');
select is((select count(*) from public.team_materials where team_id=pg_temp.team() and name='Clip.txt'),
 0::bigint, 'it lay in the trash with the copy (20270411110000), and is erased with it');
rollback to touched;
select is((select count(*) from (values (pg_temp.id('out0')),(pg_temp.id('out1'))) copy(id) where private.restitch_copy_taken(pg_temp.team(), copy.id)),
 2::bigint, 'while the catalog is alive it needs its copies');
rollback to touched;

-- 8. What cannot leave is tried last ---------------------------------------------------------------
insert into public.team_tasks(id,team_id,title,created_by) values ('0411c000-0000-4000-8000-0000000000f2',pg_temp.team(),'Check it',pg_temp.owner());
insert into public.team_task_attachments(team_id,task_id,material_id,position,attached_by)
 values (pg_temp.team(),'0411c000-0000-4000-8000-0000000000f2',pg_temp.id('source'),0,pg_temp.owner());
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('source');
insert into seen select 'free', pg_temp.upload('erased-copies-free1', repeat('f',64), 100, 'Free.mp4', 'explorer', pg_temp.root());
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('free');
select is((select deleted||'/'||cardinality(held)||'/'||remaining from private.space_trash_delete_until(pg_temp.team(), null, 'trash_emptied', now())),
 '1/0/1', 'a portion with time for one file takes the one that can leave');
select is(pg_temp.life('free')||' '||pg_temp.life('source'), 'erased trashed', 'and not the one a task holds');
select ok(not has_function_privilege('authenticated','public.service_empty_space_trash(uuid,uuid,uuid[],uuid[])','execute')
 and has_function_privilege('service_role','public.service_empty_space_trash(uuid,uuid,uuid[],uuid[])','execute'), 'who may empty the trash did not change');

select * from finish();
rollback;
