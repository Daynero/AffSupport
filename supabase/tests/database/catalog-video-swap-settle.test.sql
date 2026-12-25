begin;
select plan(115);

-- 088 (20270125100000): the settle of a swap in the round lane. A catalog is done when a round
-- wrote it after the accept: its use of the video it left is gone, its use of Y names Y's content.
-- The copy ready and no round: the settle opens one for the person who accepted.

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
select pg_temp.catalog('c6', pg_temp.v('x'), false);
select pg_temp.catalog('c7', pg_temp.v('x'), false);
select pg_temp.catalog('c8', pg_temp.v('x'), false);
select pg_temp.catalog('c10', pg_temp.v('x'), false);
-- x9 has the one catalog c9: its file can be deleted for good once nothing holds it.
insert into seen select 'x9', pg_temp.upload('x9-key-00000000001', pg_temp.cid('9'), 700, 'X nine.mp4');
select pg_temp.catalog('c9', pg_temp.v('x9'), false);
select pg_temp.ready(pg_temp.cid('a'));
select pg_temp.ready(pg_temp.cid('9'));
create function pg_temp.due(p_catalog uuid) returns timestamptz language sql as $$
  select round_due_at from public.team_catalog_updater_items where catalog_material_id = p_catalog $$;
create function pg_temp.asked(p_catalog uuid) returns boolean language sql as $$
  select ((pg_temp.sw(p_catalog)).target ? 'roundAskedAt') $$;
create function pg_temp.round_writes(p_catalog uuid, p_source uuid, p_content text) returns void language sql as $$
  select public.service_catalog_video_r2_confirm_use(p_catalog,'r2',
    jsonb_build_array(jsonb_build_object('sourceMaterialId',p_source,'sourceVersion',p_content)),null) $$;
-- c1 shows a set of variations in its round: the swap takes it off, the settle trashes its files.
insert into seen select 'variation', pg_temp.upload('variation-key-00001', pg_temp.cid('6'), 800, 'X variation.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
values ('08830000-0000-4000-8000-0000000005e1',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('1',64),1,'ready',pg_temp.v('c1'),pg_temp.v('c1'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08830000-0000-4000-8000-0000000005e1',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation'));
select pg_temp.copy_row(pg_temp.v('variation'), pg_temp.cid('6'), 800);
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('c1'),pg_temp.v('variation'),(pg_temp.copy_of(pg_temp.cid('6'))).id,pg_temp.team());

