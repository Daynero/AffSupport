begin;
select plan(29);

-- 20270323100000: a creation that ended leaves no set of variations open. An open set reads as
-- «Re-stitching…» for «Swap video» and «Replace inserts» of its video (private.catalog_reinsert_targets).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08840000-0000-4000-8000-000000000001','authenticated','authenticated','swap-owner@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000002','authenticated','authenticated','swap-editor@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000003','authenticated','authenticated','swap-viewer@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000004','authenticated','authenticated','swap-noprocess@test.invalid','{}','{}'),
 ('08840000-0000-4000-8000-000000000005','authenticated','authenticated','swap-noedit@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('08840000-0000-4000-8000-000000000001',200000),
 ('08840000-0000-4000-8000-000000000002',200000);
update private.catalog_video_r2_config set enabled=true, policy_confirmed_at=now(), public_origin='https://catalog-videos.test';

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.viewer() returns uuid language sql as $$ select '08840000-0000-4000-8000-000000000003'::uuid $$;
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
-- A catalog of the space showing p_video, as a creation links its feed without naming its sets.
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
-- A creation about to register: one set for each video, each with one variation (null: not made).
create function pg_temp.creation(p_label text, p_videos uuid[], p_outputs uuid[]) returns uuid language plpgsql as $$
declare v_id uuid := gen_random_uuid(); v_set uuid; n integer;
begin
  insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
  values (v_id,pg_temp.team(),p_videos[1],pg_temp.editor(),'product-catalog:'||gen_random_uuid(),md5(p_label),
    '{"catalogVideoProtocolVersion":1,"restitchEnabled":true,"videoVariationCount":1}',90,'finalized');
  for n in 1 .. cardinality(p_videos) loop
    v_set := gen_random_uuid();
    insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_content_id,settings,settings_digest,variant_count)
    values (v_set,pg_temp.team(),pg_temp.editor(),v_id,p_videos[n],pg_temp.content_of(p_videos[n]),'{}',repeat('1',64),1);
    insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,attempt,output_material_id)
    values (v_set,0,gen_random_uuid(),pg_temp.team(),1,p_outputs[n]);
  end loop;
  insert into seen values (p_label, jsonb_build_object('id', v_id));
  return v_id;
end $$;
create function pg_temp.registers(p_label text, p_outcome text, p_catalog uuid) returns void language sql as $$
  update private.catalog_generation_intents set state='registered',
    result=jsonb_build_object('outcome',p_outcome,'catalog',jsonb_build_object('materialId',p_catalog)) where id=pg_temp.v(p_label) $$;
create function pg_temp.sets(p_label text) returns text language sql as $$
  select string_agg(state||':'||coalesce((select s.label from seen s where s.value->>'id'=catalog_material_id::text limit 1),'-'), ',' order by created_at, id)
    from private.space_catalog_variant_sets where catalog_intent_id=pg_temp.v(p_label) $$;
-- What stops a swap of the video as a whole, whatever its catalogs say.
create function pg_temp.stops(p_video uuid) returns text language sql as $$
  select string_agg(blocker, ',' order by blocker) from private.catalog_reinsert_targets(pg_temp.team(), p_video) where catalog_material_id is null $$;
create function pg_temp.settle(p_label text) returns integer language sql as $$
  select private.settle_ended_creation_sets(pg_temp.v(p_label)) $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Open sets','registered-open-sets-1');
insert into public.team_members(team_id,user_id,base_role,permission_overrides) values (pg_temp.team(),pg_temp.editor(),'editor','{}');
insert into seen select 'v'||n, pg_temp.upload('open-set-video-'||lpad(n::text,6,'0'), md5('open'||n)||md5('set'||n), 100+n, 'V'||n||'.mp4') from generate_series(1,24) n;

-- 1. A catalog of two videos whose link was not told of the sets (before 1.8.2) -------------------
select pg_temp.catalog('c1', pg_temp.v('v1'), false);
select public.service_space_catalog_video_link(pg_temp.team(),pg_temp.editor(),pg_temp.v(x)) from unnest(array['v3','v4']) x;
update public.team_product_catalogs set settings_snapshot = settings_snapshot || jsonb_build_object('_catalogCreatives',
  jsonb_build_array(jsonb_build_object('materialId',pg_temp.v('v1')),jsonb_build_object('materialId',pg_temp.v('v2')))) where material_id=pg_temp.v('c1');
