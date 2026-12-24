begin;
select plan(30);

-- 20270221104000: two files with the same content share one public video; it serves the second
-- catalog after the first one and its file were deleted.
-- 20270221105000: a trashed folder is erased only when nothing is left in it.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05cd5b00-0000-4000-8000-000000000001','authenticated','authenticated','twins-owner@test.invalid','{}','{}'),
 ('05cd5b00-0000-4000-8000-000000000002','authenticated','authenticated','twins-stranger@test.invalid','{}','{}');
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05cd5b00-0000-4000-8000-000000000001',1000000);
create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05cd5b00-0000-4000-8000-000000000001'::uuid $$;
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
    'catalog:twins-0272-'||p_n::text,'catalog:twins-0272-'||p_n::text,p_source,p_parent,'clip catalog '||p_n::text,now()+interval '1 hour',null);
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
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Twins space','twins-space-key-1');
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;
create function pg_temp.parent_there(p_label text) returns boolean language sql as $$
  select exists (select 1 from public.team_materials file join public.team_materials parent
    on parent.id::text = file.parent_folder_id and parent.lifecycle = 'active' where file.id = pg_temp.id(p_label)) $$;
create function pg_temp.for_good(p_label text) returns text language sql as $$
  select public.service_delete_space_materials_for_good(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.id(p_label))))->>'deleted' $$;

-- 1. The same content twice ----------------------------------------------------------------------
savepoint empty_space;
insert into seen select 'V1', pg_temp.upload('twins-v1-0000001', repeat('a',64), 400, 'V1.mp4', 'explorer');
insert into seen select 'C1', jsonb_build_object('id', pg_temp.catalog(1, pg_temp.id('V1')));
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
insert into seen select 'D', pg_temp.folder(pg_temp.root(), 'D');
insert into seen select 'V2', jsonb_build_object('id', public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
  jsonb_build_object('action','copy','materialIds',jsonb_build_array(pg_temp.id('V1')),'targetFolderId',pg_temp.id('D')))->'materials'->0->>'id');
insert into seen select 'C2', jsonb_build_object('id', pg_temp.catalog_in(2, pg_temp.id('V2'), pg_temp.id('D')));
select is((select count(*) from private.catalog_video_r2_copies where team_id=pg_temp.team()),1::bigint,'two files with one content have one public video');
select is((select copy.source_material_id from private.catalog_video_r2_uses link join private.catalog_video_r2_copies copy on copy.id=link.copy_id
  where link.catalog_material_id=pg_temp.id('C2') and link.source_material_id=pg_temp.id('V2')),pg_temp.id('V1'),
 'the second catalog holds the copy the first file made');
select ok(not exists(select 1 from private.catalog_reinsert_targets(pg_temp.team(),pg_temp.id('V1')) target where target.catalog_material_id=pg_temp.id('C2')),
 'and is not a catalog of the first file');
savepoint twins;
create function pg_temp.retiring_copy_is(p_lease interval, p_error text) returns text language plpgsql as $$
declare v_state text;
begin
  delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.id('C2');
  update private.catalog_video_r2_copies set state='retiring', retire_after=now()-interval '1 hour', retire_reason='catalog_deleted',
    lease_until=clock_timestamp()+p_lease, last_error=p_error where team_id=pg_temp.team();
  perform private.space_catalog_use_copy(pg_temp.id('C2'), pg_temp.team(), pg_temp.id('V2'), false);
  select copy.state||' '||(select count(*) from private.catalog_video_r2_uses where catalog_material_id=pg_temp.id('C2')) into v_state
    from private.catalog_video_r2_copies copy where copy.team_id=pg_temp.team();
  return v_state;
end $$;
select is(pg_temp.retiring_copy_is(null,null),'ready 1','a copy that only waits to be erased comes back for a catalog');
select is(pg_temp.retiring_copy_is(interval '90 seconds',null),'retiring 0','one that is being erased does not');
select is(pg_temp.retiring_copy_is(null,'VIDEO_R2_CLEANUP_PARTIAL'),'retiring 0','nor one whose object is gone already');
rollback to twins;
select is(pg_temp.act('trash',array[pg_temp.id('C1')]),'ok','the first catalog in the trash');
select lives_ok($$select public.service_purge_trashed_space_catalogs(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('C1')])$$,'and deleted');
-- Since 20270221110000 it waits in the trash for seven days; here they are over.
delete from public.team_materials where id=pg_temp.id('C1') and lifecycle='trashed';
select is(pg_temp.public_video('V1'),'ready','the public video goes on serving the second catalog');
select is(pg_temp.for_good('V1'),'0','«Видалити назавжди» for the first file erases nothing');
select is(pg_temp.life('V1')||' '||pg_temp.life('C2')||' '||pg_temp.public_video('V1'),'trashed active ready','it waits in the trash, the address works');
select pg_temp.age('V1',8);
select public.service_expire_space_trash(200) is not null as ran \gset
select is(pg_temp.life('V1')||' '||pg_temp.public_video('V1'),'trashed ready','and the clock does not take it either');
select is(pg_temp.act('trash',array[pg_temp.id('C2')]),'ok','the second catalog in the trash');
delete from public.team_materials where id=pg_temp.id('C2');
select is(pg_temp.for_good('V1'),'1','with no catalog left the first file leaves');
select is(pg_temp.life('V1')||' '||pg_temp.life('V2')||' '||pg_temp.public_video('V1'),'gone active gone','its public video with it, the second file stays');
rollback to empty_space;

