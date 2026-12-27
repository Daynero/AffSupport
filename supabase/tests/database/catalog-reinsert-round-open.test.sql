begin;
select plan(28);

-- 088 (20270120300000, S4): the settle opens a round-lane catalog's round itself once the copy of
-- the new content is ready and no round is open — «Update now» (`run_team_catalog_update_now`)
-- for the person who accepted, once it really opened (`roundAskedAt`). A refusal is asked again;
-- an open round is waited for; the publication lane never takes this path; nobody stays signed in.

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

create function pg_temp.earlier(p_candidate uuid) returns void language sql as $$
  update private.catalog_reinsert_candidates set accepted_at = accepted_at - interval '1 hour' where id = p_candidate;
  update private.catalog_video_r2_uses set confirmed_at = confirmed_at - interval '1 hour' where team_id = pg_temp.team() $$;
create function pg_temp.accept_as(p_actor uuid, p_candidate uuid) returns jsonb language sql as $$
  select public.service_accept_catalog_reinsert(pg_temp.team(), p_actor, p_candidate, 'Before.mp4') $$;
create function pg_temp.due(p_catalog uuid) returns timestamptz language sql as $$
  select round_due_at from public.team_catalog_updater_items where catalog_material_id = p_catalog $$;
create function pg_temp.asked(p_candidate uuid, p_catalog uuid) returns boolean language sql as $$
  select (t ? 'roundAskedAt') from jsonb_array_elements((pg_temp.candidate(p_candidate)).targets) t
   where (t->>'catalogId')::uuid = p_catalog $$;
-- One video with one catalog and an accepted candidate, its copy not made yet.
create function pg_temp.accepted(p_label text, p_old text, p_new text, p_publication boolean, p_actor uuid) returns uuid language plpgsql as $$
declare v_cand uuid;
begin
  insert into seen select p_label, pg_temp.upload(p_label||'-video-key-0001', pg_temp.cid(p_old), 1000, p_label||'.mp4');
  perform pg_temp.catalog(p_label||'-feed', pg_temp.v(p_label), p_publication);
  perform pg_temp.ready(pg_temp.cid(p_old));
  if p_publication then
    update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v(p_label||'-feed');
  end if;
  perform pg_temp.run(p_label||'-run', pg_temp.v(p_label), pg_temp.cid(p_new), 1200, p_label||' (reinsert).mp4');
  v_cand := pg_temp.register(p_label||'-run', pg_temp.v(p_label), pg_temp.v(p_label||'-feed'));
  insert into seen values (p_label||'-c', jsonb_build_object('id', v_cand));
  perform pg_temp.accept_as(p_actor, v_cand);
  perform pg_temp.earlier(v_cand);
  return v_cand;
end $$;

-- (1, 2) A catalog with no schedule; the page that would open its round is closed.
select ok(pg_temp.accepted('m', 'a', 'b', false, pg_temp.editor()) is not null, 'accepted, the copy not made yet');
select ok((pg_temp.candidate(pg_temp.v('m-c'))).accepted_by = pg_temp.editor(), 'the candidate keeps who accepted');
select public.service_settle_catalog_reinserts(50);
select ok(pg_temp.due(pg_temp.v('m-feed')) is null, '(2) the copy is not ready: no round is opened');
select ok(not pg_temp.asked(pg_temp.v('m-c'), pg_temp.v('m-feed')), '(2) and nothing marked');
select pg_temp.ready(pg_temp.cid('b'));
select is(public.service_settle_catalog_reinserts(50), 0, '(1) the settle runs with the copy ready');
select ok(pg_temp.due(pg_temp.v('m-feed')) is not null, '(1) it opened the catalog''s round');
select is((select trigger_kind||':'||result from public.team_catalog_update_attempts where catalog_material_id=pg_temp.v('m-feed')),
 'manual:running', '(1) as «Update now» opens one');
select is((select updated_by from public.team_catalog_updaters where team_id=pg_temp.team()), pg_temp.editor(),
 '(1) for the person who accepted');
select ok(pg_temp.asked(pg_temp.v('m-c'), pg_temp.v('m-feed')), '(1) the target is marked');
select is(auth.uid(), null, '(5) after the call nobody is signed in');
insert into seen select 'm-due', jsonb_build_object('at', pg_temp.due(pg_temp.v('m-feed')));
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.due(pg_temp.v('m-feed')), (pg_temp.j('m-due')->>'at')::timestamptz, '(1) a second settle does not open another');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('m-feed'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('m'),'sourceVersion',pg_temp.cid('b'))),null);
select is(public.service_settle_catalog_reinserts(50), 1, '(1) the round wrote the feed: applied');
select is((pg_temp.candidate(pg_temp.v('m-c'))).state, 'applied', '(1) applied');

-- (3) A round someone else opened is left alone.
select ok(pg_temp.accepted('o', 'c', 'd', false, pg_temp.editor()) is not null, '(3) accepted');
select pg_temp.ready(pg_temp.cid('d'));
insert into public.team_catalog_updater_items(catalog_material_id, team_id, round_due_at, next_attempt_at)
values (pg_temp.v('o-feed'), pg_temp.team(), now() - interval '5 minutes', now());
select public.service_settle_catalog_reinserts(50);
select is(pg_temp.due(pg_temp.v('o-feed')), now() - interval '5 minutes', '(3) the open round is not touched');
select ok(not pg_temp.asked(pg_temp.v('o-c'), pg_temp.v('o-feed')), '(3) and nothing marked: a later pass opens its own if needed');

-- (4) The person lost the right; another candidate of the same pass still gets its round.
select ok(pg_temp.accepted('l', 'e', 'f', false, pg_temp.editor()) is not null, '(4) accepted by the editor');
select ok(pg_temp.accepted('k', '1', '2', false, pg_temp.owner()) is not null, '(4) another accepted by the owner');
select pg_temp.ready(pg_temp.cid('f'));
select pg_temp.ready(pg_temp.cid('2'));
update public.team_members set base_role='viewer' where team_id=pg_temp.team() and user_id=pg_temp.editor();
select lives_ok($$select public.service_settle_catalog_reinserts(50)$$, '(4) the settle does not fail');
select ok(pg_temp.due(pg_temp.v('l-feed')) is null, '(4) no round for a person without the right');
select ok(not pg_temp.asked(pg_temp.v('l-c'), pg_temp.v('l-feed')), '(4) no mark: it is asked again next minute');
select ok(pg_temp.due(pg_temp.v('k-feed')) is not null, '(4) the owner''s candidate in the same pass has its round');
select ok(pg_temp.asked(pg_temp.v('k-c'), pg_temp.v('k-feed')), '(4) marked');
select is(auth.uid(), null, '(5) the pass leaves no identity behind');
select is((pg_temp.candidate(pg_temp.v('l-c'))).state, 'accepted', '(4) the refused candidate is still accepted');

-- (6) The publication lane does not open rounds.
update public.team_members set base_role='editor' where team_id=pg_temp.team() and user_id=pg_temp.editor();
select ok(pg_temp.accepted('p', '8', '9', true, pg_temp.editor()) is not null, '(6) accepted, publication lane');
select pg_temp.ready(pg_temp.cid('9'));
select public.service_settle_catalog_reinserts(50);
select ok(pg_temp.due(pg_temp.v('p-feed')) is null, '(6) no round is opened for it');
select ok(not pg_temp.asked(pg_temp.v('p-c'), pg_temp.v('p-feed')), '(6) nothing marked');

select * from finish();
rollback;
