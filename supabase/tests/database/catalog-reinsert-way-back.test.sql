begin;
select plan(117);

-- 20270313100000: the ways back of «Replace inserts» and «Swap video». «Back as it was» after and
-- before the catalogs are written (1, 2) and with the old version gone (3); runs nobody goes on
-- with — registering over them, their late files, the sweep (4); «Cancel» of a swap (5); who may (6).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08840000-0000-4000-8000-000000000001','authenticated','authenticated','way-back-owner@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000002','authenticated','authenticated','way-back-editor@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000003','authenticated','authenticated','way-back-viewer@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('08840000-0000-4000-8000-000000000001',100000),
 ('08840000-0000-4000-8000-000000000002',100000);
update private.catalog_video_r2_config set enabled=true, policy_confirmed_at=now(), public_origin='https://catalog-videos.test';

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.viewer() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000003'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.j(p text) returns jsonb language sql as $$ select value from seen where label=p order by ctid desc limit 1 $$;
create function pg_temp.v(p text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p order by ctid desc limit 1 $$;
create function pg_temp.cid(p text) returns text language sql as $$ select repeat(p,64) $$;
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
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text)
returns jsonb language sql as $$
  select pg_temp.complete((pg_temp.admit(p_key, p_content, p_bytes, p_name, 'explorer')->>'uploadId')::uuid, p_content) $$;
-- The Studio's run: a finished process operation of the video, its result an ordinary new file.
create function pg_temp.run(p_label text, p_video uuid, p_content text, p_bytes bigint, p_name text,
  p_state text default 'succeeded', p_tool text default 'inserts') returns uuid language plpgsql as $$
declare v_made uuid; v_op uuid := gen_random_uuid();
begin
  insert into seen select p_label||'-file', pg_temp.upload(p_label||'-key-000000001', p_content, p_bytes, p_name);
  v_made := pg_temp.v(p_label||'-file');
  insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,destination_folder_id,result_material_id,
    idempotency_key,request_nonce,progress,finished_at)
  values (v_op,pg_temp.team(),pg_temp.editor(),'process',p_state,p_video,pg_temp.root(),
    case when p_state='succeeded' then v_made end,
    p_label||'-run-key',p_label||'-run-nonce',case when p_state='succeeded' then 100 else 0 end,
    case when p_state in ('pending','running') then null else now() end);
  -- The run's intent names its tool, as /process/start records it (service_set_team_operation_intent).
  insert into private.team_operation_intents(operation_id,team_id,expected_name,mime_type,relation,tool_id,tool_contract_version)
  values (v_op,pg_temp.team(),p_name,'video/mp4','processed_from',p_tool,1);
  insert into seen values (p_label, jsonb_build_object('operationId', v_op, 'resultId', v_made));
  return v_op;
end $$;
create function pg_temp.op(p text) returns uuid language sql as $$ select (pg_temp.j(p)->>'operationId')::uuid $$;
create function pg_temp.made(p text) returns uuid language sql as $$ select (pg_temp.j(p)->>'resultId')::uuid $$;
-- «Publish later», the one publication a creation in an R2 space registers (20261226300000).
create function pg_temp.later() returns jsonb language sql as $$
  select jsonb_build_object('mode','scheduled','localDateTime','2026-12-01T10:00','timeZone','Europe/Kyiv',
    'resolvedOffset','+02:00','dueAt','2099-01-01T00:00:00.000Z') $$;
-- A catalog of the space showing p_video, created as a creation links its feed (optionally with a
-- publication policy, as a creation that publishes later registers it).
create function pg_temp.catalog(p_label text, p_video uuid, p_publication boolean) returns uuid language plpgsql as $$
declare v_op uuid; v_commit jsonb; v_link jsonb; v_feed text := md5(p_label); v_key text := 'product-catalog:'||md5(p_label||'-intent');
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.editor(), p_video);
  if p_publication then
    insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,checkpoint,variant,state)
    values (pg_temp.team(),p_video,pg_temp.editor(),v_key,md5(v_key),
      jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',false,'videoVariationCount',1,
        'videoPublication',pg_temp.later()),
      jsonb_build_object('initialVideoPlan',jsonb_build_object('acceptedAt',floor(extract(epoch from now())*1000),
        'preferences',jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',false,'videoVariationCount',1,
          'videoPublication',pg_temp.later()))),
      (select coalesce(max(variant),0)+1 from private.catalog_generation_intents where video_material_id=p_video),'create_started');
  end if;
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(),pg_temp.editor(),'upload','catalog:'||p_label,
    'catalog:'||p_label,p_video,pg_temp.root(),p_label,now()+interval '1 hour',null);
  v_commit := public.service_commit_space_catalog_feed(v_op,pg_temp.editor(),p_label,2048);
  perform public.service_link_space_catalog_feed(pg_temp.team(), p_video, (v_commit->>'materialId')::uuid, null,
    jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
      'sheetUrl','https://catalog-videos.test/feeds/'||v_feed||'.csv','videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.editor(),'variant',1,'feedId',v_feed,'feedBytes',2048)
    || case when p_publication then jsonb_build_object('spacePublicationKey',v_key) else '{}'::jsonb end, pg_temp.editor());
  if p_publication then
    update private.catalog_generation_intents set state='registered' where request_key=v_key;
    -- Due now: the lane may take it at once.
    update private.catalog_video_publication_policies set due_at=now()-interval '1 minute'
     where catalog_material_id=(v_commit->>'materialId')::uuid;
  end if;
  insert into seen values (p_label, jsonb_build_object('id', v_commit->>'materialId'));
  return (v_commit->>'materialId')::uuid;
