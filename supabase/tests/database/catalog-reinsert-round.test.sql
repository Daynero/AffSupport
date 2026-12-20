begin;
select plan(30);

-- 088 (20270120200000): the round lane. A catalog with no publication policy takes the new content
-- of its video in its next round, as it takes any changed content (20261231500000): the accept
-- plans the copy; a round keeps the cells while the copy is made and links it once ready. Two
-- catalogs of one video (8), a re-stitch in use (4), a set of variations shown (5), the copy kept
-- from the orphan sweep (3), a copy already made of the candidate (9), and the settle to «applied».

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
select pg_temp.catalog('feed-two', pg_temp.v('clip'), false);
select pg_temp.ready(pg_temp.cid('a'));
-- feed-one shows a re-stitch of the clip, in use: a round resolves the re-stitch, not the clip.
insert into seen select 'restitched', pg_temp.upload('restitched-key-0001', pg_temp.cid('5'), 900, 'Clip restitched.mp4');
update public.team_product_catalogs set current_video_link='https://catalog-videos.test/v/restitched.mp4' where material_id=pg_temp.v('feed-one');
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('restitched'),pg_temp.v('feed-one'),pg_temp.team(),'in_use','space-restitched','https://catalog-videos.test/v/restitched.mp4');
-- feed-two shows a set of variations of the clip (created with variations, re-stitching off).
insert into seen select 'variation', pg_temp.upload('variation-key-00001', pg_temp.cid('6'), 800, 'Clip variation.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
values ('08820000-0000-4000-8000-0000000005e1',pg_temp.team(),pg_temp.editor(),pg_temp.v('clip'),pg_temp.cid('a'),'{}',repeat('1',64),1,'ready',pg_temp.v('feed-two'));
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08820000-0000-4000-8000-0000000005e1',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation'));
insert into private.catalog_video_r2_copies(team_id,source_material_id,requested_by_catalog,source_version,size_bytes,part_bytes,state,ready_at)
values (pg_temp.team(),pg_temp.v('variation'),pg_temp.v('feed-two'),pg_temp.cid('6'),800,5242880,'ready',now());
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('feed-two'),pg_temp.v('variation'),(pg_temp.copy_of(pg_temp.cid('6'))).id,pg_temp.team());
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed-two') and source_material_id=pg_temp.v('clip');

select is((public.service_catalog_video_r2_resolve_current(pg_temp.v('feed-one'),null)->>'sourceMaterialId')::uuid, pg_temp.v('restitched'),
 'before: feed-one''s round resolves the re-stitch it shows');

select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed-one')));
select is((select jsonb_agg(e->>'lane' order by e->>'catalogId') from jsonb_array_elements(
  public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'catalogs') e),
 '["round","round"]'::jsonb, 'both catalogs of the video are read, each in the round lane');
insert into seen select 'accepted', pg_temp.accept(pg_temp.v('c1'));
select is(jsonb_array_length(pg_temp.j('accepted')->'lanes'), 2, '8. one accept takes both catalogs of the video');

-- 2. After accept, before the copy is made --------------------------------------------------
select is((pg_temp.copy_of(pg_temp.cid('b'))).state, 'planned', 'the copy of the new content is planned');
select is((select count(*)::integer from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=pg_temp.cid('b')), 1,
 '8. one copy for both catalogs');
select is((pg_temp.copy_of(pg_temp.cid('b'))).source_material_id, pg_temp.v('clip'), 'recorded on the video');
insert into seen select 'round1', public.service_catalog_video_r2_resolve_current(pg_temp.v('feed-one'), null);
select is(pg_temp.j('round1')->>'state', 'planned', 'a round now resolves the planned copy');
select is((pg_temp.j('round1')->>'sourceMaterialId')::uuid, pg_temp.v('clip'), '4. of the video, not the re-stitch it showed');
select ok(pg_temp.j('round1')->>'url' is null, 'with no address yet: the round keeps the cells');
select is(pg_temp.used(pg_temp.v('feed-one')), pg_temp.cid('a'), 'feed-one still uses the copy it links');
select is((pg_temp.copy_of(pg_temp.cid('a'))).state, 'ready', 'which stays ready');
select ok((select catalog_material_id is null from private.space_catalog_variant_sets where id='08820000-0000-4000-8000-0000000005e1'),
 '5. the set of variations left feed-two');