-- 2. Folders -------------------------------------------------------------------------------------
insert into seen select 'S', pg_temp.upload('twins-s-00000001', repeat('c',64), 300, 'S.mp4', 'explorer');
insert into seen select 'F', pg_temp.folder(pg_temp.root(), 'F');
insert into seen select 'G', pg_temp.folder(pg_temp.id('F'), 'G');
insert into seen select 'H', pg_temp.folder(pg_temp.id('G'), 'H');
insert into seen select 'I', pg_temp.folder(pg_temp.id('F'), 'I');
insert into seen select 'V', pg_temp.upload_in(pg_temp.id('H'), 'twins-v-00000001', repeat('a',64), 400, 'V.mp4', 'explorer');
insert into seen select 'P', pg_temp.upload_in(pg_temp.id('G'), 'twins-p-00000001', repeat('b',64), 100, 'P.mp4', 'explorer');
insert into seen select 'C', jsonb_build_object('id', pg_temp.catalog(3, pg_temp.id('S')));
savepoint free_folder;
select is(pg_temp.act('trash',array[pg_temp.id('F')]),'ok','a folder of folders in the trash');
select results_eq($$select deleted, cardinality(held), remaining from private.space_trash_delete_until(pg_temp.team(), array[pg_temp.id('F')], 'trash_emptied', now()-interval '1 hour')$$,
 $$values (1, 0, 5)$$,'a portion that ends early takes one');
select is((select count(*) from public.team_materials where id in (pg_temp.id('V'),pg_temp.id('P'))),1::bigint,'and it is a file, not a folder');
select is(pg_temp.empty(array[pg_temp.id('F')])->>'deleted','5','the rest leaves whole, from the bottom up');
rollback to free_folder;

-- V is the second creative of a live catalog.
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id('V')) is not null as linked \gset
select private.space_catalog_use_copy(pg_temp.id('C'), pg_temp.team(), pg_temp.id('V'), true);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
savepoint held_folder;
select is(pg_temp.act('trash',array[pg_temp.id('F')]),'ok','the folder with a video a live catalog links');
select pg_temp.age('F',8);
select public.service_expire_space_trash(200) is not null as ran \gset
select is(pg_temp.life('P')||' '||pg_temp.life('I')||' '||pg_temp.life('V'),'gone gone trashed','after seven days what nobody needs leaves, the video stays');
select is(pg_temp.life('H')||' '||pg_temp.life('G')||' '||pg_temp.life('F'),'trashed trashed trashed','with every folder above it');
select ok((select trashed_at>now()-interval '1 minute' from public.team_materials where id=pg_temp.id('F')),'the folder gets a new clock');
select is(pg_temp.act('restore',array[pg_temp.id('F')]),'ok','the folder comes back');
select is(pg_temp.life('V')||' '||pg_temp.parent_there('V')::text||' '||pg_temp.parent_there('H')::text||' '||pg_temp.parent_there('G')::text,'active true true true',
 'and the video is where it was');
rollback to held_folder;

-- What was trashed by itself does not hold its folder.
select is(pg_temp.act('trash',array[pg_temp.id('V')])||pg_temp.act('trash',array[pg_temp.id('F')]),'okok','the video first, its folder later');
select is(pg_temp.empty(array[pg_temp.id('F')])->>'held','0','the folder leaves without it');
select is(pg_temp.life('F')||' '||pg_temp.life('H')||' '||pg_temp.life('V')||' '||pg_temp.public_video('V'),'gone gone trashed ready','the video waits on its own');
select is(pg_temp.act('restore',array[pg_temp.id('V')]),'ok','and comes back');
select is(pg_temp.life('V')||' '||pg_temp.parent_there('V')::text,'active true','to a place that is there');

select * from finish();
rollback;