end $$;
create function pg_temp.copy_of(p_content text) returns private.catalog_video_r2_copies language sql as $$
  select * from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=p_content
   and state not in ('deleted','failed') $$;
create function pg_temp.ready(p_content text) returns void language sql as $$
  update private.catalog_video_r2_copies set state='ready', ready_at=now()
   where team_id=pg_temp.team() and source_version=p_content and state not in ('deleted','failed') $$;
create function pg_temp.used(p_catalog uuid) returns text language sql as $$
  select string_agg(copy.source_version, ',' order by copy.source_version) from private.catalog_video_r2_uses use
    join private.catalog_video_r2_copies copy on copy.id=use.copy_id where use.catalog_material_id=p_catalog $$;
create function pg_temp.register(p_label text, p_video uuid, p_catalog uuid, p_replaces uuid default null) returns uuid language sql as $$
  select (public.service_register_catalog_reinsert(pg_temp.team(), pg_temp.editor(), p_video, p_catalog, pg_temp.op(p_label), p_replaces)->>'candidateId')::uuid $$;
create function pg_temp.accept(p_candidate uuid, p_name text default 'Clip (before).mp4') returns jsonb language sql as $$
  select public.service_accept_catalog_reinsert(pg_temp.team(), pg_temp.editor(), p_candidate, p_name) $$;
create function pg_temp.candidate(p uuid) returns private.catalog_reinsert_candidates language sql as $$
  select * from private.catalog_reinsert_candidates where id=p $$;

create function pg_temp.copy_row(p_material uuid, p_content text, p_bytes bigint) returns uuid language sql as $$
  insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at)
  values (pg_temp.team(),p_material,p_content,p_bytes,5242880,'ready',now()) returning id $$;
create function pg_temp.swap(p_catalog uuid, p_y uuid, p_x uuid) returns jsonb language sql as $$
  select public.service_swap_catalog_video(pg_temp.team(), pg_temp.editor(), p_catalog, p_y, p_x) $$;
create function pg_temp.sw(p_catalog uuid) returns private.catalog_video_swaps language sql as $$
  select * from private.catalog_video_swaps where catalog_material_id = p_catalog order by accepted_at desc, id limit 1 $$;
create function pg_temp.shown(p_catalog uuid) returns uuid language sql as $$
  select video_material_id from public.team_product_catalogs where material_id = p_catalog $$;
create function pg_temp.companion(p_catalog uuid) returns uuid language sql as $$
  select companion_of from public.team_materials where id = p_catalog $$;
create function pg_temp.clear_round(p_catalog uuid) returns void language sql as $$
  update public.team_catalog_update_attempts set result='failed', ended_at=clock_timestamp()
   where catalog_material_id = p_catalog and result in ('running','unknown');
  update public.team_catalog_updater_items set round_due_at=null, lease_owner=null, lease_expires_at=null, reconciliation_required=false
   where catalog_material_id = p_catalog;
  delete from private.catalog_update_reconciliations where catalog_material_id = p_catalog;
  update public.team_operations set state='canceled', finished_at=now() where source_material_id = p_catalog and state in ('pending','running') $$;
create function pg_temp.due(p_catalog uuid) returns timestamptz language sql as $$
  select round_due_at from public.team_catalog_updater_items where catalog_material_id = p_catalog $$;
create function pg_temp.round_writes(p_catalog uuid, p_source uuid, p_content text) returns void language sql as $$
  select public.service_catalog_video_r2_confirm_use(p_catalog,'r2',
    jsonb_build_array(jsonb_build_object('sourceMaterialId',p_source,'sourceVersion',p_content)),null) $$;

-- What an accept or a swap wrote happened an hour ago (a test runs in one transaction).
create function pg_temp.earlier() returns void language sql as $$
  update private.catalog_reinsert_candidates set accepted_at = accepted_at - interval '1 hour' where team_id = pg_temp.team();
  update private.catalog_video_swaps set accepted_at = accepted_at - interval '1 hour' where team_id = pg_temp.team();
  update private.catalog_video_r2_uses set confirmed_at = confirmed_at - interval '1 hour' where team_id = pg_temp.team() $$;
create function pg_temp.undo(p_candidate uuid, p_name text default 'Clip (inserts).mp4') returns jsonb language sql as $$
  select public.service_undo_catalog_reinsert(pg_temp.team(), pg_temp.editor(), p_candidate, p_name) $$;
