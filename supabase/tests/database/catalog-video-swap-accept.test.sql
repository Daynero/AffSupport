begin;
select plan(48);

-- 088 (20270125100000): the accept of a swap in the round lane. Three catalogs of X: c1 (a creative
-- written down, a spare made ahead, a set of variations in the round), c2 (stays on X) and c3
-- (nothing written down; its variation number collides with c1's once c1 is on Y).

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
select pg_temp.catalog('c3', pg_temp.v('x'), false);
select pg_temp.catalog('c4', pg_temp.v('x'), false);
select pg_temp.catalog('c5', pg_temp.v('x'), false);
select pg_temp.ready(pg_temp.cid('a'));
-- c4 never used X's public copy; c5's number is above Y's next one.
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('c4') and source_material_id=pg_temp.v('x');
update public.team_product_catalogs set variant=9 where material_id=pg_temp.v('c5');
insert into seen select 'rev0', to_jsonb((select content_revision from public.teams where id=pg_temp.team()));
update public.team_product_catalogs set variant=3 where material_id in (pg_temp.v('c1'), pg_temp.v('c3'));
update public.team_product_catalogs set settings_snapshot = jsonb_build_object('keep', 'yes', '_catalogCreatives', jsonb_build_array(
  jsonb_build_object('alias','ali','ordinal',0,'kind','video','materialId',pg_temp.v('x'),'link','https://catalog-videos.test/old.mp4','linkKind','r2')))
 where material_id=pg_temp.v('c1');
insert into seen select 'before', jsonb_build_object('creative', settings_snapshot->'_catalogCreatives'->0, 'name', m.name, 'parent', m.parent_folder_id,
  'events', (select count(*) from public.team_catalog_events e where e.material_id=pg_temp.v('c1')))
  from public.team_product_catalogs c join public.team_materials m on m.id=c.material_id where c.material_id=pg_temp.v('c1');
-- c1: a spare made ahead of X's content, and a set of variations its round shows.
insert into seen select 'spare', pg_temp.upload('spare-key-00000001', pg_temp.cid('5'), 900, 'X spare.mp4');
select pg_temp.copy_row(pg_temp.v('spare'), pg_temp.cid('5'), 900);
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('c1'),pg_temp.v('spare'),(pg_temp.copy_of(pg_temp.cid('5'))).id,pg_temp.team());
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('spare'),pg_temp.v('c1'),pg_temp.team(),'spare','space-spare','https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('5'))).object_key);
insert into seen select 'variation', pg_temp.upload('variation-key-00001', pg_temp.cid('6'), 800, 'X variation.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
values ('08830000-0000-4000-8000-0000000005e1',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('1',64),1,'ready',pg_temp.v('c1'),pg_temp.v('c1'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08830000-0000-4000-8000-0000000005e1',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation'));
select pg_temp.copy_row(pg_temp.v('variation'), pg_temp.cid('6'), 800);
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('c1'),pg_temp.v('variation'),(pg_temp.copy_of(pg_temp.cid('6'))).id,pg_temp.team());
select is(pg_temp.used(pg_temp.v('c1')), pg_temp.cid('5')||','||pg_temp.cid('6')||','||pg_temp.cid('a'), 'before: c1 uses X''s copy, the spare''s and the variation''s');

