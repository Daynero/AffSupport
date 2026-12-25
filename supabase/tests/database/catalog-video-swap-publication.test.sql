begin;
select plan(56);

-- 088 (20270125100000): a swap in the publication lane. The accept saves the catalog's publication
-- again at Y (a new job waits); the settle confirms the use of Y's copy once the job has published
-- it, and lets go of a swap whose publication a person pointed elsewhere.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08830000-0000-4000-8000-000000000001','authenticated','authenticated','swap-owner@test.invalid','{}','{}'),
 ('08830000-0000-4000-8000-000000000002','authenticated','authenticated','swap-editor@test.invalid','{}','{}'),
 ('08830000-0000-4000-8000-000000000003','authenticated','authenticated','swap-viewer@test.invalid','{}','{}'),
 ('08830000-0000-4000-8000-000000000004','authenticated','authenticated','swap-noprocess@test.invalid','{}','{}'),
 ('08830000-0000-4000-8000-000000000005','authenticated','authenticated','swap-noedit@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('08830000-0000-4000-8000-000000000001',200000),
 ('08830000-0000-4000-8000-000000000002',200000);
update private.catalog_video_r2_config set enabled=true, policy_confirmed_at=now(), public_origin='https://catalog-videos.test';

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '08830000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '08830000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.viewer() returns uuid language sql as $$ select '08830000-0000-4000-8000-000000000003'::uuid $$;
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

create function pg_temp.noprocess() returns uuid language sql as $$ select '08830000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.noedit() returns uuid language sql as $$ select '08830000-0000-4000-8000-000000000005'::uuid $$;
-- The accept ran earlier than the rounds that follow it: everything written so far happened an
-- hour ago (a test runs in one transaction, where now() never moves).
create function pg_temp.earlier_swap(p_catalog uuid) returns void language sql as $$
  update private.catalog_video_swaps set accepted_at = accepted_at - interval '1 hour' where catalog_material_id = p_catalog and state = 'accepted';
  update private.catalog_video_r2_uses set confirmed_at = confirmed_at - interval '1 hour' where team_id = pg_temp.team() $$;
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
create function pg_temp.has_use(p_catalog uuid, p_source uuid) returns boolean language sql as $$
  select exists (select 1 from private.catalog_video_r2_uses where catalog_material_id = p_catalog and source_material_id = p_source) $$;
-- Everything a swap writes, in one value: a refusal must leave it as it was.
create function pg_temp.snap() returns text language sql as $$
  select md5(jsonb_build_array(
    (select coalesce(jsonb_agg(jsonb_build_array(c.material_id, c.video_material_id, c.video_link, c.current_video_link, c.variant, c.settings_snapshot)
       order by c.material_id), '[]') from public.team_product_catalogs c where c.team_id = pg_temp.team()),
    (select coalesce(jsonb_agg(jsonb_build_array(m.id, m.companion_of) order by m.id), '[]')
       from public.team_materials m where m.team_id = pg_temp.team() and m.companion_kind = 'product_catalog'),
    (select coalesce(jsonb_agg(jsonb_build_array(u.catalog_material_id, u.source_material_id, u.copy_id) order by u.catalog_material_id, u.source_material_id), '[]')
       from private.catalog_video_r2_uses u where u.team_id = pg_temp.team()),
    (select coalesce(jsonb_agg(jsonb_build_array(r.material_id, r.role) order by r.material_id), '[]')
       from public.team_catalog_restitch_copies r where r.team_id = pg_temp.team()),
    (select coalesce(jsonb_agg(jsonb_build_array(s.id, s.state, s.catalog_material_id, s.round_catalog_id) order by s.id), '[]')
       from private.space_catalog_variant_sets s where s.team_id = pg_temp.team()),
    (select coalesce(jsonb_agg(jsonb_build_array(w.id, w.state) order by w.id), '[]')
       from private.catalog_video_swaps w where w.team_id = pg_temp.team()),
    (select count(*) from public.team_catalog_events e where e.team_id = pg_temp.team()),
    (select count(*) from private.catalog_video_r2_copies k where k.team_id = pg_temp.team()),
    (select count(*) from private.catalog_video_publication_jobs j where j.team_id = pg_temp.team()),
    (select t.content_revision from public.teams t where t.id = pg_temp.team()))::text) $$;
-- The text of the error a delete of a file raises (null when it goes through).
create function pg_temp.del_error(p_material uuid) returns text language plpgsql as $$
begin
  begin
    delete from public.team_materials where id = p_material;
    raise exception 'DELETED';
  exception when others then
    return case when sqlerrm = 'DELETED' then null else sqlerrm end;
  end;
end $$;
-- A round that opened and changed nothing: its marks are cleared as a failed round clears them.
create function pg_temp.clear_round(p_catalog uuid) returns void language sql as $$
  update public.team_catalog_update_attempts set result='failed', ended_at=clock_timestamp()
   where catalog_material_id = p_catalog and result in ('running','unknown');
  update public.team_catalog_updater_items set round_due_at=null, lease_owner=null, lease_expires_at=null, reconciliation_required=false
   where catalog_material_id = p_catalog;
  delete from private.catalog_update_reconciliations where catalog_material_id = p_catalog;
  update public.team_operations set state='canceled', finished_at=now() where source_material_id = p_catalog and state in ('pending','running') $$;
-- A person stops the round: its mark goes while the attempt runs, and the history says `cancelled`.
create function pg_temp.stop_round(p_catalog uuid) returns void language sql as $$
  update public.team_catalog_updater_items set round_due_at=null where catalog_material_id = p_catalog $$;
create function pg_temp.last_attempt(p_catalog uuid) returns text language sql as $$
  select result from public.team_catalog_update_attempts where catalog_material_id = p_catalog order by started_at desc limit 1 $$;
create function pg_temp.minutes_ago(p_minutes integer) returns jsonb language sql as $$
  select to_jsonb(clock_timestamp() - make_interval(mins => p_minutes)) $$;
-- One swap call, as text: the error's message, or `state[:blocker]`; and `CHANGED:` before it when
-- anything of `snap()` moved — which no refusal may do.
create function pg_temp.refused(p_catalog uuid, p_y uuid, p_x uuid, p_actor uuid default null, p_team uuid default null)
returns text language plpgsql as $$
declare before text := pg_temp.snap(); r text; j jsonb;
begin
  begin
    j := public.service_swap_catalog_video(coalesce(p_team, pg_temp.team()), coalesce(p_actor, pg_temp.editor()), p_catalog, p_y, p_x);
    r := (j ->> 'state') || coalesce(':' || (j ->> 'blocker'), '');
  exception when others then
    r := sqlerrm;
  end;
  return case when pg_temp.snap() = before then r else 'CHANGED:' || r end;
end $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Swap space','catalog-swap-space-1');
insert into public.team_members(team_id,user_id,base_role,permission_overrides) values
 (pg_temp.team(),pg_temp.editor(),'editor','{}'),(pg_temp.team(),pg_temp.viewer(),'viewer','{}'),
 (pg_temp.team(),pg_temp.noprocess(),'editor','{"process":false}'),(pg_temp.team(),pg_temp.noedit(),'editor','{"edit":false}');

insert into seen select 'x', pg_temp.upload('x-key-0000000000001', pg_temp.cid('a'), 1000, 'X.mp4');
insert into seen select 'y', pg_temp.upload('y-key-0000000000001', pg_temp.cid('b'), 900, 'Y.mp4');
insert into seen select 'w', pg_temp.upload('w-key-0000000000001', pg_temp.cid('c'), 800, 'W.mp4');
select pg_temp.catalog('cp', pg_temp.v('x'), true);
select pg_temp.catalog('cq', pg_temp.v('x'), true);
select pg_temp.catalog('cr', pg_temp.v('x'), false);
select pg_temp.ready(pg_temp.cid('a'));
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id in (pg_temp.v('cp'), pg_temp.v('cq'));
update private.catalog_video_publication_policies set mode='immediate', due_at=null, time_zone=null where catalog_material_id in (pg_temp.v('cp'), pg_temp.v('cq'));
create function pg_temp.policy(p_catalog uuid) returns private.catalog_video_publication_policies language sql as $$
  select * from private.catalog_video_publication_policies where catalog_material_id=p_catalog $$;
create function pg_temp.job(p_catalog uuid) returns private.catalog_video_publication_jobs language sql as $$
  select * from private.catalog_video_publication_jobs where catalog_material_id=p_catalog order by revision desc limit 1 $$;
insert into seen select 'rev0', to_jsonb((pg_temp.policy(pg_temp.v('cp'))).revision);
insert into seen select 'link0', to_jsonb((select current_video_link from public.team_product_catalogs where material_id=pg_temp.v('cp')));

-- 1. The accept ------------------------------------------------------------------------------------
insert into seen select 'a1', pg_temp.swap(pg_temp.v('cp'), pg_temp.v('y'), pg_temp.v('x'));
select is(pg_temp.j('a1'), jsonb_build_object('state','accepted','lane','publication'), 'the answer is accepted, the publication lane');
select is(pg_temp.shown(pg_temp.v('cp')), pg_temp.v('y'), 'the catalog shows Y');
select is(pg_temp.companion(pg_temp.v('cp')), pg_temp.v('y'), 'its companion link is Y');
select is((select current_video_link from public.team_product_catalogs where material_id=pg_temp.v('cp')), null,
 'current_video_link is cleared: it is the round lane''s');
select is((select video_link from public.team_product_catalogs where material_id=pg_temp.v('cp')),
 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key, 'video_link is the address of Y''s copy');
select is(private.catalog_publication_target_json((pg_temp.policy(pg_temp.v('cp'))).target_id),
 jsonb_build_object('kind','source','materialId',pg_temp.v('y'),'sourceVersion','space-v1:'||pg_temp.cid('b')),
 'the policy''s target is the source Y at its content');
select is((pg_temp.policy(pg_temp.v('cp'))).revision, (pg_temp.j('rev0')#>>'{}')::bigint + 1, 'the policy has a new revision');
select is((pg_temp.policy(pg_temp.v('cp'))).mode, 'immediate', 'published at once');
select is((pg_temp.job(pg_temp.v('cp'))).state, 'waiting', 'a job waits');
select is((pg_temp.job(pg_temp.v('cp'))).command_id, ((pg_temp.sw(pg_temp.v('cp'))).target->>'requestId')::uuid, 'under the swap''s request');
select is((pg_temp.sw(pg_temp.v('cp'))).target->>'sourceVersion', 'space-v1:'||pg_temp.cid('b'), 'the swap names the source version');
select is((pg_temp.sw(pg_temp.v('cp'))).target->>'lane', 'publication', 'and the lane');
select is((pg_temp.sw(pg_temp.v('cp'))).hold_material_id, pg_temp.v('x'), 'X''s file is held while the catalog uses its copy');
select is(pg_temp.used(pg_temp.v('cp')), pg_temp.cid('a')||','||pg_temp.cid('b'), 'the catalog uses both copies for now');
select ok(private.catalog_publication_source_matches(pg_temp.v('y'), pg_temp.team(), 'space-v1:'||pg_temp.cid('b')), 'the target matches Y as it is');
select is(pg_temp.refused(pg_temp.v('cp'), pg_temp.v('w'), pg_temp.v('y')), 'blocked:updating', 'under way it holds the catalog');
insert into seen select 'read1', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->>'lane'||':'||(e->'swap'->>'state') from jsonb_array_elements(pg_temp.j('read1')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('cp')::text),
 'publication:accepted', 'read: the publication lane, the swap accepted');

-- 2. The settle waits for the job and the copy ----------------------------------------------------
select pg_temp.earlier_swap(pg_temp.v('cp'));
select is(public.service_settle_catalog_video_swaps(50), 0, 'the job is waiting: not done');
select is((pg_temp.sw(pg_temp.v('cp'))).state, 'accepted', 'accepted');
select pg_temp.ready(pg_temp.cid('b'));
select is(public.service_settle_catalog_video_swaps(50), 0, 'the copy is ready but the job is not published: not done');
select is(pg_temp.used(pg_temp.v('cp')), pg_temp.cid('a')||','||pg_temp.cid('b'), 'no use was confirmed');
update private.catalog_video_publication_jobs set state='published', verified_at=now() where id=(pg_temp.job(pg_temp.v('cp'))).id;
update private.catalog_video_r2_copies set state='planned', ready_at=null where team_id=pg_temp.team() and source_version=pg_temp.cid('b');
select is(public.service_settle_catalog_video_swaps(50), 0, 'the job is published but the copy is not ready: not done');
select ok(not ((pg_temp.sw(pg_temp.v('cp'))).target ? 'confirmedAt'), 'nothing confirmed');
select pg_temp.ready(pg_temp.cid('b'));
select is(public.service_settle_catalog_video_swaps(50), 1, 'published and ready: the settle finishes the swap');
select is(pg_temp.used(pg_temp.v('cp')), pg_temp.cid('b'), 'the catalog uses Y''s copy only');
select is((pg_temp.sw(pg_temp.v('cp'))).state, 'applied', 'applied');
select ok((pg_temp.sw(pg_temp.v('cp'))).target ? 'confirmedAt', 'the target says the use was confirmed');
select is((pg_temp.copy_of(pg_temp.cid('a'))).state, 'ready', 'X''s copy stays: the other catalogs use it');
select is((pg_temp.sw(pg_temp.v('cp'))).hold_material_id, null, 'the hold on X''s file is let go in the same pass: the use is gone');
select is(public.service_settle_catalog_video_swaps(50), 0, 'a second pass finds nothing');
insert into seen select 'read2', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->'swap'->>'state' from jsonb_array_elements(pg_temp.j('read2')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('cp')::text),
 'applied', 'read: applied');

-- 3. A person points the publication elsewhere --------------------------------------------------------
select is(pg_temp.swap(pg_temp.v('cq'), pg_temp.v('y'), pg_temp.v('x'))->>'lane', 'publication', 'cq is accepted in the publication lane');
select pg_temp.earlier_swap(pg_temp.v('cq'));
select lives_ok($$select public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(), gen_random_uuid(), pg_temp.v('cq'),
  (pg_temp.policy(pg_temp.v('cq'))).revision, 'immediate', null, null,
  jsonb_build_object('kind','source','materialId',pg_temp.v('w'),'sourceVersion','space-v1:'||pg_temp.cid('c')))$$, 'a person points cq''s publication at W');
