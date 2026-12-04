begin;
select plan(19);

-- 20261226950000 (owner, 2026-12-04): re-stitch pictures and preparation in an R2 space. A pool
-- needs no Drive connection, unfolds folders by their own id and judges a picture by its object's
-- md5; an R2 pool never says `disconnected`, `out_of_root` or `pending`. A preparation record of an
-- R2 video is keyed to its content id. The Drive branch keeps its own functions
-- (team-restitch-sources-sql.test.ts covers them, unchanged).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05794000-0000-4000-8000-000000000001','authenticated','authenticated','pool-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('05794000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05794000-0000-4000-8000-000000000011','Pool R2','05794000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05794000-0000-4000-8000-000000000011','05794000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05794000-0000-4000-8000-000000000101','05794000-0000-4000-8000-000000000011','Pool R2','folder');
update public.teams set storage_root_material_id='05794000-0000-4000-8000-000000000101'
 where id='05794000-0000-4000-8000-000000000011';
insert into public.team_materials(id,team_id,parent_folder_id,name,kind) values
 ('05794000-0000-4000-8000-000000000102','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000101','Openers','folder'),
 ('05794000-0000-4000-8000-000000000103','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000102','Nested','folder');
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,md5) values
 ('05794000-0000-4000-8000-000000000201','05794000-0000-4000-8000-000000000011',repeat('1',64),100,'image/png',
  't/05794000-0000-4000-8000-000000000011/o/'||repeat('1',64),repeat('a',32)),
 -- Uploaded directly in several parts: no md5 the server knows.
 ('05794000-0000-4000-8000-000000000202','05794000-0000-4000-8000-000000000011',repeat('2',64),100,'image/png',
  't/05794000-0000-4000-8000-000000000011/o/'||repeat('2',64),null),
 ('05794000-0000-4000-8000-000000000203','05794000-0000-4000-8000-000000000011',repeat('3',64),100,'image/png',
  't/05794000-0000-4000-8000-000000000011/o/'||repeat('3',64),repeat('c',32)),
 ('05794000-0000-4000-8000-000000000204','05794000-0000-4000-8000-000000000011',repeat('4',64),1000,'video/mp4',
  't/05794000-0000-4000-8000-000000000011/o/'||repeat('4',64),null),
 ('05794000-0000-4000-8000-000000000205','05794000-0000-4000-8000-000000000011',repeat('5',64),100,'image/jpeg',
  't/05794000-0000-4000-8000-000000000011/o/'||repeat('5',64),repeat('d',32));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,size_bytes,space_object_id) values
 ('05794000-0000-4000-8000-000000000111','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000102','A.png','file','image','image/png',100,'05794000-0000-4000-8000-000000000201'),
 ('05794000-0000-4000-8000-000000000112','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000102','B.png','file','image','image/png',100,'05794000-0000-4000-8000-000000000202'),
 ('05794000-0000-4000-8000-000000000113','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000103','C.png','file','image','image/png',100,'05794000-0000-4000-8000-000000000203'),
 ('05794000-0000-4000-8000-000000000114','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000101','D.jpg','file','image','image/jpeg',100,'05794000-0000-4000-8000-000000000205'),
 ('05794000-0000-4000-8000-000000000115','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4',1000,'05794000-0000-4000-8000-000000000204');

create temporary table listing(pool jsonb) on commit drop;
grant all on listing to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000001',true);

-- 1. The pool ---------------------------------------------------------------------------------
insert into listing select public.set_restitch_sources('05794000-0000-4000-8000-000000000011','start',
  jsonb_build_array(jsonb_build_object('materialId','05794000-0000-4000-8000-000000000102'),
                    jsonb_build_object('materialId','05794000-0000-4000-8000-000000000114'))) -> 'pools' -> 'start';
select is((select pool ->> 'state' from listing),'ready','an R2 pool is ready without any Drive connection');
select is((select (pool ->> 'eligibleCount')::integer from listing),3,
 'nested folders unfold by their own id; a picture with no known md5 is not drawn');
