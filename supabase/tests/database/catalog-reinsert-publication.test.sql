begin;
select plan(27);

-- 088 (20270120200000): the publication lane, end to end. A catalog of an R2 space with a
-- publication policy is never written by a round (`service_catalog_publication_allows_legacy_write`)
-- and its policy names the video at its content (`space-v1:<content>`): after the change of
-- content that job would stay `blocked SOURCE_CHANGED`. The accept saves the policy again at the
-- new content in its own transaction; the feed's publication lane (claim → context → reserve →
-- dispatch → settle, as catalog-space-scheduled-publication.test.sql drives it) publishes the new
-- copy; the R2 writer confirms no copy, so the settle does, and the old copy retires.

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
create function pg_temp.worker() returns uuid language sql as $$ select '08820000-0000-4000-8000-0000000000f1'::uuid $$;
create function pg_temp.job() returns private.catalog_video_publication_jobs language sql as $$
  select * from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.v('feed') order by revision desc limit 1 $$;
create function pg_temp.policy() returns private.catalog_video_publication_policies language sql as $$
  select * from private.catalog_video_publication_policies where catalog_material_id=pg_temp.v('feed') $$;
-- The feed's publication lane, as the catalog-updater's space publication runs it.
create function pg_temp.publish() returns text language plpgsql as $$
declare ctx jsonb; fence uuid;
begin
  perform public.service_claim_space_catalog_publication_jobs(pg_temp.worker(), 3);
  ctx := public.service_space_catalog_publication_context((pg_temp.job()).id, pg_temp.worker());
  insert into seen values ('context', ctx);
  if ctx->>'state' <> 'ready' then return ctx->>'state'; end if;
  fence := public.service_reserve_catalog_publication((pg_temp.job()).id, pg_temp.worker());
  perform public.service_dispatch_catalog_publication((pg_temp.job()).id, pg_temp.worker(), fence);
  perform public.service_settle_catalog_publication((pg_temp.job()).id, pg_temp.worker(), fence, 'verified', '"etag-'||(pg_temp.job()).revision||'"');
  return (pg_temp.job()).state;
end $$;

insert into seen select 'clip', pg_temp.upload('clip-key-0000000001', pg_temp.cid('a'), 1000, 'Clip.mp4');
select pg_temp.catalog('feed', pg_temp.v('clip'), true);
select is((pg_temp.policy()).mode||':'||(pg_temp.job()).state, 'scheduled:waiting', 'the catalog publishes its video later, through its policy');
select is(pg_temp.publish(), 'waiting', 'its first publication waits for the copy');
select pg_temp.ready(pg_temp.cid('a'));
select is(pg_temp.publish(), 'published', 'and is published');
select is(pg_temp.used(pg_temp.v('feed')), pg_temp.cid('a'), 'the catalog uses the copy of its video');
insert into seen select 'revision', to_jsonb((pg_temp.policy()).revision);

-- A candidate in the publication lane --------------------------------------------------------------
select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed')));
select is(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'catalogs',
 jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('feed'), 'lane', 'publication', 'blocker', null, 'swap', null)),
 'the catalog is read in the publication lane');
insert into seen select 'accepted', pg_temp.accept(pg_temp.v('c1'));
select is(pg_temp.j('accepted')->'lanes', jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('feed'), 'lane', 'publication')),
 'accept answers the publication lane');

-- 6. The policy is saved again at the new content ------------------------------------------------
select is((pg_temp.policy()).revision, (pg_temp.j('revision')#>>'{}')::bigint + 1, 'the policy has a new revision');
select is(private.catalog_publication_target_json((pg_temp.policy()).target_id),
 jsonb_build_object('kind','source','materialId',pg_temp.v('clip'),'sourceVersion','space-v1:'||pg_temp.cid('b')),
 'its target is the same video at the new content');
select is((pg_temp.policy()).mode, 'immediate', 'published at once');
select is((pg_temp.job()).state||':'||(pg_temp.job()).revision, 'waiting:'||(pg_temp.policy()).revision, 'its job waits');
select is((pg_temp.job()).command_id, ((pg_temp.candidate(pg_temp.v('c1'))).targets->0->>'requestId')::uuid, 'under the candidate''s request');
select ok(private.catalog_publication_source_matches(pg_temp.v('clip'), pg_temp.team(), 'space-v1:'||pg_temp.cid('b')),
 'the target matches the video as it is now');
select is(pg_temp.used(pg_temp.v('feed')), pg_temp.cid('a'), 'the catalog still uses the old copy');

-- A person holds the publication and lets it go again, at the same target: the candidate follows.
select public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(), gen_random_uuid(), pg_temp.v('feed'),
  (pg_temp.policy()).revision, 'held', null, null, private.catalog_publication_target_json((pg_temp.policy()).target_id));
select public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(), gen_random_uuid(), pg_temp.v('feed'),
  (pg_temp.policy()).revision, 'immediate', null, null, private.catalog_publication_target_json((pg_temp.policy()).target_id));
select is((pg_temp.job()).state||':'||(pg_temp.policy()).revision, 'waiting:'||((pg_temp.j('revision')#>>'{}')::bigint + 3),
 'a person''s hold and release make a new job at the same target');

-- The lane publishes the new copy --------------------------------------------------------------
select is(pg_temp.publish(), 'waiting', 'the context waits while the new copy is made');
select isnt(pg_temp.j('context')->>'state', 'blocked', 'and is not blocked');
select is(public.service_settle_catalog_reinserts(50), 0, 'the settle waits for the publication');
select pg_temp.ready(pg_temp.cid('b'));
select is(pg_temp.publish(), 'published', 'once ready, the new copy is published');
select is(pg_temp.j('context')->'sources'->0->>'url', 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key,
 'the feed is written with the new copy''s address');
select is(pg_temp.j('context')->'sources'->0->>'sourceVersion', pg_temp.cid('b'), 'of the new content');
select is(pg_temp.used(pg_temp.v('feed')), pg_temp.cid('a'), 'the R2 writer confirms no use by itself');

-- The settle confirms it ---------------------------------------------------------------------------
select is(public.service_settle_catalog_reinserts(50), 1, 'the settle finishes the candidate');
select is(pg_temp.used(pg_temp.v('feed')), pg_temp.cid('b'), 'the catalog uses the new copy');
select is((pg_temp.copy_of(pg_temp.cid('a'))).state||':'||(pg_temp.copy_of(pg_temp.cid('a'))).retire_reason, 'retiring:replaced',
 'the old copy retires after the usual grace');
select is((pg_temp.candidate(pg_temp.v('c1'))).state, 'applied', 'the candidate is applied');
select is(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip')])->'videos'->0->'candidate'->>'state',
 'applied', 'and read as applied');
select is(private.catalog_video_r2_reconcile(pg_temp.v('feed'), true), 'none', 'the reconcile lane has nothing to republish');

select * from finish();
rollback;