create function pg_temp.cancel_swap(p_catalog uuid, p_swap uuid) returns jsonb language sql as $$
  select public.service_cancel_catalog_video_swap(pg_temp.team(), pg_temp.editor(), p_catalog, p_swap) $$;
create function pg_temp.read(p_video uuid) returns jsonb language sql as $$
  select public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[p_video])->'videos'->0 $$;
create function pg_temp.cancelable(p_catalog uuid) returns jsonb language sql as $$
  select e->'swap'->'cancelable' from jsonb_array_elements(pg_temp.read(pg_temp.shown(p_catalog))->'catalogs') e where e->>'catalogId'=p_catalog::text $$;
create function pg_temp.life(p uuid) returns text language sql as $$ select lifecycle from public.team_materials where id = p $$;
create function pg_temp.run_state(p text) returns text language sql as $$ select state from public.team_operations where id = pg_temp.op(p) $$;
-- A run last touched that long ago: written so, for an update stamps the row with now.
create function pg_temp.old_run(p_label text, p_video uuid, p_state text, p_age interval) returns uuid language plpgsql as $$
declare v_op uuid := gen_random_uuid();
begin
  insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,destination_folder_id,
    idempotency_key,request_nonce,progress,finished_at,created_at,updated_at)
  values (v_op,pg_temp.team(),pg_temp.editor(),'process',p_state,p_video,pg_temp.root(),
    p_label||'-run-key',p_label||'-run-nonce',0,case when p_state in ('pending','running') then null else now()-p_age end,now()-p_age,now()-p_age);
  insert into private.team_operation_intents(operation_id,team_id,expected_name,mime_type,relation,tool_id,tool_contract_version)
  values (v_op,pg_temp.team(),p_label||'.mp4','video/mp4','processed_from','inserts',1);
  insert into seen values (p_label, jsonb_build_object('operationId', v_op));
  return v_op;
end $$;
-- The catalogs are written with the video's content, and the settle ends what waited for it.
create function pg_temp.written(p_catalog uuid, p_video uuid, p_content text) returns integer language plpgsql as $$
begin
  perform pg_temp.earlier();
  perform pg_temp.ready(p_content);
  perform pg_temp.round_writes(p_catalog, p_video, p_content);
  perform pg_temp.clear_round(p_catalog);
  return public.service_settle_catalog_reinserts(50) + public.service_settle_catalog_video_swaps(50);
end $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Way back space','catalog-way-back-space-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.editor(),'editor'),(pg_temp.team(),pg_temp.viewer(),'viewer');

insert into seen select 'clip', pg_temp.upload('clip-key-0000000001', pg_temp.cid('a'), 1000, 'Clip.mp4');
select pg_temp.catalog('feed', pg_temp.v('clip'), false);
select pg_temp.ready(pg_temp.cid('a'));

-- 1. «Back as it was» after the catalogs were written ---------------------------------------------
select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.read(pg_temp.v('clip'))->'undo', 'null'::jsonb, 'nothing to go back to before «Replace»');
select throws_ok($$select pg_temp.undo(pg_temp.v('c1'))$$, 'WRONG_STATE', 'and an undo of a version that waits is refused');
select is(pg_temp.accept(pg_temp.v('c1'))->>'state', 'accepted', 'replaced');
select is(pg_temp.written(pg_temp.v('feed'), pg_temp.v('clip'), pg_temp.cid('b')), 1, 'and the catalog written');
select is((pg_temp.candidate(pg_temp.v('c1'))).state, 'applied', 'applied');
select is(pg_temp.read(pg_temp.v('clip'))->'undo'->>'candidateId', pg_temp.v('c1')::text, 'read: the replacement can be taken back');
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->'undone', 'false'::jsonb, 'read: it is not an undo itself');

-- Held by the catalog's own work: an answer, and nothing changed.
insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,destination_folder_id,idempotency_key,request_nonce,progress)
values ('08840000-0000-4000-8000-0000000000f1',pg_temp.team(),pg_temp.editor(),'process','running',pg_temp.v('feed'),pg_temp.root(),'hold-run-key','hold-run-nonce',0);
select is(pg_temp.undo(pg_temp.v('c1')), jsonb_build_object('state','blocked','blockers',
  jsonb_build_array(jsonb_build_object('catalogId',pg_temp.v('feed'),'blocker','updating'))), 'a catalog at work blocks the undo');
select is(pg_temp.content_of(pg_temp.v('clip'))||pg_temp.life(pg_temp.made('run1')), pg_temp.cid('b')||'trashed', 'the video and the trash are as they were');
select is((select count(*)::integer from private.catalog_reinsert_candidates where undo_of is not null), 0, 'no undo is written down');
select pg_temp.clear_round(pg_temp.v('feed'));

select throws_ok($$select public.service_undo_catalog_reinsert(pg_temp.team(), pg_temp.viewer(), pg_temp.v('c1'), 'x.mp4')$$,
 'PERMISSION_DENIED', 'a member who may not process does not undo');
