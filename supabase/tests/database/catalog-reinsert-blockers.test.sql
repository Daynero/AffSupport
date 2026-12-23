begin;
select plan(33);

-- 088 (20270120200000): what stops an accept (7). Each blocker of the video or of any of its
-- catalogs refuses the whole accept with the list, before anything is written: the video keeps its
-- content, the candidate stays open with its file, no copy is planned, no policy is saved. Then
-- SOURCE_CHANGED and a candidate file a catalog already uses.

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
-- Everything an accept would change, in one value.
create function pg_temp.state() returns jsonb language sql as $$
  select jsonb_build_object(
    'content', pg_temp.content_of(pg_temp.v('clip')),
    'made', (select lifecycle||':'||pg_temp.content_of(id) from public.team_materials where id=pg_temp.made('run1')),
    'candidate', (pg_temp.candidate(pg_temp.v('c1'))).state,
    'copies', (select count(*) from private.catalog_video_r2_copies where team_id=pg_temp.team()),
    'policies', (select coalesce(sum(revision),0) from private.catalog_video_publication_policies where team_id=pg_temp.team()),
    'sets', (select count(*) from private.space_catalog_variant_sets where team_id=pg_temp.team() and state<>'canceled'),
    'links', (select string_agg(coalesce(current_video_link,'-'), ',' order by material_id) from public.team_product_catalogs where team_id=pg_temp.team())) $$;
create function pg_temp.refused(p_blocker text, p_catalog uuid) returns boolean language plpgsql as $$
declare before jsonb := pg_temp.state(); answer jsonb := pg_temp.accept(pg_temp.v('c1'));
begin
  return answer->>'state' = 'blocked'
    and answer->'blockers' @> jsonb_build_array(jsonb_build_object('catalogId', p_catalog, 'blocker', p_blocker))
    and pg_temp.state() = before;
end $$;

insert into seen select 'clip', pg_temp.upload('clip-key-0000000001', pg_temp.cid('a'), 1000, 'Clip.mp4');
select pg_temp.catalog('feed-round', pg_temp.v('clip'), false);
select pg_temp.catalog('feed-later', pg_temp.v('clip'), true);
select pg_temp.ready(pg_temp.cid('a'));
select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed-round')));

-- publication: feed-later's first publication is still under way.
select ok(pg_temp.refused('publication', pg_temp.v('feed-later')), 'a publication under way refuses, nothing changes');
select is((select e->>'blocker' from jsonb_array_elements(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(),
  array[pg_temp.v('clip')])->'videos'->0->'catalogs') e where (e->>'catalogId')::uuid=pg_temp.v('feed-later')), 'publication',
 'and read names it on its catalog');
select is((select e->>'blocker' from jsonb_array_elements(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(),
  array[pg_temp.v('clip')])->'videos'->0->'catalogs') e where (e->>'catalogId')::uuid=pg_temp.v('feed-round')), null,
 'the other catalog has none');
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('feed-later');
update private.catalog_video_publication_policies set mode='held', due_at=null, time_zone=null where catalog_material_id=pg_temp.v('feed-later');
select ok(pg_temp.refused('publication', pg_temp.v('feed-later')), 'a held publication refuses');
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.v('feed-later');

-- creating: a catalog is being made from the video.
insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
values (pg_temp.team(),pg_temp.v('clip'),pg_temp.editor(),'reinsert-creating-1',repeat('0',64),'{}',90,'planning');
select ok(pg_temp.refused('creating', null), 'a creation from the video refuses');
-- 20270214100000: one nobody has touched for a day was given up, and holds the video no more.
update private.catalog_generation_intents set state='interrupted', lease_expires_at=null, updated_at=now()-interval '25 hours'
 where request_key='reinsert-creating-1';
select is((select count(*) from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('clip')) target where target.blocker='creating'), 0::bigint,
 'a creation given up a day ago does not');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_intent_id)
select gen_random_uuid(),pg_temp.team(),pg_temp.editor(),pg_temp.v('clip'),pg_temp.cid('a'),'{}',repeat('3',64),1,'preparing',intent.id
 from private.catalog_generation_intents intent where intent.request_key='reinsert-creating-1';
select is((select count(*) from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('clip')) target where target.blocker='creating'), 1::bigint,
 'one whose videos still wait for a computer does');
delete from private.space_catalog_variant_sets where settings_digest=repeat('3',64);
update private.catalog_generation_intents set lease_expires_at=now()+interval '5 minutes' where request_key='reinsert-creating-1';
select is((select count(*) from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('clip')) target where target.blocker='creating'), 1::bigint,
 'one somebody holds now does, however old its last step');
update private.catalog_generation_intents set state='canceled' where request_key='reinsert-creating-1';