-- 1. c1 swaps to Y: no catalog of Y yet ----------------------------------------------------------
insert into seen select 'a1', pg_temp.swap(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'));
select is((select content_revision from public.teams where id=pg_temp.team()) > (pg_temp.j('rev0')#>>'{}')::bigint, true, 'the accept moved the space''s revision');
select is(pg_temp.j('a1'), jsonb_build_object('state','accepted','lane','round'), 'the answer is accepted, the round lane');
select is(pg_temp.shown(pg_temp.v('c1')), pg_temp.v('y'), 'the catalog''s video is Y');
select is(pg_temp.companion(pg_temp.v('c1')), pg_temp.v('y'), 'its companion link is Y');
select is((select video_link from public.team_product_catalogs where material_id=pg_temp.v('c1')),
 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key, 'video_link is the address of Y''s copy');
select is((select current_video_link from public.team_product_catalogs where material_id=pg_temp.v('c1')),
 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key, 'current_video_link is the same address');
select is((select name||':'||coalesce(parent_folder_id,'-') from public.team_materials where id=pg_temp.v('c1')),
 (pg_temp.j('before')->>'name')||':'||coalesce(pg_temp.j('before')->>'parent','-'), 'the name and the folder stay');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c1')), 3, 'the variation number stays: no catalog of Y has it');
select is((select settings_snapshot->'_catalogCreatives'->0->>'materialId' from public.team_product_catalogs where material_id=pg_temp.v('c1')),
 pg_temp.v('y')::text, 'the creative of the snapshot is Y');
select is((select settings_snapshot->'_catalogCreatives'->0->>'link'||'|'||(settings_snapshot->'_catalogCreatives'->0->>'linkKind') from public.team_product_catalogs where material_id=pg_temp.v('c1')),
 'https://catalog-videos.test/'||(pg_temp.copy_of(pg_temp.cid('b'))).object_key||'|r2', 'its link is Y''s copy, kind r2');
select is((select (settings_snapshot->'_catalogCreatives'->0) - 'materialId' - 'link' - 'linkKind' from public.team_product_catalogs where material_id=pg_temp.v('c1')),
 (pg_temp.j('before')->'creative') - 'materialId' - 'link' - 'linkKind', 'alias, ordinal and kind of the creative stay');
select is((select settings_snapshot->>'keep' from public.team_product_catalogs where material_id=pg_temp.v('c1')), 'yes', 'the rest of the snapshot stays');
select is(pg_temp.used(pg_temp.v('c1')), pg_temp.cid('5')||','||pg_temp.cid('6')||','||pg_temp.cid('a')||','||pg_temp.cid('b'),
 'the use of Y''s copy is added; X''s stays until a round confirms Y');
select is((select count(*)::integer from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=pg_temp.cid('b')
  and source_material_id=pg_temp.v('y')), 1, 'one copy of Y''s content, recorded on Y');
select is((pg_temp.copy_of(pg_temp.cid('b'))).state, 'planned', 'it is planned');
select is((select role from public.team_catalog_restitch_copies where material_id=pg_temp.v('spare')), 'retired', 'the spare made ahead is set aside');
select is((select state||':'||coalesce(catalog_material_id::text,'-')||':'||coalesce(round_catalog_id::text,'-')
  from private.space_catalog_variant_sets where id='08830000-0000-4000-8000-0000000005e1'), 'canceled:-:-', 'the set of variations leaves the catalog and its round');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation')), 'active', 'its file stays while the feed links it');
select is((select state||':'||from_material_id::text||':'||to_material_id::text||':'||to_content_id from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c1')),
 'accepted:'||pg_temp.v('x')||':'||pg_temp.v('y')||':'||pg_temp.cid('b'), 'the swap is recorded: accepted, X, Y, Y''s content');
select is((pg_temp.sw(pg_temp.v('c1'))).target - 'requestId', jsonb_build_object('catalogId', pg_temp.v('c1'), 'lane', 'round',
  'sourceVersion', null, 'copyId', (pg_temp.copy_of(pg_temp.cid('b'))).id, 'sets', jsonb_build_array('08830000-0000-4000-8000-0000000005e1')),
 'its target names the lane, the copy and the sets taken off');
select is((pg_temp.sw(pg_temp.v('c1'))).hold_material_id, pg_temp.v('x'), 'X''s file is held: the catalog still uses its copy');
select is((select count(*)::integer from public.team_catalog_events e where e.material_id=pg_temp.v('c1') and event_kind='upserted'),
 (pg_temp.j('before')->>'events')::integer + 1, 'one more «upserted» event of the catalog');
select is(pg_temp.shown(pg_temp.v('c2'))::text||pg_temp.companion(pg_temp.v('c2'))::text||pg_temp.has_use(pg_temp.v('c2'), pg_temp.v('x'))::text,
 pg_temp.v('x')::text||pg_temp.v('x')::text||'true', 'the other catalog of X is not changed');

-- 2. The same request again, and another one while this is under way -----------------------------
insert into seen select 'snap', to_jsonb(pg_temp.snap());
select is(pg_temp.swap(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x')), jsonb_build_object('state','accepted','lane','round'), 'the same request is answered as accepted again');
select is(to_jsonb(pg_temp.snap()), pg_temp.j('snap'), 'and nothing is written twice');
select is((select count(*)::integer from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c1')), 1, 'one swap row');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('w'), pg_temp.v('y')), 'blocked:updating', 'another new video while the swap is under way: updating, nothing changed');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('x'), pg_temp.v('y')), 'blocked:updating', 'back to X while the swap is under way: updating, nothing changed');

-- 3. c3 swaps to Y, which c1 already shows --------------------------------------------------------
insert into seen select 'a3', pg_temp.swap(pg_temp.v('c3'), pg_temp.v('y'), pg_temp.v('x'));
select is(pg_temp.j('a3')->>'state', 'accepted', 'c3 is accepted');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c3')), 4, 'its number 3 is c1''s on Y: it takes the next free one');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c1')), 3, 'and c1 keeps its own');
select is((select count(*)::integer from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=pg_temp.cid('b')), 1, 'Y has still one copy');
select is((select count(*)::integer||':'||count(distinct copy_id)::integer from private.catalog_video_r2_uses
  where source_material_id=pg_temp.v('y') and catalog_material_id in (pg_temp.v('c1'), pg_temp.v('c3'))), '2:1', 'two uses, one copy');
select is((select settings_snapshot from public.team_product_catalogs where material_id=pg_temp.v('c3')), '{}'::jsonb, 'a catalog with no creative written down keeps its snapshot');
select is((pg_temp.sw(pg_temp.v('c3'))).target->'sets', '[]'::jsonb, 'no sets were taken off it');
select is(pg_temp.shown(pg_temp.v('c2'))::text||pg_temp.companion(pg_temp.v('c2'))::text, pg_temp.v('x')::text||pg_temp.v('x')::text, 'c2 still shows X');
select is((select name from public.team_materials where id=pg_temp.v('c3')), 'c3', 'c3 keeps its name');

-- 4. A catalog that never used X's copy holds nothing ---------------------------------------------
select is(pg_temp.swap(pg_temp.v('c4'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c4 is accepted');
select is((pg_temp.sw(pg_temp.v('c4'))).hold_material_id, null, 'it holds no file');

-- 5. The number of the variation: a number at or above Y's next one stays -------------------------
select is(pg_temp.swap(pg_temp.v('c5'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c5 (number 9) is accepted');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c5')), 9, 'its number stays: it is above Y''s next one');
-- A video no catalog shows: its next number is 1, so number 1 stays.
insert into seen select 'y2', pg_temp.upload('y2-key-000000000001', pg_temp.cid('d'), 700, 'Y two.mp4');
select pg_temp.catalog('c6', pg_temp.v('x'), false);
select is(private.next_catalog_variant(pg_temp.team(), pg_temp.v('y2')), 1, 'the next number of a video with no catalog is 1');
select is(pg_temp.swap(pg_temp.v('c6'), pg_temp.v('y2'), pg_temp.v('x'))->>'state', 'accepted', 'c6 (number 1) is accepted');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c6')), 1, 'number 1 stays on a video with no catalog');
-- A video that has a catalog being made with number 2: the next one is 3, so number 2 is taken.
insert into seen select 'y3', pg_temp.upload('y3-key-000000000001', pg_temp.cid('e'), 700, 'Y three.mp4');
insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
values (pg_temp.team(),pg_temp.v('y3'),pg_temp.editor(),'swap-intent-1',repeat('0',64),'{}',2,'planning');
select pg_temp.catalog('c7', pg_temp.v('x'), false);
update public.team_product_catalogs set variant=2 where material_id=pg_temp.v('c7');
select is(private.next_catalog_variant(pg_temp.team(), pg_temp.v('y3')), 3, 'the next number counts the catalog being made: 3');
select is(pg_temp.swap(pg_temp.v('c7'), pg_temp.v('y3'), pg_temp.v('x'))->>'state', 'accepted', 'c7 (number 2) is accepted');
select is((select variant from public.team_product_catalogs where material_id=pg_temp.v('c7')), 3, 'its number 2 is the intent''s: it takes the next one, 3');

select * from finish();
rollback;
