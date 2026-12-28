begin;
select plan(23);

-- What leaves with a catalog of an R2 space when it is erased from the trash (20261227220000): its
-- feed, its updater's item, the copies its updater made (the files in «Restitched» and their bytes)
-- and a run still making its next video. Its original video stays, and so does anything else in the
-- trash. Trashing alone erases nothing (20270221110000): `service_purge_trashed_space_catalogs`,
-- which older functions still call, does nothing.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05272200-0000-4000-8000-000000000001','authenticated','authenticated','purge-owner@test.invalid','{}','{}'),
 ('05272200-0000-4000-8000-000000000002','authenticated','authenticated','purge-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05272200-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05272200-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
-- A catalog of one video, with its feed committed and linked.
create function pg_temp.catalog(p_n integer, p_source uuid) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_link jsonb;
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), p_source);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
    'catalog:purge-0272-'||p_n::text,'catalog:purge-0272-'||p_n::text,p_source,pg_temp.root(),'clip catalog '||p_n::text,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'clip catalog '||p_n::text,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),p_source,(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n::text,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
create function pg_temp.trash(p_id uuid) returns jsonb language sql as $$
  select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds', jsonb_build_array(p_id))) $$;
create function pg_temp.used() returns bigint language sql as $$
  select coalesce((select sum(bytes) from public.space_storage_usage where team_id=pg_temp.team()),0)::bigint $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Purge space','purge-space-key-1');
insert into seen select 'source', pg_temp.upload('purge-source-0001', repeat('a',64), 400, 'Clip.mp4', 'explorer');
insert into seen select 'note', pg_temp.upload('purge-note-000001', repeat('c',64), 70, 'Other.mp4', 'explorer');
insert into seen select 'gone', jsonb_build_object('id', pg_temp.catalog(1, pg_temp.id('source')));
insert into seen select 'kept', jsonb_build_object('id', pg_temp.catalog(2, pg_temp.id('source')));
-- What the updater made for the first catalog: its video in use and its spare, in the space.
insert into seen select 'inuse', pg_temp.upload('purge-inuse-00001', repeat('b',64), 150, 'Clip restitched 1.mp4', 'agent_output');
insert into seen select 'spare', pg_temp.upload('purge-spare-00001', repeat('d',64), 160, 'Clip restitched 2.mp4', 'agent_output');
insert into seen select 'other-spare', pg_temp.upload('purge-spare-00002', repeat('f',64), 170, 'Clip restitched 3.mp4', 'agent_output');
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link) values
 (pg_temp.id('inuse'), pg_temp.id('gone'), pg_temp.team(), 'in_use', 'space:'||pg_temp.id('inuse')::text, 'https://videos.test/v/in-use.mp4'),
 (pg_temp.id('spare'), pg_temp.id('gone'), pg_temp.team(), 'spare', 'space:'||pg_temp.id('spare')::text, 'https://videos.test/v/spare.mp4'),
 (pg_temp.id('other-spare'), pg_temp.id('kept'), pg_temp.team(), 'spare', 'space:'||pg_temp.id('other-spare')::text, 'https://videos.test/v/other.mp4');
-- And a run still making its next video.
insert into seen select 'op', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
  'updater-purge-run-1', 'request:updater-purge-run-1', pg_temp.id('source'), pg_temp.root(), 'clip restitched 9.mp4',
  now()+interval '30 minutes', 400) op;
select public.service_transition_team_operation((pg_temp.v('op')->>'operation_id')::uuid, 'running', 'awaiting_agent', 0, null, null, false);
insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state,lease_owner,operation_id,lease_token_hash,lease_expires_at)
 values (pg_temp.id('gone'), pg_temp.team(), 'leased', pg_temp.owner(), (pg_temp.v('op')->>'operation_id')::uuid,
  decode(repeat('01',32),'hex'), now()+interval '2 minutes');
insert into seen select 'used-before', to_jsonb(pg_temp.used());
insert into seen select 'removals-before', to_jsonb((select count(*) from private.catalog_feed_removals));

-- 1. Who may, and what counts ------------------------------------------------------------------
select ok(not has_function_privilege('authenticated','public.service_purge_trashed_space_catalogs(uuid,uuid,uuid[])','execute'),
 'only the service calls it');