-- restitch: variations of the video in the making; a catalog's re-stitch being made now. A spare
-- made ahead is no blocker (20270120300000): the accept sets it aside.
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state)
values (gen_random_uuid(),pg_temp.team(),pg_temp.editor(),pg_temp.v('clip'),pg_temp.cid('a'),'{}',repeat('2',64),1,'preparing');
select ok(pg_temp.refused('restitch', null), 'variations of the video in the making refuse');
delete from private.space_catalog_variant_sets where settings_digest=repeat('2',64);
insert into seen select 'spare', pg_temp.upload('spare-key-00000001', pg_temp.cid('5'), 900, 'Clip spare.mp4');
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('spare'),pg_temp.v('feed-round'),pg_temp.team(),'spare','space-spare','https://catalog-videos.test/v/spare.mp4');
select is((select e->>'blocker' from jsonb_array_elements(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(),
  array[pg_temp.v('clip')])->'videos'->0->'catalogs') e where (e->>'catalogId')::uuid=pg_temp.v('feed-round')), null,
 'a spare made ahead does not refuse');
delete from public.team_catalog_restitch_copies where material_id=pg_temp.v('spare');
insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state,lease_owner,lease_token_hash,lease_expires_at)
values (pg_temp.v('feed-round'),pg_temp.team(),'leased',pg_temp.editor(),'\x00',now()+interval '5 minutes');
select ok(pg_temp.refused('restitch', pg_temp.v('feed-round')), 'a re-stitch job under a live lease refuses');
update private.catalog_restitch_jobs set lease_expires_at=now()-interval '1 minute' where catalog_material_id=pg_temp.v('feed-round');
select is((select e->>'blocker' from jsonb_array_elements(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(),
  array[pg_temp.v('clip')])->'videos'->0->'catalogs') e where (e->>'catalogId')::uuid=pg_temp.v('feed-round')), null,
 'a lapsed lease does not (its output would be recorded as retired)');
delete from private.catalog_restitch_jobs where catalog_material_id=pg_temp.v('feed-round');
insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)
values ('08820000-0000-4000-8000-0000000007e1',pg_temp.team(),pg_temp.editor(),'process','running',pg_temp.v('clip'),'reinsert-restitch-1','reinsert-restitch-1');
insert into private.catalog_restitch_operations(operation_id,catalog_material_id,team_id)
values ('08820000-0000-4000-8000-0000000007e1',pg_temp.v('feed-round'),pg_temp.team());
select ok(pg_temp.refused('restitch', pg_temp.v('feed-round')), 'a re-stitch run of the catalog in progress refuses');
update public.team_operations set state='canceled', finished_at=now() where id='08820000-0000-4000-8000-0000000007e1';

-- renaming
insert into private.catalog_rename_requests(team_id,material_id,actor_id,request_key,request,old_name,new_name,material_version,impact_version,drive_file_id,parent_folder_id)
values (pg_temp.team(),pg_temp.v('feed-round'),pg_temp.editor(),gen_random_uuid(),'{}','a','b','1','1','-','-');
select ok(pg_temp.refused('renaming', pg_temp.v('feed-round')), 'a rename under way refuses');
update private.catalog_rename_requests set state='confirmed' where material_id=pg_temp.v('feed-round');

-- several_creatives
update public.team_product_catalogs set settings_snapshot = jsonb_build_object('_catalogCreatives', jsonb_build_array(
  jsonb_build_object('materialId', pg_temp.v('clip')), jsonb_build_object('materialId', pg_temp.v('spare'))))
 where material_id=pg_temp.v('feed-round');
select ok(pg_temp.refused('several_creatives', pg_temp.v('feed-round')), 'a catalog of several creatives refuses');
update public.team_product_catalogs set settings_snapshot='{}' where material_id=pg_temp.v('feed-round');

-- updating: an operation on the catalog, a swap being written.
insert into public.team_operations(team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)
values (pg_temp.team(),pg_temp.editor(),'process','running',pg_temp.v('feed-round'),'reinsert-updating-1','reinsert-updating-1');
select ok(pg_temp.refused('updating', pg_temp.v('feed-round')), 'an operation on the catalog refuses');
update public.team_operations set state='canceled', finished_at=now() where idempotency_key='reinsert-updating-1';
insert into private.catalog_r2_slot_swaps(id,catalog_material_id,team_id,segments) values (gen_random_uuid(),pg_temp.v('feed-round'),pg_temp.team(),'[]');
select ok(pg_temp.refused('updating', pg_temp.v('feed-round')), 'a round''s swap being written refuses');
delete from private.catalog_r2_slot_swaps where catalog_material_id=pg_temp.v('feed-round');

