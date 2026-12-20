begin;
select plan(39);

-- 088 (20270120300000): catalogs that re-stitch, and the settle. A spare made ahead no longer
-- refuses the accept, it is set aside (S5); a catalog is done when a round after the accept has
-- written it, whatever it links — the video, a spare, a set (S3); a set a round made keeps its
-- uses until then (S2); a publication target is confirmed once (S1); the settle's limit is not
-- held by the stuck and an accepted candidate lapses after a day (S3); only the inserts tool's
-- run is a candidate (S6).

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

-- The accept ran in an earlier transaction than the rounds that follow it: everything written
-- so far happened an hour ago (a test runs in one transaction, where now() never moves).
create function pg_temp.earlier(p_candidate uuid) returns void language sql as $$
  update private.catalog_reinsert_candidates set accepted_at = accepted_at - interval '1 hour' where id = p_candidate;
  update private.catalog_video_r2_uses set confirmed_at = confirmed_at - interval '1 hour' where team_id = pg_temp.team() $$;
create function pg_temp.copy_row(p_material uuid, p_content text, p_bytes bigint) returns uuid language sql as $$
  insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at)
  values (pg_temp.team(),p_material,p_content,p_bytes,5242880,'ready',now()) returning id $$;
create function pg_temp.uses(p_catalog uuid) returns integer language sql as $$
  select count(*)::integer from private.catalog_video_r2_uses where catalog_material_id = p_catalog $$;

-- S5 + S3. A catalog re-stitched on schedule has a spare made ahead (of the old content) and a
-- queued job: the accept goes through, the spare is set aside, the job is left for the next round.
insert into seen select 'clip', pg_temp.upload('clip-key-0000000001', pg_temp.cid('a'), 1000, 'Clip.mp4');
select pg_temp.catalog('feed-spare', pg_temp.v('clip'), false);
select pg_temp.ready(pg_temp.cid('a'));
insert into seen select 'spare', pg_temp.upload('spare-key-00000001', pg_temp.cid('5'), 900, 'Clip spare.mp4');
select pg_temp.copy_row(pg_temp.v('spare'), pg_temp.cid('5'), 900);
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('feed-spare'),pg_temp.v('spare'),(pg_temp.copy_of(pg_temp.cid('5'))).id,pg_temp.team());
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('spare'),pg_temp.v('feed-spare'),pg_temp.team(),'spare','space-spare',
  'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('5'))).object_key);
insert into private.catalog_restitch_jobs(catalog_material_id,team_id) values (pg_temp.v('feed-spare'),pg_temp.team());
select ok(private.catalog_has_linkable_spare(pg_temp.v('feed-spare')), 'before: the catalog has a linkable spare');

select pg_temp.run('run1', pg_temp.v('clip'), pg_temp.cid('b'), 1200, 'Clip (reinsert).mp4');
insert into seen select 'c1', jsonb_build_object('id', pg_temp.register('run1', pg_temp.v('clip'), pg_temp.v('feed-spare')));
select is((select e->>'blocker' from jsonb_array_elements(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(),
  array[pg_temp.v('clip')])->'videos'->0->'catalogs') e), null, 'S5. a spare made ahead is no blocker');
insert into seen select 'a1', pg_temp.accept(pg_temp.v('c1'));
select is(pg_temp.j('a1')->>'state', 'accepted', 'S5. the accept of a catalog with a spare goes through');
select is((select role from public.team_catalog_restitch_copies where material_id=pg_temp.v('spare')), 'retired',
 'S5. the spare of the old content is set aside as queue_restitch_jobs sets an unusable one aside');
select ok((select next_delete_at is not null and retired_at is not null from public.team_catalog_restitch_copies where material_id=pg_temp.v('spare')),
 'S5. and given to the usual clean-up');
select is((select state from private.catalog_restitch_jobs where catalog_material_id=pg_temp.v('feed-spare')), 'queued',
 'S5. the queued job stays: when leased it reads the new content');
select ok(not private.catalog_has_linkable_spare(pg_temp.v('feed-spare')), 'S5. no spare of the old content can reach the feed');
select is((public.service_catalog_video_r2_resolve_current(pg_temp.v('feed-spare'), null)->>'sourceMaterialId')::uuid, pg_temp.v('clip'),
 'S5. the round resolves the video itself');
