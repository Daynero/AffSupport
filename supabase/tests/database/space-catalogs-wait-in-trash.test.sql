begin;
select plan(54);

-- 20270221110000: a catalog of an R2 space waits seven days in the trash together with its video,
-- its address alive, and comes back with it. The rows of the table «where it was deleted → what
-- happened → how it comes back» that the server answers for.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05cd5b00-0000-4000-8000-000000000001','authenticated','authenticated','waits-owner@test.invalid','{}','{}'),
 ('05cd5b00-0000-4000-8000-000000000002','authenticated','authenticated','waits-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05cd5b00-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05cd5b00-0000-4000-8000-000000000001'::uuid $$;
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
    'catalog:waits-0273-'||p_n::text,'catalog:waits-0273-'||p_n::text,p_source,pg_temp.root(),'clip catalog '||p_n::text,now()+interval '1 hour',null);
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

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Waits space','waits-space-key-1');
insert into seen select 'source', pg_temp.upload('waits-source-0001', repeat('a',64), 400, 'Clip.mp4', 'explorer');
create function pg_temp.act(p_action text, p_ids uuid[]) returns text language sql as $$
  select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action',p_action,'materialIds',to_jsonb(p_ids)))->>'kind' $$;
create function pg_temp.empty(p_ids uuid[]) returns jsonb language sql as $$
  select public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), p_ids) $$;
create function pg_temp.life(p_label text) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.public_video(p_label text) returns text language sql as $$
  select coalesce((select state from private.catalog_video_r2_copies where source_material_id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.queued() returns bigint language sql as $$
  select count(*) from private.catalog_video_r2_purges where team_ref=pg_temp.team() $$;
create function pg_temp.age(p_label text, p_days integer) returns void language sql as $$
  update public.team_materials set trashed_at=now()-make_interval(days=>p_days) where id=pg_temp.id(p_label) $$;

insert into seen select 'second', pg_temp.upload('waits-second-0001', repeat('b',64), 150, 'Second.mp4', 'explorer');
insert into seen select 'plain', pg_temp.upload('waits-plain-00001', repeat('c',64), 70, 'Plain.mp4', 'explorer');
insert into seen select 'text', pg_temp.upload('waits-text-000001', repeat('d',64), 60, 'Plain text.mp4', 'explorer');
insert into seen select 'cat', jsonb_build_object('id', pg_temp.catalog(1, pg_temp.id('source')));
-- The catalog's second creative: it uses the file, the file is not its own video.
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id('second')) is not null as linked \gset
select private.space_catalog_use_copy(pg_temp.id('cat'), pg_temp.team(), pg_temp.id('second'), true);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
-- The repair is older than the ages below, or the clock would give every file its seven more days.
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;

update public.team_materials set companion_of=pg_temp.id('source'), companion_kind='transcript' where id=pg_temp.id('text');
insert into seen select 'folder', (public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
  jsonb_build_object('action','create_folder','name','Offers','materialIds','[]'::jsonb))->'materials'->0);
create function pg_temp.address() returns text language sql as $$
  select (public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id('source'))->>'url')
    ||' '||(select feed_id from public.team_product_catalogs where material_id=pg_temp.id('cat')) $$;
create function pg_temp.lives() returns text language sql as $$
  select pg_temp.life('source')||' '||pg_temp.life('cat')||' '||pg_temp.life('text') $$;
create function pg_temp.rows_in_trash() returns text language sql as $$
  select coalesce(string_agg(name, ', ' order by name),'') from public.team_materials
   where team_id=pg_temp.team() and lifecycle='trashed' and folder_trash_root is null $$;
-- The minute sweep that used to retire a trashed catalog's videos.
create function pg_temp.sweep() returns void language sql as $$
  select public.service_catalog_video_r2_retire_orphans(); $$;
create function pg_temp.forever(p_ids uuid[], p_told uuid[] default null) returns jsonb language sql as $$
  select public.service_delete_space_materials_for_good(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',to_jsonb(p_ids))
    || case when p_told is null then '{}'::jsonb else jsonb_build_object('withCatalogs',to_jsonb(p_told)) end) $$;
insert into seen select 'address', to_jsonb(pg_temp.address());
insert into seen select 'removals', to_jsonb((select count(*) from private.catalog_feed_removals));
savepoint built;

