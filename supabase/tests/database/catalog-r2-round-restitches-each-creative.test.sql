begin;
select plan(45);

-- 20261231830000 (production 2026-12-08, space «КАТАЛОГИ»): a person's update of an R2 catalog of
-- three creatives with re-stitching on now re-stitches every creative. The member's computer makes
-- one set per creative in the background, the round waits for their public copies, writes each
-- creative's new videos over its rows (the swap) and ends «success» with the video replaced.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05317610-0000-4000-8000-000000000001','authenticated','authenticated','round-sets-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05317610-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05317610-0000-4000-8000-000000000001'::uuid $$;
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
  select coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('round-sets-worker', 50, 60) claimed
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
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Round sets space','round-sets-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('round-sets-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('round-sets-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:round-sets-1','catalog:round-sets-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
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
 values ('05317610-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05317610-0000-4000-8000-0000000000a1',0,'05317610-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05317610-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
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
 values (pg_temp.team(), pg_temp.owner(), '05317610-0000-4000-8000-0000000000e1', pg_temp.lease(99));
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);
select is(jsonb_array_length(public.service_space_catalog_variant_links(pg_temp.catalog())), 1,
 'the feed links its one variation (fixture)');
create function pg_temp.live() returns bigint language sql as $$
  select count(*) from private.space_catalog_variant_sets where round_catalog_id=pg_temp.catalog()
  and catalog_material_id is null and state='preparing' $$;
create function pg_temp.jobs() returns bigint language sql as $$
  select count(*) from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.swap() returns private.catalog_r2_slot_swaps language sql as $$
  select * from private.catalog_r2_slot_swaps where catalog_material_id=pg_temp.catalog() order by created_at desc limit 1 $$;
create function pg_temp.outputs() returns uuid[] language sql as $$
  select coalesce(array_agg(v.output_material_id order by s.round_segment), '{}') from private.space_catalog_variant_sets s
  join private.space_catalog_variants v on v.set_id=s.id
  where s.round_catalog_id=pg_temp.catalog() and s.catalog_material_id is null and s.state='preparing' $$;
create function pg_temp.used() returns uuid[] language sql as $$
  select coalesce(array_agg(source_material_id order by source_material_id), '{}') from private.catalog_video_r2_uses
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.round_variants(p_creatives text, p_count integer) returns integer[] language plpgsql as $$
declare r integer[];
begin
  update public.team_product_catalogs set settings_snapshot=jsonb_set(settings_snapshot,'{_catalogRowCreatives}',p_creatives::jsonb)
   where material_id=pg_temp.catalog();
  update public.team_catalog_update_profiles set video_variant_count=p_count where catalog_material_id=pg_temp.catalog();
  select array_agg(variant_count order by segment) into r from private.catalog_r2_round_segments(pg_temp.catalog());
  return r;
end $$;
-- The run space-storage opens for a claimed variation, bound under its lease, and its output.
create function pg_temp.make_one(p_n integer) returns jsonb language plpgsql as $$
declare v_claim jsonb; v_op uuid; v_output jsonb;
begin
  v_claim := public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(p_n), 120);
  if v_claim is null then return null; end if;
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
    'request:space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
    (v_claim->>'sourceMaterialId')::uuid, pg_temp.root(), 'vn restitched '||p_n||'.mp4', now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'VN restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  perform public.service_bind_space_catalog_variant_job(pg_temp.team(), pg_temp.owner(), (v_claim->>'jobId')::uuid,
    pg_temp.lease(p_n), (v_claim->>'attempt')::integer, v_op);
  v_output := pg_temp.upload('process_output_'||v_op::text, lpad(p_n::text, 64, '7'), 150 + p_n, 'VN restitched.mp4', 'agent_output', pg_temp.root());
  perform public.service_finalize_space_process_output(v_op, pg_temp.owner(), (v_output->>'uploadId')::uuid);
  return v_claim;
end $$;

