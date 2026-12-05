begin;
select plan(13);

-- 20261228200000: a catalog of an R2 space, made with its video link at once, is given a later
-- link from the manager and «Перезашити». Its publication waits for its time (it is not blocked as
-- a Drive sheet that must be read back first), and its scheduled round runs as a round of the
-- space: no Drive video-set protocol, whose first read wants a Drive connection the R2 video has
-- not (SOURCE_CHANGED, next, 2026-12-05 09:00).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05282000-0000-4000-8000-000000000001','authenticated','authenticated','round-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05282000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05282000-0000-4000-8000-000000000011','Round R2','05282000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05282000-0000-4000-8000-000000000011','05282000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05282000-0000-4000-8000-000000000101','05282000-0000-4000-8000-000000000011','Round R2','folder');
update public.teams set storage_root_material_id='05282000-0000-4000-8000-000000000101'
 where id='05282000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state) values
 ('05282000-0000-4000-8000-000000000201','05282000-0000-4000-8000-000000000011',repeat('6',64),5000,'video/mp4',
  't/05282000-0000-4000-8000-000000000011/o/'||repeat('6',64),'committed');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes) values
 ('05282000-0000-4000-8000-000000000103','05282000-0000-4000-8000-000000000011',
  '05282000-0000-4000-8000-000000000101','clip.mp4','file','video','video/mp4','05282000-0000-4000-8000-000000000201',5000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.team() returns uuid language sql as $$ select '05282000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05282000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.video() returns uuid language sql as $$ select '05282000-0000-4000-8000-000000000103'::uuid $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (pg_temp.v('commit')->>'materialId')::uuid $$;
create function pg_temp.job() returns private.catalog_video_publication_jobs language sql as $$
  select * from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.catalog() order by revision desc limit 1 $$;
create function pg_temp.policy() returns private.catalog_video_publication_policies language sql as $$
  select * from private.catalog_video_publication_policies where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.round() returns public.team_catalog_update_attempts language sql as $$
  select * from public.team_catalog_update_attempts where catalog_material_id=pg_temp.catalog() order by started_at desc limit 1 $$;

-- A catalog whose video link went in at once: no publication policy.
insert into seen select 'link', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.video());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where id=(pg_temp.v('link')->>'copyId')::uuid;
create temporary table ops(operation_id uuid, state text, reused boolean);
insert into ops select * from public.service_start_team_operation(pg_temp.team(),pg_temp.owner(),'upload','catalog:round-1',
  'catalog:round-1',pg_temp.video(),'05282000-0000-4000-8000-000000000101','clip catalog 1',now()+interval '1 hour',null);
insert into seen select 'commit', public.service_commit_space_catalog_feed((select operation_id from ops),pg_temp.owner(),'clip catalog 1',2048);
insert into seen select 'linked', public.service_link_space_catalog_feed(pg_temp.team(), pg_temp.video(), pg_temp.catalog(), null,
  jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
    'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('b',32)||'.csv',
    'videoLink',pg_temp.v('link')->>'url','settingsSnapshot','{}'::jsonb,'createdBy',pg_temp.owner(),'variant',1,
    'feedId',repeat('b',32),'feedBytes',2048), pg_temp.owner());
select is(pg_temp.v('linked')->>'linked', 'true', 'the catalog links with its video at once');
select is((pg_temp.policy()).catalog_material_id, null, 'it has no publication policy');

-- The manager moves its video link to a later time.
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05282000-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'scheduled', now() + interval '1 hour', 'Europe/Kyiv',
  jsonb_build_object('kind','source','materialId',pg_temp.video(),
    'sourceVersion',private.space_catalog_publication_source_version(pg_temp.video(), pg_temp.team())));
select is((pg_temp.policy()).legacy_delivery_unverified, false,
 'the policy of an R2 catalog starts verified: its feed is Soty''s own file');
select is((pg_temp.job()).state || ':' || coalesce((pg_temp.job()).blocked_reason, '-'), 'waiting:-',
 'its job waits for its time instead of a Drive adoption that never comes');

-- «Перезашити» on, one video: the scheduled round of an R2 space.
insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch)
 values (pg_temp.catalog(), pg_temp.team(), false, true, false, true, true)
 on conflict (catalog_material_id) do update set restitch=true, grow_products=false;
insert into public.team_catalog_updaters(team_id,state,update_interval,restitch,started_by)
 values (pg_temp.team(),'running','1d',true,pg_temp.owner())
 on conflict (team_id) do update set state='running', restitch=true;
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
 values (pg_temp.catalog(), pg_temp.team(), '1d', now() - interval '1 minute')
 on conflict (catalog_material_id) do update set update_interval='1d', next_run_at=now() - interval '1 minute', round_due_at=null;
select ok(public.service_open_catalog_updater_rounds() >= 1, 'its scheduled round opens');
select is((pg_temp.round()).profile_snapshot->>'restitch', 'true', 'its profile re-stitches');
select ok(not ((pg_temp.round()).profile_snapshot ? 'catalogVideoProtocolVersion'),
 'it does not take the Drive video-set protocol');
select is((select count(*)::integer from private.catalog_variant_round_snapshots where attempt_id=(pg_temp.round()).attempt_id), 0,
 'so drive-ops has no Drive video set to adopt for it');
select is((select count(*)::integer from public.service_claim_catalog_updater_items('round', 5, 60) i where i.catalog_material_id=pg_temp.catalog()), 1,
 'the updater claims it');
select ok(not public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()),
 'its video column stays with the publication');
insert into seen select 'context', public.service_prepare_catalog_nonvideo_update_context(pg_temp.catalog(), 'round');
select is((pg_temp.v('context')->>'currentProductCount')||'>'||(pg_temp.v('context')->>'productCount'), '3>3',
 'the non-video context of the round reads');

-- A Drive space keeps the protocol: the condition is the space, nothing else.
select is((select count(*)::integer from pg_trigger where tgname='catalog_round_variant_profile' and not tgisinternal), 1,
 'the round trigger is still there');
select ok(pg_get_functiondef('private.freeze_catalog_round_variant_profile()'::regprocedure)
  ~ 'p\.restitch and not private\.space_is_r2\(new\.team_id\) and \(p\.video_variant_count>1 or exists',
 'and gives the protocol to a re-stitching Drive round exactly as before');

select * from finish();
rollback;
