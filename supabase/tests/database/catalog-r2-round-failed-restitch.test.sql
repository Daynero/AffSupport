begin;
select plan(23);

-- 20261231870000 + 20261231880000 (production 2026-12-10): an unpacked zip put macOS AppleDouble
-- files (`__MACOSX/._<name>.png`) in a re-stitch pool; a variation that drew one failed three times
-- and the person's round waited for its set for good («чекає черги»). A hidden file is never a
-- picture of a pool, and a round whose set has a variation out of attempts ends «failed» with the
-- run's error code, the set cancelled and the updater item free for the next round. A set that
-- outlives its round is closed, and a new round never takes over an earlier round's dead set.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05318800-0000-4000-8000-000000000001','authenticated','authenticated','round-fail-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05318800-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05318800-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.lease(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed' $$;
create function pg_temp.source() returns uuid language sql as $$ select (value->>'id')::uuid from seen where label='source' $$;
create function pg_temp.variation() returns uuid language sql as $$ select (value->>'id')::uuid from seen where label='variation' $$;
create function pg_temp.spare() returns uuid language sql as $$ select (value->>'outputId')::uuid from seen where label='done' $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text, p_parent uuid)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', p_parent, 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
    || jsonb_build_object('uploadId', v_upload);
end $$;
create function pg_temp.claim_round() returns jsonb language sql as $$
  select coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('round-fail-worker', 50, 60) claimed
    where claimed.catalog_material_id=pg_temp.catalog()), '{"missed":true}'::jsonb) $$;
create function pg_temp.copy_of(p_material uuid) returns private.catalog_video_r2_copies language sql as $$
  select * from private.catalog_video_r2_copies where source_material_id=p_material order by created_at desc limit 1 $$;
create function pg_temp.used_copies() returns uuid[] language sql as $$
  select coalesce(array_agg(copy_id order by copy_id), '{}') from private.catalog_video_r2_uses
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.status() returns text language sql as $$
  select restitch_status from public.list_team_catalog_update_profiles(pg_temp.team())
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.attempt() returns public.team_catalog_update_attempts language sql as $$
  select * from public.team_catalog_update_attempts where catalog_material_id=pg_temp.catalog()
  order by started_at desc limit 1 $$;

-- The 20261230900000 fixture: an R2 catalog of one video with a Launch set of one variation,
-- re-stitching on, automatic update off.

-- A catalog an R2 Launch made with one re-stitched variation: its feed links the variation's
-- public copy, its publication policy is settled. Re-stitching on, automatic update off.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Round fail space','round-fail-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('round-fail-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('round-fail-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:round-fail-1','catalog:round-fail-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'VN 1_v1_catalog',1024);
select public.service_link_space_catalog_feed(pg_temp.team(),pg_temp.source(),pg_temp.catalog(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('8',32)||'.csv',
  'videoLink',pg_temp.v('variationlink')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('8',32),'feedBytes',1024),pg_temp.owner());
insert into private.catalog_video_r2_preferences(catalog_material_id,team_id,enabled)
 values (pg_temp.catalog(),pg_temp.team(),true) on conflict (catalog_material_id) do update set enabled=true;
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.catalog();
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
 values (pg_temp.catalog(),pg_temp.variation(),(pg_temp.copy_of(pg_temp.variation())).id,pg_temp.team());
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
 values ('05318800-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05318800-0000-4000-8000-0000000000a1',0,'05318800-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05318800-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
  jsonb_build_object('kind','source','materialId',pg_temp.source(),
    'sourceVersion',private.space_catalog_publication_source_version(pg_temp.source(), pg_temp.team())));
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.catalog();
update public.team_catalog_update_profiles set restitch = true, video_variant_count = 1 where catalog_material_id = pg_temp.catalog();
insert into public.team_catalog_updaters(team_id,state,restitch,started_at)
 values (pg_temp.team(),'running',true,now())
 on conflict (team_id) do update set state='running', restitch=true;
insert into public.team_catalog_updater_items(catalog_material_id,team_id) values (pg_temp.catalog(),pg_temp.team())
 on conflict (catalog_material_id) do nothing;
