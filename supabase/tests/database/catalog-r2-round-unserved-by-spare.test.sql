begin;
select plan(32);

-- 20261231760000 (production 2026-12-08, space «КАТАЛОГИ»): a manual update of an R2 catalog of three
-- creatives with three video variations and re-stitching on ended «partial» twice, after waiting
-- minutes for a re-stitched spare that only a catalog of one video and one variation swaps in.
-- Now no spare is ordered for such a catalog and a person's round of it is taken at once. A catalog
-- of one video and one variation (20261230900000) and Drive keep the path they had.


insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05317600-0000-4000-8000-000000000001','authenticated','authenticated','unserved-spare-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05317600-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05317600-0000-4000-8000-000000000001'::uuid $$;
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
  select coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('unserved-spare-worker', 50, 60) claimed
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
create function pg_temp.wants() returns boolean language sql as $$ select private.catalog_wants_restitch(pg_temp.catalog(), true) $$;
create function pg_temp.jobs() returns bigint language sql as $$ select count(*) from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog() $$;
-- The item's lease is let go, so the next claim sees the round as due again.
create function pg_temp.release() returns void language sql as $$ update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null, next_attempt_at=now()-interval '1 second' where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.round_variants(p_count integer) returns void language sql as $$ update public.team_catalog_update_attempts set profile_snapshot=profile_snapshot||jsonb_build_object('videoVariantCount',p_count) where attempt_id=(pg_temp.attempt()).attempt_id $$;

-- The 20261230900000 fixture: an R2 catalog of one video with a Launch set of one variation,
-- re-stitching on, automatic update off.

-- A catalog an R2 Launch made with one re-stitched variation: its feed links the variation's
-- public copy, its publication policy is settled. Re-stitching on, automatic update off.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Unserved spare space','unserved-spare-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('unserved-spare-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('unserved-spare-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:unserved-spare-1','catalog:unserved-spare-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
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
 values ('05317600-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05317600-0000-4000-8000-0000000000a1',0,'05317600-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05317600-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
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
 values (pg_temp.team(), pg_temp.owner(), '05317600-0000-4000-8000-0000000000e1', pg_temp.lease(99));
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);
select is(jsonb_array_length(public.service_space_catalog_variant_links(pg_temp.catalog())), 1,
 'the feed links its one variation (fixture)');

select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), false, 'one video, one variation: a spare serves it (fixture)');

-- 1. One video, one variation: the round waits for its spare, as in 20261230900000 ------------
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.jobs(), 1::bigint, 'a new video is asked for');
select is(pg_temp.claim_round()->>'missed', 'true', 'and the round waits for it');

-- 2. Three variations (the production case): no spare, no wait ----------------------------------
-- The round is open; from here no member's computer works in the background, so 20261231761000
-- (which re-stitches each creative of such a round on one) leaves these rounds as this migration
-- does (catalog-r2-round-restitches-each-creative.test.sql covers the other case).
delete from private.team_recovery_delegations where team_id = pg_temp.team();
update public.team_catalog_update_profiles set video_variant_count=3 where catalog_material_id=pg_temp.catalog();
select pg_temp.round_variants(3);
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), true, 'three variations: no spare serves the catalog');
select is(pg_temp.wants(), false, 'so no re-stitch is wanted for it');
select ok('restitch_not_requested' = any(private.catalog_restitch_job_blockers(pg_temp.catalog())),
 'the job already queued is blocked as not requested');
select private.sync_catalog_updater(pg_temp.team());
select is(pg_temp.jobs(), 0::bigint, 'and the next sync removes it');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.jobs(), 0::bigint, 'no new job is queued');
select is(pg_temp.status(), 'waiting', 'the manager shows no video being prepared');
select is(pg_temp.claim_round()->>'catalog_material_id', pg_temp.catalog()::text,
 'the person''s round is taken at once, without a spare');
select pg_temp.release();
select pg_temp.round_variants(1);
update public.team_catalog_update_profiles set video_variant_count=1 where catalog_material_id=pg_temp.catalog();
select is(pg_temp.claim_round()->>'missed', 'true', 'one variation again: the round waits, as before');

