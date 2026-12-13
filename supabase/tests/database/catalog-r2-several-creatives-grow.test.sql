begin;
select plan(81);

-- 20261231991000: an R2 catalog of several video creatives adds products in the round that
-- re-stitches them. The profile accepts «add products» while re-stitching is on; the round asks
-- for a set per creative, cannot be written without them, and writes the grown table with the
-- swap. Without its sets it ends `failed` in the words of 20261231934700; under a held
-- publication it adds nothing.


insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05319740-0000-4000-8000-000000000001','authenticated','authenticated','grow-creatives-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05319740-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05319740-0000-4000-8000-000000000001'::uuid $$;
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
-- The worker's tick. A claim made earlier in the test pushed the round's next try a minute on;
-- the tick comes after that minute, so a round it leaves alone is left for what the claim says.
create function pg_temp.claim_round() returns jsonb language plpgsql as $$
begin
  update public.team_catalog_updater_items set next_attempt_at=clock_timestamp()
   where catalog_material_id=pg_temp.catalog() and (lease_expires_at is null or lease_expires_at<=clock_timestamp());
  return coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('grow-creatives-worker', 50, 60) claimed
    where claimed.catalog_material_id=pg_temp.catalog()), '{"missed":true}'::jsonb);
end $$;
create function pg_temp.copy_of(p_material uuid) returns private.catalog_video_r2_copies language sql as $$
  select * from private.catalog_video_r2_copies where source_material_id=p_material order by created_at desc limit 1 $$;
create function pg_temp.used_copies() returns uuid[] language sql as $$
  select coalesce(array_agg(copy_id order by copy_id), '{}') from private.catalog_video_r2_uses
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.status() returns text language sql as $$
  select restitch_status from public.list_team_catalog_update_profiles(pg_temp.team())
  where catalog_material_id=pg_temp.catalog() $$;
-- The attempt of the round open on the catalog, else the one that ended last.
create function pg_temp.attempt() returns public.team_catalog_update_attempts language sql as $$
  select a.* from public.team_catalog_update_attempts a
  left join public.team_catalog_updater_items i
    on i.catalog_material_id=a.catalog_material_id and i.round_due_at=a.round_due_at
  where a.catalog_material_id=pg_temp.catalog()
  order by (i.catalog_material_id is not null) desc, a.ended_at desc nulls last limit 1 $$;
create function pg_temp.changes() returns jsonb language sql as $$ select coalesce((pg_temp.attempt()).actual_changes, '{}'::jsonb) $$;
-- Time passes: every attempt of the catalog is that much older.
create function pg_temp.age(p_by interval) returns void language sql as $$
  update public.team_catalog_update_attempts set started_at=started_at-p_by, ended_at=ended_at-p_by
  where catalog_material_id=pg_temp.catalog() $$;
-- The schedule comes due and the cron opens the round.
create function pg_temp.open_round() returns text language plpgsql as $$
begin
  insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
   values (pg_temp.catalog(),pg_temp.team(),'1h',clock_timestamp()-interval '1 minute')
   on conflict (catalog_material_id) do update set update_interval='1h', next_run_at=excluded.next_run_at;
  perform private.sync_catalog_updater(pg_temp.team());
  perform public.service_open_catalog_updater_rounds();
  return (pg_temp.attempt()).trigger_kind || '/' || (pg_temp.attempt()).result;
end $$;
-- The worker takes the round and writes texts, pictures and IDs: the ordinary write.
create function pg_temp.end_plain() returns text language plpgsql as $$
declare c jsonb;
begin
  c := pg_temp.claim_round();
  if c ? 'missed' then return 'missed'; end if;
  perform public.service_record_catalog_update_changes(pg_temp.catalog(), 'grow-creatives-worker',
    '{"productIds":true,"linksVaried":false,"imagesRefreshed":true,"textsRefreshed":true,"productsAdded":false}'::jsonb);
  insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
   select k.material_id, gen_random_uuid(), k.update_count+1, k.product_count, '{"_nativeNonVideoWrite":"1"}'
     from public.team_product_catalogs k where k.material_id=pg_temp.catalog();
  perform public.service_complete_catalog_update(pg_temp.catalog(), 'grow-creatives-worker', k.update_count+1, null,
    k.product_count::integer, k.settings_snapshot || jsonb_build_object('_catalogPublicIds',
      (select jsonb_agg('p' || n) from generate_series(1, k.product_count) n)))
    from public.team_product_catalogs k where k.material_id=pg_temp.catalog();
  delete from private.catalog_update_reconciliations where catalog_material_id=pg_temp.catalog();
  return (pg_temp.attempt()).result || ':' || coalesce(pg_temp.changes()->>'videoReplaced', 'none');