update public.team_catalog_updater_items set update_interval=null, next_run_at=null where catalog_material_id=pg_temp.catalog();
-- The member runs Soty in the background (a policy catalog's re-stitch run asks for it first).
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
 values (pg_temp.team(), pg_temp.owner(), '05318800-0000-4000-8000-0000000000e1', pg_temp.lease(99));
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);
create function pg_temp.image(p_key text, p_content text, p_name text) returns uuid language plpgsql as $$
declare v_session jsonb; v_upload uuid; v_done jsonb;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', 'shot.png',
    'contentType', 'image/png', 'bytes', '300', 'contentId', p_content, 'sha256', null,
    'ingress', 'explorer', 'idempotencyKey', p_key,
    'category', 'image', 'classificationSource', 'mime', 'fileExtension', 'png'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  v_done := public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','image','classificationSource','mime','fileExtension','png'));
  -- The name as the unpacked zip gave it; an md5 as a single-part upload has one.
  update public.team_materials set name = p_name where id = (v_done->>'id')::uuid;
  update public.space_objects set md5 = md5(p_content)
   where id = (select space_object_id from public.team_materials where id = (v_done->>'id')::uuid);
  insert into public.team_restitch_sources(team_id, user_id, slot, material_id, kind)
  values (pg_temp.team(), pg_temp.owner(), 'start', (v_done->>'id')::uuid, 'file');
  return (v_done->>'id')::uuid;
end $$;
create function pg_temp.live() returns bigint language sql as $$
  select count(*) from private.space_catalog_variant_sets where round_catalog_id=pg_temp.catalog()
  and catalog_material_id is null and state='preparing' $$;
create function pg_temp.live_set() returns uuid language sql as $$
  select id from private.space_catalog_variant_sets where round_catalog_id=pg_temp.catalog()
  and catalog_material_id is null and state='preparing' $$;
create function pg_temp.item() returns public.team_catalog_updater_items language sql as $$
  select * from public.team_catalog_updater_items where catalog_material_id=pg_temp.catalog() $$;
-- Ordinal 0 of the live set used its three attempts; its last run failed with p_code.
create function pg_temp.exhaust(p_code text) returns void language plpgsql as $$
declare v_op uuid;
begin
  if p_code is not null then
    select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
      'space-variant-fail:'||gen_random_uuid(), 'request:space-variant-fail:'||gen_random_uuid(),
      pg_temp.source(), pg_temp.root(), 'vn failed.mp4', now()+interval '30 minutes', 400);
    perform public.service_transition_team_operation(v_op, 'failed', 'failed', 0, null, p_code, false);
  end if;
  update private.space_catalog_variants set attempt = 3, operation_id = v_op
   where set_id = pg_temp.live_set() and ordinal = 0;
end $$;

-- 1. A hidden file is never a picture of a pool ------------------------------------------------
select is(private.restitch_image_ok('image/png', 300, '._shot.png', repeat('a',32)), false, 'AppleDouble is not a picture');
select is(private.restitch_image_ok('image/jpeg', 300, '__MACOSX/EMBED_VIDEO/._shot.jpg', repeat('a',32)), false,
 'nor under a path');
