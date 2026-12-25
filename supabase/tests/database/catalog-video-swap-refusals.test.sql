begin;
select plan(38);

-- 088 (20270125100000): «swap the video of a catalog». Every refusal of `service_swap_catalog_video`
-- leaves the catalog, its companion link, the uses, the spare, the sets of variations, the swap
-- table, the events and the copies exactly as they were (`pg_temp.snap()`); `pg_temp.refused`
-- answers the error's message, or `state:blocker`, with `CHANGED:` in front when anything moved.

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
select pg_temp.ready(pg_temp.cid('a'));
-- Candidates for Y that are not good: trashed, not a video, not mp4, no committed object, and a
-- public copy of the same content that belongs to another file (to X itself, once).
insert into seen select 'y-trashed', pg_temp.upload('yt-key-000000000001', pg_temp.cid('d'), 700, 'Y trashed.mp4');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('y-trashed');
insert into seen select 'y-image', pg_temp.upload('yi-key-000000000001', pg_temp.cid('e'), 700, 'Y image.mp4');
update public.team_materials set category='image' where id=pg_temp.v('y-image');
insert into seen select 'y-mov', pg_temp.upload('ym-key-000000000001', pg_temp.cid('f'), 700, 'Y mov.mp4');
update public.team_materials set mime_type='video/quicktime' where id=pg_temp.v('y-mov');
insert into seen select 'y-open', pg_temp.upload('yo-key-000000000001', pg_temp.cid('1'), 700, 'Y open.mp4');
update public.space_objects set state='purge_pending' where id=(select space_object_id from public.team_materials where id=pg_temp.v('y-open'));
insert into seen select 'y-dup1', pg_temp.upload('yd1-key-00000000001', pg_temp.cid('2'), 700, 'Y dup one.mp4');
select pg_temp.copy_row(pg_temp.v('w'), pg_temp.cid('2'), 700);
insert into seen select 'y-dup2', pg_temp.upload('yd2-key-00000000001', pg_temp.cid('3'), 700, 'Y dup two.mp4');
select pg_temp.copy_row(pg_temp.v('x'), pg_temp.cid('3'), 700);
-- Files the catalogs make for themselves: a re-stitch of a catalog (a spare, a retired one), an
-- output of a set of variations.
insert into seen select 'y-spare', pg_temp.upload('ys-key-000000000001', pg_temp.cid('7'), 700, 'Y spare.mp4');
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
values (pg_temp.v('y-spare'),pg_temp.v('c1'),pg_temp.team(),'spare','space-y-spare','https://catalog-videos.test/v/y-spare.mp4');
insert into seen select 'y-retired', pg_temp.upload('yr-key-000000000001', pg_temp.cid('8'), 700, 'Y retired.mp4');
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,retired_at,next_delete_at)
values (pg_temp.v('y-retired'),pg_temp.v('c1'),pg_temp.team(),'retired','space-y-retired','https://catalog-videos.test/v/y-retired.mp4',now(),now());
insert into seen select 'y-made', pg_temp.upload('ym2-key-00000000001', pg_temp.cid('9'), 700, 'Y made.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state)
values ('08830000-0000-4000-8000-0000000005f1',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('1',64),1,'ready');
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08830000-0000-4000-8000-0000000005f1',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('y-made'));
-- A public copy of Y's content that is being deleted this minute (a lease), and one with no lease.
insert into seen select 'y-leased', pg_temp.upload('yl-key-000000000001', pg_temp.cid('4'), 700, 'Y leased.mp4');
insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at,retire_reason,retire_after,lease_owner,lease_until)
values (pg_temp.team(),pg_temp.v('y-leased'),pg_temp.cid('4'),700,5242880,'retiring',now(),'replaced',now(),'sweeper',now()+interval '5 minutes');
insert into seen select 'y-retiring', pg_temp.upload('yg-key-000000000001', pg_temp.cid('0'), 700, 'Y retiring.mp4');
insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at,retire_reason,retire_after)
values (pg_temp.team(),pg_temp.v('y-retiring'),pg_temp.cid('0'),700,5242880,'retiring',now(),'replaced',now()+interval '1 hour');
select pg_temp.catalog('c2', pg_temp.v('x'), false);
-- A catalog that is gone, and a space that is not R2.
select pg_temp.catalog('c-gone', pg_temp.v('w'), false);
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('c-gone');
insert into seen select 'other-space', public.service_create_r2_space(pg_temp.owner(),'Other swap space','catalog-swap-space-2');
insert into public.teams(id,name,owner_id) values ('08830000-0000-4000-8000-000000000d01','Drive space',pg_temp.owner());

-- 1. Rights ---------------------------------------------------------------------------------------
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.viewer()), 'PERMISSION_DENIED', 'a viewer is refused');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.noprocess()), 'PERMISSION_DENIED', 'a member without «process» is refused');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.noedit()), 'PERMISSION_DENIED', 'a member without «edit» is refused');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.editor(), (pg_temp.j('other-space')->>'teamId')::uuid),
 'PERMISSION_DENIED', 'a space the person is not in is refused');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.owner(), '08830000-0000-4000-8000-000000000d01'),
 'STORAGE_BACKEND_MISMATCH', 'a Drive space is refused');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'), pg_temp.editor(), gen_random_uuid()),
 'PERMISSION_DENIED', 'a space that does not exist is refused');