select is((select pool #>> '{sources,0,availability}' from listing),'available','a folder of the space is available');
select is((select (pool #>> '{sources,0,imageCount}')::integer from listing),2,'and gives its two pictures with an md5');
select is((select (pool #>> '{sources,0,skipped,size}')::integer from listing),1,
 'the picture without one is counted as skipped by size');
select is((select pool #>> '{sources,1,availability}' from listing),'available','a picture chosen alone is available');
select throws_ok($$select public.set_restitch_sources('05794000-0000-4000-8000-000000000011','end',
  '[{"driveFileId":"drive-folder","kind":"folder"}]'::jsonb)$$,'22023','RESTITCH_SOURCES_INVALID',
 'a source named by Drive id is refused in an R2 space');

-- 2. Preparation ------------------------------------------------------------------------------
select ok(not public.set_material_restitch_prep('05794000-0000-4000-8000-000000000115',repeat('9',64),
  '{"detectorVersion":3,"detectedStartSeconds":0.5,"detectedEndSeconds":8,"profile":{}}'::jsonb),
 'a record about other bytes than the video holds is not kept');
select ok(public.set_material_restitch_prep('05794000-0000-4000-8000-000000000115',repeat('4',64),
  '{"detectorVersion":3,"detectedStartSeconds":0.5,"detectedEndSeconds":8,"profile":{}}'::jsonb),
 'a record named by the video''s content id is kept');
reset role;

insert into public.team_material_restitch_prep(material_id,team_id,drive_version,detector_version,
  detected_start_seconds,detected_end_seconds,source_profile,prepared_at) values
 ('05794000-0000-4000-8000-000000000114','05794000-0000-4000-8000-000000000011',repeat('0',64),3,0,0,'{}'::jsonb,now());

set local role authenticated;
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000001',true);
select is((select array_agg(material_id::text order by material_id)
  from public.get_material_restitch_prep('05794000-0000-4000-8000-000000000011',
    array['05794000-0000-4000-8000-000000000115','05794000-0000-4000-8000-000000000114']::uuid[])),
 array['05794000-0000-4000-8000-000000000115'],
 'a record is read back while it names the bytes the file holds, and a stale one is not');
reset role;

-- 3. What the server hands out ----------------------------------------------------------------
select is((select array_agg(checksum order by name) from private.restitch_pool_images(
  '05794000-0000-4000-8000-000000000011',null,'start')),
 array[repeat('a',32),repeat('c',32),repeat('d',32)],'each picture is handed out with its object''s md5');
select is((select count(*)::integer from jsonb_array_elements(
  public.service_draw_restitch_screens('05794000-0000-4000-8000-000000000011',
    '05794000-0000-4000-8000-000000000001','{}') -> 'screens') as screen
  where screen.value ->> 'slot' = 'start'
    and screen.value ->> 'checksum' in (repeat('a',32),repeat('c',32),repeat('d',32))),1,
 'a background copy draws a start picture from the R2 pool');
select is(public.service_space_restitch_prep('05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000115') ->> 'contentId',repeat('4',64),
 'space-storage learns the source''s content id');
select is(public.service_space_restitch_prep('05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000115') #>> '{prepared,driveVersion}',repeat('4',64),
 'and the record for those bytes');
select ok(not has_function_privilege('authenticated','public.service_space_restitch_prep(uuid,uuid)','execute'),
 'only the service reads it');

-- 4. Where an md5 comes from ------------------------------------------------------------------
select ok(strpos(pg_get_functiondef('public.service_space_copy_bind_file(uuid,uuid,uuid,jsonb)'::regprocedure),
 'r2_restitch_md5') > 0,'a space copy keeps the md5 it computed on the object');
select ok(strpos(pg_get_functiondef('public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure),
 'r2_restitch_md5') > 0,'an upload of one part keeps its ETag as the md5');
select throws_ok($$update public.space_objects set md5 = 'not-an-md5'
  where id = '05794000-0000-4000-8000-000000000201'$$,'23514',null,'an md5 is 32 lowercase hex or nothing');
select has_function('private','restitch_pool_json_drive',array['uuid','uuid','text'],
 'the Drive pool function is kept, untouched, under its own name');

select * from finish();
rollback;