end $$;
create function pg_temp.note() returns jsonb language sql as $$
  select private.catalog_video_kept_note(pg_temp.team(), pg_temp.catalog()) $$;
create function pg_temp.computer_seen(p_ago interval) returns void language sql as $$
  update private.team_recovery_delegations
     set created_at=clock_timestamp()-greatest(p_ago, interval '1 day'), last_claim_at=clock_timestamp()-p_ago
   where team_id=pg_temp.team() $$;

-- The 20261230900000 fixture: an R2 catalog of one video with a Launch set of one variation,
-- re-stitching on, automatic update off.

-- A catalog an R2 Launch made with one re-stitched variation: its feed links the variation's
-- public copy, its publication policy is settled. Re-stitching on, automatic update off.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Growing creatives space','grow-creatives-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('grow-creatives-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('grow-creatives-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:grow-creatives-1','catalog:grow-creatives-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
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
 values ('05319740-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05319740-0000-4000-8000-0000000000a1',0,'05319740-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05319740-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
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
 values (pg_temp.team(), pg_temp.owner(), '05319740-0000-4000-8000-0000000000e1', pg_temp.lease(99));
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
insert into seen select 'creativeB', pg_temp.upload('grow-creatives-source-b', repeat('d',64), 410, 'VN 2.mp4', 'explorer', pg_temp.root());
insert into seen select 'creativeC', pg_temp.upload('grow-creatives-source-c', repeat('f',64), 420, 'VN 3.mp4', 'explorer', pg_temp.root());
update public.team_product_catalogs set settings_snapshot = settings_snapshot || jsonb_build_object(
  '_catalogCreatives', jsonb_build_array(
    jsonb_build_object('materialId', pg_temp.source(), 'alias', 'A', 'kind', 'video', 'ordinal', 0),
    jsonb_build_object('materialId', pg_temp.v('creativeB')->>'id', 'alias', 'B', 'kind', 'video', 'ordinal', 1),
    jsonb_build_object('materialId', pg_temp.v('creativeC')->>'id', 'alias', 'C', 'kind', 'video', 'ordinal', 2)),
  '_catalogRowCreatives', '[0,1,2]'::jsonb) where material_id = pg_temp.catalog();
update public.team_catalog_update_profiles set video_variant_count = 3 where catalog_material_id = pg_temp.catalog();
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);


create function pg_temp.profile() returns public.team_catalog_update_profiles language sql as $$
  select * from public.team_catalog_update_profiles where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.patch(p_patch jsonb) returns jsonb language sql as $$
  select public.patch_team_catalog_update_profile(pg_temp.team(), pg_temp.catalog(), (pg_temp.profile()).version, p_patch) $$;
create function pg_temp.row_creatives() returns jsonb language sql as $$
  select settings_snapshot->'_catalogRowCreatives' from public.team_product_catalogs where material_id=pg_temp.catalog() $$;
create function pg_temp.round_end() returns text language sql as $$
  select (pg_temp.attempt()).result || ':' || coalesce((pg_temp.attempt()).failure_code, 'none') || ':'
      || coalesce(pg_temp.changes()->>'_videoKeptReason', 'none') $$;

-- A day passes: the catalog's last re-stitch is older than the interval of 20261231994000.
create function pg_temp.next_day() returns void language sql as $$
  update public.team_catalog_update_attempts set started_at=started_at-interval '25 hours', ended_at=ended_at-interval '25 hours'
  where catalog_material_id=pg_temp.catalog() and result<>'running' $$;
create function pg_temp.products() returns integer language sql as $$
  select product_count::integer from public.team_product_catalogs where material_id=pg_temp.catalog() $$;
create function pg_temp.grows() returns text language sql as $$
  select (pg_temp.attempt()).profile_snapshot->>'growProducts' $$;

-- 1. Who may add products -------------------------------------------------------------------------
select is(private.catalog_grows_several_creatives(pg_temp.catalog(), true), true,
 'several videos of an R2 space may add products while they re-stitch');
select is(private.catalog_grows_several_creatives(pg_temp.catalog(), false), false, 'not with re-stitching off');
select is((pg_temp.patch('{"growProducts":true,"growCount":2}')->>'growProducts')::boolean, true,
 'the profile accepts «add products» (re-stitching is on)');
select throws_ok($$select pg_temp.patch('{"randomLinkVariation":true}')$$, '22023', 'MULTI_CREATIVE_UNSUPPORTED',
 'the other hidden actions stay refused');
select is((pg_temp.patch('{"restitch":false}')->>'growProducts')::boolean, false,
 're-stitching off turns «add products» off with it');
select throws_ok($$select pg_temp.patch('{"growProducts":true}')$$, '22023', 'MULTI_CREATIVE_UNSUPPORTED',
 'which is refused while re-stitching is off');
select ok((pg_temp.patch('{"growProducts":true,"restitch":true}')->>'growProducts')::boolean
  and (pg_temp.profile()).restitch, 'both in one change are accepted');

-- 2. The round asks for its sets and waits for them -----------------------------------------------
select is(pg_temp.open_round(), 'schedule/running', 'the schedule opens a round');
select ok((pg_temp.attempt()).profile_snapshot @> '{"growProducts":true,"growCount":2,"restitch":true}'::jsonb,
 'which adds two products and re-stitches (frozen profile)');
select is(private.catalog_r2_round_sets_wanted(pg_temp.catalog()), true, 'it re-stitches each creative');
select is(pg_temp.live(), 3::bigint, 'a set is asked for each creative');
select is(private.catalog_r2_round_awaits_sets(pg_temp.catalog()), true, 'and it waits for them');
select is(pg_temp.claim_round()->>'missed', 'true', 'the claim leaves it alone');
select is(pg_temp.grows(), 'true', 'while it waits it still means to add products');

-- 3. The grown table is written with the swap -----------------------------------------------------
insert into seen select 'made1', pg_temp.make_one(11);
insert into seen select 'made2', pg_temp.make_one(12);
insert into seen select 'made3', pg_temp.make_one(13);
update private.catalog_video_r2_copies set state = 'ready', ready_at = now() where source_material_id = any(pg_temp.outputs());
insert into seen select 'round', pg_temp.claim_round();
select is(pg_temp.v('round')->>'catalog_material_id', pg_temp.catalog()::text, 'every copy ready: the round is taken');
select is((pg_temp.v('round')->>'grow_products')::boolean, true, 'and told to add products');
insert into seen select 'swap', public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'grow-creatives-worker');
select is(jsonb_array_length(pg_temp.v('swap')->'segments'), 3, 'the swap offers every creative''s new addresses');
-- What the worker writes: rows 3 and 4 go to creatives 0 and 1, each block stays together.
insert into seen select 'grown', settings_snapshot || '{"_catalogRowCreatives":[0,0,1,1,2]}'::jsonb
  from public.team_product_catalogs where material_id=pg_temp.catalog();