select is(public.service_settle_catalog_video_swaps(50), 1, 'the swap has nothing left to wait for: done');
select is((pg_temp.sw(pg_temp.v('cq'))).state, 'applied', 'applied');
select ok(not ((pg_temp.sw(pg_temp.v('cq'))).target ? 'confirmedAt'), 'without confirming a use');
select is(pg_temp.used(pg_temp.v('cq')), pg_temp.cid('a')||','||pg_temp.cid('b'), 'its uses are left as they were for the usual sweeps');
select is((pg_temp.sw(pg_temp.v('cq'))).hold_material_id, pg_temp.v('x'), 'and X''s file stays held while its use does');

-- 4. The round lane's catalog is not held by the publication --------------------------------------
select is(pg_temp.swap(pg_temp.v('cr'), pg_temp.v('y'), pg_temp.v('x'))->>'lane', 'round', 'a catalog with no publication takes the round lane');
select is((pg_temp.sw(pg_temp.v('cr'))).target->>'requestId', null, 'and no publication request');
select is((select count(*)::integer from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.v('cr')), 0, 'and no job');

-- 5. The lock order -----------------------------------------------------------------------------------
select ok(regexp_replace(pg_get_functiondef('public.service_swap_catalog_video(uuid,uuid,uuid,uuid,uuid)'::regprocedure), '\s+', ' ', 'g') ~
 'id in \(p_video, p_expected_video\) and team_id = p_team order by id for update.*where id = p_catalog and team_id = p_team and connection_id is null.*for update.*from public.team_product_catalogs where material_id = p_catalog and team_id = p_team for update.*from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog and item.team_id = p_team for update skip locked.*from private.catalog_video_swaps where catalog_material_id = p_catalog and state = ''accepted'' for update.*private.space_content_changed.*service_catalog_video_r2_resolve',
 'the function locks the two videos, the catalog''s file, its record, its row of the updater (skipping a held one), its swap, the space, and only then the copies — in that order');

