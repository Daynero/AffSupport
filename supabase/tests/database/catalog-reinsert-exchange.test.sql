begin;
select plan(44);

-- 088 (20270120200000): a catalog's video takes a new version made in the Studio. This file: the
-- exchange of contents itself (1), the candidate's life — register, read, «make again», decline —
-- (10), a refusal for want of room undoing everything (11), and who may (12).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08820000-0000-4000-8000-000000000001','authenticated','authenticated','reinsert-owner@test.invalid','{}','{}'),
 ('08820000-0000-4000-8000-000000000002','authenticated','authenticated','reinsert-editor@test.invalid','{}','{}'),
 ('08820000-0000-4000-8000-000000000003','authenticated','authenticated','reinsert-viewer@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('08820000-0000-4000-8000-000000000001',100000),
 ('08820000-0000-4000-8000-000000000002',100000);
update private.catalog_video_r2_config set enabled=true, policy_confirmed_at=now(), public_origin='https://catalog-videos.test';

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '08820000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '08820000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.viewer() returns uuid language sql as $$ select '08820000-0000-4000-8000-000000000003'::uuid $$;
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

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Reinsert space','catalog-reinsert-space-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.editor(),'editor'),(pg_temp.team(),pg_temp.viewer(),'viewer');

insert into seen select 'clip', pg_temp.upload('clip-key-0000000001', pg_temp.cid('a'), 1000, 'Clip.mp4');
select pg_temp.catalog('feed-one', pg_temp.v('clip'), false);
select pg_temp.ready(pg_temp.cid('a'));
-- The old content's preview, a derivative of its object.
insert into public.space_objects(team_id,kind,content_id,byte_size,content_type,r2_key,derivative_of,recipe_version,variant,state)
select pg_temp.team(),'derivative',pg_temp.cid('a'),10,'image/webp','t/'||pg_temp.team()||'/d/'||pg_temp.cid('a')||'/1/tile',
  space_object_id,1,'tile','committed' from public.team_materials where id=pg_temp.v('clip');

-- 10. The candidate's life ---------------------------------------------------------------------
select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4', 'running');
select throws_ok($$select pg_temp.register('run1', pg_temp.v('clip'), pg_temp.made('run1'))$$, 'NOT_FOUND',
 'a candidate names a catalog that shows the video');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed-one')));
select is(pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed-one')), pg_temp.v('c1'), 'the same run registered again is the same candidate');
select is((pg_temp.candidate(pg_temp.v('c1'))).source_content_id, pg_temp.cid('a'), 'it remembers the content the run started from');
select is((public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'candidate'->>'state'),
 'making', 'a run still going reads making');
select throws_ok($$select pg_temp.accept(pg_temp.v('c1'))$$, 'WRONG_STATE', 'and cannot be accepted');
update public.team_operations set state='succeeded', progress=100, finished_at=now(), result_material_id=pg_temp.made('run1') where id=pg_temp.op('run1');
insert into seen select 'read1', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip'), pg_temp.v('feed-one')]);
select is(jsonb_array_length(pg_temp.j('read1')->'videos'), 2, 'read answers each file of the space asked about');
select is((select e->'candidate'->>'state' from jsonb_array_elements(pg_temp.j('read1')->'videos') e where (e->>'videoMaterialId')::uuid=pg_temp.v('clip')),
 'ready', 'a candidate whose run succeeded reads ready');
select is((select e->'candidate'->>'resultMaterialId' from jsonb_array_elements(pg_temp.j('read1')->'videos') e where (e->>'videoMaterialId')::uuid=pg_temp.v('clip'))::uuid,
 pg_temp.made('run1'), 'with the run''s file');
select is((select e->'catalogs' from jsonb_array_elements(pg_temp.j('read1')->'videos') e where (e->>'videoMaterialId')::uuid=pg_temp.v('clip')),
 jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('feed-one'), 'lane', 'round', 'blocker', null, 'swap', null)),
 'and the video''s catalog, its lane and no blocker');
-- A failed run, made again: read says failed.
select pg_temp.run('run0', pg_temp.v('clip'), pg_temp.cid('9'), 900, 'Clip (failed).mp4', 'failed');
insert into seen select 'c0', jsonb_build_object('id', pg_temp.register('run0', pg_temp.v('clip'), pg_temp.v('feed-one'), pg_temp.v('c1')));
select is((public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'candidate'->>'state'),
 'failed', 'a failed run reads failed');