select pg_temp.creation('two', array[pg_temp.v('v1'),pg_temp.v('v2')], array[pg_temp.v('v3'),pg_temp.v('v4')]);
select is(pg_temp.stops(pg_temp.v('v1')), 'creating,restitch', 'a creation under way stops a swap of its video');
select pg_temp.registers('two', 'created', pg_temp.v('c1'));
select is(pg_temp.sets('two'), 'ready:c1,ready:c1', 'registered, both sets join the catalog it made');
select is(coalesce(pg_temp.stops(pg_temp.v('v1')),'')||coalesce(pg_temp.stops(pg_temp.v('v2')),''), '', 'and neither video is held by a re-stitch any more');
select is((select count(*)::int from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('c1')
  and source_material_id in (pg_temp.v('v3'),pg_temp.v('v4'))), 2, 'the catalog uses the copies its rows show, so they are not erased');

-- 2. The catalog was already there ----------------------------------------------------------------
select public.service_space_catalog_video_link(pg_temp.team(),pg_temp.editor(),pg_temp.v('v6'));
select pg_temp.creation('existing', array[pg_temp.v('v5')], array[pg_temp.v('v6')]);
select pg_temp.registers('existing', 'existing', pg_temp.v('c1'));
select is(pg_temp.sets('existing'), 'canceled:-', 'a creation that found another catalog closes its set and binds nothing');
select is(pg_temp.stops(pg_temp.v('v5')), null, 'its video is free');
select is((select lifecycle from public.team_materials where id=pg_temp.v('v6')), 'active', 'the file it made stays a file of the space');

-- 3. Left behind before this migration, its public copy erased since -------------------------------
alter table private.catalog_generation_intents disable trigger ended_creation_settles_its_sets;
select pg_temp.catalog('c3', pg_temp.v('v7'), false);
select pg_temp.creation('old', array[pg_temp.v('v7')], array[pg_temp.v('v8')]);
select pg_temp.registers('old', 'created', pg_temp.v('c3'));
select is(pg_temp.stops(pg_temp.v('v7')), 'restitch', 'a set left open holds its video for good');
select is(pg_temp.settle('old'), 1, 'it is settled');
select is(pg_temp.sets('old'), 'canceled:-', 'closed: nothing it made can be shown');
select is(pg_temp.stops(pg_temp.v('v7')), null, 'the video is free');
select is((select lifecycle from public.team_materials where id=pg_temp.v('v8')), 'active', 'its file stays');
select is(pg_temp.settle('old'), 0, 'a second pass finds nothing');

-- 4. Alive or still needed: untouched --------------------------------------------------------------
select pg_temp.creation('waiting', array[pg_temp.v('v9')], array[pg_temp.v('v10')]);
update private.catalog_generation_intents set state='interrupted' where id=pg_temp.v('waiting');
select is(pg_temp.settle('waiting'), 0, 'a creation not registered yet keeps its set, complete or not');
select is(pg_temp.sets('waiting')||' '||pg_temp.stops(pg_temp.v('v9')), 'preparing:- creating,restitch', 'and its video still waits');

select pg_temp.creation('leased', array[pg_temp.v('v11')], array[null::uuid]);
update private.space_catalog_variants set job_id=gen_random_uuid(), lease_hash=decode(repeat('ab',32),'hex'), lease_expires_at=clock_timestamp()+interval '5 minutes'
 where set_id in (select id from private.space_catalog_variant_sets where catalog_intent_id=pg_temp.v('leased'));
select pg_temp.registers('leased', 'created', pg_temp.v('c3'));
select is(pg_temp.settle('leased')||' '||pg_temp.sets('leased'), '0 preparing:-', 'a set a computer holds is left alone');
update private.space_catalog_variants set job_id=null, lease_hash=null, lease_expires_at=null,
    operation_id=(select operation_id from public.service_start_team_operation(pg_temp.team(),pg_temp.editor(),'process','open-set-run-1','open-set-run-1',
      pg_temp.v('v11'),pg_temp.root(),'run',now()+interval '1 hour',null))
 where set_id in (select id from private.space_catalog_variant_sets where catalog_intent_id=pg_temp.v('leased'));
select is(pg_temp.settle('leased')||' '||pg_temp.sets('leased'), '0 preparing:-', 'and so is one with a run going on');

