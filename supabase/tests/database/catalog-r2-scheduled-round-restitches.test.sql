begin;
select plan(66);

-- 20261231990000: a scheduled round of an R2 catalog re-stitches its videos as a person's round
-- does. It asks for a set per creative when it opens, the claim leaves it alone while the member's
-- computer makes them, it writes them (the swap) and ends «success». The wait ends at the video
-- deadline, the one of Drive rounds (20261230620000, 20261230660000): the round goes without its
-- videos and says why (`_videoKeptReason`, 20261231934500).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05319730-0000-4000-8000-000000000001','authenticated','authenticated','sched-round-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05319730-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05319730-0000-4000-8000-000000000001'::uuid $$;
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
  return coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('sched-round-worker', 50, 60) claimed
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
-- The catalog's last re-stitch is long ago and nothing is known of what it was made from: the
-- next scheduled round may re-stitch (20261231994000; its own test is
-- catalog-r2-scheduled-restitch-limits).
create function pg_temp.forget_restitch() returns void language sql as $$
  update public.team_catalog_update_attempts
     set started_at=started_at-interval '25 hours', ended_at=ended_at-interval '25 hours',
         actual_changes=actual_changes - '_restitchBasis'
   where catalog_material_id=pg_temp.catalog() and result<>'running' $$;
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
  perform public.service_record_catalog_update_changes(pg_temp.catalog(), 'sched-round-worker',
    '{"productIds":true,"linksVaried":false,"imagesRefreshed":true,"textsRefreshed":true,"productsAdded":false}'::jsonb);
  insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
   select k.material_id, gen_random_uuid(), k.update_count+1, 3, '{"_nativeNonVideoWrite":"1"}'
     from public.team_product_catalogs k where k.material_id=pg_temp.catalog();
  perform public.service_complete_catalog_update(pg_temp.catalog(), 'sched-round-worker',
    (select update_count+1 from public.team_product_catalogs where material_id=pg_temp.catalog()), null, 3,
    (select settings_snapshot || '{"_catalogPublicIds":["p1","p2","p3"]}'::jsonb
       from public.team_product_catalogs where material_id=pg_temp.catalog()));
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
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Scheduled round space','sched-round-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('sched-round-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('sched-round-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:sched-round-1','catalog:sched-round-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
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
 values ('05319730-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05319730-0000-4000-8000-0000000000a1',0,'05319730-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05319730-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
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
 values (pg_temp.team(), pg_temp.owner(), '05319730-0000-4000-8000-0000000000e1', pg_temp.lease(99));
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
insert into seen select 'creativeB', pg_temp.upload('sched-round-source-b', repeat('d',64), 410, 'VN 2.mp4', 'explorer', pg_temp.root());
insert into seen select 'creativeC', pg_temp.upload('sched-round-source-c', repeat('f',64), 420, 'VN 3.mp4', 'explorer', pg_temp.root());
update public.team_product_catalogs set settings_snapshot = settings_snapshot || jsonb_build_object(
  '_catalogCreatives', jsonb_build_array(
    jsonb_build_object('materialId', pg_temp.source(), 'alias', 'A', 'kind', 'video', 'ordinal', 0),
    jsonb_build_object('materialId', pg_temp.v('creativeB')->>'id', 'alias', 'B', 'kind', 'video', 'ordinal', 1),
    jsonb_build_object('materialId', pg_temp.v('creativeC')->>'id', 'alias', 'C', 'kind', 'video', 'ordinal', 2)),
  '_catalogRowCreatives', '[0,1,2]'::jsonb) where material_id = pg_temp.catalog();
update public.team_catalog_update_profiles set video_variant_count = 3 where catalog_material_id = pg_temp.catalog();
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);


-- 1. A scheduled round asks for its sets and waits --------------------------------------------------
select is(pg_temp.open_round(), 'schedule/running', 'the schedule opens a round');
select is(private.catalog_r2_round_sets_wanted(pg_temp.catalog()), true, 'it re-stitches each creative, as a person''s round does');
select is(pg_temp.live(), 3::bigint, 'and asks for a set per creative as it opens');
select ok((select bool_and(s.actor_id = pg_temp.owner() and s.variant_count = 1 and s.settings->>'configured' = 'true')
           from private.space_catalog_variant_sets s where s.round_catalog_id = pg_temp.catalog() and s.state = 'preparing'),
 'of the member whose computer works in the background');
select is(pg_temp.jobs(), 0::bigint, 'no single spare is asked for (20261231760000)');
select is(pg_temp.claim_round()->>'missed', 'true', 'the round waits for them');
select is(pg_temp.status(), 'preparing', 'the manager says the videos are being prepared');
select is(public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()), false,
 'the publication keeps the video column meanwhile');

