begin;
select plan(7);

-- 20261231850000: a catalog made with re-stitching on starts with re-stitching on UPDATES on, whatever
-- the space's default; a catalog made without the request is seeded by the space's default as before.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1850000-0000-4000-8000-000000000001','authenticated','authenticated','seed-restitch-owner@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c1850000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c1850000-0000-4000-8000-000000000011','Seed restitch off','c1850000-0000-4000-8000-000000000001'),
 ('c1850000-0000-4000-8000-000000000012','Seed restitch on','c1850000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000001','admin'),
 ('c1850000-0000-4000-8000-000000000012','c1850000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c1850000-0000-4000-8000-000000000021','c1850000-0000-4000-8000-000000000001','seed-restitch','seed-restitch@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c1850000-0000-4000-8000-000000000031','c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000021','seed-root-a','Root','my_drive','connected',now()),
 ('c1850000-0000-4000-8000-000000000032','c1850000-0000-4000-8000-000000000012','c1850000-0000-4000-8000-000000000021','seed-root-b','Root','my_drive','connected',now());
-- Space A keeps the default (re-stitching off on updates); space B turned it on.
insert into public.team_catalog_updaters(team_id,default_restitch) values
 ('c1850000-0000-4000-8000-000000000011',false),
 ('c1850000-0000-4000-8000-000000000012',true) on conflict (team_id) do update set default_restitch=excluded.default_restitch;

-- A catalog of one video the way creation leaves its rows; p_snapshot is what the edge wrote.
create function pg_temp.catalog(p_name text,p_team uuid,p_conn uuid,p_snapshot jsonb) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,p_team,p_conn,'v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,p_team,p_conn,'s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,p_team,video,'https://offer.example.invalid/',2,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view',p_snapshot);
 return sheet;
end $$;
create function pg_temp.restitch(p_catalog uuid) returns boolean language sql as $$
 select restitch from public.team_catalog_update_profiles where catalog_material_id=p_catalog $$;

select is(pg_temp.restitch(pg_temp.catalog('a-asked','c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000031','{"restitchRequested":true}')),true,
 'made with re-stitching on, in a space whose default is off: updates re-stitch');
select is(pg_temp.restitch(pg_temp.catalog('a-plain','c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000031','{}')),false,
 'made without the request, in a space whose default is off: as before, updates do not re-stitch');
select is(pg_temp.restitch(pg_temp.catalog('a-false','c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000031','{"restitchRequested":false}')),false,
 'a key that is not true changes nothing');
select is(pg_temp.restitch(pg_temp.catalog('b-plain','c1850000-0000-4000-8000-000000000012','c1850000-0000-4000-8000-000000000032','{}')),true,
 'a space whose default is on still seeds on without the request');
select is(pg_temp.restitch(pg_temp.catalog('b-asked','c1850000-0000-4000-8000-000000000012','c1850000-0000-4000-8000-000000000032','{"restitchRequested":true}')),true,
 'asked, in a space whose default is on: on');
select is(pg_temp.restitch(pg_temp.catalog('a-null','c1850000-0000-4000-8000-000000000011','c1850000-0000-4000-8000-000000000031','{"restitchRequested":null}')),false,
 'a null key is not a request');
select ok(pg_get_functiondef('private.seed_catalog_update_profile()'::regprocedure) like '%20261231850000%',
 'the trigger function carries the migration marker');

select * from finish();
rollback;