-- Three creatives of one row each (Valerii's catalog has three of a hundred), three variations.
insert into seen select 'creativeB', pg_temp.upload('round-sets-source-b', repeat('d',64), 410, 'VN 2.mp4', 'explorer', pg_temp.root());
insert into seen select 'creativeC', pg_temp.upload('round-sets-source-c', repeat('f',64), 420, 'VN 3.mp4', 'explorer', pg_temp.root());
update public.team_product_catalogs set settings_snapshot = settings_snapshot || jsonb_build_object(
  '_catalogCreatives', jsonb_build_array(
    jsonb_build_object('materialId', pg_temp.source(), 'alias', 'A', 'kind', 'video', 'ordinal', 0),
    jsonb_build_object('materialId', pg_temp.v('creativeB')->>'id', 'alias', 'B', 'kind', 'video', 'ordinal', 1),
    jsonb_build_object('materialId', pg_temp.v('creativeC')->>'id', 'alias', 'C', 'kind', 'video', 'ordinal', 2)),
  '_catalogRowCreatives', '[0,1,2]'::jsonb) where material_id = pg_temp.catalog();
update public.team_catalog_update_profiles set video_variant_count = 3 where catalog_material_id = pg_temp.catalog();
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);

-- 1. What a round re-stitches -------------------------------------------------------------------
select is((select array_agg(material_id order by segment) from private.catalog_r2_round_segments(pg_temp.catalog())),
  array[pg_temp.source(), (pg_temp.v('creativeB')->>'id')::uuid, (pg_temp.v('creativeC')->>'id')::uuid],
  'a segment per creative, in their order');
select is(pg_temp.round_variants('[0,1,2]', 3), array[1,1,1], 'three variations over three creatives: one each');
select is(pg_temp.round_variants('[0,0,0,0,1,1,2]', 5), array[2,2,1], 'five over rows 4/2/1: two, two, one');
select is(pg_temp.round_variants('[0,0,0,0,1,1,2]', 9), array[4,2,1], 'nine: never more than a creative has rows');
select is(pg_temp.round_variants('[0,1,2]', 1), array[1,1,1], 'fewer than creatives: still one each');
select pg_temp.round_variants('[0,1,2]', 3);

-- 2. A person's round asks for them and waits -----------------------------------------------------
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update');
select is(private.catalog_r2_round_sets_wanted(pg_temp.catalog()), true, 'the round re-stitches each creative');
update public.team_catalog_update_attempts set profile_snapshot = profile_snapshot || '{"growProducts":true}'
 where attempt_id = (pg_temp.attempt()).attempt_id;
-- 20261231991000: several creatives add products with their re-stitches.
select is(private.catalog_r2_round_sets_wanted(pg_temp.catalog()), true,
 'a round that adds products re-stitches each creative too');
update public.team_catalog_update_attempts set profile_snapshot = profile_snapshot - 'growProducts'
 where attempt_id = (pg_temp.attempt()).attempt_id;
update public.team_catalog_update_profiles set grow_products = true where catalog_material_id = pg_temp.catalog();
select is(private.catalog_r2_round_sets_wanted(pg_temp.catalog()), true, 'so does one whose profile adds products');
update public.team_catalog_update_profiles set grow_products = false where catalog_material_id = pg_temp.catalog();
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 3::bigint, 'a set is asked for each creative');
select is(pg_temp.jobs(), 0::bigint, 'and no single spare (20261231760000)');
select ok((select bool_and(s.actor_id = pg_temp.owner() and s.catalog_intent_id is null and s.variant_count = 1
            and s.settings->>'configured' = 'true' and s.settings_digest ~ '^[0-9a-f]{64}$')
           from private.space_catalog_variant_sets s where s.round_catalog_id = pg_temp.catalog() and s.state = 'preparing'),
 'made by the member whose computer works in the background, with the space''s settings frozen');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 3::bigint, 'asking again asks for nothing more');
select is(pg_temp.claim_round()->>'missed', 'true', 'the round waits for them');
select is(pg_temp.status(), 'preparing', 'the manager says the videos are being prepared');
select is(public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()), false,
 'the publication keeps the video column meanwhile');

-- 3. The member's computer makes them in the background ------------------------------------------
insert into seen select 'made1', pg_temp.make_one(11);
select ok((pg_temp.v('made1')->>'setId')::uuid in (select id from private.space_catalog_variant_sets where round_catalog_id = pg_temp.catalog()),
 'the computer is handed a variation of the round');
select ok(exists(select 1 from private.catalog_video_r2_uses u join private.space_catalog_variants v on v.output_material_id = u.source_material_id
  where u.catalog_material_id = pg_temp.catalog() and v.set_id = (pg_temp.v('made1')->>'setId')::uuid),
 'its output gets a public copy the catalog uses from the first byte');
