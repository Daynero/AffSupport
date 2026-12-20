begin;
select plan(40);

-- 088 (20270125100000): what stops a swap. Each reason answers `blocked:<word>` and changes
-- nothing; each is put on the catalog and taken off again, so the next one is the only one.
-- Then the other way round: a swap under way is `updating` for «replace inserts» of X and of Y.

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
select pg_temp.catalog('c1', pg_temp.v('x'), false);
select pg_temp.catalog('c2', pg_temp.v('x'), false);
select pg_temp.ready(pg_temp.cid('a'));
-- What a swap call answers, tried in a block that is rolled back: `blocked:<word>` (with `!CHANGED`
-- when the call moved anything of `snap()`), or `accepted`, or the error's message. Nothing is left behind.
create function pg_temp.blocked(p_catalog uuid default null, p_y uuid default null, p_x uuid default null) returns text language plpgsql as $$
declare before text := pg_temp.snap(); j jsonb; r text;
begin
  begin
    j := pg_temp.swap(coalesce(p_catalog, pg_temp.v('c1')), coalesce(p_y, pg_temp.v('y')), coalesce(p_x, pg_temp.v('x')));
    r := (j ->> 'state') || coalesce(':' || (j ->> 'blocker'), '');
    if j ->> 'state' = 'blocked' and pg_temp.snap() <> before then r := r || '!CHANGED'; end if;
    raise exception using message = 'PROBE:' || r;
  exception when others then
    return case when sqlerrm like 'PROBE:%' then substr(sqlerrm, 7) else sqlerrm end;
  end;
end $$;
-- Would the swap be accepted? Tried in a block that is rolled back, so nothing is left behind.
create function pg_temp.free(p_catalog uuid default null) returns boolean language plpgsql as $$
begin
  begin
    if pg_temp.swap(coalesce(p_catalog, pg_temp.v('c1')), pg_temp.v('y'), pg_temp.v('x'))->>'state' = 'accepted' then
      raise exception 'FREE';
    end if;
  exception when others then
    return sqlerrm = 'FREE';
  end;
  return false;
end $$;
insert into public.team_catalog_updaters(team_id) values (pg_temp.team());
insert into seen select 'snap0', to_jsonb(pg_temp.snap());
select is(pg_temp.free(), true, 'before: nothing in the way, c1 would be accepted');
select is(to_jsonb(pg_temp.snap()), pg_temp.j('snap0'), 'and the probe leaves nothing behind');

-- renaming
insert into private.catalog_rename_requests(team_id,material_id,actor_id,request_key,request,old_name,new_name,material_version,impact_version,drive_file_id,parent_folder_id)
values (pg_temp.team(),pg_temp.v('c1'),pg_temp.editor(),gen_random_uuid(),'{}','a','b','1','1','-','-');
select is(pg_temp.blocked(), 'blocked:renaming', 'a rename under way: renaming');
update private.catalog_rename_requests set state='confirmed' where material_id=pg_temp.v('c1');

-- several_creatives
update public.team_product_catalogs set settings_snapshot = jsonb_build_object('_catalogCreatives', jsonb_build_array(
  jsonb_build_object('materialId', pg_temp.v('x')), jsonb_build_object('materialId', pg_temp.v('w'))))
 where material_id=pg_temp.v('c1');
select is(pg_temp.blocked(), 'blocked:several_creatives', 'several videos: several_creatives');
update public.team_product_catalogs set settings_snapshot = jsonb_build_object('_catalogCreativeKind', 'image') where material_id=pg_temp.v('c1');
select is(pg_temp.blocked(), 'blocked:several_creatives', 'a catalog of an image: several_creatives');
update public.team_product_catalogs set settings_snapshot='{}' where material_id=pg_temp.v('c1');

-- updating: the updater's round, its lease (the page's own, and the cell edits' owners), a reconciliation
insert into public.team_catalog_updater_items(catalog_material_id, team_id, round_due_at, next_attempt_at)
values (pg_temp.v('c1'), pg_temp.team(), now() - interval '1 minute', now());
select is(pg_temp.blocked(), 'blocked:updating', 'a round is due for the catalog: updating');
-- (an updater row left with nothing to do is not kept as it was: each state below is a new row)
create function pg_temp.item(p_owner text, p_minutes integer, p_recon boolean) returns void language sql as $$
  delete from public.team_catalog_updater_items where catalog_material_id = pg_temp.v('c1');
  insert into public.team_catalog_updater_items(catalog_material_id, team_id, lease_owner, lease_expires_at, reconciliation_required, next_attempt_at)
  values (pg_temp.v('c1'), pg_temp.team(), p_owner, case when p_minutes is null then null else now() + make_interval(mins => p_minutes) end, p_recon, now()) $$;
