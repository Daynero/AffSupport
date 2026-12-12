begin;
select plan(23);

-- feat/r2-server-copy (20261231750000): a part of a catalog video copy taken inside R2 from its
-- space object. It has no SHA-256, its ETag is the part MD5, it exists only for a space source,
-- and the part-by-part proof holds its digest to that ETag and the final MD5 to the digests.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05750000-0000-4000-8000-000000000001','authenticated','authenticated','server-copy@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('05750000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05750000-0000-4000-8000-000000000011','Server copy R2','05750000-0000-4000-8000-000000000001','r2',true);
insert into public.teams(id,name,owner_id) values
 ('05750000-0000-4000-8000-000000000012','Server copy Drive','05750000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05750000-0000-4000-8000-000000000011','05750000-0000-4000-8000-000000000001','admin'),
 ('05750000-0000-4000-8000-000000000012','05750000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;

insert into public.team_materials(id,team_id,name,kind) values
 ('05750000-0000-4000-8000-000000000101','05750000-0000-4000-8000-000000000011','Server copy R2','folder');
update public.teams set storage_root_material_id='05750000-0000-4000-8000-000000000101'
 where id='05750000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state) values
 ('05750000-0000-4000-8000-000000000201','05750000-0000-4000-8000-000000000011',repeat('3',64),16778216,'video/mp4',
  't/05750000-0000-4000-8000-000000000011/o/'||repeat('3',64),'committed');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values
 ('05750000-0000-4000-8000-000000000103','05750000-0000-4000-8000-000000000011',
  '05750000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4','05750000-0000-4000-8000-000000000201');

insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('05750000-0000-4000-8000-000000000021','05750000-0000-4000-8000-000000000001','server-copy-drive','server-copy@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('05750000-0000-4000-8000-000000000031','05750000-0000-4000-8000-000000000012','05750000-0000-4000-8000-000000000021','server-copy-root','Root','my_drive','connected',now());
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type) values
 ('05750000-0000-4000-8000-000000000142','05750000-0000-4000-8000-000000000012','05750000-0000-4000-8000-000000000031',
  'server-copy-clip','server-copy-root','Clip.mp4','file','video','video/mp4');

update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test';
insert into private.catalog_video_r2_copies(id,team_id,source_material_id,source_version,size_bytes,part_bytes,next_attempt_at) values
 ('05750000-0000-4000-8000-000000000301','05750000-0000-4000-8000-000000000011','05750000-0000-4000-8000-000000000103',
  repeat('3',64),16778216,16777216,now()-interval '2 minutes'),
 ('05750000-0000-4000-8000-000000000302','05750000-0000-4000-8000-000000000012','05750000-0000-4000-8000-000000000142',
  'drive-version-1',1000,16777216,now()-interval '1 minute');
do $$
declare r record;
begin
 perform public.service_catalog_video_r2_claim('worker-server-copy');
 perform public.service_catalog_video_r2_claim('worker-server-copy');
 for r in select id, fence from private.catalog_video_r2_copies where id in
   ('05750000-0000-4000-8000-000000000301','05750000-0000-4000-8000-000000000302') loop
  perform public.service_catalog_video_r2_begin_upload(r.id,'worker-server-copy',r.fence,'upload-'||right(r.id::text,3));
 end loop;
end $$;

create temporary table f(copy uuid primary key, fence bigint);
insert into f select id, fence from private.catalog_video_r2_copies where id in
 ('05750000-0000-4000-8000-000000000301','05750000-0000-4000-8000-000000000302');
-- The two part MD5s of the space object; its ETag MD5 is MD5 over them.
create temporary table d(n integer primary key, md5 text);
insert into d values (1,repeat('1a',16)),(2,repeat('2b',16));

-- 1. The part ----------------------------------------------------------------------------
select lives_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),1,16777216,null,'"'||(select md5 from d where n=1)||'"','server_copy',40)$$,
 'a space copy takes a part copied inside R2, with no SHA-256');
select ok((select sha256 is null and verified_by='server_copy' from private.catalog_video_r2_parts
  where copy_id='05750000-0000-4000-8000-000000000301' and part_number=1),'stored as copied, without a SHA-256');
select lives_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),1,16777216,null,'"'||(select md5 from d where n=1)||'"','server_copy',40)$$,
 'the same part again is no change');
select throws_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),1,16777216,null,'"'||repeat('0',32)||'"','server_copy',40)$$,
 'VIDEO_R2_CHECKSUM_MISMATCH','another ETag for a stored part is refused');
select throws_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),2,1000,repeat('c',64),'"'||repeat('2b',16)||'"','server_copy',40)$$,
 'INVALID_INPUT','a copied part never carries a SHA-256');
select throws_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),2,1000,null,'"e2"','server_copy',40)$$,
 'INVALID_INPUT','and its ETag is a part MD5');
select throws_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),2,1000,null,'"e2"','readback',40)$$,
 'INVALID_INPUT','a part moved through the function keeps its SHA-256');
select throws_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000302','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000302'),1,1000,null,'"'||repeat('1a',16)||'"','server_copy',40)$$,
 'INVALID_INPUT','a Drive file is never copied inside R2');