select pg_temp.ready(pg_temp.cid('b'));
select pg_temp.earlier(pg_temp.v('c1'));
select is(public.service_settle_catalog_reinserts(50), 0, 'S3. not applied before a round writes the catalog');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-spare'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('clip'),'sourceVersion',pg_temp.cid('b'))),null);
select is(public.service_settle_catalog_reinserts(50), 1, 'S5. the round brings it to applied');
select is((pg_temp.candidate(pg_temp.v('c1'))).state, 'applied', 'S5. applied');
select is((pg_temp.copy_of(pg_temp.cid('5'))).state, 'retiring', 'S5. the old spare''s copy leaves with the round');

-- S3. A round after accept takes a spare made from the new content: the catalog uses the spare,
-- not the video — still done.
insert into seen select 'clip2', pg_temp.upload('clip2-key-000000001', pg_temp.cid('c'), 1000, 'Clip two.mp4');
select pg_temp.catalog('feed-takes', pg_temp.v('clip2'), false);
select pg_temp.ready(pg_temp.cid('c'));
select pg_temp.run('run2', pg_temp.v('clip2'), pg_temp.cid('d'), 1200, 'Clip two (reinsert).mp4');
insert into seen select 'c2', jsonb_build_object('id', pg_temp.register('run2', pg_temp.v('clip2'), pg_temp.v('feed-takes')));
select is(pg_temp.accept(pg_temp.v('c2'))->>'state', 'accepted', 'S3. accepted');
select pg_temp.ready(pg_temp.cid('d'));
select pg_temp.earlier(pg_temp.v('c2'));
insert into seen select 'spare2', pg_temp.upload('spare2-key-0000001', pg_temp.cid('7'), 900, 'Clip two spare.mp4');
select pg_temp.copy_row(pg_temp.v('spare2'), pg_temp.cid('7'), 900);
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('spare2'),pg_temp.v('feed-takes'),pg_temp.team(),'in_use','space-spare2',
  'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('7'))).object_key);
update public.team_product_catalogs set current_video_link='https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('7'))).object_key
 where material_id=pg_temp.v('feed-takes');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-takes'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('spare2'),'sourceVersion',pg_temp.cid('7'))),null);
select ok(not exists(select 1 from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed-takes') and source_material_id=pg_temp.v('clip2')),
 'S3. the round''s confirmation leaves no use of the video itself');
select is(public.service_settle_catalog_reinserts(50), 1, 'S3. a catalog that took a spare of the new content is done');
select is((pg_temp.candidate(pg_temp.v('c2'))).state, 'applied', 'S3. applied, not «accepted» for ever');

-- S2. A catalog shows a set of variations a round made: the accept leaves the set's uses alone (the
-- feed still links them) and the candidate is not applied until a round has written the feed.
insert into seen select 'clip3', pg_temp.upload('clip3-key-000000001', pg_temp.cid('e'), 1000, 'Clip three.mp4');
select pg_temp.catalog('feed-set', pg_temp.v('clip3'), false);
select pg_temp.ready(pg_temp.cid('e'));
insert into seen select 'var1', pg_temp.upload('var1-key-0000000001', pg_temp.cid('1'), 800, 'Clip three v1.mp4');
insert into seen select 'var2', pg_temp.upload('var2-key-0000000001', pg_temp.cid('2'), 800, 'Clip three v2.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,
  catalog_material_id,round_catalog_id,round_segment)
values ('08820000-0000-4000-8000-0000000005e2',pg_temp.team(),pg_temp.editor(),pg_temp.v('clip3'),pg_temp.cid('e'),'{}',repeat('3',64),2,'ready',
  pg_temp.v('feed-set'),pg_temp.v('feed-set'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id) values
 ('08820000-0000-4000-8000-0000000005e2',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('var1')),
 ('08820000-0000-4000-8000-0000000005e2',1,gen_random_uuid(),pg_temp.team(),pg_temp.v('var2'));
select pg_temp.copy_row(pg_temp.v('var1'), pg_temp.cid('1'), 800);
select pg_temp.copy_row(pg_temp.v('var2'), pg_temp.cid('2'), 800);
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-set'),'r2', jsonb_build_array(
 jsonb_build_object('sourceMaterialId',pg_temp.v('var1'),'sourceVersion',pg_temp.cid('1')),
 jsonb_build_object('sourceMaterialId',pg_temp.v('var2'),'sourceVersion',pg_temp.cid('2'))),null);