select pg_temp.item(null, null, false);
select is(pg_temp.free(), true, 'with the round done the catalog is free again');
select pg_temp.item('catalog-sheet-edit:'||pg_temp.v('c1'), 5, false);
select is((select count(*)::integer from public.team_catalog_updater_items where catalog_material_id=pg_temp.v('c1') and lease_expires_at > clock_timestamp()), 1, 'the lease is written');
select is(private.catalog_reinsert_catalog_blocker(pg_temp.team(), pg_temp.v('c1'), pg_temp.v('x')), 'updating', 'the catalog''s blocker says updating');
select is(pg_temp.blocked(), 'blocked:updating', 'a cell edit holds the catalog (catalog-sheet-edit): updating');
select pg_temp.item('catalog-content-edit:'||pg_temp.v('c1'), 5, false);
select is(pg_temp.blocked(), 'blocked:updating', 'a content edit holds the catalog (catalog-content-edit): updating');
select pg_temp.item('worker', 5, false);
select is(pg_temp.blocked(), 'blocked:updating', 'the updater''s own lease: updating');
select pg_temp.item('worker', -5, false);
select is(pg_temp.free(), true, 'a lease that ran out holds nothing');
select pg_temp.item(null, null, true);
select is(pg_temp.blocked(), 'blocked:updating', 'a reconciliation required: updating');
select pg_temp.item(null, null, false);
insert into private.catalog_update_reconciliations(catalog_material_id, marker, expected_count, product_count, settings_snapshot)
values (pg_temp.v('c1'), gen_random_uuid(), 3, 3, '{}');
select is(pg_temp.blocked(), 'blocked:updating', 'a reconciliation under way: updating');
delete from private.catalog_update_reconciliations where catalog_material_id=pg_temp.v('c1');
insert into public.team_operations(team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)
values (pg_temp.team(),pg_temp.editor(),'process','pending',pg_temp.v('c1'),'swap-updating-1','swap-updating-1');
select is(pg_temp.blocked(), 'blocked:updating', 'a run over the catalog is pending: updating');
update public.team_operations set state='canceled', finished_at=now() where idempotency_key='swap-updating-1';
insert into private.catalog_r2_slot_swaps(id,catalog_material_id,team_id,segments) values (gen_random_uuid(),pg_temp.v('c1'),pg_temp.team(),'[]');
select is(pg_temp.blocked(), 'blocked:updating', 'a slot swap not closed: updating');
delete from private.catalog_r2_slot_swaps where catalog_material_id=pg_temp.v('c1');
select is(pg_temp.free(), true, 'with every one gone c1 is free, and so is c2');
select is(pg_temp.free(pg_temp.v('c2')), true, 'c2 had none of them');

-- restitch: a lease, a run, a set being made for the catalog
insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state,lease_owner,lease_token_hash,lease_expires_at)
values (pg_temp.v('c1'),pg_temp.team(),'leased',pg_temp.editor(),'\x00',now()+interval '5 minutes');
select is(pg_temp.blocked(), 'blocked:restitch', 'a re-stitch job under a live lease: restitch');
update private.catalog_restitch_jobs set state='queued', lease_owner=null, lease_token_hash=null, lease_expires_at=null where catalog_material_id=pg_temp.v('c1');
select is(pg_temp.free(), true, 'a queued job is no blocker (it reads the video when it is leased)');
delete from private.catalog_restitch_jobs where catalog_material_id=pg_temp.v('c1');
insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)
values ('08830000-0000-4000-8000-0000000007e1',pg_temp.team(),pg_temp.editor(),'process','running',pg_temp.v('x'),'swap-restitch-1','swap-restitch-1');
insert into private.catalog_restitch_operations(operation_id,catalog_material_id,team_id)
values ('08830000-0000-4000-8000-0000000007e1',pg_temp.v('c1'),pg_temp.team());
select is(pg_temp.blocked(), 'blocked:restitch', 'a re-stitch run of the catalog in progress: restitch');
update public.team_operations set state='canceled', finished_at=now() where id='08830000-0000-4000-8000-0000000007e1';
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,round_catalog_id,round_segment)
values ('08830000-0000-4000-8000-0000000005e2',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('2',64),1,'preparing',pg_temp.v('c1'),0);
select is(pg_temp.blocked(), 'blocked:restitch', 'a set of variations being made for the catalog''s round (round_catalog_id): restitch');
delete from private.space_catalog_variant_sets where id='08830000-0000-4000-8000-0000000005e2';
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
values ('08830000-0000-4000-8000-0000000005e3',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('3',64),1,'preparing',pg_temp.v('c1'));
select is(pg_temp.blocked(), 'blocked:restitch', 'a set of variations being made for the catalog itself (catalog_material_id): restitch');
delete from private.space_catalog_variant_sets where id='08830000-0000-4000-8000-0000000005e3';