select throws_ok($$select pg_temp.undo('08840000-0000-4000-8000-0000000000ff')$$, 'NOT_FOUND', 'nor is an unknown candidate undone');
-- The space is over its limit by now: nothing comes back by hand, and the two versions trade places.
update public.storage_r2_pilots set max_space_bytes=100 where user_id=pg_temp.owner();
select throws_ok($$update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.made('run1')$$,
 'STORAGE_QUOTA_EXCEEDED', 'over the limit a file does not come back from the trash');
insert into seen select 'undone', pg_temp.undo(pg_temp.v('c1'));
select throws_ok($$update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.made('run1')$$,
 'STORAGE_QUOTA_EXCEEDED', 'nor after the undo, which let one file through');
update public.storage_r2_pilots set max_space_bytes=100000 where user_id=pg_temp.owner();
select is(pg_temp.j('undone'), jsonb_build_object('state','accepted','lanes',jsonb_build_array(
  jsonb_build_object('catalogId',pg_temp.v('feed'),'lane','round'))), 'the undo answers the lanes, as the accept');
select is((select name||':'||size_bytes from public.team_materials where id=pg_temp.v('clip'))||':'||pg_temp.content_of(pg_temp.v('clip')),
 'Clip.mp4:1000:'||pg_temp.cid('a'), 'the video has its old content under its own name');
select is((select lifecycle||':'||name||':'||size_bytes from public.team_materials where id=pg_temp.made('run1'))||':'||pg_temp.content_of(pg_temp.made('run1')),
 'trashed:Clip (inserts).mp4:1200:'||pg_temp.cid('b'), 'the version with new inserts is in the trash, under the name given');
select is(pg_temp.undo(pg_temp.v('c1')), pg_temp.j('undone'), 'the same request again is the same answer');
select is((select count(*)::integer from private.catalog_reinsert_candidates where undo_of=pg_temp.v('c1')), 1, 'and one undo');
insert into seen select 'u1', to_jsonb(u) from private.catalog_reinsert_candidates u where undo_of=pg_temp.v('c1');
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->>'id', pg_temp.v('u1')::text, 'read: the undo is the video''s candidate');
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->>'state', 'accepted', 'read: on its way');
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->'undone', 'true'::jsonb, 'read: marked as an undo');
select is(pg_temp.read(pg_temp.v('clip'))->'undo', 'null'::jsonb, 'read: an undo is not taken back');
select throws_ok($$select pg_temp.undo(pg_temp.v('u1'))$$, 'WRONG_STATE', 'nor undone');
select is(pg_temp.written(pg_temp.v('feed'), pg_temp.v('clip'), pg_temp.cid('a')), 1, 'the catalog is written with the old content');
select is((pg_temp.candidate(pg_temp.v('u1'))).state||':'||pg_temp.used(pg_temp.v('feed')), 'applied:'||pg_temp.cid('a'), 'and the undo is applied');

