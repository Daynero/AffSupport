begin;
select plan(7);

-- Production 2026-12-10 (ETH): a held video link stood still for ten days and the catalog
-- manager's row said nothing (20261231970000).
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0797000-0000-4000-8000-000000000001','authenticated','authenticated','row-held@test.invalid','{}','{}');
insert into public.teams(id,name,owner_id) values
 ('c0797000-0000-4000-8000-000000000011','Row held','c0797000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0797000-0000-4000-8000-000000000021','c0797000-0000-4000-8000-000000000001','row-held','row-held@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0797000-0000-4000-8000-000000000031','c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000021','row-held-root','Root','my_drive','connected',now());

create function pg_temp.catalog(p_name text) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,'c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,'c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,'c0797000-0000-4000-8000-000000000011',video,'https://offer.example.invalid/',4,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 return sheet;
end $$;
-- A policy and its job as the publication commands leave them; the target is the catalog's video.
create function pg_temp.policy(p_catalog uuid,p_mode text,p_state text,p_due timestamptz default null) returns void language plpgsql as $$
declare target uuid;video uuid;command uuid:=gen_random_uuid();
begin
 select video_material_id into video from public.team_product_catalogs where material_id=p_catalog;
 insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version)
  values('c0797000-0000-4000-8000-000000000011','source',video,'1') returning id into target;
 insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt)
  values(command,'c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000001','{}','{}');
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,due_at,time_zone,target_id)
  values(p_catalog,'c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000001',1,p_mode,p_due,
         case when p_mode='scheduled' then 'Europe/Kyiv' end,target);
 insert into private.catalog_video_publication_jobs(catalog_material_id,team_id,actor_id,revision,command_id,target_id,state)
  values(p_catalog,'c0797000-0000-4000-8000-000000000011','c0797000-0000-4000-8000-000000000001',1,command,target,p_state);
end $$;
create function pg_temp.row(p_catalog uuid) returns jsonb language sql as $$
 select private.catalog_registry_video_publication('c0797000-0000-4000-8000-000000000011',p_catalog);
$$;

-- 1. A held link is said in the row, timeless, waiting for nothing.
create temporary table h as select pg_temp.catalog('held') id;
select pg_temp.policy((select id from h),'held','held');
select is(pg_temp.row((select id from h))->>'job_state','held','a held link comes back with its job state');
select ok(pg_temp.row((select id from h))->'due_at'='null'::jsonb and pg_temp.row((select id from h))->'time_zone'='null'::jsonb,
 'a held link has no time');
select is(pg_temp.row((select id from h))->'waiting_for_videos','false'::jsonb,'a held link waits for nothing');

-- 2. A held link with nothing left to publish (its video gone) is not said.
create temporary table g as select pg_temp.catalog('gone') id;
select pg_temp.policy((select id from g),'held','held');
update public.team_materials set lifecycle='trashed',trashed_at=now()
 where id=(select video_material_id from public.team_product_catalogs where material_id=(select id from g));
select is(private.catalog_publication_target_observation((select target_id from private.catalog_video_publication_policies where catalog_material_id=(select id from g)))->>'state',
 'unavailable','(the gone video leaves the target unavailable)');
select is(pg_temp.row((select id from g)),null,'a held link with nothing left to publish is not said');

-- 3. The other answers stay as they were.
create temporary table s as select pg_temp.catalog('scheduled') id;
select pg_temp.policy((select id from s),'scheduled','waiting',now()+interval '1 day');
select ok(pg_temp.row((select id from s))->>'job_state'='waiting' and pg_temp.row((select id from s))->>'due_at' is not null,
 'a scheduled link still comes with its time');
create temporary table p as select pg_temp.catalog('published') id;
select pg_temp.policy((select id from p),'immediate','published');
select is(pg_temp.row((select id from p)),null,'a published immediate link is still not said');

select * from finish();
rollback;