select is(private.restitch_image_ok('image/png', 300, '.hidden.png', repeat('a',32)), false, 'nor any hidden file');
select is(private.restitch_image_ok('image/png', 300, 'shot.png', repeat('a',32)), true, 'a picture still is');
select is(private.restitch_image_ok('image/png', 300, 'my.shot.png', repeat('a',32)), true, 'a dot inside a name is fine');
insert into seen select 'shot', to_jsonb(pg_temp.image('round-fail-shot-image', repeat('1',64), 'shot.png'));
insert into seen select 'junk', to_jsonb(pg_temp.image('round-fail-junk-image', repeat('2',64), '._shot.png'));
select is((select array_agg(material_id) from private.restitch_pool_images_r2(pg_temp.team(), pg_temp.owner(), 'start')),
  array[(pg_temp.v('shot')#>>'{}')::uuid], 'the R2 pool holds the picture, not its AppleDouble twin');
select is((select e->>'availability' from jsonb_array_elements(private.restitch_pool_json_r2(pg_temp.team(), pg_temp.owner(), 'start')->'sources') e
            where e->>'materialId' = pg_temp.v('junk')#>>'{}'), 'unsupported', 'the panel says the hidden file is not one');
delete from public.team_restitch_sources where team_id = pg_temp.team();

-- 2. A round whose set has a variation out of attempts ends «failed» --------------------------------
update public.team_catalog_update_profiles set video_variant_count = 3 where catalog_material_id = pg_temp.catalog();
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 1::bigint, 'the round''s set is asked for (fixture)');
insert into seen select 'set1', to_jsonb(pg_temp.live_set());
select pg_temp.exhaust('RESTITCH_SCREEN_FETCH_FAILED');
select public.service_claim_catalog_updater_items('round-fail-worker', 50, 60);
select is((pg_temp.attempt()).result || '/' || (pg_temp.attempt()).failure_code, 'failed/RESTITCH_SCREEN_FETCH_FAILED',
 'the next tick ends the round «failed» with the run''s code');
select is((select last_update_error from public.team_product_catalogs where material_id = pg_temp.catalog()),
 'RESTITCH_SCREEN_FETCH_FAILED', 'the catalog shows the failure');
select ok(not exists (select 1 from public.team_catalog_updater_items where catalog_material_id = pg_temp.catalog()
            and (round_due_at is not null or lease_owner is not null)),
 'no round is open and nothing holds the catalog: the next round can run');
select is((select state from private.space_catalog_variant_sets where id = (pg_temp.v('set1')#>>'{}')::uuid), 'canceled',
 'the set is cancelled');
select isnt(pg_temp.status(), 'preparing', 'the manager no longer says the videos are being prepared');

-- 3. Without a run error code the round still ends, with a code the page translates ----------------
select private.sync_catalog_updater(pg_temp.team());
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update again');
select private.queue_restitch_jobs(pg_temp.team());
select pg_temp.exhaust(null);
select public.service_claim_catalog_updater_items('round-fail-worker', 50, 60);
select is((pg_temp.attempt()).result || '/' || (pg_temp.attempt()).failure_code, 'failed/PROCESS_FAILED',
 'the round ends «failed» with PROCESS_FAILED');

-- 4. A set that outlives its round is closed --------------------------------------------------------
select private.sync_catalog_updater(pg_temp.team());
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a third round');
select private.queue_restitch_jobs(pg_temp.team());
insert into seen select 'set3', to_jsonb(pg_temp.live_set());
update public.team_catalog_updater_items set round_due_at = null where catalog_material_id = pg_temp.catalog();
select is((pg_temp.attempt()).result, 'cancelled', 'the round ends without its set (fixture)');
select public.service_claim_catalog_updater_items('round-fail-worker', 50, 60);
select is((select state from private.space_catalog_variant_sets where id = (pg_temp.v('set3')#>>'{}')::uuid), 'canceled',
 'its set still in the making is cancelled at the next tick');

-- 5. A new round never takes over an earlier round's dead set ---------------------------------------
select private.sync_catalog_updater(pg_temp.team());
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a fourth round');
select private.queue_restitch_jobs(pg_temp.team());
insert into seen select 'set4', to_jsonb(pg_temp.live_set());
select pg_temp.exhaust('RESTITCH_SCREEN_FETCH_FAILED');
-- The round goes without it (its deadline), «partial»; the dead set is left 'preparing' as in prod.
update public.team_catalog_update_attempts set result = 'partial', ended_at = now()
 where attempt_id = (pg_temp.attempt()).attempt_id;
update public.team_catalog_updater_items set round_due_at = null where catalog_material_id = pg_temp.catalog();
select private.sync_catalog_updater(pg_temp.team());
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'the person runs a fifth round');
select private.queue_restitch_jobs(pg_temp.team());
select is((select state from private.space_catalog_variant_sets where id = (pg_temp.v('set4')#>>'{}')::uuid), 'canceled',
 'the dead set is cancelled when the new round asks for its sets');
select ok(pg_temp.live_set() is not null and pg_temp.live_set() <> (pg_temp.v('set4')#>>'{}')::uuid
          and pg_temp.live() = 1, 'and the new round gets a fresh set of its own');

select * from finish();
rollback;