-- 2. Undone before the catalogs were written: the variations taken off go with the undo ------------
insert into seen select 'variation', pg_temp.upload('variation-key-00001', pg_temp.cid('6'), 800, 'Clip variation.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
values ('08840000-0000-4000-8000-0000000005e1',pg_temp.team(),pg_temp.editor(),pg_temp.v('clip'),pg_temp.cid('a'),'{}',repeat('1',64),1,'ready',pg_temp.v('feed'),pg_temp.v('feed'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08840000-0000-4000-8000-0000000005e1',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation'));
select pg_temp.copy_row(pg_temp.v('variation'), pg_temp.cid('6'), 800);
select pg_temp.round_writes(pg_temp.v('feed'), pg_temp.v('variation'), pg_temp.cid('6'));
select pg_temp.run('run2', pg_temp.v('clip'), pg_temp.cid('c'), 1300, 'Clip (reinsert 2).mp4');
insert into seen select 'c2', jsonb_build_object('id', pg_temp.register('run2', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.accept(pg_temp.v('c2'))->>'state', 'accepted', 'replaced again, with variations in the catalog');
select is(pg_temp.undo(pg_temp.v('c2'))->>'state', 'accepted', 'and taken back before any round');
select is((pg_temp.candidate(pg_temp.v('c2'))).state, 'lapsed', 'the replacement is closed');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('a'), 'the video has its old content');
select is((select u.targets->0->'sets' from private.catalog_reinsert_candidates u where u.undo_of=pg_temp.v('c2')),
 '["08840000-0000-4000-8000-0000000005e1"]'::jsonb, 'the undo carries the variations the replacement took off');
select is(pg_temp.life(pg_temp.v('variation')), 'active', 'which stay while the table links them');
select is(pg_temp.written(pg_temp.v('feed'), pg_temp.v('clip'), pg_temp.cid('a')), 1, 'the catalog is written');
select is(pg_temp.life(pg_temp.v('variation')), 'trashed', 'and then they go to the trash');

-- A round of the replacement that is due is taken off by the undo; one that began is not.
select pg_temp.run('run2b', pg_temp.v('clip'), pg_temp.cid('4'), 1300, 'Clip (reinsert 2b).mp4');
insert into seen select 'c2b', jsonb_build_object('id', pg_temp.register('run2b', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.accept(pg_temp.v('c2b'))->>'state', 'accepted', 'replaced once more');
select pg_temp.earlier();
select pg_temp.ready(pg_temp.cid('4'));
select public.service_settle_catalog_reinserts(50);
select ok(pg_temp.due(pg_temp.v('feed')) is not null, 'its round is open');
update public.team_catalog_updater_items set lease_owner='worker', lease_expires_at=clock_timestamp()+interval '1 hour' where catalog_material_id=pg_temp.v('feed');
select is(pg_temp.read(pg_temp.v('clip'))->'undo', 'null'::jsonb, 'read: no way back while a worker writes the round');
select is(pg_temp.undo(pg_temp.v('c2b'))->>'state', 'blocked', 'and the undo is refused');
select ok(pg_temp.due(pg_temp.v('feed')) is not null, 'with the round as it was');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.v('feed');
select is(pg_temp.read(pg_temp.v('clip'))->'undo'->>'candidateId', pg_temp.v('c2b')::text, 'read: a round nobody began can be left');
select is(pg_temp.undo(pg_temp.v('c2b'))->>'state', 'accepted', 'and the undo is taken');
select is(pg_temp.due(pg_temp.v('feed')), null, 'the round is off');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('a'), 'the video has its old content once more');
select is(pg_temp.written(pg_temp.v('feed'), pg_temp.v('clip'), pg_temp.cid('a')), 1, 'and the catalog is written');

-- 3. The old version left the trash ---------------------------------------------------------------
select pg_temp.run('run3', pg_temp.v('clip'), pg_temp.cid('d'), 1400, 'Clip (reinsert 3).mp4');
insert into seen select 'c3', jsonb_build_object('id', pg_temp.register('run3', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.accept(pg_temp.v('c3'))->>'state', 'accepted', 'replaced a third time');
select is(pg_temp.written(pg_temp.v('feed'), pg_temp.v('clip'), pg_temp.cid('d')), 1, 'and written');
update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.made('run3');
select is(pg_temp.read(pg_temp.v('clip'))->'undo', 'null'::jsonb, 'read: a file somebody took out of the trash is not taken back');
select throws_ok($$select pg_temp.undo(pg_temp.v('c3'))$$, 'NOT_FOUND', 'and the undo says so');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('d'), 'with the video as it was');

-- 4. Runs nobody goes on with ----------------------------------------------------------------------
select pg_temp.run('run4', pg_temp.v('clip'), pg_temp.cid('1'), 900, 'Clip 4.mp4', 'running');
insert into seen select 'c4', jsonb_build_object('id', pg_temp.register('run4', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.register('run4', pg_temp.v('clip'), pg_temp.v('feed')), pg_temp.v('c4'), 'a run registered twice is one candidate');
select pg_temp.run('run5', pg_temp.v('clip'), pg_temp.cid('2'), 900, 'Clip 5.mp4', 'running');
select throws_ok($$select pg_temp.register('run5', pg_temp.v('clip'), pg_temp.v('feed'))$$, 'WRONG_STATE', 'a run that goes on keeps its place');
select public.service_transition_team_operation(pg_temp.op('run4'), 'canceled', 'canceled', 0, null, null, false);
insert into seen select 'c5', jsonb_build_object('id', pg_temp.register('run5', pg_temp.v('clip'), pg_temp.v('feed')));
select is((pg_temp.candidate(pg_temp.v('c4'))).state, 'superseded', 'one that was stopped gives it to the next, unnamed');
select is(public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c5')), '{"state":"declined"}'::jsonb, 'a run under way is declined');
select is(pg_temp.run_state('run5'), 'canceled', 'and stopped');
-- Its file arrives all the same: to the trash, once.
insert into seen select 'late', pg_temp.complete((pg_temp.admit('process_output_'||pg_temp.op('run5')::text, pg_temp.cid('3'), 900, 'Late.mp4', 'agent_output')->>'uploadId')::uuid, pg_temp.cid('3'));
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.life(pg_temp.v('late')), 'trashed', 'the late file of a declined run goes to the trash');
update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.v('late');
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.life(pg_temp.v('late')), 'active', 'and stays out when somebody takes it out');
-- Silent for six hours: failed, and it can be made again.
select pg_temp.old_run('run6', pg_temp.v('clip'), 'running', interval '7 hours');
insert into seen select 'c6', jsonb_build_object('id', pg_temp.register('run6', pg_temp.v('clip'), pg_temp.v('feed')));
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->>'state', 'failed', 'read: a run silent for six hours is not being made');
select public.service_settle_catalog_reinserts(50);
select is((select state||':'||error_code from public.team_operations where id=pg_temp.op('run6')), 'failed:AGENT_STALLED', 'the sweep ends it');
select is((pg_temp.candidate(pg_temp.v('c6'))).state, 'open', 'its candidate stays for «Try again»');
select is(public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c6')), '{"state":"declined"}'::jsonb, 'or is put away');
select pg_temp.old_run('run7', pg_temp.v('clip'), 'running', interval '5 hours');
insert into seen select 'c7', jsonb_build_object('id', pg_temp.register('run7', pg_temp.v('clip'), pg_temp.v('feed')));
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.run_state('run7')||':'||(pg_temp.read(pg_temp.v('clip'))->'candidate'->>'state'), 'running:making', 'one silent for five is left alone');
select public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c7'));
-- Failed a day ago, and nobody came back.
select pg_temp.old_run('run8', pg_temp.v('clip'), 'failed', interval '25 hours');
insert into seen select 'c8', jsonb_build_object('id', pg_temp.register('run8', pg_temp.v('clip'), pg_temp.v('feed')));
select public.service_settle_catalog_reinserts(50);
select is((pg_temp.candidate(pg_temp.v('c8'))).state, 'declined', 'a candidate that failed a day ago is closed');