-- 2. The member's computer makes them and the round writes them -----------------------------------
insert into seen select 'made1', pg_temp.make_one(11);
insert into seen select 'made2', pg_temp.make_one(12);
insert into seen select 'made3', pg_temp.make_one(13);
select is(pg_temp.claim_round()->>'missed', 'true', 'the round still waits while the copies are being made');
update private.catalog_video_r2_copies set state = 'ready', ready_at = now() where source_material_id = any(pg_temp.outputs());
select is(public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()), true,
 'every copy ready: the scheduled round may write the video column');
insert into seen select 'round', pg_temp.claim_round();
select is(pg_temp.v('round')->>'catalog_material_id', pg_temp.catalog()::text, 'the round is taken');
insert into seen select 'swap', public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'sched-round-worker');
select is(jsonb_array_length(pg_temp.v('swap')->'segments'), 3, 'with every creative''s new addresses');
select ok(public.service_begin_catalog_update_write(pg_temp.catalog(), 'sched-round-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 3,
  (select settings_snapshot from public.team_product_catalogs where material_id=pg_temp.catalog())), 'the write of the swap begins');
select ok(public.service_complete_catalog_update(pg_temp.catalog(), 'sched-round-worker',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), (pg_temp.v('swap')->>'swapId')::uuid, 3,
  (select settings_snapshot from public.team_product_catalogs where material_id=pg_temp.catalog())), 'and completes');
select public.service_finish_catalog_update_write(pg_temp.catalog());
set constraints all immediate;
select is((pg_temp.attempt()).result, 'success', 'the scheduled round ends «success», not «partial»');
select is(pg_temp.changes() @> '{"videoReplaced":true,"videoSegmentsReplaced":3,"videoSlotsReplaced":3}'::jsonb, true,
 'with every creative''s video replaced');
select ok(not (pg_temp.changes() ? '_videoKeptReason'), 'and no word about a kept video');
select is((pg_temp.swap()).state, 'confirmed', 'the swap is confirmed');

-- 3. The computer falls silent: the video deadline ends the wait ----------------------------------
select pg_temp.forget_restitch();
select is(pg_temp.open_round(), 'schedule/running', 'the next scheduled round opens');
select is(pg_temp.live(), 3::bigint, 'and asks for new sets');
select pg_temp.computer_seen(interval '1 hour');
select pg_temp.age(interval '9 minutes');
select is(private.defer_catalog_round_videos(10), 0, 'nine minutes: the round waits');
select pg_temp.age(interval '2 minutes');
select is(private.defer_catalog_round_videos(10), 1, 'ten minutes with no sign of work: the deadline sends it on');
select is(pg_temp.live(), 0::bigint, 'its sets stop');
select is(pg_temp.changes()->>'_videoKeptReason', 'COMPUTER_SILENT', 'the attempt says the computer was silent');
select ok((pg_temp.changes()->>'_computerSeenAt')::timestamptz
  between clock_timestamp() - interval '61 minutes' and clock_timestamp() - interval '59 minutes', 'and since when');
select private.queue_restitch_jobs(pg_temp.team());
select is(pg_temp.live(), 0::bigint, 'no new set is asked for this round');
select is(public.service_catalog_publication_allows_legacy_write(pg_temp.catalog()), false, 'the video column stays');
select is(pg_temp.end_plain(), 'partial:false', 'the claim takes the round; it ends «partial»');
select is(pg_temp.changes()->>'_videoKeptReason', 'COMPUTER_SILENT', 'the reason stays beside the summary');
select is(pg_temp.note()->>'reason', 'COMPUTER_SILENT', 'the manager''s row is told why the video stayed');
select is(private.catalog_manager_runtime(pg_temp.team(), pg_temp.catalog(), null)->'video_kept'->>'reason', 'COMPUTER_SILENT',
 'the snapshot row carries it');
select pg_temp.computer_seen(interval '0 seconds');
select ok(pg_temp.note() is null, 'once the computer is back the row no longer says it is silent');

-- 4. A computer at work keeps the round, up to 45 minutes -----------------------------------------
select is(pg_temp.open_round(), 'schedule/running', 'the next scheduled round opens');
insert into seen select 'made4', pg_temp.make_one(21);
select pg_temp.age(interval '11 minutes');
select is(private.defer_catalog_round_videos(10), 0, 'past ten minutes with a computer at work the round keeps its place');
select is(pg_temp.claim_round()->>'missed', 'true', 'and the claim leaves it alone');
select pg_temp.age(interval '35 minutes');
select is(private.defer_catalog_round_videos(10), 1, '45 minutes: it goes on without its videos');
select ok(pg_temp.changes() ? '_videoDeferredAt' and pg_temp.changes()->>'_videoKeptReason' = 'VIDEO_NOT_READY',
 'the videos were not ready in time; the computer is there');
select ok(pg_temp.live() = 3 and (select bool_and(round_kept_at is not null) from private.space_catalog_variant_sets
  where round_catalog_id = pg_temp.catalog() and catalog_material_id is null and state = 'preparing'),
 'so its sets stay in the making, kept for the next round');
