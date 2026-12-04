begin;
select plan(7);
-- Production 2026-12-04 (RARA): a catalog put in the bin kept its scheduled publication 'waiting',
-- and the worker claimed it every 30 seconds only to be refused SOURCE_CHANGED. (20261226910000)
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1910000-0000-4000-8000-000000000001','authenticated','authenticated','gone-catalog@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c1910000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values('c1910000-0000-4000-8000-000000000011','Gone catalog','c1910000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values('c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values('c1910000-0000-4000-8000-000000000021','c1910000-0000-4000-8000-000000000001','gone-catalog','gone-catalog@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values('c1910000-0000-4000-8000-000000000031','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000021','gone-root','Root','my_drive','connected',now());
insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version) values
 ('c1910000-0000-4000-8000-000000000041','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000031','gone-video','Video','file','video','video/mp4','1'),
 ('c1910000-0000-4000-8000-000000000042','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000031','gone-catalog','Catalog','file','other','application/vnd.google-apps.spreadsheet','1'),
 ('c1910000-0000-4000-8000-000000000043','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000031','kept-catalog','Catalog kept','file','other','application/vnd.google-apps.spreadsheet','1');
insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot) values
 ('c1910000-0000-4000-8000-000000000042','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000041','https://offer.example.invalid/',2,'https://docs.google.com/spreadsheets/d/gone-catalog/edit','https://drive.google.com/file/d/gone-video/view','{}'),
 ('c1910000-0000-4000-8000-000000000043','c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000041','https://offer.example.invalid/',2,'https://docs.google.com/spreadsheets/d/kept-catalog/edit','https://drive.google.com/file/d/gone-video/view','{}');
-- The incident's shape: a publication scheduled for later today; and one on a catalog that stays.
select public.service_save_catalog_publication('c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000001','c1910000-0000-4000-8000-000000000051','c1910000-0000-4000-8000-000000000042',0,'scheduled',clock_timestamp()+interval '10 hours','Europe/Kyiv',
 jsonb_build_object('kind','source','materialId','c1910000-0000-4000-8000-000000000041','sourceVersion',private.catalog_publication_source_version('c1910000-0000-4000-8000-000000000041','c1910000-0000-4000-8000-000000000011')));
select public.service_save_catalog_publication('c1910000-0000-4000-8000-000000000011','c1910000-0000-4000-8000-000000000001','c1910000-0000-4000-8000-000000000052','c1910000-0000-4000-8000-000000000043',0,'scheduled',clock_timestamp()+interval '10 hours','Europe/Kyiv',
 jsonb_build_object('kind','source','materialId','c1910000-0000-4000-8000-000000000041','sourceVersion',private.catalog_publication_source_version('c1910000-0000-4000-8000-000000000041','c1910000-0000-4000-8000-000000000011')));
update private.catalog_video_publication_policies set legacy_delivery_unverified=false where team_id='c1910000-0000-4000-8000-000000000011';
update private.catalog_video_publication_jobs set state='waiting',blocked_reason=null,next_attempt_at=clock_timestamp()-interval '1 second' where team_id='c1910000-0000-4000-8000-000000000011';
-- Only this test's jobs are claimable: whatever else the database holds waits.
update private.catalog_video_publication_jobs set next_attempt_at=clock_timestamp()+interval '1 day' where team_id<>'c1910000-0000-4000-8000-000000000011' and dispatched_at is null;
create temporary table gone_job as
 select (select id from private.catalog_video_publication_jobs where catalog_material_id='c1910000-0000-4000-8000-000000000042') gone,
        (select id from private.catalog_video_publication_jobs where catalog_material_id='c1910000-0000-4000-8000-000000000043') kept;
create function pg_temp.claimed() returns jsonb language sql as $$
 select coalesce(jsonb_agg(x->'jobId' order by x->>'jobId'),'[]'::jsonb)
 from jsonb_array_elements(public.service_claim_catalog_publication_preparations('c1910000-0000-4000-8000-000000000061',3)) x;
$$;
create function pg_temp.free() returns void language sql as $$
 update private.catalog_video_publication_jobs set worker_id=null,lease_until=null where team_id='c1910000-0000-4000-8000-000000000011';
$$;

-- 1. The catalog goes to the bin: its job is not claimed, the other one is.
update public.team_materials set lifecycle='trashed',trashed_at=now() where id='c1910000-0000-4000-8000-000000000042';
select is(pg_temp.claimed(),jsonb_build_array((select kept from gone_job)),'a catalog in the bin has nothing to prepare');
select is((select state||':'||(worker_id is null)::text from private.catalog_video_publication_jobs where id=(select gone from gone_job)),'waiting:true','its job stays as it was, unclaimed');
select pg_temp.free();
-- Gone from Drive altogether reads the same.
update public.team_materials set lifecycle='missing',missing_at=now() where id='c1910000-0000-4000-8000-000000000042';
select is(pg_temp.claimed(),jsonb_build_array((select kept from gone_job)),'nor a catalog that is gone from Drive');
select pg_temp.free();

-- 2. Back from the bin: the publication goes on where it stopped.
update public.team_materials set lifecycle='active' where id='c1910000-0000-4000-8000-000000000042';
select is(jsonb_array_length(pg_temp.claimed()),2,'a restored catalog''s job is claimed again');
select ok((select worker_id is not null from private.catalog_video_publication_jobs where id=(select gone from gone_job)),'by the worker that asked');

-- 3. The patch is in place once, and the claim is still the worker's alone.
select ok((select (length(d)-length(replace(d,'publication_skips_gone_catalog','')))/length('publication_skips_gone_catalog')=1 from (select pg_get_functiondef('public.service_claim_catalog_publication_preparations(uuid,integer)'::regprocedure) d) f),'the claim carries the condition once');
select ok(has_function_privilege('service_role','public.service_claim_catalog_publication_preparations(uuid,integer)','execute') and not has_function_privilege('authenticated','public.service_claim_catalog_publication_preparations(uuid,integer)','execute'),'still the worker''s alone');
select * from finish();
rollback;