select throws_ok($$select public.service_empty_space_trash('05272200-0000-4000-8000-000000000002', pg_temp.team(), array[pg_temp.id('gone')])$$,
 null, null, 'a person outside the space erases nothing');
select is(public.service_purge_trashed_space_catalogs(pg_temp.owner(), pg_temp.team(), '{}'::uuid[]),
 '{"deleted":0,"kept":0}'::jsonb,'nothing asked, nothing done');
select is(public.service_purge_trashed_space_catalogs(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('gone')]),
 '{"deleted":0,"kept":1}'::jsonb,'a catalog that is not in the trash is left alone');
select is((pg_temp.trash(pg_temp.id('note'))->>'kind'),'ok','an ordinary file goes to the trash');
select is(public.service_purge_trashed_space_catalogs(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('note')]),
 '{"deleted":0,"kept":1}'::jsonb,'and stays there');

-- 2. The catalog leaves for good, with everything that was only its own -------------------------
select is((pg_temp.trash(pg_temp.id('gone'))->>'kind'),'ok','the catalog is trashed');
select is(public.service_purge_trashed_space_catalogs(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('gone')]),
 '{"deleted":0,"kept":1}'::jsonb,'and nothing erases it at once');
select is(public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('gone')])->>'deleted','1',
 'erased from the trash');
select ok(not exists(select 1 from public.team_materials where id=pg_temp.id('gone'))
  and not exists(select 1 from public.team_product_catalogs where material_id=pg_temp.id('gone')),'no row of it is left');
select is((select count(*)::integer from public.team_catalog_updater_items where catalog_material_id=pg_temp.id('gone'))
  + (select count(*)::integer from public.team_catalog_update_profiles where catalog_material_id=pg_temp.id('gone'))
  + (select count(*)::integer from private.catalog_restitch_jobs where catalog_material_id=pg_temp.id('gone'))
  + (select count(*)::integer from private.catalog_video_r2_uses where catalog_material_id=pg_temp.id('gone')),0,
 'the updater, its job and its video uses forget it');
select is((select count(*) from private.catalog_feed_removals), (pg_temp.v('removals-before')#>>'{}')::bigint + 1,
 'its feed is queued for removal');
select ok(not exists(select 1 from public.team_materials where id in (pg_temp.id('inuse'), pg_temp.id('spare'))),
 'the copies its updater made leave the space');
select is((select count(*)::integer from public.team_catalog_restitch_copies where catalog_material_id=pg_temp.id('gone')),0,
 'with their records');
select is((select count(*)::integer from public.space_object_purges where team_id=pg_temp.team() and reason='catalog_deleted' and state='due'),2,
 'and their bytes are queued to be freed');
select is((select state from public.team_operations where id=(pg_temp.v('op')->>'operation_id')::uuid),'canceled',
 'the run that was making its next video is canceled');

-- 3. What stays --------------------------------------------------------------------------------
select is((select lifecycle from public.team_materials where id=pg_temp.id('source')),'active','the original video stays');
select is((select lifecycle from public.team_materials where id=pg_temp.id('note')),'trashed','the other file is still in the trash');
select ok(exists(select 1 from public.team_product_catalogs where material_id=pg_temp.id('kept'))
  and exists(select 1 from public.team_materials where id=pg_temp.id('other-spare') and lifecycle='active'),
 'another catalog of the same video keeps its row and its spare');
select is((pg_temp.v('used-before')#>>'{}')::bigint - pg_temp.used(), (1024 + 150 + 160 + 70)::bigint,
 'the space''s memory gives back exactly its feed, its two copies and the file in the trash');

-- 4. A copy forgotten while its catalog lives keeps its file -----------------------------------
delete from public.team_catalog_restitch_copies where material_id=pg_temp.id('other-spare');
select is((select lifecycle from public.team_materials where id=pg_temp.id('other-spare')),'active',
 'a copy record removed for another reason does not take the file');

-- 5. The last catalog -----------------------------------------------------------------------------
select is((pg_temp.trash(pg_temp.id('kept'))->>'kind'),'ok','the second catalog is trashed');
select is(public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('kept')])->>'deleted','1',
 'and leaves as well');

select * from finish();
rollback;