select pg_temp.run('run1b', pg_temp.v('clip'), pg_temp.cid('8'), 900, 'Clip (again).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1b', pg_temp.v('clip'), pg_temp.v('feed-one'), pg_temp.v('c0')));
-- «Make again»: a second run replaces the first candidate; the first file goes to the trash.
select pg_temp.run('run2', pg_temp.v('clip'), pg_temp.cid('c'), 1100, 'Clip (reinsert 2).mp4');
select throws_ok($$select pg_temp.register('run2', pg_temp.v('clip'), pg_temp.v('feed-one'))$$, 'WRONG_STATE',
 'one live candidate per video');
insert into seen select 'c2', jsonb_build_object('id', pg_temp.register('run2', pg_temp.v('clip'), pg_temp.v('feed-one'), pg_temp.v('c1')));
select is((pg_temp.candidate(pg_temp.v('c1'))).state, 'superseded', 'make again supersedes the previous candidate');
select is((select lifecycle from public.team_materials where id=pg_temp.made('run1b')), 'trashed', 'whose file goes to the trash');
select is((public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'candidate'->>'id')::uuid,
 pg_temp.v('c2'), 'read shows the new candidate, never the superseded one');
-- Decline: the candidate closes; its file goes to the trash — unless a catalog already uses it.
select pg_temp.catalog('feed-of-run2', pg_temp.made('run2'), false);
select is(public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c2')), '{"state":"declined"}'::jsonb,
 'decline answers declined');
select is((select lifecycle from public.team_materials where id=pg_temp.made('run2')), 'active', 'a candidate file a catalog uses stays');
select is(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'candidate',
 'null'::jsonb, 'a declined candidate is not read');
select is(public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c2')), '{"state":"declined"}'::jsonb,
 'decline twice is the same answer');
select throws_ok($$select pg_temp.accept(pg_temp.v('c2'))$$, 'WRONG_STATE', 'a declined candidate cannot be accepted');

-- 11. No room for the new copy: nothing changes ----------------------------------------------
select pg_temp.run('run3', pg_temp.v('clip'), pg_temp.cid('d'), 1300, 'Clip (reinsert 3).mp4');
insert into seen select 'c3', jsonb_build_object('id', pg_temp.register('run3', pg_temp.v('clip'), pg_temp.v('feed-one')));
insert into seen select 'usage-before', (select to_jsonb(sum(bytes)) from public.space_storage_usage where team_id=pg_temp.team());
insert into seen select 'revision-before', (select jsonb_agg(jsonb_build_array(id, material_revision) order by id) from public.team_materials where id in (pg_temp.v('clip'), pg_temp.made('run3')));
update public.storage_r2_pilots set max_space_bytes = private.space_used_bytes(pg_temp.team()) + private.space_reserved_bytes(pg_temp.team()) + 100
 where user_id = pg_temp.owner();
select throws_ok($$select pg_temp.accept(pg_temp.v('c3'))$$, 'STORAGE_QUOTA_EXCEEDED', 'the copy of the new content does not fit');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('a'), 'the video keeps its content');
select is(pg_temp.content_of(pg_temp.made('run3')), pg_temp.cid('d'), 'the candidate keeps its own');
select is((select lifecycle from public.team_materials where id=pg_temp.made('run3')), 'active', 'and is not in the trash');
select is((pg_temp.candidate(pg_temp.v('c3'))).state, 'open', 'the candidate stays open');
select ok(pg_temp.copy_of(pg_temp.cid('d')) is null, 'no copy was planned');
update public.storage_r2_pilots set max_space_bytes = 100000 where user_id = pg_temp.owner();

-- 1. The exchange ------------------------------------------------------------------------------
insert into seen select 'accepted', pg_temp.accept(pg_temp.v('c3'));
select is(pg_temp.j('accepted'), jsonb_build_object('state','accepted','lanes',jsonb_build_array(
  jsonb_build_object('catalogId', pg_temp.v('feed-one'), 'lane', 'round'))), 'accept answers the lanes');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('d'), 'the video holds the new content');
