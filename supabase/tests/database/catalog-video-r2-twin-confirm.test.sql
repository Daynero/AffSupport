begin;
select plan(15);

-- 20270221106000: a round of a catalog whose file is a second copy of the same content confirms the
-- shared public video; a copy whose object is erased is not brought back.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0f1a2b0-0000-4000-8000-000000000001','authenticated','authenticated','confirm-owner@test.invalid','{}','{}'),
 ('c0f1a2b0-0000-4000-8000-000000000002','authenticated','authenticated','confirm-stranger@test.invalid','{}','{}');
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('c0f1a2b0-0000-4000-8000-000000000001',1000000);
create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0f1a2b0-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.upload_in(p_parent uuid, p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', p_parent, 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$ select pg_temp.upload_in(pg_temp.root(), p_key, p_content, p_bytes, p_name, p_ingress) $$;
create function pg_temp.catalog_in(p_n integer, p_source uuid, p_parent uuid) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_link jsonb;
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), p_source);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
    'catalog:confirm-0272-'||p_n::text,'catalog:confirm-0272-'||p_n::text,p_source,p_parent,'clip catalog '||p_n::text,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'clip catalog '||p_n::text,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),p_source,(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n::text,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
create function pg_temp.catalog(p_n integer, p_source uuid) returns uuid language sql as $$ select pg_temp.catalog_in(p_n, p_source, pg_temp.root()) $$;
create function pg_temp.folder(p_parent uuid, p_name text) returns jsonb language sql as $$
  select jsonb_build_object('id', public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','create_folder','parentMaterialId',p_parent,'name',p_name))->'materials'->0->>'id') $$;
create function pg_temp.act(p_action text, p_ids uuid[]) returns text language sql as $$
  select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action',p_action,'materialIds',to_jsonb(p_ids)))->>'kind' $$;
create function pg_temp.empty(p_ids uuid[]) returns jsonb language sql as $$
  select public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), p_ids) $$;
create function pg_temp.life(p_label text) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.public_video(p_label text) returns text language sql as $$
  select coalesce((select string_agg(state, ',') from private.catalog_video_r2_copies where source_material_id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.age(p_label text, p_days integer) returns void language sql as $$
  update public.team_materials set trashed_at=now()-make_interval(days=>p_days) where id=pg_temp.id(p_label) $$;
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Confirm space','confirm-space-key-1');
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;

create function pg_temp.confirm(p_catalog text, p_source text) returns void language sql as $$
  select public.service_catalog_video_r2_confirm_use(pg_temp.id(p_catalog),'r2',
    jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.id(p_source),'sourceVersion',repeat('a',64)))) $$;
create function pg_temp.uses(p_catalog text) returns text language sql as $$
  select coalesce((select string_agg((select label from seen where value->>'id'=link.source_material_id::text), ',' order by link.source_material_id)
    from private.catalog_video_r2_uses link where link.catalog_material_id=pg_temp.id(p_catalog)),'none') $$;
create function pg_temp.resolve(p_catalog text, p_source text) returns jsonb language sql as $$
  select public.service_catalog_video_r2_resolve(pg_temp.id(p_catalog),pg_temp.id(p_source),repeat('a',64),400,'video/mp4',null,null,pg_temp.team(),true) $$;

insert into seen select 'V1', pg_temp.upload('confirm-v1-00001', repeat('a',64), 400, 'V1.mp4', 'explorer');
insert into seen select 'C1', jsonb_build_object('id', pg_temp.catalog(1, pg_temp.id('V1')));
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
insert into seen select 'D', pg_temp.folder(pg_temp.root(), 'D');
insert into seen select 'V2', jsonb_build_object('id', public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
  jsonb_build_object('action','copy','materialIds',jsonb_build_array(pg_temp.id('V1')),'targetFolderId',pg_temp.id('D')))->'materials'->0->>'id');
insert into seen select 'C2', jsonb_build_object('id', pg_temp.catalog_in(2, pg_temp.id('V2'), pg_temp.id('D')));
savepoint twins;

select lives_ok($$select pg_temp.confirm('C2','V2')$$,'a round of the second file''s catalog confirms the shared video');
select is(pg_temp.uses('C2'),'V2','its use names its own file');
select is(pg_temp.uses('C1')||' '||pg_temp.public_video('V1'),'V1 ready','the first catalog keeps its own');

-- A use that was lost is written again, by the content and by the copy alike.
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.id('C2');
select lives_ok($$select pg_temp.confirm('C2','V2')$$,'the round of a catalog that lost its use');
select is(pg_temp.uses('C2'),'V2','writes it again');
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.id('C2');
select lives_ok($$select public.service_catalog_video_r2_confirm_use(pg_temp.id('C2'),'r2',jsonb_build_array(jsonb_build_object(
  'sourceMaterialId',pg_temp.id('V2'),'copyId',(select id from private.catalog_video_r2_copies where team_id=pg_temp.team()))))$$,'and by the copy');
select is(pg_temp.uses('C2'),'V2','the same');
select is(pg_temp.act('trash',array[pg_temp.id('C1')]),'ok','the first catalog goes');
delete from public.team_materials where id=pg_temp.id('C1');
select is(pg_temp.public_video('V1'),'ready','the video the second one confirmed stays');

-- Another content is not let in by the copy of this one.
insert into seen select 'W', pg_temp.upload('confirm-w-000001', repeat('b',64), 100, 'W.mp4', 'explorer');
select throws_ok($$select public.service_catalog_video_r2_confirm_use(pg_temp.id('C2'),'r2',jsonb_build_array(jsonb_build_object(
  'sourceMaterialId',pg_temp.id('W'),'copyId',(select id from private.catalog_video_r2_copies where team_id=pg_temp.team()))))$$,
 'P0001','VIDEO_R2_CATALOG_WRITE_FAILED','a file with another content is refused');
rollback to twins;

-- A copy whose object is gone is not brought back.
update private.catalog_video_r2_copies set state='retiring', retire_after=now()-interval '1 hour', retire_reason='catalog_deleted',
  last_error='VIDEO_R2_CLEANUP_PARTIAL' where team_id=pg_temp.team();
select throws_ok($$select pg_temp.confirm('C2','V2')$$,'P0001','VIDEO_R2_CATALOG_WRITE_FAILED','the confirm refuses a copy whose object is erased');
select is(pg_temp.resolve('C1','V1')->>'url',null,'and nobody is given its address');
select is(pg_temp.public_video('V1'),'retiring','it goes on to be deleted');
update private.catalog_video_r2_copies set last_error=null where team_id=pg_temp.team();
select isnt(pg_temp.resolve('C1','V1')->>'url',null,'one that only waits is given');
select is(pg_temp.public_video('V1'),'ready','and lives again');

select * from finish();
rollback;