select is((select state from private.space_catalog_variant_sets where id='08820000-0000-4000-8000-0000000005e1'), 'canceled', '5. cancelled');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation')), 'active', '5. its file stays while feed-two links it');
select is(pg_temp.used(pg_temp.v('feed-two')), pg_temp.cid('6')||','||pg_temp.cid('b'),
 'feed-two keeps its variation''s copy and holds the video''s new one');
select ok(not private.catalog_video_r2_unwanted(pg_temp.copy_of(pg_temp.cid('b'))), '3. the planned copy is wanted');
select is(public.service_settle_catalog_reinserts(50), 0, 'the settle has nothing to finish yet');

-- 3. The copy is ready; nobody sweeps it as an orphan --------------------------------------------
select pg_temp.ready(pg_temp.cid('b'));
update private.catalog_video_r2_copies set ready_at=now()-interval '8 days' where team_id=pg_temp.team() and source_version=pg_temp.cid('b');
select public.service_catalog_video_r2_retire_orphans();
select is((pg_temp.copy_of(pg_temp.cid('b'))).state, 'ready', '3. a week later the ready copy is still there');
insert into seen select 'read2', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')]);
select is(pg_temp.j('read2')->'videos'->0->'candidate'->>'state'||':'||(pg_temp.j('read2')->'videos'->0->'candidate'->>'copyReady'),
 'accepted:true', 'read: accepted, copy ready — the page asks for the round');

-- 2. The rounds link it ----------------------------------------------------------------------------
insert into seen select 'round2', public.service_catalog_video_r2_resolve_current(pg_temp.v('feed-one'), null);
select is(pg_temp.j('round2')->>'url', 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key, 'the round finds the new address');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-one'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('clip'),'sourceVersion',pg_temp.cid('b'))),null);
select is(pg_temp.used(pg_temp.v('feed-one')), pg_temp.cid('b'), 'feed-one uses the new copy');
select is((pg_temp.copy_of(pg_temp.cid('a'))).state||':'||(pg_temp.copy_of(pg_temp.cid('a'))).retire_reason, 'retiring:replaced',
 'the old copy, linked by no other catalog, retires after the usual grace');
select is(public.service_settle_catalog_reinserts(50), 0, 'not applied while feed-two has not had its round');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-two'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('clip'),'sourceVersion',pg_temp.cid('b'))),null);
select is((pg_temp.copy_of(pg_temp.cid('6'))).state||':'||(pg_temp.copy_of(pg_temp.cid('6'))).retire_reason, 'retiring:replaced',
 '5. the variation''s copy retires after feed-two''s round');
select is(public.service_settle_catalog_reinserts(50), 1, 'both rounds done: the candidate is applied');
select is((pg_temp.candidate(pg_temp.v('c1'))).state, 'applied', 'applied');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation')), 'trashed', '5. the variation goes to the trash then');

-- 9. A copy of the candidate made before accept is the video's ---------------------------------
insert into seen select 'other', pg_temp.upload('other-key-00000001', pg_temp.cid('c'), 700, 'Other.mp4');
select pg_temp.catalog('feed-three', pg_temp.v('other'), false);
select pg_temp.ready(pg_temp.cid('c'));
select pg_temp.run('run2', pg_temp.v('other'), pg_temp.cid('d'), 750, 'Other (reinsert).mp4');
insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at)
values (pg_temp.team(),pg_temp.made('run2'),pg_temp.cid('d'),750,5242880,'ready',now());
insert into seen select 'c2', jsonb_build_object('id', pg_temp.register('run2', pg_temp.v('other'), pg_temp.v('feed-three')));
select pg_temp.accept(pg_temp.v('c2'));
select is((pg_temp.copy_of(pg_temp.cid('d'))).source_material_id, pg_temp.v('other'), '9. the copy made of the candidate is moved to the video');
select is(public.service_catalog_video_r2_resolve_current(pg_temp.v('feed-three'), null)->>'state', 'ready', '9. and the round can link it at once');
select lives_ok($$select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-three'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('other'),'sourceVersion',pg_temp.cid('d'))),null)$$,
 '9. which the round''s confirmation finds by the video');

select * from finish();
rollback;