-- 1. The round lane, from the accept to «applied» ------------------------------------------------
select is(pg_temp.swap(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c1 is accepted');
select pg_temp.earlier_swap(pg_temp.v('c1'));
select is(public.service_settle_catalog_video_swaps(50), 0, 'the copy of Y is only planned: the settle has nothing to finish');
select ok(pg_temp.due(pg_temp.v('c1')) is null and not pg_temp.asked(pg_temp.v('c1')), 'and opens no round');
select is((pg_temp.sw(pg_temp.v('c1'))).state, 'accepted', 'the swap is still accepted');
select is(pg_temp.refused(pg_temp.v('c1'), pg_temp.v('w'), pg_temp.v('y')), 'blocked:updating', 'it holds the catalog');
-- the read, while it is under way
insert into seen select 'read1', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is(pg_temp.j('read1')->'swap', 'true'::jsonb, 'read: the server says it knows swaps');
select is((select e->'swap'->>'state'||':'||(e->'swap'->>'fromMaterialId')||':'||(e->'swap'->>'fromName')||':'||(e->'swap'->>'toMaterialId')
   from jsonb_array_elements(pg_temp.j('read1')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 'accepted:'||pg_temp.v('x')||':X.mp4:'||pg_temp.v('y'), 'read: the catalog under Y has its swap, accepted, from X by name');
select is((select e->>'blocker' from jsonb_array_elements(pg_temp.j('read1')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 'updating', 'read: and says updating');
select ok((select (e->'swap'->>'acceptedAt') is not null from jsonb_array_elements(pg_temp.j('read1')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 'read: with the time it was accepted');
insert into seen select 'readx', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('x')]);
select is((select e->>'swap' from jsonb_array_elements(pg_temp.j('readx')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c2')::text), null,
 'read: a catalog that was never swapped has swap null');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.j('readx')->'videos'->0->'catalogs')), 9,
 'read: under X the catalog of the swap is still listed (it uses X''s copy) with the others');
select is((select e->>'swap' from jsonb_array_elements(pg_temp.j('readx')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text), null,
 'read: but under X, the video it is leaving, it carries no swap');
select pg_temp.ready(pg_temp.cid('b'));
select is(private.catalog_reinsert_round_free(pg_temp.team(), pg_temp.v('c1')), true, 'nobody else is at the updater or the catalog''s row: the round may be opened (a row held by another session is not covered)');
select is(public.service_settle_catalog_video_swaps(50), 0, 'the copy is ready, no round: the settle opens one, nothing is done yet');
select ok(pg_temp.due(pg_temp.v('c1')) is not null, 'the catalog''s round is open');
select is((select trigger_kind||':'||result from public.team_catalog_update_attempts where catalog_material_id=pg_temp.v('c1')), 'manual:running', 'as «Update now» opens one');
select is((select updated_by from public.team_catalog_updaters where team_id=pg_temp.team()), pg_temp.editor(), 'for the person who accepted');
select ok(pg_temp.asked(pg_temp.v('c1')), 'the target says so (roundAskedAt)');
select is((pg_temp.sw(pg_temp.v('c1'))).target->>'roundAsks', '1', 'and that it is the first asking (roundAsks)');
select is((pg_temp.sw(pg_temp.v('c1'))).hold_material_id, pg_temp.v('x'), 'X''s file is held while the catalog uses its copy');
select is(auth.uid(), null, 'and nobody stays signed in');
insert into seen select 'due1', jsonb_build_object('at', pg_temp.due(pg_temp.v('c1')));
select is(public.service_settle_catalog_video_swaps(50), 0, 'the next minute: nothing done');
select is(pg_temp.due(pg_temp.v('c1')), (pg_temp.j('due1')->>'at')::timestamptz, 'and no second round is opened');
select is(pg_temp.used(pg_temp.v('c1')), pg_temp.cid('6')||','||pg_temp.cid('a')||','||pg_temp.cid('b'), 'c1 still has X''s use');
-- the round writes the feed: it confirms Y, which replaces the set of uses
select pg_temp.round_writes(pg_temp.v('c1'), pg_temp.v('y'), pg_temp.cid('b'));
select pg_temp.clear_round(pg_temp.v('c1'));
select is(pg_temp.used(pg_temp.v('c1')), pg_temp.cid('b'), 'after the round the catalog uses only Y''s copy');
select is(public.service_settle_catalog_video_swaps(50), 1, 'the settle finishes the swap');
select is((pg_temp.sw(pg_temp.v('c1'))).state, 'applied', 'applied');
select ok((pg_temp.sw(pg_temp.v('c1'))).applied_at is not null, 'with the time');
select is((pg_temp.sw(pg_temp.v('c1'))).hold_material_id, null, 'the hold on X''s file is let go: the use is gone');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation')), 'trashed', 'the variations taken off go to the trash');
select is((select blocker from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('y')) where catalog_material_id=pg_temp.v('c1')), null, 'the catalog is no longer updating');
select is(public.service_settle_catalog_video_swaps(50), 0, 'a second pass finds nothing');
insert into seen select 'read2', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->'swap'->>'state' from jsonb_array_elements(pg_temp.j('read2')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 'applied', 'read: the swap is applied');
select is((select e->>'blocker' from jsonb_array_elements(pg_temp.j('read2')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 null, 'read: with no blocker');

-- 2. Back to X, straight after ---------------------------------------------------------------------
select is(pg_temp.swap(pg_temp.v('c1'), pg_temp.v('x'), pg_temp.v('y'))->>'state', 'accepted', 'back to X is accepted');
select is(pg_temp.shown(pg_temp.v('c1')), pg_temp.v('x'), 'the catalog shows X');
select pg_temp.earlier_swap(pg_temp.v('c1'));
select is(public.service_settle_catalog_video_swaps(50), 0, 'X''s copy is ready (c2 uses it): a round is opened');
select ok(pg_temp.due(pg_temp.v('c1')) is not null and pg_temp.asked(pg_temp.v('c1')), 'for the catalog');
select pg_temp.round_writes(pg_temp.v('c1'), pg_temp.v('x'), pg_temp.cid('a'));
select pg_temp.clear_round(pg_temp.v('c1'));
select is(public.service_settle_catalog_video_swaps(50), 1, 'the round wrote it: done');
select is((pg_temp.sw(pg_temp.v('c1'))).state||':'||pg_temp.used(pg_temp.v('c1')), 'applied:'||pg_temp.cid('a'), 'applied, the catalog uses X''s copy');
select is((select count(*)::integer from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c1') and state='applied'), 2, 'two swaps are applied: there and back');
insert into seen select 'read3', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('x')]);
select is((select e->'swap'->>'fromName'||':'||(e->'swap'->>'state') from jsonb_array_elements(pg_temp.j('read3')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text),
 'Y.mp4:applied', 'read: the latest swap is the one back, from Y');
insert into seen select 'read3y', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->>'swap' from jsonb_array_elements(pg_temp.j('read3y')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c1')::text), null,
 'read: under Y, the video it left again, the catalog carries no swap');

-- 3. The catalog is in the trash: nothing to wait for ----------------------------------------------
insert into seen select 'variation3', pg_temp.upload('variation3-key-0001', pg_temp.cid('3'), 800, 'X variation three.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
values ('08830000-0000-4000-8000-0000000005e3',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('3',64),1,'ready',pg_temp.v('c3'),pg_temp.v('c3'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08830000-0000-4000-8000-0000000005e3',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation3'));
select is(pg_temp.swap(pg_temp.v('c3'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c3 is accepted');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('c3');
select is(public.service_settle_catalog_video_swaps(50), 0, 'a catalog in the trash: nothing is done');
select is((pg_temp.sw(pg_temp.v('c3'))).state, 'lapsed', 'the swap is given up (lapsed), not done');
select ok((pg_temp.sw(pg_temp.v('c3'))).closed_at is not null and (pg_temp.sw(pg_temp.v('c3'))).applied_at is null, 'with a closing time and no applying time');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation3')), 'trashed', 'the sets it took off go to the trash');
-- A catalog a person pointed at another video again is not the swap's any more.
select is(pg_temp.swap(pg_temp.v('c8'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c8 is accepted');
update public.team_product_catalogs set video_material_id=pg_temp.v('w') where material_id=pg_temp.v('c8');
select is(public.service_settle_catalog_video_swaps(50), 0, 'a catalog that shows another video: nothing is done');
select is((pg_temp.sw(pg_temp.v('c8'))).state, 'lapsed', 'the swap is lapsed');

-- 4. A day old: lapsed -----------------------------------------------------------------------------
insert into seen select 'variation4', pg_temp.upload('variation4-key-0001', pg_temp.cid('7'), 800, 'X variation four.mp4');
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
values ('08830000-0000-4000-8000-0000000005e4',pg_temp.team(),pg_temp.editor(),pg_temp.v('x'),pg_temp.cid('a'),'{}',repeat('4',64),1,'ready',pg_temp.v('c4'),pg_temp.v('c4'),0);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
values ('08830000-0000-4000-8000-0000000005e4',0,gen_random_uuid(),pg_temp.team(),pg_temp.v('variation4'));
select is(pg_temp.swap(pg_temp.v('c4'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c4 is accepted');
select is(pg_temp.refused(pg_temp.v('c4'), pg_temp.v('w'), pg_temp.v('y')), 'blocked:updating', 'under way it holds the catalog');
update private.catalog_video_swaps set accepted_at = now() - interval '25 hours' where catalog_material_id=pg_temp.v('c4');
select lives_ok($$select public.service_settle_catalog_video_swaps(50)$$, 'the settle runs');
select is((pg_temp.sw(pg_temp.v('c4'))).state, 'lapsed', 'older than a day: lapsed');
select ok((pg_temp.sw(pg_temp.v('c4'))).closed_at is not null, 'with the time it closed');
select is((select blocker from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('y')) where catalog_material_id=pg_temp.v('c4')), null, 'it no longer holds the catalog');
select is((select lifecycle from public.team_materials where id=pg_temp.v('variation4')), 'trashed', 'the sets it took off go to the trash');
select is(pg_temp.shown(pg_temp.v('c4')), pg_temp.v('y'), 'the catalog still shows Y');
select is((pg_temp.sw(pg_temp.v('c4'))).hold_material_id, pg_temp.v('x'), 'a lapsed swap still holds X''s file while the catalog uses its copy');
select ok(not exists (select 1 from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('x')) where catalog_material_id=pg_temp.v('c4')),
 'a closed swap: the catalog is no longer one of X''s, though X''s use is still there');
select ok(exists (select 1 from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('y')) where catalog_material_id=pg_temp.v('c4') and blocker is null),
 'and it is one of Y''s, with no blocker');
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('c4') and source_material_id=pg_temp.v('x');
select public.service_settle_catalog_video_swaps(50);
select is((pg_temp.sw(pg_temp.v('c4'))).hold_material_id, null, 'the use gone, the settle lets the hold go for a lapsed swap too');
insert into seen select 'read4', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->'swap'->>'state' from jsonb_array_elements(pg_temp.j('read4')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c4')::text), 'lapsed',
 'read: a lapsed swap is shown, as lapsed (the catalog is on Y all the same)');

-- 5. A row that fails does not stop the others ----------------------------------------------------
select is(pg_temp.swap(pg_temp.v('c5'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c5 is accepted');
select is(pg_temp.swap(pg_temp.v('c6'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c6 is accepted');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('c5');
select pg_temp.earlier_swap(pg_temp.v('c6'));
select pg_temp.round_writes(pg_temp.v('c6'), pg_temp.v('y'), pg_temp.cid('b'));
update private.catalog_video_swaps set target = target || jsonb_build_object('sets', jsonb_build_array('not-a-uuid')), updated_at = updated_at - interval '1 minute'
 where catalog_material_id=pg_temp.v('c5');
select is(public.service_settle_catalog_video_swaps(50), 1, 'the settle finishes the healthy one');
select is((pg_temp.sw(pg_temp.v('c6'))).state, 'applied', 'c6 is applied');
select is((pg_temp.sw(pg_temp.v('c5'))).state, 'accepted', 'c5 is still accepted');
select is((select last_code from private.settle_row_failures where scope='catalog_video_swap' and row_id=(pg_temp.sw(pg_temp.v('c5'))).id), 'SQLSTATE_22P02',
 'its failure is noted under the scope catalog_video_swap');
select is(public.service_settle_catalog_video_swaps(50), 0, 'and it is left alone until its retry time');
select throws_ok($$select public.service_settle_catalog_video_swaps(0)$$, 'INVALID_INPUT', 'the settle takes a bounded batch');
select ok(exists(select 1 from cron.job where jobname='soty-catalog-video-swap-settle' and schedule='10 seconds'), 'it runs every ten seconds');

-- 6. A round that changed nothing is asked for again -----------------------------------------------
select is(pg_temp.swap(pg_temp.v('c10'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c10 is accepted');
select pg_temp.earlier_swap(pg_temp.v('c10'));
select public.service_settle_catalog_video_swaps(50);
select is((pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks', '1', 'the round is asked for once');
select ok(pg_temp.due(pg_temp.v('c10')) is not null, 'and it is open');
select pg_temp.clear_round(pg_temp.v('c10'));
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c10')) is null and (pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks' = '1',
 'the round changed nothing: not asked for again within 5 minutes');
update private.catalog_video_swaps set target = target || jsonb_build_object('roundAskedAt', pg_temp.minutes_ago(6)) where catalog_material_id=pg_temp.v('c10') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c10')) is not null and (pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks' = '2', 'after 5 minutes: asked for again (the second asking)');
select pg_temp.clear_round(pg_temp.v('c10'));
update private.catalog_video_swaps set target = target || jsonb_build_object('roundAskedAt', pg_temp.minutes_ago(6)) where catalog_material_id=pg_temp.v('c10') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c10')) is null and (pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks' = '2', 'after the second asking 6 minutes are too few');
update private.catalog_video_swaps set target = target || jsonb_build_object('roundAskedAt', pg_temp.minutes_ago(11)) where catalog_material_id=pg_temp.v('c10') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c10')) is not null and (pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks' = '3', 'after 10 minutes: the third asking');
select pg_temp.clear_round(pg_temp.v('c10'));
update private.catalog_video_swaps set target = target || jsonb_build_object('roundAskedAt', pg_temp.minutes_ago(14400), 'roundAsks', 4) where catalog_material_id=pg_temp.v('c10') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c10')) is null and (pg_temp.sw(pg_temp.v('c10'))).target->>'roundAsks' = '4', 'after the fourth asking never again');
-- Done needs X's use gone: a round that wrote Y but left X's use does not finish the swap.
select pg_temp.round_writes(pg_temp.v('c10'), pg_temp.v('y'), pg_temp.cid('b'));
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
values (pg_temp.v('c10'),pg_temp.v('x'),(pg_temp.copy_of(pg_temp.cid('a'))).id,pg_temp.team());
select is(public.service_settle_catalog_video_swaps(50), 0, 'every use confirmed after the accept but X''s use still there: not done');
select is((pg_temp.sw(pg_temp.v('c10'))).state, 'accepted', 'still accepted');
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('c10') and source_material_id=pg_temp.v('x');
select is(public.service_settle_catalog_video_swaps(50), 1, 'X''s use gone: done');
select is((pg_temp.sw(pg_temp.v('c10'))).state, 'applied', 'applied');

-- 7. The file of X is held while the catalog uses its copy ----------------------------------------
select is(pg_temp.swap(pg_temp.v('c9'), pg_temp.v('y'), pg_temp.v('x9'))->>'state', 'accepted', 'c9 is accepted');
select is((pg_temp.sw(pg_temp.v('c9'))).hold_material_id, pg_temp.v('x9'), 'X nine is held');
-- The guard of 20270221100000 speaks first; the key behind it is still there.
select is(coalesce(pg_temp.del_error(pg_temp.v('x9')), '') ~ 'catalog_video_swaps_hold_material_id_fkey|IN_USE'
  and exists (select 1 from pg_constraint where conname = 'catalog_video_swaps_hold_material_id_fkey' and confdeltype in ('a', 'r')),
  true, '«delete for good» of it is refused by the hold');
select throws_ok($$delete from public.team_materials where id=pg_temp.v('x9')$$, '23503', null, 'with a foreign key violation');
select pg_temp.earlier_swap(pg_temp.v('c9'));
select public.service_settle_catalog_video_swaps(50);
select pg_temp.round_writes(pg_temp.v('c9'), pg_temp.v('y'), pg_temp.cid('b'));
select is(public.service_settle_catalog_video_swaps(50), 1, 'the round wrote Y: done');
select is((pg_temp.sw(pg_temp.v('c9'))).hold_material_id, null, 'the hold is let go');
select is(coalesce(pg_temp.del_error(pg_temp.v('x9')), '') ~ 'catalog_video_swaps_hold_material_id_fkey', false, 'and the hold no longer stops the delete');

-- 7b. A round a person stopped closes the swap: no other round, and the catalog is free ------------
select pg_temp.catalog('c12', pg_temp.v('x'), false);
select is(pg_temp.swap(pg_temp.v('c12'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c12 is accepted');
select pg_temp.earlier_swap(pg_temp.v('c12'));
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c12')) is not null and (pg_temp.sw(pg_temp.v('c12'))).target->>'roundAsks' = '1', 'the settle opens its round');
select pg_temp.stop_round(pg_temp.v('c12'));
select is(pg_temp.last_attempt(pg_temp.v('c12')), 'cancelled', 'a person takes the round''s mark off: the attempt is cancelled');
update private.catalog_video_swaps set target = target || jsonb_build_object('roundAskedAt', pg_temp.minutes_ago(6)) where catalog_material_id=pg_temp.v('c12') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select ok(pg_temp.due(pg_temp.v('c12')) is null and (pg_temp.sw(pg_temp.v('c12'))).target->>'roundAsks' = '1', 'the settle opens no other round: the count stays');
select is((pg_temp.sw(pg_temp.v('c12'))).state, 'lapsed', 'the swap closes at once: the next round is the person''s to start');
select is(private.catalog_reinsert_catalog_blocker(pg_temp.team(), pg_temp.v('c12'), pg_temp.v('y')), null, 'and the catalog is held by nothing: a swap back can be asked');
select is((select count(*)::integer from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c12') and hold_material_id=pg_temp.v('x')), 1, 'X is still held: the table links its copy');
select is(pg_temp.swap(pg_temp.v('c12'), pg_temp.v('x'), pg_temp.v('y'))->>'state', 'accepted', 'the swap back is accepted');
select public.service_settle_catalog_video_swaps(50);
select is((select count(*)::integer from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c12') and hold_material_id=pg_temp.v('x')), 0, 'the catalog shows X again: no swap holds X');
update private.catalog_video_swaps set state='lapsed', closed_at=now() where catalog_material_id=pg_temp.v('c12') and state='accepted';
-- c12 is on X again and unwritten: out of the way of what follows.
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('c12');

-- 7c. Two closed swaps in a row: the catalog is under none of the videos it left --------------------
select pg_temp.catalog('c11', pg_temp.v('x'), false);
select is(pg_temp.swap(pg_temp.v('c11'), pg_temp.v('w'), pg_temp.v('x'))->>'state', 'accepted', 'c11 goes from X to W');
update private.catalog_video_swaps set accepted_at = now() - interval '25 hours' where catalog_material_id=pg_temp.v('c11') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select is((pg_temp.sw(pg_temp.v('c11'))).state, 'lapsed', 'the first swap lapses with X''s use still there');
select is(pg_temp.has_use(pg_temp.v('c11'), pg_temp.v('x')), true, 'X''s use is still there');
select is(pg_temp.swap(pg_temp.v('c11'), pg_temp.v('y'), pg_temp.v('w'))->>'state', 'accepted', 'c11 goes from W to Y');
update private.catalog_video_swaps set accepted_at = now() - interval '25 hours' where catalog_material_id=pg_temp.v('c11') and state='accepted';
select public.service_settle_catalog_video_swaps(50);
select is((select count(*)::integer from private.catalog_video_swaps where catalog_material_id=pg_temp.v('c11') and state='lapsed'), 2, 'both swaps are lapsed');
select ok(not exists (select 1 from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('x')) where catalog_material_id=pg_temp.v('c11')), 'c11 is not under X (the first video)');
select ok(not exists (select 1 from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('w')) where catalog_material_id=pg_temp.v('c11')), 'nor under W (the second)');
select ok(exists (select 1 from private.catalog_reinsert_targets(pg_temp.team(), pg_temp.v('y')) where catalog_material_id=pg_temp.v('c11') and blocker is null), 'but under Y (where it is), with no blocker');

-- 8. «Replace inserts» of X leaves a closed swap's catalog alone -----------------------------------
update private.catalog_video_swaps set state='lapsed', closed_at=now() where catalog_material_id=pg_temp.v('c5') and state='accepted';
insert into seen select 'c4-before', to_jsonb(md5((select row(c.video_material_id, c.video_link, c.current_video_link, c.variant)::text from public.team_product_catalogs c where c.material_id=pg_temp.v('c4'))
  ||pg_temp.used(pg_temp.v('c4'))));
select pg_temp.run('runx', pg_temp.v('x'), pg_temp.cid('f'), 1100, 'X (reinsert).mp4');
insert into seen select 'cand', jsonb_build_object('id', pg_temp.register('runx', pg_temp.v('x'), pg_temp.v('c2')));
select is(pg_temp.accept(pg_temp.v('cand'))->>'state', 'accepted', '«replace inserts» of X is accepted though c4 still has X''s use');
select ok(not ((select targets from private.catalog_reinsert_candidates where id=pg_temp.v('cand')) @> jsonb_build_array(jsonb_build_object('catalogId', pg_temp.v('c4')))),
 'its targets do not name c4');
select is(to_jsonb(md5((select row(c.video_material_id, c.video_link, c.current_video_link, c.variant)::text from public.team_product_catalogs c where c.material_id=pg_temp.v('c4'))
  ||pg_temp.used(pg_temp.v('c4')))), pg_temp.j('c4-before'), 'and c4 is not changed by it');
update private.catalog_reinsert_candidates set state='applied', applied_at=now() where id=pg_temp.v('cand');

-- 9. The name of X after it is in the trash --------------------------------------------------------
select is(pg_temp.swap(pg_temp.v('c7'), pg_temp.v('y'), pg_temp.v('x'))->>'state', 'accepted', 'c7 is accepted');
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.v('x');
insert into seen select 'read5', public.service_read_catalog_reinserts(pg_temp.team(), pg_temp.editor(), array[pg_temp.v('y')]);
select is((select e->'swap'->>'fromMaterialId'||':'||coalesce(e->'swap'->>'fromName', '-') from jsonb_array_elements(pg_temp.j('read5')->'videos'->0->'catalogs') e where e->>'catalogId'=pg_temp.v('c7')::text),
 pg_temp.v('x')||':-', 'read: with X in the trash its name is null');
select is(pg_temp.j('read5')->'swap', 'true'::jsonb, 'read: still the server''s mark');

select * from finish();
rollback;