-- A version closed without a file, named by the one made in its place: there is none to replace.
select pg_temp.run('run9', pg_temp.v('clip'), pg_temp.cid('5'), 900, 'Clip 9.mp4');
insert into seen select 'c9', jsonb_build_object('id', pg_temp.register('run9', pg_temp.v('clip'), pg_temp.v('feed'), pg_temp.v('c8')));
select is(pg_temp.read(pg_temp.v('clip'))->'candidate'->>'id', pg_temp.v('c9')::text, 'the new version is taken');
-- Its file goes to the trash with it, once: what a person takes out stays.
select is(public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c9')), '{"state":"declined"}'::jsonb, 'a version that is ready is declined');
select is(pg_temp.life(pg_temp.made('run9')), 'trashed', 'to the trash');
update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.made('run9');
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.life(pg_temp.made('run9')), 'active', 'taken out of the trash, it stays');
select pg_temp.run('run10', pg_temp.v('clip'), pg_temp.cid('9'), 900, 'Clip 10.mp4');
select throws_ok($$select pg_temp.register('run10', pg_temp.v('clip'), pg_temp.v('feed'), pg_temp.v('c9'))$$, 'WRONG_STATE', 'a closed version that had a file is not replaced');
insert into seen select 'c10', jsonb_build_object('id', pg_temp.register('run10', pg_temp.v('clip'), pg_temp.v('feed')));
select pg_temp.run('run11', pg_temp.v('clip'), pg_temp.cid('0'), 900, 'Clip 11.mp4');
insert into seen select 'c11', jsonb_build_object('id', pg_temp.register('run11', pg_temp.v('clip'), pg_temp.v('feed'), pg_temp.v('c10')));
select is(pg_temp.life(pg_temp.made('run10')), 'trashed', '«Make again» sends the version before to the trash');
update public.team_materials set lifecycle='active', trashed_at=null where id=pg_temp.made('run10');
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.life(pg_temp.made('run10')), 'active', 'and that one stays out as well');
-- While a newer version waits, an older replacement is not taken back.
select throws_ok($$select pg_temp.undo(pg_temp.v('c3'))$$, 'WRONG_STATE', 'a newer version waits: the undo is refused in words of its own');
select public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c11'));