select throws_ok($$insert into private.catalog_video_r2_parts(copy_id,part_number,size_bytes,sha256,etag,verified_by)
  values('05750000-0000-4000-8000-000000000302',1,1000,null,'"e1"','readback')$$,
 '23514',null,'the table itself refuses a part without a SHA-256 that is not copied');
select is((select part_verification from private.catalog_video_r2_journal
  where copy_id='05750000-0000-4000-8000-000000000301' and stage='part_verified'),'server_copy',
 'the journal names how the part was verified');
select is(private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301')->0->'sha256','null'::jsonb,
 'the manifest hands the worker a null SHA-256 for it');
select lives_ok($$select public.service_catalog_video_r2_part('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),2,1000,repeat('c',64),'"e2"','readback',40)$$,
 'the other part, moved and read back, sits beside it');

-- 2. The proof ---------------------------------------------------------------------------
do $$ begin
 perform public.service_catalog_video_r2_verifying('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'));
end $$;
select lives_ok($$select public.service_catalog_video_r2_verification_open('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),
  md5(decode((select string_agg(md5,'' order by n) from d),'hex')))$$,
 'the proof opens with the ETag MD5 of the space object');
select throws_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),0,
  jsonb_build_object('version','space-1','bytes',16777216,'digests',encode(decode(repeat('ff',16),'hex'),'base64')),null)$$,
 'VIDEO_R2_CHECKSUM_MISMATCH','a copied part proves nothing but the MD5 R2 gave it');
select lives_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),0,
  jsonb_build_object('version','space-1','bytes',16777216,'digests',encode(decode((select md5 from d where n=1),'hex'),'base64')),null)$$,
 'its own MD5 proves it');
select throws_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),1,
  jsonb_build_object('version','space-1','bytes',16778216,'digests',encode(decode(repeat('ff',16)||repeat('2b',16),'hex'),'base64')),
  md5(decode((select string_agg(md5,'' order by n) from d),'hex')))$$,
 'VIDEO_R2_CHECKSUM_MISMATCH','a later advance cannot rewrite a copied part''s MD5');
select throws_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),1,
  jsonb_build_object('version','space-1','bytes',16778216,'digests',encode(decode((select md5 from d where n=1)||repeat('ee',16),'hex'),'base64')),
  md5(decode((select string_agg(md5,'' order by n) from d),'hex')))$$,
 'VIDEO_R2_CHECKSUM_MISMATCH','the final MD5 must be MD5 over the digests given');
select lives_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000301',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000301'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000301'),1,
  jsonb_build_object('version','space-1','bytes',16778216,'digests',encode(decode((select string_agg(md5,'' order by n) from d),'hex'),'base64')),
  md5(decode((select string_agg(md5,'' order by n) from d),'hex')))$$,
 'the part MD5s that give back the ETag MD5 prove the copy');
select lives_ok($$select public.service_catalog_video_r2_ready('05750000-0000-4000-8000-000000000301','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000301'),true,1)$$,
 'and the copy is ready');
select ok((select state='ready' and full_hash_verified from private.catalog_video_r2_copies
  where id='05750000-0000-4000-8000-000000000301'),'with its whole source proven');

-- 3. A whole-file proof never takes a copied part ----------------------------------------
-- Planted past the RPC, which refuses it for a Drive file anyway.
insert into private.catalog_video_r2_parts(copy_id,part_number,size_bytes,sha256,etag,verified_by)
  values('05750000-0000-4000-8000-000000000302',1,1000,null,'"'||repeat('1a',16)||'"','server_copy');
do $$ begin
 perform public.service_catalog_video_r2_verifying('05750000-0000-4000-8000-000000000302','worker-server-copy',
  (select fence from f where copy='05750000-0000-4000-8000-000000000302'));
 perform public.service_catalog_video_r2_verification_open('05750000-0000-4000-8000-000000000302',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000302'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000302'),repeat('d',32));
end $$;
select throws_ok($$select public.service_catalog_video_r2_verification_advance('05750000-0000-4000-8000-000000000302',
  'worker-server-copy',(select fence from f where copy='05750000-0000-4000-8000-000000000302'),
  '"staged"',private.catalog_video_r2_manifest('05750000-0000-4000-8000-000000000302'),0,
  jsonb_build_object('version','1','bytes',1000,'state',jsonb_build_array(1,2,3,4),'tail',
   (select jsonb_agg(0) from generate_series(1,40))),repeat('d',32))$$,
 'VIDEO_R2_CHECKSUM_MISMATCH','a whole-file MD5 cannot be built from a part nobody read');

-- 4. Grants -------------------------------------------------------------------------------
select ok(has_function_privilege('service_role',
  'public.service_catalog_video_r2_part(uuid,text,bigint,integer,integer,text,text,text,bigint)','execute')
  and not has_function_privilege('authenticated',
  'public.service_catalog_video_r2_part(uuid,text,bigint,integer,integer,text,text,text,bigint)','execute'),
 'the part RPC stays service-only');
select ok(has_function_privilege('service_role',
  'public.service_catalog_video_r2_verification_advance(uuid,text,bigint,text,jsonb,integer,jsonb,text)','execute')
  and not has_function_privilege('anon',
  'public.service_catalog_video_r2_verification_advance(uuid,text,bigint,text,jsonb,integer,jsonb,text)','execute'),
 'and so does the proof');

select * from finish();
rollback;