-- 3. A profile that asks for three while the round froze one: the round's own snapshot decides ---
update public.team_catalog_update_profiles set video_variant_count=3 where catalog_material_id=pg_temp.catalog();
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), false, 'the round froze one variation: a spare serves it');
select pg_temp.round_variants(3);
update public.team_catalog_update_profiles set video_variant_count=1 where catalog_material_id=pg_temp.catalog();
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), true, 'the round froze three: no spare serves it');
select pg_temp.round_variants(1);

-- 4. Several creatives -------------------------------------------------------------------------
update public.team_product_catalogs set settings_snapshot=settings_snapshot||'{"_catalogCreatives":[{},{},{}]}'
 where material_id=pg_temp.catalog();
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), true, 'three creatives: no spare serves the catalog');
select is(pg_temp.wants(), false, 'no re-stitch is wanted');
select is(pg_temp.claim_round()->>'catalog_material_id', pg_temp.catalog()::text, 'the round is taken at once');
select pg_temp.release();
update public.team_product_catalogs set settings_snapshot=settings_snapshot-'_catalogCreatives' where material_id=pg_temp.catalog();

-- 5. A Launch set of three variations ----------------------------------------------------------
update private.space_catalog_variant_sets set variant_count=3 where id='05317600-0000-4000-8000-0000000000a1';
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), true, 'a set of three variations: no spare serves the catalog');
select is(pg_temp.claim_round()->>'catalog_material_id', pg_temp.catalog()::text, 'the round is taken at once');
select pg_temp.release();
update private.space_catalog_variant_sets set variant_count=1 where id='05317600-0000-4000-8000-0000000000a1';

-- 6. Drive keeps its path ----------------------------------------------------------------------
update public.team_catalog_update_profiles set video_variant_count=3 where catalog_material_id=pg_temp.catalog();
select pg_temp.round_variants(3);
insert into seen select 'r2-root', to_jsonb(storage_root_material_id) from public.teams where id=pg_temp.team();
set local session_replication_role = replica;
update public.teams set storage_backend='drive', storage_root_material_id=null where id=pg_temp.team();
set local session_replication_role = origin;
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), false, 'the same catalog in a Drive space: not an R2 case');
select is(pg_temp.wants(), true, 'and its re-stitch is still wanted, as before');
set local session_replication_role = replica;
update public.teams set storage_backend='r2', storage_root_material_id=(pg_temp.v('r2-root')#>>'{}')::uuid where id=pg_temp.team();
set local session_replication_role = origin;
select pg_temp.round_variants(1);
update public.team_catalog_update_profiles set video_variant_count=1 where catalog_material_id=pg_temp.catalog();

-- 7. Every case put back: the 20261230900000 path ----------------------------------------------
select is(private.catalog_r2_spare_unserved(pg_temp.catalog()), false, 'every case put back');
select is(pg_temp.wants(), true, 'the re-stitch is wanted');
select private.sync_catalog_updater(pg_temp.team());
select is(pg_temp.jobs(), 1::bigint, 'the sync asks for a new video again');
select is(pg_temp.claim_round()->>'missed', 'true', 'and the round waits for it');
select is((select restitch from public.team_catalog_updaters where team_id=pg_temp.team()), true,
 'the updater still runs re-stitching');

-- 8. The patched bodies -------------------------------------------------------------------------
select is((length(pg_get_functiondef('private.catalog_wants_restitch(uuid,boolean)'::regprocedure))
  - length(replace(pg_get_functiondef('private.catalog_wants_restitch(uuid,boolean)'::regprocedure),
    'catalog_r2_spare_unserved', ''))) / length('catalog_r2_spare_unserved'), 1,
 'catalog_wants_restitch asks once');
select is((length(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure))
  - length(replace(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure),
    'catalog_r2_spare_unserved', ''))) / length('catalog_r2_spare_unserved'), 1,
 'the claim asks once');
select ok(strpos(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure),
  'catalog_has_linkable_spare(item.catalog_material_id)') > 0
  and strpos(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure),
  'not private.catalog_has_usable_spare(copy.catalog_material_id)') > 0,
 'the claim keeps the rest of its body');
select ok(not exists(select 1 from pg_proc where proname='patch_function_1231760'), 'the patch helper is gone');
select ok(not has_function_privilege('authenticated', 'private.catalog_r2_spare_unserved(uuid)', 'execute'),
 'the predicate is not callable by members');

select * from finish();
rollback;
