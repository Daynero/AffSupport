begin;
select plan(15);

-- 20270305120000 (bulk catalogs audit, З19/F1): a catalog made of pictures is live, so it can be
-- scheduled, and the hold it was wrongly given is lifted by the next pass.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c5305120-0000-4000-8000-000000000001','authenticated','authenticated','pictures-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c5305120-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c5305120-0000-4000-8000-000000000011','Pictures R2','c5305120-0000-4000-8000-000000000001','r2',true);
insert into public.team_materials(id,team_id,name,kind) values
 ('c5305120-0000-4000-8000-000000000100','c5305120-0000-4000-8000-000000000011','Root','folder');
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c5305120-0000-4000-8000-00000000030'||n)::uuid,'c5305120-0000-4000-8000-000000000011',repeat(n::text,64),10,
  case when n=3 then 'video/mp4' else 'image/png' end,
  't/c5305120-0000-4000-8000-000000000011/o/'||repeat(n::text,64),'committed' from generate_series(1,3) n;
-- 1: the picture of a picture catalog; 2: a picture a catalog of no such kind stands on; 3: a video.
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c5305120-0000-4000-8000-00000000010'||n)::uuid,'c5305120-0000-4000-8000-000000000011','c5305120-0000-4000-8000-000000000100',
  'creative '||n,'file',case when n=3 then 'video' else 'image' end,case when n=3 then 'video/mp4' else 'image/png' end,
  ('c5305120-0000-4000-8000-00000000030'||n)::uuid,10 from generate_series(1,3) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,companion_of,companion_kind)
select ('c5305120-0000-4000-8000-00000000020'||n)::uuid,'c5305120-0000-4000-8000-000000000011','c5305120-0000-4000-8000-000000000100',
  'catalog '||n,'file','other','text/csv',('c5305120-0000-4000-8000-00000000010'||n)::uuid,'product_catalog' from generate_series(1,3) n;
insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by)
select ('c5305120-0000-4000-8000-00000000020'||n)::uuid,'c5305120-0000-4000-8000-000000000011',('c5305120-0000-4000-8000-00000000010'||n)::uuid,
  'https://offer.test/',3,'https://feeds.test/'||n||'.csv','https://videos.test/'||n,
  case when n=1 then '{"_catalogCreativeKind":"image"}'::jsonb else '{}'::jsonb end,
  'c5305120-0000-4000-8000-000000000001' from generate_series(1,3) n;

create function pg_temp.c(n integer) returns uuid language sql as $$ select ('c5305120-0000-4000-8000-00000000020'||n)::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select 'c5305120-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.live() returns text language sql as $$
  select string_agg(right(catalog_material_id::text,1),',' order by catalog_material_id) from private.live_product_catalogs(pg_temp.team()) $$;

select is(pg_temp.live(), '1,3', 'the picture catalog is live beside the video one; a stray picture is not');
select is((select string_agg(right(catalog_material_id::text,1),',' order by catalog_material_id) from private.live_catalog_sources where team_id=pg_temp.team()),
 '1,3', 'the one rule says the same');
select ok(private.catalog_schedule_hold_reason(pg_temp.c(1)) is null, 'nothing holds its schedule');
select is(private.catalog_schedule_hold_reason(pg_temp.c(2)), 'source_unavailable', 'the stray one is still held');
select ok(private.vady_catalog_live(pg_temp.c(1),pg_temp.team()), 'the checks see it');
select ok(not private.vady_catalog_live(pg_temp.c(2),pg_temp.team()), 'and not the stray one');

-- A schedule of its own survives the holds' pass.
insert into public.team_catalog_updaters(team_id) values (pg_temp.team()) on conflict do nothing;
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
values (pg_temp.c(1),pg_temp.team(),'1d',now()+interval '1 day');
select lives_ok('select private.settle_catalog_schedule_holds(200)', 'the holds pass');
select is((select update_interval from public.team_catalog_updater_items where catalog_material_id=pg_temp.c(1)), '1d', 'the schedule stays');
select is((select count(*)::integer from private.catalog_schedule_holds where catalog_material_id=pg_temp.c(1)), 0, 'with no hold');

-- The hold it was given before comes off by itself.
delete from public.team_catalog_updater_items where catalog_material_id=pg_temp.c(1);
insert into private.catalog_schedule_holds(catalog_material_id,team_id,update_interval,reason)
values (pg_temp.c(1),pg_temp.team(),'1w','source_unavailable');
select private.settle_catalog_schedule_holds(200);
select is((select update_interval from public.team_catalog_updater_items where catalog_material_id=pg_temp.c(1)), '1w', 'an old hold gives its schedule back');
select is((select count(*)::integer from private.catalog_schedule_holds where catalog_material_id=pg_temp.c(1)), 0, 'and is gone');

-- Its picture in the trash holds it as a video in the trash would.
update public.team_materials set lifecycle='trashed',trashed_at=now() where id='c5305120-0000-4000-8000-000000000101';
select is(pg_temp.live(), '3', 'without its picture it is not live');
select private.settle_catalog_schedule_holds(200);
select is((select reason from private.catalog_schedule_holds where catalog_material_id=pg_temp.c(1)), 'video_trashed', 'and its schedule is held');
update public.team_materials set lifecycle='active',trashed_at=null where id='c5305120-0000-4000-8000-000000000101';
select private.settle_catalog_schedule_holds(200);
select is((select update_interval from public.team_catalog_updater_items where catalog_material_id=pg_temp.c(1)), '1w', 'until it is back');

select ok(not has_table_privilege('authenticated','private.live_catalog_sources','select'), 'the rule is the server''s own');

select * from finish();
rollback;