select ok(public.service_begin_catalog_update_write(pg_temp.catalog(), 'grow-creatives-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 5,
  pg_temp.v('grown')), 'the write of five products with the swap begins');
select ok(public.service_complete_catalog_update(pg_temp.catalog(), 'grow-creatives-worker',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 5,
  pg_temp.v('grown')), 'and completes');
select public.service_finish_catalog_update_write(pg_temp.catalog());
set constraints all immediate;
select is((pg_temp.attempt()).result, 'success', 'the round ends «success»');
select is(pg_temp.changes() @> '{"videoReplaced":true,"videoSegmentsReplaced":3}'::jsonb, true, 'with every creative''s video replaced');
select is((select product_count::integer from public.team_product_catalogs where material_id=pg_temp.catalog()), 5, 'the catalog holds five products');
select is(pg_temp.row_creatives(), '[0,0,1,1,2]'::jsonb, 'two, two and one, block by block');
select is((select array_agg(row_count order by segment) from private.catalog_r2_round_segments(pg_temp.catalog())), array[2,2,1],
 'the next round re-stitches the creatives as they stand now');

-- 4. Its computer is silent: the table is written, nothing is added -------------------------------
-- The owner's rule: the table is updated whether or not the re-stitch could be made.
select pg_temp.next_day();
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens');
select is(pg_temp.live(), 3::bigint, 'and asks for its sets');
select pg_temp.computer_seen(interval '1 hour');
select pg_temp.age(interval '9 minutes');
select is(private.defer_catalog_round_videos(10), 0, 'nine minutes: it waits');
select pg_temp.age(interval '2 minutes');
select is(private.defer_catalog_round_videos(10), 1, 'ten minutes with a silent computer: the deadline sends it on');
select is((pg_temp.attempt()).result, 'running', 'the round is not closed');
select is(pg_temp.live(), 0::bigint, 'its sets stop');
select is(pg_temp.end_plain(), 'partial:false', 'the claim takes it: texts and prices are written, the video stays');
select is(pg_temp.round_end(), 'partial:none:COMPUTER_SILENT', 'partial, not failed, with the reason beside it');
select ok((pg_temp.changes()->>'_computerSeenAt')::timestamptz
  between clock_timestamp() - interval '61 minutes' and clock_timestamp() - interval '59 minutes', 'and since when the computer is silent');