select pg_temp.creation('round', array[pg_temp.v('v12')], array[null::uuid]);
update private.space_catalog_variant_sets set round_catalog_id=pg_temp.v('c3'), round_segment=0 where catalog_intent_id=pg_temp.v('round');
select pg_temp.registers('round', 'created', pg_temp.v('c3'));
select is(pg_temp.settle('round')||' '||pg_temp.sets('round'), '0 preparing:-', 'a set of a catalog''s round belongs to the round');

-- 5. The pass of every five minutes ----------------------------------------------------------------
select is(private.sweep_ended_creation_sets(), 0, 'the pass leaves the same ones alone');
update public.team_operations set state='failed', finished_at=now() where id=(select operation_id from private.space_catalog_variants
  where set_id in (select id from private.space_catalog_variant_sets where catalog_intent_id=pg_temp.v('leased')));
select is(private.sweep_ended_creation_sets(), 1, 'the run over, the pass takes its set');
select is(pg_temp.sets('leased')||' '||pg_temp.sets('waiting')||' '||pg_temp.sets('round'), 'canceled:- preparing:- preparing:-', 'and only that one');
alter table private.catalog_generation_intents enable trigger ended_creation_settles_its_sets;

-- 6. More ends -------------------------------------------------------------------------------------
select pg_temp.creation('made', array[pg_temp.v('v13')], array[pg_temp.v('v14')]);
update private.space_catalog_variants set job_id=gen_random_uuid(), lease_hash=decode(repeat('ab',32),'hex'), lease_expires_at=clock_timestamp()+interval '2 minutes'
 where set_id in (select id from private.space_catalog_variant_sets where catalog_intent_id=pg_temp.v('made'));
select pg_temp.registers('made', 'existing', pg_temp.v('c1'));
select is(pg_temp.sets('made'), 'canceled:-', 'a file already made is no work under way, its lease given back or not');

select pg_temp.creation('stopped', array[pg_temp.v('v15'),pg_temp.v('v16')], array[pg_temp.v('v17'),null]);
update private.catalog_generation_intents set state='canceled' where id=pg_temp.v('stopped');
select is(pg_temp.sets('stopped'), 'canceled:-,canceled:-', 'a canceled creation closes every set it had');

select pg_temp.catalog('c4', pg_temp.v('v18'), false);
select public.service_space_catalog_video_link(pg_temp.team(),pg_temp.editor(),pg_temp.v(x)) from unnest(array['v20','v21']) x;
select pg_temp.creation('other', array[pg_temp.v('v19')], array[pg_temp.v('v20')]);
select pg_temp.registers('other', 'created', pg_temp.v('c4'));
select is(pg_temp.sets('other'), 'canceled:-', 'a set of a video the catalog does not show is not bound to it');
select pg_temp.creation('again', array[pg_temp.v('v18')], array[pg_temp.v('v21')]);
select pg_temp.registers('again', 'recreated', pg_temp.v('c4'));
select is(pg_temp.sets('again'), 'ready:c4', 'a catalog made again takes its set');

create or replace function private.space_catalog_variant_progress(p_set uuid) returns jsonb language plpgsql stable security definer set search_path='' as
$$ begin raise exception 'TEST_FAILURE' using errcode='55000'; end $$;
select pg_temp.catalog('c5', pg_temp.v('v22'), false);
select pg_temp.creation('broken', array[pg_temp.v('v22')], array[pg_temp.v('v23')]);
select pg_temp.registers('broken', 'created', pg_temp.v('c5'));
select is((select state from private.catalog_generation_intents where id=pg_temp.v('broken')), 'registered', 'an error in the settle does not undo the registration');
select is((select count(*)::int from private.settle_row_failures where scope='ended_creation_sets' and row_id=pg_temp.v('broken')), 1, 'it is written down, for the pass to come back');

-- 7. Nobody but the database settles ---------------------------------------------------------------
select is(has_function_privilege('authenticated','private.settle_ended_creation_sets(uuid)','execute')
  or has_function_privilege('service_role','private.settle_ended_creation_sets(uuid)','execute'), false, 'no role calls the settle');
select has_trigger('private','catalog_generation_intents','ended_creation_settles_its_sets','the end of a creation settles its sets');

select * from finish();
rollback;
