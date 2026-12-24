begin;
select plan(40);

-- 20270221100000: the trash of an R2 space erases nothing a live catalog stands on, and one file
-- that cannot leave does not stop the rest. Each row of the table «where it was deleted → what
-- happened → how it comes back» that belongs to the server has its assertion here.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05cd5a00-0000-4000-8000-000000000001','authenticated','authenticated','keeps-owner@test.invalid','{}','{}'),
 ('05cd5a00-0000-4000-8000-000000000002','authenticated','authenticated','keeps-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05cd5a00-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05cd5a00-0000-4000-8000-000000000001'::uuid $$;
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
    'catalog:keeps-0272-'||p_n::text,'catalog:keeps-0272-'||p_n::text,p_source,pg_temp.root(),'clip catalog '||p_n::text,now()+interval '1 hour',null);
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

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Keeps space','keeps-space-key-1');
insert into seen select 'source', pg_temp.upload('keeps-source-0001', repeat('a',64), 400, 'Clip.mp4', 'explorer');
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

insert into seen select 'second', pg_temp.upload('keeps-second-0001', repeat('b',64), 150, 'Second.mp4', 'explorer');
insert into seen select 'plain', pg_temp.upload('keeps-plain-00001', repeat('c',64), 70, 'Plain.mp4', 'explorer');
insert into seen select 'text', pg_temp.upload('keeps-text-000001', repeat('d',64), 60, 'Plain text.mp4', 'explorer');
insert into seen select 'cat', jsonb_build_object('id', pg_temp.catalog(1, pg_temp.id('source')));
-- The catalog's second creative: it uses the file, the file is not its own video.
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id('second')) is not null as linked \gset
select private.space_catalog_use_copy(pg_temp.id('cat'), pg_temp.team(), pg_temp.id('second'), true);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
-- The repair is older than the ages below, or the clock would give every file its seven more days.
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;
savepoint built;

-- 1. Who stands on what --------------------------------------------------------------------------
select results_eq(
 $$select material_id, catalog_id, catalog_name, relation from private.space_catalog_holds(pg_temp.team(),
    array[pg_temp.id('source'),pg_temp.id('second'),pg_temp.id('plain')]) order by relation desc$$,
 $$values (pg_temp.id('source'),pg_temp.id('cat'),'clip catalog 1'::text,'video'::text),
          (pg_temp.id('second'),pg_temp.id('cat'),'clip catalog 1','published')$$,
 'the catalog is named once for its own video and once for the file it uses');
select is((select count(*) from private.space_catalog_holds(gen_random_uuid(), array[pg_temp.id('source')])), 0::bigint,
 'another space learns nothing');
select ok(not has_function_privilege('authenticated','private.space_catalog_holds(uuid,uuid[])','execute')
  and not has_function_privilege('service_role','private.space_trash_delete_until(uuid,uuid[],text,timestamptz)','execute'),
 'both are for the database itself');

-- 2. A file the catalog uses ---------------------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('second')]),'ok','the second creative goes to the trash');
select is(pg_temp.public_video('second'),'ready','and Facebook still reads its public copy');
select pg_temp.age('second',8);
select is(public.service_expire_space_trash(200)>=0,true,'seven days later the clock runs');
select is(pg_temp.life('second'),'trashed','the file stays: a live catalog stands on it');
select is(pg_temp.public_video('second'),'ready','with its public copy');
select is(pg_temp.queued(),0::bigint,'and nothing is queued to be removed from the public address');
select ok((select trashed_at>now()-interval '1 day' from public.team_materials where id=pg_temp.id('second')),
 'its clock starts again, so it is not tried every minute');
select is(pg_temp.empty(null)->>'held','1','emptying the trash by hand leaves it as well, and says so');
select is(pg_temp.act('restore',array[pg_temp.id('second')]),'ok','it comes back');
select is(pg_temp.life('second')||' '||pg_temp.public_video('second'),'active ready','whole');
rollback to built;

-- 3. The catalog's own video ---------------------------------------------------------------------
-- Since 20270221110000 a video takes its catalog along; this is a video that lay in the trash before.
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('source');
select is(pg_temp.act('trash',array[pg_temp.id('plain')]),'ok','its video lies in the trash beside a plain file');
select is((pg_temp.empty(null)-'contentRevision'),'{"deleted":1,"purgesQueued":1,"remaining":0,"held":1}'::jsonb,
 'emptying the trash takes the plain file; the video no longer stops it');
select is(pg_temp.life('source')||' '||pg_temp.life('cat')||' '||pg_temp.life('plain'),'trashed active gone','the catalog lives on its video');
rollback to built;
select is(public.service_delete_space_materials_for_good(pg_temp.owner(), pg_temp.team(),
  jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.id('source'))))->>'deleted','0',
 '«Видалити назавжди» for the video alone erases nothing');
select is(pg_temp.life('source')||' '||pg_temp.public_video('source'),'trashed ready','it waits in the trash, its public copy serves');
rollback to built;