select pg_temp.run('run3', pg_temp.v('clip3'), pg_temp.cid('f'), 1200, 'Clip three (reinsert).mp4');
insert into seen select 'c3', jsonb_build_object('id', pg_temp.register('run3', pg_temp.v('clip3'), pg_temp.v('feed-set')));
select is(pg_temp.accept(pg_temp.v('c3'))->>'state', 'accepted', 'S2. accepted');
select is((select count(*)::integer from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed-set')
  and source_material_id in (pg_temp.v('var1'), pg_temp.v('var2'))), 2, 'S2. the round set''s uses stay while the feed links them');
select is((pg_temp.copy_of(pg_temp.cid('1'))).state||','||(pg_temp.copy_of(pg_temp.cid('2'))).state, 'ready,ready',
 'S2. their copies do not start retiring');
select is((select state||':'||coalesce(round_catalog_id::text,'-')||':'||coalesce(catalog_material_id::text,'-')
  from private.space_catalog_variant_sets where id='08820000-0000-4000-8000-0000000005e2'), 'canceled:-:-',
 'S2. the set leaves the catalog and its round');
select is((select lifecycle from public.team_materials where id=pg_temp.v('var1')), 'active', 'S2. its files stay');
select pg_temp.ready(pg_temp.cid('f'));
select pg_temp.earlier(pg_temp.v('c3'));
select is(public.service_settle_catalog_reinserts(50), 0, 'S2. not applied while the feed still links the variations');
select is((pg_temp.candidate(pg_temp.v('c3'))).state, 'accepted', 'S2. still accepted');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-set'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('clip3'),'sourceVersion',pg_temp.cid('f'))),null);
select is(public.service_settle_catalog_reinserts(50), 1, 'S2. the round wrote the feed: applied');
select is((pg_temp.copy_of(pg_temp.cid('1'))).state, 'retiring', 'S2. the variations'' copies leave with the round');
select is((select lifecycle from public.team_materials where id=pg_temp.v('var1')), 'trashed', 'S2. and their files go to the trash');

-- S1. A publication catalog is confirmed once: a later re-stitch round of that catalog is not
-- undone by the settle while another catalog of the video keeps the candidate accepted.
insert into seen select 'clip4', pg_temp.upload('clip4-key-000000001', pg_temp.cid('8'), 1000, 'Clip four.mp4');
select pg_temp.catalog('feed-pub', pg_temp.v('clip4'), true);
select pg_temp.catalog('feed-wait', pg_temp.v('clip4'), false);
select pg_temp.ready(pg_temp.cid('8'));
-- feed-wait links a re-stitch of the clip: the accept's use of the video is its only hold on the new copy.
insert into seen select 'restitched-w', pg_temp.upload('restitched-w-key-01', repeat('34',32), 900, 'Clip four restitched w.mp4');
select pg_temp.copy_row(pg_temp.v('restitched-w'), repeat('34',32), 900);
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('restitched-w'),pg_temp.v('feed-wait'),pg_temp.team(),'in_use','space-restitched-w',
  'https://catalog-videos.test/'||(pg_temp.copy_of(repeat('34',32))).object_key);
update public.team_product_catalogs set current_video_link='https://catalog-videos.test/'||(pg_temp.copy_of(repeat('34',32))).object_key
 where material_id=pg_temp.v('feed-wait');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-wait'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('restitched-w'),'sourceVersion',repeat('34',32))),null);
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('feed-pub');
select pg_temp.run('run4', pg_temp.v('clip4'), pg_temp.cid('9'), 1200, 'Clip four (reinsert).mp4');
insert into seen select 'c4', jsonb_build_object('id', pg_temp.register('run4', pg_temp.v('clip4'), pg_temp.v('feed-pub')));
select is(pg_temp.accept(pg_temp.v('c4'))->>'state', 'accepted', 'S1. accepted');
update private.catalog_video_publication_jobs set state='published', verified_at=now()
 where catalog_material_id=pg_temp.v('feed-pub') and state='waiting';
select pg_temp.ready(pg_temp.cid('9'));
select pg_temp.earlier(pg_temp.v('c4'));
select is(public.service_settle_catalog_reinserts(50), 0, 'S1. feed-wait keeps the candidate accepted');
select ok((select (t->>'confirmedAt') is not null from jsonb_array_elements((pg_temp.candidate(pg_temp.v('c4'))).targets) t
  where (t->>'catalogId')::uuid=pg_temp.v('feed-pub')), 'S1. the publication target is marked confirmed');