-- «replace inserts» accepted and not written yet, for Y and for X
insert into seen select 'y3', pg_temp.upload('y3-key-000000000001', pg_temp.cid('d'), 700, 'Y3.mp4');
select pg_temp.catalog('cy', pg_temp.v('y3'), false);
select pg_temp.ready(pg_temp.cid('d'));
select pg_temp.run('runy', pg_temp.v('y3'), pg_temp.cid('e'), 750, 'Y3 (reinsert).mp4');
insert into seen select 'cand-y', jsonb_build_object('id', pg_temp.register('runy', pg_temp.v('y3'), pg_temp.v('cy')));
select is(pg_temp.accept(pg_temp.v('cand-y'))->>'state', 'accepted', 'a replace of Y3''s inserts is accepted');
select is(pg_temp.blocked(pg_temp.v('c1'), pg_temp.v('y3'), pg_temp.v('x')), 'blocked:updating', 'a replace of the new video''s inserts accepted and not written: updating');
update private.catalog_reinsert_candidates set state='applied', applied_at=now() where id=pg_temp.v('cand-y');
select pg_temp.run('runx', pg_temp.v('x'), pg_temp.cid('f'), 1100, 'X (reinsert).mp4');
insert into seen select 'cand-x', jsonb_build_object('id', pg_temp.register('runx', pg_temp.v('x'), pg_temp.v('c2')));
select is(pg_temp.accept(pg_temp.v('cand-x'))->>'state', 'accepted', 'a replace of X''s inserts is accepted');
select is(pg_temp.blocked(), 'blocked:updating', 'a replace of the shown video''s inserts accepted and not written: updating');
update private.catalog_reinsert_candidates set state='applied', applied_at=now() where id=pg_temp.v('cand-x');

-- publication: a catalog that publishes later
select pg_temp.catalog('cp', pg_temp.v('x'), true);
select is(pg_temp.blocked(pg_temp.v('cp')), 'blocked:publication', 'a publication job not published yet: publication');
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.v('cp');
update private.catalog_video_publication_policies set mode='held', due_at=null, time_zone=null where catalog_material_id=pg_temp.v('cp');
select is(pg_temp.blocked(pg_temp.v('cp')), 'blocked:publication', 'a held publication: publication');
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.v('cp');
create temporary table pub_target as select target_id from private.catalog_video_publication_policies where catalog_material_id=pg_temp.v('cp');
-- a target that names another video
insert into private.catalog_publication_targets(id,team_id,kind,source_material_id,source_version)
values ('08830000-0000-4000-8000-0000000007f1',pg_temp.team(),'source',pg_temp.v('w'),'space-v1:'||pg_temp.cid('c'));
update private.catalog_video_publication_policies set target_id='08830000-0000-4000-8000-0000000007f1' where catalog_material_id=pg_temp.v('cp');
select is(pg_temp.blocked(pg_temp.v('cp')), 'blocked:publication', 'a publication of another video than the shown one: publication');
-- a target that is not a source (its recipe is not checked here: the foreign keys are off for the insert)
set local session_replication_role = replica;
insert into private.catalog_publication_targets(id,team_id,kind,video_set_id,recipe_revision)
values ('08830000-0000-4000-8000-0000000007f2',pg_temp.team(),'video_set',gen_random_uuid(),1);
set local session_replication_role = origin;
update private.catalog_video_publication_policies set target_id='08830000-0000-4000-8000-0000000007f2' where catalog_material_id=pg_temp.v('cp');
select is(pg_temp.blocked(pg_temp.v('cp')), 'blocked:publication', 'a publication that is not of a source video: publication');
update private.catalog_video_publication_policies set target_id=(select target_id from pub_target) where catalog_material_id=pg_temp.v('cp');
select is(pg_temp.free(pg_temp.v('cp')), true, 'with the publication in order, a catalog of the publication lane is free');

-- The other way round: a swap under way holds its catalog for X and Y alike --------------------------
select is(pg_temp.swap(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c1 is accepted (a swap under way)');
select is((select blocker from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('x')) where catalog_material_id=pg_temp.v('c1')), 'updating',
 'under X the catalog is updating (it still has X''s use)');
select is((select blocker from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('y')) where catalog_material_id=pg_temp.v('c1')), 'updating',
 'under Y the catalog is updating');
select pg_temp.run('runx2', pg_temp.v('x'), pg_temp.cid('1'), 1150, 'X (reinsert 2).mp4');
insert into seen select 'cand-x2', jsonb_build_object('id', pg_temp.register('runx2', pg_temp.v('x'), pg_temp.v('c2')));
select is(pg_temp.accept(pg_temp.v('cand-x2'))->'blockers' @> jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('c1'), 'blocker', 'updating')),
 true, '«replace inserts» of X is blocked by the swap: updating');
select is(pg_temp.accept(pg_temp.v('cand-x2'))->>'state', 'blocked', 'it answers blocked');
select pg_temp.run('runy2', pg_temp.v('y'), pg_temp.cid('2'), 950, 'Y (reinsert).mp4');
insert into seen select 'cand-y2', jsonb_build_object('id', pg_temp.register('runy2', pg_temp.v('y'), pg_temp.v('c1')));
select is(pg_temp.accept(pg_temp.v('cand-y2'))->'blockers' @> jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('c1'), 'blocker', 'updating')),
 true, '«replace inserts» of Y is blocked by the swap: updating');
select is((select state from private.catalog_reinsert_candidates where id=pg_temp.v('cand-y2')), 'open', 'and the candidate stays open');

select * from finish();
rollback;