-- 6. The cron lets go of a closed swap's hold when the publication is out ------------------------------
-- (a) a swap that lapsed before its publication was out; (b) the job still waiting: the hold stays;
-- (c) a person pointed the publication at a third video, and that is what is published.
insert into seen select 'x8', pg_temp.upload('x8-key-00000000001', pg_temp.cid('8'), 700, 'X eight.mp4');
select pg_temp.catalog('cs', pg_temp.v('x8'), true);
select pg_temp.catalog('cu', pg_temp.v('x'), true);
select pg_temp.ready(pg_temp.cid('8'));
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id in (pg_temp.v('cs'), pg_temp.v('cu'));
update private.catalog_video_publication_policies set mode='immediate', due_at=null, time_zone=null where catalog_material_id in (pg_temp.v('cs'), pg_temp.v('cu'));
select is(pg_temp.swap(pg_temp.v('cs'), pg_temp.v('y'), pg_temp.v('x8'))->>'lane', 'publication', 'cs is accepted in the publication lane');
select is((pg_temp.sw(pg_temp.v('cs'))).hold_material_id, pg_temp.v('x8'), 'X eight is held');
update private.catalog_video_swaps set accepted_at = now() - interval '25 hours' where catalog_material_id=pg_temp.v('cs') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select is((pg_temp.sw(pg_temp.v('cs'))).state, 'lapsed', '(a) the swap lapses before its publication is out');
select is((pg_temp.sw(pg_temp.v('cs'))).hold_material_id, pg_temp.v('x8'), '(b) the job is waiting: the hold stands');
-- Which reference refuses it is not said here: a video with a publication is named by its old
-- target too. That the hold alone refuses a delete is catalog-video-swap-settle's.
select throws_ok($$delete from public.team_materials where id=pg_temp.v('x8')$$, '23503', null, '(b) and X eight cannot be deleted');
update private.catalog_video_publication_jobs set state='published', verified_at=now() where id=(pg_temp.job(pg_temp.v('cs'))).id;
select is(public.service_settle_catalog_video_swaps(50), 0, 'the publication is out and the copy of Y is ready: one pass');
select is(pg_temp.used(pg_temp.v('cs')), pg_temp.cid('b'), '(a) the cron confirmed the use of Y''s copy: X''s use is gone');
select is((pg_temp.sw(pg_temp.v('cs'))).hold_material_id, null, '(a) and the hold is let go in the same pass');
select is(coalesce(pg_temp.del_error(pg_temp.v('x8')), '') ~ 'catalog_video_swaps_hold_material_id_fkey', false, '(a) the hold no longer stops the delete of X eight');
-- (c)
select is(pg_temp.swap(pg_temp.v('cu'), pg_temp.v('y'), pg_temp.v('x'))->>'lane', 'publication', 'cu is accepted in the publication lane');
update private.catalog_video_swaps set accepted_at = now() - interval '25 hours' where catalog_material_id=pg_temp.v('cu') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select is((pg_temp.sw(pg_temp.v('cu'))).state, 'lapsed', '(c) the swap lapses');
select pg_temp.copy_row(pg_temp.v('w'), pg_temp.cid('c'), 800);
select lives_ok($$select public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(), gen_random_uuid(), pg_temp.v('cu'),
  (pg_temp.policy(pg_temp.v('cu'))).revision, 'immediate', null, null,
  jsonb_build_object('kind','source','materialId',pg_temp.v('w'),'sourceVersion','space-v1:'||pg_temp.cid('c')))$$, '(c) a person points cu''s publication at W');
update private.catalog_video_publication_jobs set state='published', verified_at=now() where id=(pg_temp.job(pg_temp.v('cu'))).id;
select public.service_settle_catalog_video_swaps(50);
-- X's use alone is dropped: the use of Y (the swap's) is the publisher's to replace, with its set.
select is(pg_temp.used(pg_temp.v('cu')), pg_temp.cid('b')||','||pg_temp.cid('c'), '(c) W''s copy is used and X''s is not');
select is((pg_temp.sw(pg_temp.v('cu'))).hold_material_id, null, '(c) and the hold on X is let go');

select * from finish();
rollback;