insert into seen select 'made2', pg_temp.make_one(12);
insert into seen select 'made3', pg_temp.make_one(13);
select is(public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(14), 120), null,
 'three runs make them all');
select is(private.catalog_r2_round_sets_ready(pg_temp.catalog()), false, 'not ready while the copies are being made');
select is(pg_temp.claim_round()->>'missed', 'true', 'the round still waits');
update private.catalog_video_r2_copies set state = 'ready', ready_at = now() where source_material_id = any(pg_temp.outputs());
select is(private.catalog_r2_round_sets_ready(pg_temp.catalog()), true, 'ready once every copy is');
select is(pg_temp.status(), 'ready', 'the manager says the videos are ready');
select is(public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()), true,
 'the round may write the video column');

-- 4. The round writes each creative's new video ---------------------------------------------------
insert into seen select 'round', pg_temp.claim_round();
select is(pg_temp.v('round')->>'catalog_material_id', pg_temp.catalog()::text, 'the person''s round is taken');
select is(public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'another-worker'), null, 'only to the worker holding it');
insert into seen select 'swap', public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'round-sets-worker');
select is(jsonb_array_length(pg_temp.v('swap')->'segments'), 3, 'which gets every creative''s new addresses');
select ok((select bool_and(jsonb_array_length(s->'urls') = 1 and s->'urls'->>0 like 'https://videos.test/%')
           from jsonb_array_elements(pg_temp.v('swap')->'segments') s), 'one public address each');
select is(public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'round-sets-worker')->>'swapId', pg_temp.v('swap')->>'swapId',
 'asking again answers the same swap');
select is(public.service_begin_catalog_update_write(pg_temp.catalog(), 'round-sets-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), gen_random_uuid(), 3, '{}'::jsonb),
 false, 'a write that swaps in anything else is refused');
select ok(public.service_begin_catalog_update_write(pg_temp.catalog(), 'round-sets-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 3,
  (select settings_snapshot from public.team_product_catalogs where material_id=pg_temp.catalog())), 'the write of the swap begins');
select is((pg_temp.swap()).state, 'writing', 'the swap is being written');
select ok(public.service_complete_catalog_update(pg_temp.catalog(), 'round-sets-worker',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 3,
  (select settings_snapshot from public.team_product_catalogs where material_id=pg_temp.catalog())), 'and completes');
select public.service_finish_catalog_update_write(pg_temp.catalog());
set constraints all immediate;
select is((pg_temp.attempt()).result, 'success', 'the attempt ends «success», not «partial»');
select is((pg_temp.attempt()).actual_changes @> '{"videoReplaced":true,"videoSegmentsReplaced":3,"videoSlotsReplaced":3}'::jsonb, true,
 'with every creative''s video replaced');
select is((pg_temp.swap()).state, 'confirmed', 'the swap is confirmed');
select is(pg_temp.used(), (select array_agg(o.value::uuid order by o.value::uuid) from jsonb_array_elements((pg_temp.swap()).segments) s, jsonb_array_elements_text(s.value->'outputs') o),
 'the catalog uses the new copies alone');
select ok((select state='retiring' from private.catalog_video_r2_copies where id=(pg_temp.v('old-copy')#>>'{}')::uuid),
 'the old copy goes after the usual grace');
select is((select count(*) from private.space_catalog_variant_sets where catalog_material_id = pg_temp.catalog() and state = 'ready'
            and round_catalog_id = pg_temp.catalog())::integer, 3, 'the new sets belong to the catalog');
select is((select state || '/' || coalesce(catalog_material_id::text, 'none') from private.space_catalog_variant_sets
            where id = '05317610-0000-4000-8000-0000000000a1'), 'canceled/none', 'the set it had leaves it');
select is(private.catalog_video_r2_reconcile(pg_temp.catalog(), true), 'none', 'the reconciliation leaves it alone');

-- 5. The next person's round asks for new ones; re-stitching off stops them -----------------------
select private.sync_catalog_updater(pg_temp.team());
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update again');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 3::bigint, 'new sets are asked for');
update public.team_catalog_update_profiles set restitch = false where catalog_material_id = pg_temp.catalog();
update public.team_catalog_update_attempts set profile_snapshot = profile_snapshot || '{"restitch":false}'
 where attempt_id = (pg_temp.attempt()).attempt_id;
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 0::bigint, 're-stitching off stops them');

select * from finish();
rollback;