-- Several at once: all are listed.
insert into private.catalog_rename_requests(team_id,material_id,actor_id,request_key,request,old_name,new_name,material_version,impact_version,drive_file_id,parent_folder_id)
values (pg_temp.team(),pg_temp.v('feed-later'),pg_temp.editor(),gen_random_uuid(),'{}','a','b','1','1','-','-');
insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
values (pg_temp.team(),pg_temp.v('clip'),pg_temp.editor(),'reinsert-creating-2',repeat('0',64),'{}',91,'planning');
select is(pg_temp.accept(pg_temp.v('c1'))->'blockers', jsonb_build_array(
  jsonb_build_object('catalogId', null, 'blocker', 'creating'),
  jsonb_build_object('catalogId', pg_temp.v('feed-later'), 'blocker', 'renaming')), 'every blocker is listed');
update private.catalog_rename_requests set state='confirmed' where material_id=pg_temp.v('feed-later');
update private.catalog_generation_intents set state='canceled' where request_key='reinsert-creating-2';

-- SOURCE_CHANGED: the video is not what the run started from.
update private.catalog_reinsert_candidates set source_content_id=pg_temp.cid('f') where id=pg_temp.v('c1');
select throws_ok($$select pg_temp.accept(pg_temp.v('c1'))$$, 'SOURCE_CHANGED', 'a video changed since the run started refuses');
update private.catalog_reinsert_candidates set source_content_id=pg_temp.cid('a') where id=pg_temp.v('c1');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('a'), 'nothing changed');

-- A candidate file a catalog already uses is not taken (it would leave that catalog).
insert into seen select 'feed-of-made', jsonb_build_object('id', pg_temp.catalog('feed-of-made', pg_temp.made('run1'), false));
select throws_ok($$select pg_temp.accept(pg_temp.v('c1'))$$, 'WRONG_STATE', 'a candidate in a catalog of its own is refused');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('feed-of-made');
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed-of-made');

-- The space's copy of the new content is recorded on a third file (the same bytes held twice): X
-- could never confirm it.
-- (The candidate's own catalog above planned that copy, on the candidate.)
update private.catalog_video_r2_copies set source_material_id=pg_temp.v('spare') where team_id=pg_temp.team() and source_version=pg_temp.cid('b');
select throws_ok($$select pg_temp.accept(pg_temp.v('c1'))$$, 'WRONG_STATE', 'a copy of the new content that is a third file''s refuses');
update private.catalog_video_r2_copies set source_material_id=pg_temp.made('run1') where team_id=pg_temp.team() and source_version=pg_temp.cid('b');

-- Nothing in the way: both lanes at once ----------------------------------------------------------
insert into seen select 'accepted', pg_temp.accept(pg_temp.v('c1'));
select is(pg_temp.j('accepted')->>'state', 'accepted', 'with every blocker gone the accept goes through');
select is((select jsonb_object_agg(e->>'catalogId', e->>'lane') from jsonb_array_elements(pg_temp.j('accepted')->'lanes') e),
 jsonb_build_object(pg_temp.v('feed-round'), 'round', pg_temp.v('feed-later'), 'publication'), 'each catalog in its lane');
select is(pg_temp.content_of(pg_temp.v('clip')), pg_temp.cid('b'), 'the video has the new content');
select is((select count(*)::integer from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.v('feed-later') and state='waiting'), 1,
 'the publication catalog waits to publish it');
select is((select current_video_link from public.team_product_catalogs where material_id=pg_temp.v('feed-round')),
 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key, 'the round catalog names the new copy as its video');

-- A blocker after accept does not undo it; the accepted candidate blocks a second one.
select pg_temp.run('run2', pg_temp.v('clip'), pg_temp.cid('c'), 1100, 'Clip (reinsert 2).mp4');
select throws_ok($$select pg_temp.register('run2', pg_temp.v('clip'), pg_temp.v('feed-round'))$$, 'WRONG_STATE',
 'no new candidate while one is accepted and not applied');
select throws_ok($$select public.service_decline_catalog_reinsert(pg_temp.team(), pg_temp.editor(), pg_temp.v('c1'))$$, 'WRONG_STATE',
 'an accepted candidate cannot be declined');

-- The check reads only what it names.
select ok(strpos(pg_get_functiondef('private.catalog_reinsert_targets(uuid,uuid)'::regprocedure), 'insert into') = 0
 and strpos(pg_get_functiondef('private.catalog_reinsert_targets(uuid,uuid)'::regprocedure), 'update ') = 0
 and (select provolatile from pg_proc where oid='private.catalog_reinsert_targets(uuid,uuid)'::regprocedure) = 's',
 'the blocker check is a stable read');
select is(public.service_settle_catalog_reinserts(50), 0, 'the settle waits for both lanes');
select throws_ok($$select public.service_settle_catalog_reinserts(0)$$, 'INVALID_INPUT', 'the settle takes a bounded batch');
select ok(exists(select 1 from cron.job where jobname='soty-catalog-reinsert-settle' and schedule='10 seconds'), 'the settle runs every ten seconds');

select * from finish();
rollback;