select is(pg_temp.grows(), 'false', 'its frozen profile adds no products');
select is(pg_temp.products(), 5, 'nothing was added');
select is(pg_temp.row_creatives(), '[0,0,1,1,2]'::jsonb, 'and the blocks stand as they stood');

-- No computer for hours: no set can be asked for, and the table is written all the same.
select pg_temp.computer_seen(interval '3 hours');
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens with no computer seen for three hours');
select is(pg_temp.live(), 0::bigint, 'no set is asked for');
select is(pg_temp.end_plain(), 'partial:false', 'the claim takes it at once');
select is(pg_temp.round_end(), 'partial:none:COMPUTER_SILENT', 'partial: the computer is silent');
select ok((pg_temp.changes()->>'_computerSeenAt')::timestamptz
  between clock_timestamp() - interval '181 minutes' and clock_timestamp() - interval '179 minutes', 'for three hours');
select ok(pg_temp.grows() = 'false' and pg_temp.products() = 5, 'nothing is added');
-- No background work in the space at all.
update private.team_recovery_delegations set revoked_at = clock_timestamp() where team_id = pg_temp.team();
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens with no background work in the space');
select is(pg_temp.end_plain(), 'partial:false', 'it is written too');
select ok(pg_temp.round_end() = 'partial:none:COMPUTER_SILENT' and not (pg_temp.changes() ? '_computerSeenAt')
  and pg_temp.grows() = 'false' and pg_temp.products() = 5, 'partial, nothing added, no computer ever seen');
update private.team_recovery_delegations set revoked_at = null where team_id = pg_temp.team();

-- 5. Its computer works and the time is over ------------------------------------------------------
select pg_temp.computer_seen(interval '0 seconds');
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens');
select is(pg_temp.live(), 3::bigint, 'and asks for its sets');
insert into seen select 'kept-sets', to_jsonb(array(select id from private.space_catalog_variant_sets
  where round_catalog_id=pg_temp.catalog() and catalog_material_id is null and state='preparing' order by id));
insert into seen select 'made4', pg_temp.make_one(21);
select pg_temp.age(interval '11 minutes');
select is(private.defer_catalog_round_videos(10), 0, 'past ten minutes with its computer at work the round keeps its place');
select pg_temp.age(interval '35 minutes');
select is(private.defer_catalog_round_videos(10), 1, '45 minutes: the deadline sends it on');
select is(pg_temp.live(), 3::bigint, 'its sets stay in the making: the computer is there');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written without them');
select is(pg_temp.round_end(), 'partial:none:VIDEO_NOT_READY', 'partial: the videos were not ready');
select ok(pg_temp.grows() = 'false' and pg_temp.products() = 5, 'nothing is added');
select is(private.close_catalog_r2_round_sets(), 0, 'the round is over and its sets are kept for the next one');
select is(pg_temp.live(), 3::bigint, 'still in the making');