select is(pg_temp.end_plain(), 'partial:false', 'the round ends «partial»');
select ok(pg_temp.note() is null, 'and the row says nothing of a silent computer');
select is(private.close_catalog_r2_round_sets(), 0, 'the round is over');
select is(pg_temp.live(), 3::bigint, 'and the kept sets are not closed with it');
-- A kept set is kept only for a catalog that still re-stitches.
update public.team_catalog_update_profiles set restitch = false where catalog_material_id = pg_temp.catalog();
select is((select bool_or(private.catalog_r2_round_set_kept(variant_set.id)) from private.space_catalog_variant_sets as variant_set
  where variant_set.round_catalog_id = pg_temp.catalog() and variant_set.state = 'preparing'), false,
 're-stitching turned off: nothing keeps them');
update public.team_catalog_update_profiles set restitch = true where catalog_material_id = pg_temp.catalog();
select is((select bool_and(private.catalog_r2_round_set_kept(variant_set.id)) from private.space_catalog_variant_sets as variant_set
  where variant_set.round_catalog_id = pg_temp.catalog() and variant_set.state = 'preparing'), true,
 'turned on again: they are kept');

-- 5. A computer silent for two hours is not there -------------------------------------------------
select pg_temp.computer_seen(interval '3 hours');
select private.close_catalog_r2_round_sets();
select is(pg_temp.live(), 0::bigint, 'the sets kept for it stop');
select is(pg_temp.open_round(), 'schedule/running', 'the next scheduled round opens');
select is(pg_temp.live(), 0::bigint, 'no set is asked of a computer silent for three hours');
select is(pg_temp.changes()->>'_videoKeptReason', 'COMPUTER_SILENT', 'the attempt says so from the start');
select ok((pg_temp.changes()->>'_computerSeenAt')::timestamptz
  between clock_timestamp() - interval '181 minutes' and clock_timestamp() - interval '179 minutes', 'and since when');
select is(pg_temp.end_plain(), 'partial:false', 'the round goes at once and keeps its video');
select is(pg_temp.note()->>'reason', 'COMPUTER_SILENT', 'the manager''s row is told why');

-- 6. A publication a person holds ------------------------------------------------------------------
select pg_temp.computer_seen(interval '0 seconds');
update private.catalog_video_publication_policies set mode='held' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.open_round(), 'schedule/running', 'the next scheduled round opens');
select is(pg_temp.live(), 0::bigint, 'under a held publication no set is asked for');
select is(pg_temp.changes()->>'_videoKeptReason', 'PUBLICATION_HELD', 'and the attempt says why');
select is(pg_temp.claim_round()->>'catalog_material_id', pg_temp.catalog()::text, 'the round goes at once');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.catalog();
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.catalog();
select private.sync_catalog_updater(pg_temp.team());
select is(pg_temp.live(), 3::bigint, 'the hold lifted while the round is open: its sets are asked for');
select ok(not (pg_temp.changes() ? '_videoKeptReason'), 'and the note is taken back');
-- A hold put on while the round waits for its sets is noted before the round is taken.
update private.catalog_video_publication_policies set mode='held' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.claim_round()->>'catalog_material_id', pg_temp.catalog()::text, 'held while it waits: the round goes at once');
select is(pg_temp.changes()->>'_videoKeptReason', 'PUBLICATION_HELD', 'and the attempt says why');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null where catalog_material_id=pg_temp.catalog();
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.catalog();
select private.sync_catalog_updater(pg_temp.team());
select ok(pg_temp.live() = 3 and not (pg_temp.changes() ? '_videoKeptReason'), 'the hold lifted again: the sets stand and the note is gone');

-- 7. A person's round is not sent off at 30 minutes while its computer works ----------------------
update public.team_catalog_update_attempts set trigger_kind='manual' where attempt_id=(pg_temp.attempt()).attempt_id;
insert into seen select 'made5', pg_temp.make_one(31);
select pg_temp.age(interval '31 minutes');
update public.team_catalog_update_attempts set round_due_at=round_due_at-interval '31 minutes' where attempt_id=(pg_temp.attempt()).attempt_id;
update public.team_catalog_updater_items set round_due_at=round_due_at-interval '31 minutes' where catalog_material_id=pg_temp.catalog();
select is((pg_temp.attempt()).trigger_kind || '/' || (pg_temp.attempt()).result, 'manual/running', 'a person''s round, 31 minutes old (fixture)');
select is(pg_temp.claim_round()->>'missed', 'true', 'the old 30-minute rule no longer takes it from a computer at work');
select is(private.defer_catalog_round_videos(10), 0, 'the deadline keeps it too');
select pg_temp.age(interval '90 minutes');
select is(private.defer_catalog_round_videos(10), 1, 'two hours: it goes on without its videos');
select is(pg_temp.end_plain(), 'partial:false', 'and ends «partial»');

select * from finish();
rollback;
