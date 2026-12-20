begin;
select plan(14);

-- 20270123100000: the update choice made in the creation window (snapshot key updateRequested) seeds the
-- catalog's update profile and schedule; a snapshot without it seeds as before.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c2310000-0000-4000-8000-000000000001','authenticated','authenticated','choice-owner@test.invalid','{}','{}'),
 ('c2310000-0000-4000-8000-000000000002','authenticated','authenticated','choice-viewer@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c2310000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c2310000-0000-4000-8000-000000000011','Choice','c2310000-0000-4000-8000-000000000001'),
 ('c2310000-0000-4000-8000-000000000012','Choice paused','c2310000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c2310000-0000-4000-8000-000000000011','c2310000-0000-4000-8000-000000000001','admin'),
 ('c2310000-0000-4000-8000-000000000011','c2310000-0000-4000-8000-000000000002','viewer'),
 ('c2310000-0000-4000-8000-000000000012','c2310000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c2310000-0000-4000-8000-000000000021','c2310000-0000-4000-8000-000000000001','choice','choice@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c2310000-0000-4000-8000-000000000031','c2310000-0000-4000-8000-000000000011','c2310000-0000-4000-8000-000000000021','choice-root-a','Root','my_drive','connected',now()),
 ('c2310000-0000-4000-8000-000000000032','c2310000-0000-4000-8000-000000000012','c2310000-0000-4000-8000-000000000021','choice-root-b','Root','my_drive','connected',now());
-- Space B is on a tariff pause.
insert into public.team_catalog_updaters(team_id,paused_by_tariff_at) values
 ('c2310000-0000-4000-8000-000000000012',now()) on conflict (team_id) do update set paused_by_tariff_at=excluded.paused_by_tariff_at;

create function pg_temp.catalog(p_name text,p_team uuid,p_conn uuid,p_snapshot jsonb,p_by uuid default 'c2310000-0000-4000-8000-000000000001',p_image boolean default false) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,p_team,p_conn,'v-'||p_name,p_name,'file',case when p_image then 'image' else 'video' end,case when p_image then 'image/png' else 'video/mp4' end,'1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,p_team,p_conn,'s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by)
  values(sheet,p_team,video,'https://offer.example.invalid/',2,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit',
         case when p_image then null else 'https://drive.google.com/file/d/v-'||p_name||'/view' end,p_snapshot,p_by);
 return sheet;
end $$;
create function pg_temp.a(p_name text,p_snapshot jsonb,p_by uuid default 'c2310000-0000-4000-8000-000000000001',p_image boolean default false) returns uuid language sql as $$
 select pg_temp.catalog(p_name,'c2310000-0000-4000-8000-000000000011','c2310000-0000-4000-8000-000000000031',p_snapshot,p_by,p_image) $$;
create function pg_temp.p(p_catalog uuid) returns public.team_catalog_update_profiles language sql as $$
 select * from public.team_catalog_update_profiles where catalog_material_id=p_catalog $$;

create temp table c as select
 pg_temp.a('plain','{}') as plain,
 pg_temp.a('off','{"updateRequested":{"refreshImages":false,"refreshTexts":false,"changeIds":false,"randomLinkVariation":false}}') as off,
 pg_temp.a('on','{"updateRequested":{"growProducts":true,"growCount":7,"restitch":true}}') as grown,
 pg_temp.a('null','{"updateRequested":{"growProducts":true,"growCount":null}}') as grow_null,
 pg_temp.a('range','{"updateRequested":{"growProducts":true,"growCount":99}}') as grow_range,
 pg_temp.a('norestitch','{"restitchRequested":true,"updateRequested":{"restitch":false}}') as no_restitch,
 pg_temp.a('viewer','{"updateRequested":{"growProducts":true,"updateInterval":"1d"}}','c2310000-0000-4000-8000-000000000002') as viewer,
 pg_temp.a('image','{"_catalogCreativeKind":"image","updateRequested":{"refreshImages":true,"growProducts":true,"restitch":true}}','c2310000-0000-4000-8000-000000000001',true) as image,
 pg_temp.a('multi','{"_catalogCreatives":[{"ordinal":0},{"ordinal":1}],"updateRequested":{"growProducts":true,"restitch":true}}') as multi,
 pg_temp.a('sched','{"updateRequested":{"updateInterval":"6h"}}') as sched,
 pg_temp.a('badint','{"updateRequested":{"updateInterval":"2d"}}') as badint,
 pg_temp.a('junk','{"updateRequested":{"growProducts":"yes","growCount":"x","updateInterval":5}}') as junk,
 pg_temp.catalog('paused','c2310000-0000-4000-8000-000000000012','c2310000-0000-4000-8000-000000000032','{"updateRequested":{"updateInterval":"1d"}}') as paused;

select ok((select refresh_images and refresh_texts and not grow_products and change_ids and not restitch from c, lateral pg_temp.p(plain)),
 'no key: the profile is as before');
select ok((select not refresh_images and not refresh_texts and not change_ids and not random_link_variation from c, lateral pg_temp.p(off)),
 'switches asked off win over the on defaults');
select ok((select grow_products and grow_count=7 and restitch from c, lateral pg_temp.p(grown)),
 'growth, its count and re-stitching asked on win over the off defaults');
select ok((select grow_products and grow_count is null from c, lateral pg_temp.p(grow_null)), 'growCount null is the 1–5 draw');
select ok((select grow_products and grow_count is null from c, lateral pg_temp.p(grow_range)), 'growCount out of range falls back to the space (none)');
select ok((select not restitch from c, lateral pg_temp.p(no_restitch)), 'restitch asked off beats restitchRequested');
select ok((select not grow_products from c, lateral pg_temp.p(viewer)) and (select count(*)=0 from c join public.team_catalog_updater_items i on i.catalog_material_id=c.viewer),
 'a creator without process gets the defaults and no schedule');
select ok((select not refresh_images and not grow_products and not restitch and not random_link_variation from c, lateral pg_temp.p(image)),
 'an image catalog keeps its limits whatever was asked');
select ok((select not grow_products and restitch from c, lateral pg_temp.p(multi)),
 'several videos in a Google space do not grow (R2 only), re-stitching as asked');
select ok((select i.update_interval='6h' and i.next_run_at between now()+interval '6 hours'-interval '5 minutes' and now()+interval '6 hours'+interval '5 minutes'
  from c join public.team_catalog_updater_items i on i.catalog_material_id=c.sched), 'an interval makes the item due after it');
select ok((select count(*)=0 from c join public.team_catalog_updater_items i on i.catalog_material_id=c.badint), 'an invalid interval makes no item');
select ok((select not grow_products from c, lateral pg_temp.p(junk)) and (select count(*)=0 from c join public.team_catalog_updater_items i on i.catalog_material_id=c.junk),
 'values of the wrong type are ignored and the catalog is still made');
select ok((select i.update_interval is null and i.paused_interval='1d' from c join public.team_catalog_updater_items i on i.catalog_material_id=c.paused),
 'a space on a tariff pause keeps the interval aside');
select ok(pg_get_functiondef('private.seed_catalog_update_profile()'::regprocedure) like '%20270123100000%',
 'the trigger function carries the migration marker');

select * from finish();
rollback;