-- 20270101100000: the next round finds them still being made and goes on without a video: it
-- adds nothing, asks for nothing, and ends «partial» with a neutral reason.
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens');
select is(pg_temp.changes()->>'_videoKeptReason', 'RESTITCH_IN_PROGRESS', 'the re-stitch is not over: it keeps its video');
select is(to_jsonb(array(select id from private.space_catalog_variant_sets
  where round_catalog_id=pg_temp.catalog() and catalog_material_id is null and state='preparing' order by id)),
  pg_temp.v('kept-sets'), 'it asks for no new set: the kept ones are still the catalog''s');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written without adding products');
insert into seen select 'made5', pg_temp.make_one(22);
insert into seen select 'made6', pg_temp.make_one(23);
update private.catalog_video_r2_copies set state = 'ready', ready_at = now() where source_material_id = any(pg_temp.outputs());

-- The round after takes them and grows.
select is(pg_temp.open_round(), 'schedule/running', 'the round after opens');
select ok(not (pg_temp.changes() ? '_videoKeptReason'), 'they are all made: it keeps nothing');
insert into seen select 'round2', pg_temp.claim_round();
select is((pg_temp.v('round2')->>'grow_products')::boolean, true, 'every copy ready: the round is taken and told to add products');
insert into seen select 'swap2', public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'grow-creatives-worker');
insert into seen select 'grown2', settings_snapshot || '{"_catalogRowCreatives":[0,0,0,1,1,2,2]}'::jsonb
  from public.team_product_catalogs where material_id=pg_temp.catalog();
select ok(public.service_begin_catalog_update_write(pg_temp.catalog(), 'grow-creatives-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap2')->>'swapId')::uuid, 7,
  pg_temp.v('grown2')), 'the write of seven products with the swap begins');
select ok(public.service_complete_catalog_update(pg_temp.catalog(), 'grow-creatives-worker',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap2')->>'swapId')::uuid, 7,
  pg_temp.v('grown2')), 'and completes');
select public.service_finish_catalog_update_write(pg_temp.catalog());
set constraints all immediate;
select ok((pg_temp.attempt()).result = 'success' and pg_temp.products() = 7, 'the round ends «success» with seven products');

-- 6. Under a held publication the round adds nothing ----------------------------------------------
update private.catalog_video_publication_policies set mode='held' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens under a held publication');
select is(pg_temp.live(), 0::bigint, 'it asks for no set');
select is(pg_temp.changes()->>'_videoKeptReason', 'PUBLICATION_HELD', 'and the attempt says why');
select is(pg_temp.end_plain(), 'partial:false', 'it goes at once: texts, pictures and IDs are written, the video stays');
select is(pg_temp.grows(), 'false', 'its frozen profile adds no products');
select is(pg_temp.products(), 7, 'over the seven products it has');
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.catalog();

-- A hold put on while the round waits for its sets does the same, before the round is taken.
select pg_temp.next_day();
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens with the hold lifted');
select ok(pg_temp.live() = 3 and not (pg_temp.changes() ? '_videoKeptReason'), 'it asks for its sets again');
update private.catalog_video_publication_policies set mode='held' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.claim_round()->>'grow_products', 'false', 'held while it waits: the claim takes it with nothing to add');
select ok(pg_temp.grows() = 'false' and pg_temp.changes()->>'_videoKeptReason' = 'PUBLICATION_HELD', 'and the attempt says so');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.catalog();
select is(pg_temp.end_plain(), 'partial:false', 'it ends «partial»');
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.catalog();

-- 7. A stored flag no round can serve ---------------------------------------------------------------
-- «Add products» stored for several videos with re-stitching off (the profile refuses it now):
-- the round is written and adds nothing.
update public.team_catalog_update_profiles set grow_products = true, restitch = false where catalog_material_id=pg_temp.catalog();
select is(pg_temp.open_round(), 'schedule/running', 'a round opens with re-stitching off and the old flag on');
select is(pg_temp.claim_round()->>'grow_products', 'false', 'the claim takes it with nothing to add');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.catalog();
select is(pg_temp.end_plain(), 'success:false', 'and it is written, with no video to wait for');

-- 8. What a catalog of the space may hold -------------------------------------------------------------
select is(private.catalog_product_cap(pg_temp.team()), 2500, 'an R2 catalog holds 2 500 products');

select * from finish();
rollback;
