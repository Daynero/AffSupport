begin;
select plan(4);

-- 057 beta acceptance 2026-11-28 (20261226450000): the publication read of an R2 catalog. A
-- catalog without a publication policy is read with the version of its video's source, and that
-- version was the Drive one (file id and Drive version or checksum), which an R2 file has none of:
-- the read answered SOURCE_CHANGED and the created catalog said «not confirmed» for good. An R2
-- video's version is its space version (`space-v1:<content id>`, as the scheduled lane names it).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05747000-0000-4000-8000-000000000001','authenticated','authenticated','pub-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05747000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05747000-0000-4000-8000-000000000011','Pub R2','05747000-0000-4000-8000-000000000001','r2',true);
insert into public.team_materials(id,team_id,name,kind) values
 ('05747000-0000-4000-8000-000000000100','05747000-0000-4000-8000-000000000011','Root','folder');
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('05747000-0000-4000-8000-000000000301','05747000-0000-4000-8000-000000000011',repeat('c',64),10,'video/mp4',
  't/05747000-0000-4000-8000-000000000011/o/'||repeat('c',64));
insert into public.team_materials(id,team_id,name,kind,category,mime_type,space_object_id,size_bytes,parent_folder_id) values
 ('05747000-0000-4000-8000-000000000101','05747000-0000-4000-8000-000000000011','clip.mp4','file','video','video/mp4',
  '05747000-0000-4000-8000-000000000301',10,'05747000-0000-4000-8000-000000000100');

select is(private.catalog_publication_source_version('05747000-0000-4000-8000-000000000101','05747000-0000-4000-8000-000000000011'),
 'space-v1:'||repeat('c',64),'an R2 video is versioned by its content');
select ok(private.catalog_publication_source_matches('05747000-0000-4000-8000-000000000101','05747000-0000-4000-8000-000000000011',
 private.catalog_publication_source_version('05747000-0000-4000-8000-000000000101','05747000-0000-4000-8000-000000000011')),
 'and that version matches the video it names');
select throws_ok($$select private.catalog_publication_source_version('05747000-0000-4000-8000-000000000100','05747000-0000-4000-8000-000000000011')$$,
 'SOURCE_CHANGED','a folder of an R2 space has no version');
select throws_ok($$select private.catalog_publication_source_version(gen_random_uuid(),'05747000-0000-4000-8000-000000000011')$$,
 'SOURCE_CHANGED','nor does an unknown material');

select * from finish();
rollback;