-- 1. A video by itself: the explorer, the storage list, the assistant ----------------------------
select is(pg_temp.act('trash',array[pg_temp.id('source')]),'ok','a video is deleted');
select is(pg_temp.lives(),'trashed trashed trashed','its catalog and its transcript go with it');
select is(pg_temp.rows_in_trash(),'Clip.mp4','as one row in the trash');
select pg_temp.sweep();
select is(pg_temp.public_video('source')||' '||pg_temp.public_video('second'),'ready ready','the videos of its address stay public');
select is(pg_temp.queued(),0::bigint,'nothing is queued to leave the public address');
select is((select count(*) from private.catalog_feed_removals),pg_temp.v('removals')::text::bigint,'nor is its feed');
select is(pg_temp.act('restore',array[pg_temp.id('source')]),'ok','it comes back');
select is(pg_temp.lives(),'active active active','with the catalog and the transcript');
select is(to_jsonb(pg_temp.address()),pg_temp.v('address'),'and the address is the same');
select is((select count(*) from public.team_materials where team_id=pg_temp.team() and folder_trash_root is not null),0::bigint,
 'nothing remembers the trash');
rollback to built;

-- 2. A folder, the catalog lying elsewhere -------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('folder')]),'ok','an empty folder');
rollback to built;
update public.team_materials set parent_folder_id=pg_temp.id('folder')::text where id=pg_temp.id('source');
select is(pg_temp.act('trash',array[pg_temp.id('folder')]),'ok','a folder with the video is deleted');
select is(pg_temp.lives()||' / '||pg_temp.rows_in_trash(),'trashed trashed trashed / Offers','everything goes under the folder');
select pg_temp.sweep();
select is(pg_temp.public_video('source'),'ready','a minute later the video is still public');
select is(pg_temp.act('restore',array[pg_temp.id('folder')]),'ok','the folder comes back');
select is(pg_temp.lives(),'active active active','with all of it');
select is(to_jsonb(pg_temp.address()),pg_temp.v('address'),'and the address is the same');
rollback to built;

-- 3. A catalog by itself: the key, the catalog manager -------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('cat')]),'ok','a catalog is deleted');
select is((public.service_purge_trashed_space_catalogs(pg_temp.owner(),pg_temp.team(),array[pg_temp.id('cat')])->>'deleted'),'0',
 'an older function that asks to erase it at once erases nothing');
select pg_temp.sweep();
select is(pg_temp.lives()||' '||pg_temp.public_video('source'),'active trashed active ready','the catalog waits, the video stays, the address is alive');
select is(pg_temp.act('restore',array[pg_temp.id('cat')]),'ok','it comes back');
select is(pg_temp.life('cat')||' '||(to_jsonb(pg_temp.address())=pg_temp.v('address'))::text,'active true','to the same address');
rollback to built;

-- 4. The catalog first, its video later ----------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('cat')]),'ok','the catalog goes');
select is(pg_temp.act('trash',array[pg_temp.id('source')]),'ok','then its video');
select is(pg_temp.act('restore',array[pg_temp.id('cat')]),'ok','the catalog comes back');
select is(pg_temp.lives(),'active active active','and brings its video, with the transcript');
rollback to built;

-- 5. Both chosen ---------------------------------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('cat'),pg_temp.id('source')]),'ok','both are chosen');
select is(pg_temp.rows_in_trash(),'Clip.mp4','one row in the trash');
rollback to built;

-- 6. A folder that is gone by then ---------------------------------------------------------------
update public.team_materials set parent_folder_id=pg_temp.id('folder')::text where id=pg_temp.id('cat');
select is(pg_temp.act('trash',array[pg_temp.id('source')]),'ok','the video goes, its catalog with it');
select is(pg_temp.act('trash',array[pg_temp.id('folder')]),'ok','then the folder where the catalog lay');
select is(pg_temp.act('restore',array[pg_temp.id('source')]),'ok','the video comes back');
select is((select parent_folder_id::uuid from public.team_materials where id=pg_temp.id('cat')),pg_temp.root(),'the catalog lies in the root');
rollback to built;

-- 7. For good ------------------------------------------------------------------------------------
select is(pg_temp.forever(array[pg_temp.id('source')])-'materials'-'contentRevision'-'kind','{"deleted":0,"untoldCatalogs":1}'::jsonb,
 'for good, the catalog not named to the person: only the trash');