select is(pg_temp.content_of(pg_temp.made('run3')), pg_temp.cid('a'), 'the candidate holds the old one');
select is((select name||':'||size_bytes from public.team_materials where id=pg_temp.v('clip')), 'Clip.mp4:1300', 'the video keeps its name, takes the size');
select is((select lifecycle||':'||name||':'||size_bytes from public.team_materials where id=pg_temp.made('run3')), 'trashed:Clip (before).mp4:1000',
 'the old version is in the trash, under the name the page gave it');
select ok((select bool_and(m.material_revision > (r->>1)::bigint) from public.team_materials m
  join jsonb_array_elements(pg_temp.j('revision-before')) r on (r->>0)::uuid = m.id), 'both files have a new revision');
select is((select count(*)::integer from public.space_objects where team_id=pg_temp.team() and state<>'committed'), 0,
 'no object went to the purge queue');
select is((select state from public.space_objects where kind='derivative' and content_id=pg_temp.cid('a')), 'committed',
 'the old content''s preview stays with it');
select is((select object_id from public.space_object_refs where owner_kind='material' and owner_id=pg_temp.v('clip')),
 (select space_object_id from public.team_materials where id=pg_temp.v('clip')), 'the video''s reference follows its object');
select is((select count(*)::integer from public.space_object_refs where owner_kind='material' and owner_id in (pg_temp.v('clip'), pg_temp.made('run3'))), 2,
 'one reference each, none left over');
select is((select sum(bytes)::bigint from public.space_storage_usage where team_id=pg_temp.team()),
 (pg_temp.j('usage-before')#>>'{}')::bigint - 1000, 'the old version is in the trash and takes no room');
select is((pg_temp.candidate(pg_temp.v('c3'))).state||':'||(pg_temp.candidate(pg_temp.v('c3'))).accepted_content_id||':'||(pg_temp.candidate(pg_temp.v('c3'))).previous_content_id,
 'accepted:'||pg_temp.cid('d')||':'||pg_temp.cid('a'), 'the candidate is accepted with both contents');
select is(pg_temp.accept(pg_temp.v('c3')), pg_temp.j('accepted'), 'accepting again is the same answer and changes nothing');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('d'), 'the content was not swapped back');

-- 12. Who may ------------------------------------------------------------------------------------
select throws_ok($$select public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.viewer(), array[pg_temp.v('clip')])$$,
 'PERMISSION_DENIED', 'a member who may not process reads nothing');
select throws_ok($$select public.service_accept_catalog_reinsert(pg_temp.team(), pg_temp.viewer(), pg_temp.v('c3'), 'x.mp4')$$,
 'PERMISSION_DENIED', 'nor accepts');
insert into public.teams(id,name,owner_id) values ('08820000-0000-4000-8000-0000000000d1','Drive space',pg_temp.owner());
insert into public.team_members(team_id,user_id,base_role) values ('08820000-0000-4000-8000-0000000000d1',pg_temp.owner(),'admin') on conflict do nothing;
select throws_ok($$select public.service_register_catalog_reinsert('08820000-0000-4000-8000-0000000000d1', pg_temp.owner(),
  pg_temp.v('clip'), pg_temp.v('feed-one'), gen_random_uuid())$$, 'STORAGE_BACKEND_MISMATCH', 'a Drive space has no such step');
select ok(has_function_privilege('service_role','public.service_accept_catalog_reinsert(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege('authenticated','public.service_accept_catalog_reinsert(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege('anon','public.service_register_catalog_reinsert(uuid,uuid,uuid,uuid,uuid,uuid)','execute')
 and not has_function_privilege('authenticated','private.space_exchange_material_objects(uuid,uuid,uuid,text)','execute')
 and not has_function_privilege('service_role','private.space_exchange_material_objects(uuid,uuid,uuid,text)','execute'),
 'only the service role calls the step, and nobody calls the exchange directly');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.catalog_reinsert_candidates'::regclass)
 and exists(select 1 from pg_trigger where tgrelid='private.catalog_reinsert_candidates'::regclass and tgname='task_cleanup_reference_fence'),
 'the candidates are row-secured and behind the cleanup fence');

select * from finish();
rollback;