-- 4. A video and its transcript, whichever id comes first ----------------------------------------
update public.team_materials set companion_of=pg_temp.id('plain'), companion_kind='transcript' where id=pg_temp.id('text');
savepoint paired;
select is(pg_temp.act('trash',array[pg_temp.id('plain'),pg_temp.id('text')]),'ok','a video and its transcript in the trash');
select is(pg_temp.empty(array[pg_temp.id('plain')])->>'deleted','2','the video takes its trashed transcript along');
rollback to paired;
update public.team_materials set lifecycle='trashed', trashed_at=now() where id=pg_temp.id('plain');
select is(pg_temp.life('text'),'active','a video that went alone, before 20270221110000');
select is(pg_temp.empty(null)->>'deleted','1','leaves');
select is((select lifecycle||' '||coalesce(companion_kind,'none') from public.team_materials where id=pg_temp.id('text')),
 'active none','its transcript stays as a file of its own');
rollback to built;

-- 5. The catalog and its video together ----------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('source'),pg_temp.id('cat')]),'ok','both in the trash');
select is(public.service_empty_space_trash(pg_temp.owner(),pg_temp.team(),array[pg_temp.id('source')],array[pg_temp.id('cat')])->>'deleted','2','the catalog leaves first, then its video');
select is(pg_temp.life('source')||' '||pg_temp.life('cat'),'gone gone','both are gone');
rollback to built;

-- 6. Portions, and spaces apart ------------------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('plain'),pg_temp.id('text')]),'ok','two plain files in the trash');
select results_eq($$select deleted, held, remaining from private.space_trash_delete_until(pg_temp.team(), null, 'trash_emptied', now()-interval '1 hour')$$,
 $$values (1, '{}'::uuid[], 1)$$,'past the deadline one file still goes, and the rest is counted');
rollback to built;
select is(pg_temp.act('trash',array[pg_temp.id('plain')]),'ok','a file whose removal breaks');
select pg_temp.age('plain',8);
create function pg_temp.broken() returns trigger language plpgsql as $$ begin raise exception 'BROKEN_FILE' using errcode='55000'; end $$;
create trigger aa_broken before delete on public.team_materials for each row when (old.name='Plain.mp4') execute function pg_temp.broken();
select lives_ok($$select public.service_expire_space_trash(200)$$,'does not stop the clock of everybody');
select is((select last_code from private.settle_row_failures where scope='space_trash_delete' and row_id=pg_temp.id('plain')),'BROKEN_FILE',
 'and is written down');
rollback to built;

-- 7. What waited behind the error ----------------------------------------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('plain'),pg_temp.id('text')]),'ok','an old deletion and a recent one');
update public.team_materials set trashed_at=private.space_trash_repaired_at()-interval '40 days' where id=pg_temp.id('plain');
select public.service_expire_space_trash(200) is not null as ran \gset
select ok((select lifecycle='trashed' and trashed_at>now()-interval '1 day' from public.team_materials where id=pg_temp.id('plain')),
 'what was overdue before the repair gets seven days from now');

-- 8. A space that is erased ----------------------------------------------------------------------
select lives_ok($$delete from public.team_materials where team_id=pg_temp.team() and id=pg_temp.id('text')$$,'an ordinary file is erased as before');
select throws_ok($$delete from private.catalog_video_r2_copies where source_material_id=pg_temp.id('source')$$,'23503','IN_USE',
 'and the public copy of a live catalog is refused to whoever asks');

-- 20270221103000: a video its catalog gave up ---------------------------------------------------
insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,retired_at,next_delete_at)
 values (pg_temp.id('second'),pg_temp.id('cat'),pg_temp.team(),'retired','space:'||pg_temp.id('second')::text,
  'https://videos.test/v/spare.mp4',now(),now()-interval '1 minute');
savepoint given_up;
update public.team_product_catalogs set current_video_link=(select 'https://videos.test/'||object_key
  from private.catalog_video_r2_copies where source_material_id=pg_temp.id('second')) where material_id=pg_temp.id('cat');
select is(public.service_retire_space_restitch_copies(10),0,'while it is the address of the catalog, the clean-up leaves it');
rollback to given_up;
insert into public.team_catalog_updaters(team_id) values (pg_temp.team()) on conflict (team_id) do nothing;
insert into public.team_catalog_updater_items(catalog_material_id,team_id,lease_owner,lease_expires_at)
 values (pg_temp.id('cat'),pg_temp.team(),'round',clock_timestamp()+interval '5 minutes')
 on conflict (catalog_material_id) do update set lease_owner=excluded.lease_owner, lease_expires_at=excluded.lease_expires_at;
select is(public.service_retire_space_restitch_copies(10),0,'while a round of the catalog is open, the feed may carry it: it stays');
rollback to given_up;
insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
 values (pg_temp.id('cat'),gen_random_uuid(),1,3,'{}'::jsonb);
select is(public.service_retire_space_restitch_copies(10),0,'and while the round is not confirmed');
rollback to given_up;
select is(public.service_retire_space_restitch_copies(10),1,'one the catalog gave up is removed');
select is(pg_temp.life('second')||' '||pg_temp.life('cat'),'gone active','and the catalog lives on');

select * from finish();
rollback;