-- A person's re-stitch round of feed-pub links a re-stitch of the new content.
insert into seen select 'restitched4', pg_temp.upload('restitched4-key-01', pg_temp.cid('0'), 900, 'Clip four restitched.mp4');
select pg_temp.copy_row(pg_temp.v('restitched4'), pg_temp.cid('0'), 900);
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed-pub'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('restitched4'),'sourceVersion',pg_temp.cid('0'))),null);
select is(public.service_settle_catalog_reinserts(50), 0, 'S1. still waiting for feed-wait');
select ok(exists(select 1 from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed-pub')
  and source_material_id=pg_temp.v('restitched4')), 'S1. the settle did not take back the re-stitch the feed links');
select is((pg_temp.copy_of(pg_temp.cid('0'))).state, 'ready', 'S1. its copy is not retiring');

-- S3. The limit is not held by the stuck: each settle takes the ones it looked at longest ago.
insert into seen select 'clip5', pg_temp.upload('clip5-key-000000001', pg_temp.cid('4'), 1000, 'Clip five.mp4');
select pg_temp.catalog('feed-five', pg_temp.v('clip5'), false);
select pg_temp.ready(pg_temp.cid('4'));
select pg_temp.run('run5', pg_temp.v('clip5'), pg_temp.cid('3'), 1200, 'Clip five (reinsert).mp4');
insert into seen select 'c5', jsonb_build_object('id', pg_temp.register('run5', pg_temp.v('clip5'), pg_temp.v('feed-five')));
select pg_temp.accept(pg_temp.v('c5'));
update private.catalog_reinsert_candidates set updated_at = now() - interval '2 hours' where id = pg_temp.v('c4');
update private.catalog_reinsert_candidates set updated_at = now() - interval '3 hours' where id = pg_temp.v('c5');
select public.service_settle_catalog_reinserts(1);
select public.service_settle_catalog_reinserts(1);
select ok((select bool_and(updated_at > now() - interval '1 minute') from private.catalog_reinsert_candidates where id in (pg_temp.v('c4'), pg_temp.v('c5'))),
 'S3. two settles of one each looked at both stuck candidates');

-- S3. An accepted candidate older than a day lapses: not accepted for ever, no longer read as
-- the video's candidate, and a new one may be made.
update private.catalog_reinsert_candidates set accepted_at = now() - interval '25 hours' where id = pg_temp.v('c4');
select public.service_settle_catalog_reinserts(50);
select is((pg_temp.candidate(pg_temp.v('c4'))).state, 'lapsed', 'S3. a day later the candidate lapses');
select ok((pg_temp.candidate(pg_temp.v('c4'))).closed_at is not null, 'S3. closed');
select is(public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('clip4')])->'videos'->0->'candidate',
 'null'::jsonb, 'S3. read no longer shows it as replacing');
select pg_temp.run('run6', pg_temp.v('clip4'), pg_temp.cid('6'), 1300, 'Clip four (reinsert 2).mp4');
select lives_ok($$select pg_temp.register('run6', pg_temp.v('clip4'), pg_temp.v('feed-pub'))$$, 'S3. a new candidate of the video may be made');

-- S6. Only a run of the inserts tool becomes a candidate; the content the run read is kept when known.
insert into seen select 'clip6', pg_temp.upload('clip6-key-000000001', repeat('ab',32), 1000, 'Clip six.mp4');
select pg_temp.catalog('feed-six', pg_temp.v('clip6'), false);
select pg_temp.run('run7', pg_temp.v('clip6'), repeat('cd',32), 1300, 'Clip six (compressed).mp4', 'succeeded', 'compress');
select throws_ok($$select pg_temp.register('run7', pg_temp.v('clip6'), pg_temp.v('feed-six'))$$, 'NOT_FOUND',
 'S6. a compression of the video is not a candidate');
select pg_temp.run('run8', pg_temp.v('clip6'), repeat('ef',32), 1300, 'Clip six (reinsert).mp4');
update private.team_operation_intents set expected_source_version = repeat('12',32) where operation_id = pg_temp.op('run8');
select is((pg_temp.candidate(pg_temp.register('run8', pg_temp.v('clip6'), pg_temp.v('feed-six')))).source_content_id, repeat('12',32),
 'S6. the content bound at the run''s start, when the run holds one');

select * from finish();
rollback;