select is(pg_temp.lives()||' '||pg_temp.public_video('source'),'trashed trashed trashed ready','everything waits there');
rollback to built;
select is(pg_temp.forever(array[pg_temp.id('source')],array[pg_temp.id('cat')])-'materials'-'contentRevision'-'kind',
 '{"held":0,"deleted":3,"remaining":0}'::jsonb,'for good, the catalog named: all three are erased');
select is(pg_temp.public_video('source')||' '||(pg_temp.queued()>0)::text,'gone true','and the public video leaves');
rollback to built;
-- A catalog that has been lying in the trash by itself has seven days of its own.
select is(pg_temp.act('trash',array[pg_temp.id('cat')]),'ok','the catalog is deleted first');
select is(pg_temp.forever(array[pg_temp.id('source')])-'materials'-'contentRevision'-'kind','{"deleted":0,"untoldCatalogs":1}'::jsonb,
 'then its video for good, the catalog not named: nothing is erased');
select is(pg_temp.lives()||' '||pg_temp.public_video('source'),'trashed trashed trashed ready','the catalog can still come back');
select is(pg_temp.forever(array[pg_temp.id('source')],array[pg_temp.id('cat')])->>'deleted','3','named, it goes with the video');
rollback to built;

-- 8. Seven days ----------------------------------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('source')]),'ok','the video lies in the trash');
select pg_temp.age('source',8);
select ok(public.service_expire_space_trash(200)>=3,'for seven days');
select is(pg_temp.lives()||' '||(pg_temp.queued()>0)::text,'gone gone gone true','then all of it leaves, and the address with it');
select is((select count(*) from private.catalog_feed_removals),pg_temp.v('removals')::text::bigint+1,'and the feed');
rollback to built;

-- 9. The question before -------------------------------------------------------------------------
create function pg_temp.effect(p_label text) returns text language sql as $$
  select (select coalesce(string_agg(x->>'name',','),'-') from jsonb_array_elements(e->'leaving') x)||' / '
      ||(select coalesce(string_agg(x->>'name',','),'-') from jsonb_array_elements(e->'standing') x)
    from (select public.space_deletion_effect(pg_temp.team(), array[pg_temp.id(p_label)]) as e) effect $$;
select set_config('request.jwt.claims','{"sub":"05cd5b00-0000-4000-8000-000000000001","role":"authenticated"}',true) is not null as claimed \gset
select is(pg_temp.effect('source'),'clip catalog 1 / -','deleting the video takes the catalog');
select is(pg_temp.effect('second'),'- / clip catalog 1','deleting the second creative leaves the catalog standing on it');
select is(pg_temp.effect('cat')||' | '||pg_temp.effect('plain'),'clip catalog 1 / - | - / -','a catalog is itself; a plain file is nobody''s');
update public.team_materials set parent_folder_id=pg_temp.id('folder')::text where id=pg_temp.id('source');
select is(pg_temp.effect('folder'),'clip catalog 1 / -','a folder answers for what lies in it');
create function pg_temp.waiting(p_label text) returns text language sql as $$
  select coalesce(string_agg(x->>'name',','),'-')
    from jsonb_array_elements(public.space_deletion_effect(pg_temp.team(), array[pg_temp.id(p_label)])->'waiting') x $$;
select is(pg_temp.waiting('source'),'-','nothing of the video lies in the trash');
select is(pg_temp.act('trash',array[pg_temp.id('cat')]),'ok','the catalog is deleted by itself');
select is(pg_temp.effect('source')||' | '||pg_temp.waiting('source')||' | '||pg_temp.waiting('folder')||' | '||pg_temp.waiting('plain'),
 '- / - | clip catalog 1 | clip catalog 1 | -','now for good the video, or its folder, would take it from the trash');
select is(pg_temp.act('trash',array[pg_temp.id('source')]),'ok','the video follows');
select is(pg_temp.waiting('source'),'clip catalog 1','asked from the trash the answer is the same');
select set_config('request.jwt.claims','{"sub":"05cd5b00-0000-4000-8000-000000000002","role":"authenticated"}',true) is not null as claimed \gset
select throws_ok($$select pg_temp.effect('source')$$,'42501','PERMISSION_DENIED','a stranger is told nothing');

select * from finish();
rollback;