-- 2. Input ----------------------------------------------------------------------------------------
select is(pg_temp.refused(null, pg_temp.v('y'), pg_temp.v('x')), 'INVALID_INPUT', 'no catalog');
select is(pg_temp.refused(pg_temp.v('c1'), null, pg_temp.v('x')), 'INVALID_INPUT', 'no new video');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), null), 'INVALID_INPUT', 'no expected video');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('x'), pg_temp.v('x')), 'INVALID_INPUT', 'the new video is the one shown');
select is(pg_temp.refused(pg_temp.v('y'), pg_temp.v('y'), pg_temp.v('x')), 'INVALID_INPUT', 'the catalog is the new video');
select is(pg_temp.refused(pg_temp.v('x'), pg_temp.v('y'), pg_temp.v('x')), 'INVALID_INPUT', 'the catalog is the expected video');
select throws_ok($$select public.service_swap_catalog_video(null, pg_temp.editor(), pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'))$$,
 'INVALID_INPUT', 'no space');
select throws_ok($$select public.service_swap_catalog_video(pg_temp.team(), null, pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'))$$,
 'INVALID_INPUT', 'no actor');

-- 3. Not found ------------------------------------------------------------------------------------
select is(pg_temp.refused(gen_random_uuid(), pg_temp.v('y'), pg_temp.v('x')), 'NOT_FOUND', 'a catalog that does not exist');
select is(pg_temp.refused(pg_temp.v('w'), pg_temp.v('y'), pg_temp.v('x')), 'NOT_FOUND', 'a file that is no catalog');
select is(pg_temp.refused(pg_temp.v('c-gone'), pg_temp.v('y'), pg_temp.v('w')), 'NOT_FOUND', 'a catalog in the trash');
select is(pg_temp.refused(pg_temp.v('c1'), gen_random_uuid(), pg_temp.v('x')), 'NOT_FOUND', 'a new video that does not exist');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-trashed'), pg_temp.v('x')), 'NOT_FOUND', 'a new video in the trash');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-image'), pg_temp.v('x')), 'NOT_FOUND', 'a new video that is no video');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-mov'), pg_temp.v('x')), 'NOT_FOUND', 'a new video that is not mp4');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('c1'), pg_temp.v('x')), 'INVALID_INPUT', 'the catalog itself is no new video');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('c-gone'), pg_temp.v('x')), 'NOT_FOUND', 'another catalog is no new video');

-- 4. The catalog shows another video ------------------------------------------------------------
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('w')), 'SOURCE_CHANGED', 'the catalog shows no longer the expected video');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('w'), pg_temp.v('y')), 'SOURCE_CHANGED', 'the expected video is one the catalog never showed');

-- 5. The new video is no good ---------------------------------------------------------------------
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-open'), pg_temp.v('x')), 'WRONG_STATE', 'a new video without a committed object');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-dup1'), pg_temp.v('x')), 'WRONG_STATE', 'a copy of the new content that belongs to another file');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-dup2'), pg_temp.v('x')), 'WRONG_STATE', 'a copy of the new content that belongs to the catalog''s own video');

select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-spare'), pg_temp.v('x')), 'WRONG_STATE', 'a new video that is a re-stitch (a spare)');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-retired'), pg_temp.v('x')), 'WRONG_STATE', 'a new video that is a re-stitch (a retired one)');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-made'), pg_temp.v('x')), 'WRONG_STATE', 'a new video that is an output of a set of variations');

-- 6. Y's copy is on its way out -------------------------------------------------------------------
insert into seen select 'rev0', to_jsonb((select content_revision from public.teams where id=pg_temp.team()));
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-leased'), pg_temp.v('x')), 'blocked:updating', 'a copy of the new content being deleted now (live lease): updating');
select is((select content_revision from public.teams where id=pg_temp.team()), (pg_temp.j('rev0')#>>'{}')::bigint, 'a blocked call does not touch the space''s revision');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y-leased'), pg_temp.v('x')), 'blocked:updating', 'asked again: the same');

-- Nothing wrong: the same call goes through, so none of the refusals above was by accident.
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x')), 'CHANGED:accepted', 'with nothing wrong the call is accepted (and changes things)');
select is((select content_revision from public.teams where id=pg_temp.team()) > (pg_temp.j('rev0')#>>'{}')::bigint, true, 'and it moves the space''s revision');
-- A copy that is retiring with no one deleting it is taken back by the accept.
select is(pg_temp.swap(pg_temp.v('c2'), pg_temp.v('y-retiring'), pg_temp.v('x'))->>'state', 'accepted', 'a retiring copy with no lease: accepted');
select ok((select copy.state not in ('retiring','deleted','failed') from private.catalog_video_r2_uses use
            join private.catalog_video_r2_copies copy on copy.id=use.copy_id
           where use.catalog_material_id=pg_temp.v('c2') and use.source_material_id=pg_temp.v('y-retiring')), 'and the catalog''s use stands on a live copy');

select * from finish();
rollback;