-- 5. «Cancel» of a swap ------------------------------------------------------------------------------
insert into seen select 'x', pg_temp.upload('x-key-0000000000001', pg_temp.cid('7'), 1000, 'X.mp4');
insert into seen select 'y', pg_temp.upload('y-key-0000000000001', pg_temp.cid('8'), 900, 'Y.mp4');
select pg_temp.catalog('s1', pg_temp.v('x'), false);
select pg_temp.catalog('s2', pg_temp.v('x'), false);
select pg_temp.catalog('s3', pg_temp.v('x'), false);
select pg_temp.ready(pg_temp.cid('7'));
select is(pg_temp.swap(pg_temp.v('s1'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 's1 is swapped');
insert into seen select 'w1', to_jsonb(pg_temp.sw(pg_temp.v('s1')));
select is((select e->'swap'->'cancelable' from jsonb_array_elements(pg_temp.read(pg_temp.v('y'))->'catalogs') e where e->>'catalogId'=pg_temp.v('s1')::text),
 'true'::jsonb, 'read: the swap under way can be cancelled');
select throws_ok($$select pg_temp.cancel_swap(pg_temp.v('s2'), pg_temp.v('w1'))$$, 'NOT_FOUND', 'a swap is cancelled by its own catalog');
select throws_ok($$select public.service_cancel_catalog_video_swap(pg_temp.team(), pg_temp.viewer(), pg_temp.v('s1'), pg_temp.v('w1'))$$,
 'PERMISSION_DENIED', 'and by a member who may process');
insert into seen select 'canceled', pg_temp.cancel_swap(pg_temp.v('s1'), pg_temp.v('w1'));
select is(pg_temp.j('canceled'), '{"state":"accepted","lane":"round"}'::jsonb, 'the cancel answers as the swap');
select ok(pg_temp.shown(pg_temp.v('s1'))=pg_temp.v('x') and pg_temp.companion(pg_temp.v('s1'))=pg_temp.v('x'), 'the catalog shows X again');
select is((select string_agg(state, ',') from private.catalog_video_swaps where catalog_material_id=pg_temp.v('s1')), 'lapsed',
 'its table was never touched: no way back is left to write');
select is(pg_temp.used(pg_temp.v('s1')), pg_temp.cid('7'), 'and it uses X''s copy alone');
select is((select blocker from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('x')) where catalog_material_id=pg_temp.v('s1')), null, 'nothing holds it');
select is(pg_temp.cancel_swap(pg_temp.v('s1'), pg_temp.v('w1')), pg_temp.j('canceled'), 'the same cancel again is the same answer');
-- A round has begun: it blocks the cancel; after it the way back is written by a round of its own.
select is(pg_temp.swap(pg_temp.v('s2'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 's2 is swapped');
insert into seen select 'w2', to_jsonb(pg_temp.sw(pg_temp.v('s2')));
select pg_temp.earlier();
select pg_temp.ready(pg_temp.cid('8'));
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('s2')) is not null, 'its round is open');
update public.team_catalog_updater_items set lease_owner='worker', lease_expires_at=clock_timestamp()+interval '1 hour' where catalog_material_id=pg_temp.v('s2');
select is(pg_temp.cancelable(pg_temp.v('s2')), 'false'::jsonb, 'read: a round a worker writes cannot be cancelled');
select is(pg_temp.cancel_swap(pg_temp.v('s2'), pg_temp.v('w2')), '{"state":"blocked","blocker":"updating"}'::jsonb, 'and it blocks the cancel');
select ok(pg_temp.shown(pg_temp.v('s2'))=pg_temp.v('y') and (pg_temp.sw(pg_temp.v('s2'))).state='accepted', 'and the swap goes on');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.v('s2');
select is(pg_temp.cancelable(pg_temp.v('s2')), 'true'::jsonb, 'read: a round nobody began can');
select is(pg_temp.cancel_swap(pg_temp.v('s2'), pg_temp.v('w2'))->>'state', 'accepted', 'and the cancel is taken');
select is(pg_temp.due(pg_temp.v('s2')), null, 'with the round off');
select is((select string_agg(state||':'||to_material_id::text, ',' order by accepted_at) from private.catalog_video_swaps where catalog_material_id=pg_temp.v('s2')),
 'lapsed:'||pg_temp.v('y')||',accepted:'||pg_temp.v('x'), 'and the way back waits for its own round');
select is(pg_temp.written(pg_temp.v('s2'), pg_temp.v('x'), pg_temp.cid('7')), 1, 'which ends it');
-- Written already: not a cancel any more.
select is(pg_temp.swap(pg_temp.v('s3'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 's3 is swapped');
insert into seen select 'w3', to_jsonb(pg_temp.sw(pg_temp.v('s3')));
select is(pg_temp.written(pg_temp.v('s3'), pg_temp.v('y'), pg_temp.cid('8')), 1, 'and written');
select throws_ok($$select pg_temp.cancel_swap(pg_temp.v('s3'), pg_temp.v('w3'))$$, 'WRONG_STATE', 'a swap that is written is not cancelled');
select is(pg_temp.shown(pg_temp.v('s3')), pg_temp.v('y'), 'and stays');

-- A catalog with a publication: one that waits is taken back, one being written is not.
select pg_temp.catalog('s4', pg_temp.v('x'), true);
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('s4');
update private.catalog_video_publication_policies set mode='immediate', due_at=null, time_zone=null where catalog_material_id=pg_temp.v('s4');
select is(pg_temp.swap(pg_temp.v('s4'), pg_temp.v('y'), pg_temp.v('x')), '{"state":"accepted","lane":"publication"}'::jsonb, 's4 is swapped');
insert into seen select 'w4', to_jsonb(pg_temp.sw(pg_temp.v('s4')));
update private.catalog_video_publication_jobs set state='applying' where catalog_material_id=pg_temp.v('s4') and state='waiting';
select is(pg_temp.cancelable(pg_temp.v('s4')), 'false'::jsonb, 'read: a publication being written cannot be cancelled');
select is(pg_temp.cancel_swap(pg_temp.v('s4'), pg_temp.v('w4')), '{"state":"blocked","blocker":"publication"}'::jsonb, 'and it blocks the cancel');
update private.catalog_video_publication_jobs set state='waiting' where catalog_material_id=pg_temp.v('s4') and state='applying';
select is(pg_temp.cancelable(pg_temp.v('s4')), 'true'::jsonb, 'read: one that waits can');
select is(pg_temp.cancel_swap(pg_temp.v('s4'), pg_temp.v('w4')), '{"state":"accepted","lane":"publication"}'::jsonb, 'and the cancel is taken');
select is(pg_temp.shown(pg_temp.v('s4')), pg_temp.v('x'), 'the catalog shows X again');
select is((select string_agg(state, ',' order by revision) from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.v('s4')),
 'published,superseded,waiting', 'its publication of Y is off, and X''s waits');
select pg_temp.earlier();
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('s4') and state='waiting';
select is(public.service_settle_catalog_video_swaps(50), 1, 'which ends the way back');

-- 5b. Hours later: the old version's public copy is erased, and the space is over its limit ---------
insert into seen select 'q', pg_temp.upload('late-key-0000000001', pg_temp.cid('e'), 1000, 'Late.mp4');
select pg_temp.catalog('qf', pg_temp.v('q'), false);
select pg_temp.ready(pg_temp.cid('e'));
select pg_temp.run('runq', pg_temp.v('q'), pg_temp.cid('f'), 1200, 'Late (reinsert).mp4');
insert into seen select 'cq', jsonb_build_object('id', pg_temp.register('runq', pg_temp.v('q'), pg_temp.v('qf')));
select is(pg_temp.accept(pg_temp.v('cq'))->>'state', 'accepted', 'another video is replaced');
select is(pg_temp.written(pg_temp.v('qf'), pg_temp.v('q'), pg_temp.cid('f')), 1, 'and its catalog written');
update private.catalog_video_r2_copies set state='retiring', lease_owner=null, lease_until=null, last_error='PURGE_FAILED'
 where team_id=pg_temp.team() and source_version=pg_temp.cid('e');
select is(pg_temp.undo(pg_temp.v('cq')), '{"state":"blocked","blockers":[{"catalogId":null,"blocker":"updating"}]}'::jsonb,
 'a public copy whose object may be gone is not brought back');
update private.catalog_video_r2_copies set state='deleted', deleted_at=now(), last_error=null
 where team_id=pg_temp.team() and source_version=pg_temp.cid('e');
update public.storage_r2_pilots set max_space_bytes=100 where user_id=pg_temp.owner();
select is(pg_temp.undo(pg_temp.v('cq'))->>'state', 'accepted', 'over the limit, with no public copy left, it goes back all the same');
select is(coalesce(current_setting('soty.reinsert_exchange', true), ''), '', 'and the exception ends with the exchange');
update public.storage_r2_pilots set max_space_bytes=100000 where user_id=pg_temp.owner();
select is((select count(*)::integer from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=pg_temp.cid('e')
  and state not in ('deleted','failed')), 1, 'a fresh public copy is made');
select is(pg_temp.written(pg_temp.v('qf'), pg_temp.v('q'), pg_temp.cid('e')), 1, 'and the catalog written with it');

-- 5c. A replacement whose publication never went out: closed after a day, and still taken back ------
insert into seen select 'p', pg_temp.upload('stuck-key-000000001', repeat('ab',32), 1000, 'Stuck.mp4');
select pg_temp.catalog('pf', pg_temp.v('p'), true);
select pg_temp.ready(repeat('ab',32));
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('pf');
update private.catalog_video_publication_policies set mode='immediate', due_at=null, time_zone=null where catalog_material_id=pg_temp.v('pf');
select pg_temp.run('runp', pg_temp.v('p'), repeat('cd',32), 1200, 'Stuck (reinsert).mp4');
insert into seen select 'cp', jsonb_build_object('id', pg_temp.register('runp', pg_temp.v('p'), pg_temp.v('pf')));
select is(pg_temp.accept(pg_temp.v('cp'))->'lanes'->0->>'lane', 'publication', 'a catalog that publishes takes the replacement by its publication');
update private.catalog_video_publication_jobs set state='blocked', blocked_reason='target_unavailable' where catalog_material_id=pg_temp.v('pf') and state='waiting';
update private.catalog_reinsert_candidates set accepted_at = accepted_at - interval '25 hours' where id=pg_temp.v('cp');
select lives_ok($$select public.service_settle_catalog_reinserts(50)$$, 'a day passes');
select is((pg_temp.candidate(pg_temp.v('cp'))).state, 'lapsed', 'the replacement is closed');
select is(pg_temp.read(pg_temp.v('p'))->'undo'->>'candidateId', pg_temp.v('cp')::text, 'read: it can be taken back');
select is(pg_temp.undo(pg_temp.v('cp'))->>'state', 'accepted', 'and it is');
select is(pg_temp.content_of(pg_temp.v('p')), repeat('ab',32), 'the video has its old content');
select is((select string_agg(state, ',' order by revision) from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.v('pf')),
 'published,superseded,waiting', 'the stuck publication is off, and the old version''s waits');

-- 6. Who may call ------------------------------------------------------------------------------------
select ok(has_function_privilege('service_role','public.service_undo_catalog_reinsert(uuid,uuid,uuid,text)','execute')
 and has_function_privilege('service_role','public.service_cancel_catalog_video_swap(uuid,uuid,uuid,uuid)','execute')
 and not has_function_privilege('authenticated','public.service_undo_catalog_reinsert(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege('authenticated','public.service_cancel_catalog_video_swap(uuid,uuid,uuid,uuid)','execute')
 and not has_function_privilege('anon','public.service_undo_catalog_reinsert(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege('anon','public.service_cancel_catalog_video_swap(uuid,uuid,uuid,uuid)','execute'),
 'the page reaches both only through the function');

select * from finish();
rollback;
