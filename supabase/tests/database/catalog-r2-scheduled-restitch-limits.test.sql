begin;
select plan(79);

-- The limits of a scheduled re-stitch in an R2 space, after the review of 20261231990000:
-- * 20261231994000: a round the schedule opened re-stitches at most once in the interval the
--   server holds (24 hours), counted from the catalog's last successful re-stitch, and only when
--   something changed since; a person's round is not limited;
-- * 20261231992000: a scheduled round whose re-stitch cannot be made is written all the same;
-- * 20261231993000: what a replaced or cancelled set made goes to the trash of the space;
-- * 20261231995000: a person's sets are handed to the computer before the schedule's.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05319770-0000-4000-8000-000000000001','authenticated','authenticated','sched-limit-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05319770-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now(),
  scheduled_restitch_interval=interval '24 hours'; -- 20270101100000 made zero the default; this file tests the interval itself

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05319770-0000-4000-8000-000000000001'::uuid $$;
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
  return coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('sched-limit-worker', 50, 60) claimed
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
  perform public.service_record_catalog_update_changes(pg_temp.catalog(), 'sched-limit-worker',
    '{"productIds":true,"linksVaried":false,"imagesRefreshed":true,"textsRefreshed":true,"productsAdded":false}'::jsonb);
  insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
   select k.material_id, gen_random_uuid(), k.update_count+1, 3, '{"_nativeNonVideoWrite":"1"}'
     from public.team_product_catalogs k where k.material_id=pg_temp.catalog();
  perform public.service_complete_catalog_update(pg_temp.catalog(), 'sched-limit-worker',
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
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Scheduled limit space','sched-limit-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('sched-limit-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('sched-limit-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:sched-limit-1','catalog:sched-limit-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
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
 values ('05319770-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05319770-0000-4000-8000-0000000000a1',0,'05319770-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05319770-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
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
 values (pg_temp.team(), pg_temp.owner(), '05319770-0000-4000-8000-0000000000e1', pg_temp.lease(99));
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
insert into seen select 'creativeB', pg_temp.upload('sched-limit-source-b', repeat('d',64), 410, 'VN 2.mp4', 'explorer', pg_temp.root());
insert into seen select 'creativeC', pg_temp.upload('sched-limit-source-c', repeat('f',64), 420, 'VN 3.mp4', 'explorer', pg_temp.root());
update public.team_product_catalogs set settings_snapshot = settings_snapshot || jsonb_build_object(
  '_catalogCreatives', jsonb_build_array(
    jsonb_build_object('materialId', pg_temp.source(), 'alias', 'A', 'kind', 'video', 'ordinal', 0),
    jsonb_build_object('materialId', pg_temp.v('creativeB')->>'id', 'alias', 'B', 'kind', 'video', 'ordinal', 1),
    jsonb_build_object('materialId', pg_temp.v('creativeC')->>'id', 'alias', 'C', 'kind', 'video', 'ordinal', 2)),
  '_catalogRowCreatives', '[0,1,2]'::jsonb) where material_id = pg_temp.catalog();
update public.team_catalog_update_profiles set video_variant_count = 3 where catalog_material_id = pg_temp.catalog();
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);



create function pg_temp.reason() returns text language sql as $$ select pg_temp.changes()->>'_videoKeptReason' $$;
create function pg_temp.lifecycle(p_material uuid) returns text language sql as $$
  select lifecycle from public.team_materials where id=p_material $$;
-- Time passes for the rounds that ended: the catalog's last re-stitch is that much older.
create function pg_temp.later(p_by interval) returns void language sql as $$
  update public.team_catalog_update_attempts set started_at=started_at-p_by, ended_at=ended_at-p_by
  where catalog_material_id=pg_temp.catalog() and result<>'running';
  update private.space_catalog_variant_sets set created_at=created_at-p_by
  where round_catalog_id=pg_temp.catalog() and catalog_material_id is null and state='preparing' $$;
-- The videos the catalog uses now: the outputs of its own sets.
create function pg_temp.current_outputs() returns uuid[] language sql as $$
  select coalesce(array_agg(v.output_material_id order by v.output_material_id), '{}') from private.space_catalog_variant_sets s
  join private.space_catalog_variants v on v.set_id=s.id
  where s.catalog_material_id=pg_temp.catalog() and s.state='ready' $$;
create function pg_temp.lifecycles(p_materials uuid[]) returns text language sql as $$
  select string_agg(distinct lifecycle, ',' order by lifecycle) from public.team_materials where id=any(p_materials) $$;
-- A round that re-stitches, to its end: the computer makes every variation still to make, the
-- copies land, the worker takes the round and writes the swap.
create function pg_temp.restitch_round(p_n integer) returns text language plpgsql as $$
declare v_swap jsonb; k public.team_product_catalogs%rowtype; i integer := 0;
begin
  while i < 3 and pg_temp.make_one(p_n + i) is not null loop i := i + 1; end loop;
  update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=any(pg_temp.outputs());
  if pg_temp.claim_round() ? 'missed' then return 'missed'; end if;
  v_swap := public.service_catalog_r2_slot_swap(pg_temp.catalog(), 'sched-limit-worker');
  if v_swap is null then return 'no swap'; end if;
  select * into k from public.team_product_catalogs where material_id=pg_temp.catalog();
  perform public.service_begin_catalog_update_write(pg_temp.catalog(), 'sched-limit-worker', gen_random_uuid(), '1',
    k.update_count + 1, (v_swap->>'swapId')::uuid, 3, k.settings_snapshot);
  perform public.service_complete_catalog_update(pg_temp.catalog(), 'sched-limit-worker',
    k.update_count + 1, (v_swap->>'swapId')::uuid, 3, k.settings_snapshot);
  perform public.service_finish_catalog_update_write(pg_temp.catalog());
  set constraints all immediate;
  return (pg_temp.attempt()).result || ':' || coalesce(pg_temp.changes()->>'videoReplaced', 'none');
end $$;
-- A variation nothing was made of yet used its three tries; its last run failed with p_code.
create function pg_temp.exhaust(p_code text) returns uuid language plpgsql as $$
declare v_op uuid; v_set uuid;
begin
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant-fail:'||gen_random_uuid(), 'request:space-variant-fail:'||gen_random_uuid(),
    pg_temp.source(), pg_temp.root(), 'vn failed.mp4', now()+interval '30 minutes', 400);
  perform public.service_transition_team_operation(v_op, 'failed', 'failed', 0, null, p_code, false);
  select s.id into v_set from private.space_catalog_variant_sets s join private.space_catalog_variants v on v.set_id=s.id
   where s.round_catalog_id=pg_temp.catalog() and s.catalog_material_id is null and s.state='preparing'
     and v.output_material_id is null and v.job_id is null order by s.round_segment desc limit 1;
  update private.space_catalog_variants set attempt = 3, operation_id = v_op where set_id = v_set and ordinal = 0;
  return v_set;
end $$;

-- 1. Nothing is known of an earlier re-stitch: the first scheduled round re-stitches ---------------
select is(private.catalog_scheduled_restitch_interval(), interval '24 hours', 'the interval is 24 hours');
select is(pg_temp.open_round(), 'schedule/running', 'the schedule opens a round');
select is(pg_temp.live(), 3::bigint, 'the catalog was never re-stitched by a round: it asks for its sets');
select ok(pg_temp.changes() ? '_restitchBasis' and not (pg_temp.changes() ? '_videoDeferredAt'),
 'and notes what the re-stitch is made from');
-- The safety net (20261231995000): the round's next try is a minute overdue and nobody holds it.
update public.team_catalog_updater_items set next_attempt_at = now() - interval '1 minute' where catalog_material_id = pg_temp.catalog();
select is(private.catalog_r2_round_awaits_sets(pg_temp.catalog()), true, 'the round waits for its sets');
select is(private.recovery_safety_net(), '', 'and the safety net does not knock for it');
select is(pg_temp.lifecycle(pg_temp.variation()), 'active', 'the video the catalog has is a file of the space (fixture)');
select is(pg_temp.restitch_round(10), 'success:true', 'the computer makes them and the round writes them');
insert into seen select 'first', to_jsonb(pg_temp.current_outputs());
select is(pg_temp.lifecycles(pg_temp.current_outputs()), 'active', 'the new videos are files of the space');
select is(pg_temp.lifecycle(pg_temp.variation()), 'trashed', 'the video they replaced goes to the trash');
select ok((select trashed_at is not null and space_object_id is not null from public.team_materials where id=pg_temp.variation()),
 'it is kept there, not deleted');

-- 2. (a) At most once in 24 hours -------------------------------------------------------------------
select pg_temp.later(interval '1 hour');
select is(pg_temp.open_round(), 'schedule/running', 'an hour later the schedule opens the next round');
select is(pg_temp.reason(), 'RESTITCH_INTERVAL', 're-stitched an hour ago: this round keeps its video');
select ok(pg_temp.changes() ? '_videoDeferredAt' and pg_temp.live() = 0
  and not private.catalog_r2_round_sets_wanted(pg_temp.catalog()), 'no set is asked for');
update public.team_catalog_updater_items set next_attempt_at = now() - interval '1 minute' where catalog_material_id = pg_temp.catalog();
select is(private.recovery_safety_net(), 'updater', 'a round that waits for nothing is knocked for, as before');
select is(pg_temp.end_plain(), 'partial:false', 'texts and prices are written; the round ends «partial»');
select ok(pg_temp.reason() = 'RESTITCH_INTERVAL' and pg_temp.note() is null,
 'the reason stays beside the summary and the manager''s row asks for nothing');
select pg_temp.later(interval '22 hours');
select is(pg_temp.open_round(), 'schedule/running', '23 hours after the re-stitch');
select is(pg_temp.reason(), 'RESTITCH_INTERVAL', 'the same');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');

-- A person's round is not limited.
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update');
select private.queue_restitch_jobs(pg_temp.team());
select ok((pg_temp.attempt()).trigger_kind = 'manual' and pg_temp.live() = 3 and pg_temp.reason() is null,
 'within the same 24 hours it asks for its sets');
select is(pg_temp.restitch_round(20), 'success:true', 'and re-stitches');
select is(pg_temp.lifecycles(array(select jsonb_array_elements_text(pg_temp.v('first'))::uuid)), 'trashed',
 'the videos of the first round left the catalog: they are in the trash');
select is(pg_temp.lifecycles(pg_temp.current_outputs()), 'active', 'the ones the catalog uses stay');

-- 3. (b) Nothing changed: no re-stitch, however long ago -------------------------------------------
select pg_temp.later(interval '25 hours');
select is(pg_temp.open_round(), 'schedule/running', 'a day after the person''s re-stitch the schedule opens a round');
select is(pg_temp.reason(), 'RESTITCH_UNCHANGED', 'nothing changed since: it keeps its video');
select is(pg_temp.live(), 0::bigint, 'no set is asked for');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');
select pg_temp.later(interval '30 days');
select is(pg_temp.open_round(), 'schedule/running', 'a month later');
select is(pg_temp.reason(), 'RESTITCH_UNCHANGED', 'the same');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');

-- A creative replaced is a change.
insert into seen select 'creativeD', pg_temp.upload('sched-limit-source-d', repeat('b',64), 430, 'VN 4.mp4', 'explorer', pg_temp.root());
update public.team_product_catalogs set settings_snapshot = jsonb_set(settings_snapshot, '{_catalogCreatives,2,materialId}',
  to_jsonb(pg_temp.v('creativeD')->>'id')) where material_id = pg_temp.catalog();
select is(pg_temp.open_round(), 'schedule/running', 'a creative is replaced and the schedule opens a round');
select ok(pg_temp.reason() is null and pg_temp.live() = 3, 'it re-stitches');
select is(pg_temp.restitch_round(30), 'success:true', 'to the end');

-- «Add products» is a change at every round — and still waits out the interval.
update public.team_catalog_update_profiles set grow_products = true where catalog_material_id = pg_temp.catalog();
select pg_temp.later(interval '2 hours');
select is(pg_temp.open_round(), 'schedule/running', 'two hours later, with «add products» on');
select is(pg_temp.reason(), 'RESTITCH_INTERVAL', 'the interval comes first');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');

-- (c) The interval is one value on the server.
update private.catalog_video_r2_config set scheduled_restitch_interval = interval '1 hour';
select is(private.catalog_scheduled_restitch_interval(), interval '1 hour', 'one UPDATE changes the interval');
select is(pg_temp.open_round(), 'schedule/running', 'the next round opens');
select ok(pg_temp.reason() is null and pg_temp.live() = 3, 'two hours is past an interval of one: it re-stitches');
select is(pg_temp.restitch_round(40), 'success:true', 'to the end');
update private.catalog_video_r2_config set scheduled_restitch_interval = interval '24 hours';

-- 4. A re-stitch that cannot be made (20261231992000) ----------------------------------------------
select pg_temp.later(interval '25 hours');
select is(pg_temp.open_round(), 'schedule/running', 'a day later the schedule opens a round');
select is(pg_temp.live(), 3::bigint, 'it asks for its sets');
insert into seen select 'made-a', pg_temp.make_one(50);
insert into seen select 'kept-output', to_jsonb(pg_temp.outputs());
insert into seen select 'failed-set', to_jsonb(pg_temp.exhaust('RESTITCH_AUDIO_MISSING'));
select is(private.close_catalog_r2_round_sets(), 0, 'a variation of one creative is out of tries: no round is closed');
select is((pg_temp.attempt()).result, 'running', 'the scheduled round goes on');
select is(pg_temp.reason(), 'RESTITCH_AUDIO_MISSING', 'the attempt says which failure it was');
select ok(pg_temp.changes() ? '_videoDeferredAt' and pg_temp.changes() ? '_restitchFailedAt', 'and that it goes without its videos');
select is((select state from private.space_catalog_variant_sets where id=(pg_temp.v('failed-set')#>>'{}')::uuid), 'canceled',
 'the set that cannot be made stops');
select ok(pg_temp.live() = 2 and (select bool_and(round_kept_at is not null) from private.space_catalog_variant_sets
  where round_catalog_id=pg_temp.catalog() and catalog_material_id is null and state='preparing'),
 'the sets of the other creatives are kept for the next round');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written: the round ends «partial»');
select ok((pg_temp.attempt()).failure_code is null
  and (select last_update_error is null from public.team_product_catalogs where material_id=pg_temp.catalog()),
 'with no failure on the round or the catalog');
select is(pg_temp.open_round(), 'schedule/running', 'the next slot');
select is(pg_temp.reason(), 'RESTITCH_INTERVAL', 'the re-stitch that failed is not tried again within the interval');
select is(pg_temp.live(), 2::bigint, 'the kept sets wait');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');
select pg_temp.later(interval '25 hours');
select is(pg_temp.open_round(), 'schedule/running', 'a day later');
select ok(pg_temp.reason() is null and pg_temp.live() = 3, 'it is tried again: the two kept sets and a new one');

-- 5. A cancelled set's videos go to the trash (20261231993000) -------------------------------------
select is(pg_temp.lifecycles(array(select jsonb_array_elements_text(pg_temp.v('kept-output'))::uuid)), 'active',
 'what a kept set made is a file of the space while the set is in the making');
-- Its public copy landed long ago and the computer has been silent for an hour.
update private.catalog_video_r2_copies set state='ready', ready_at=now()
 where source_material_id = any(array(select jsonb_array_elements_text(pg_temp.v('kept-output'))::uuid));
select pg_temp.computer_seen(interval '1 hour');
update private.space_catalog_variants set updated_at = updated_at - interval '1 hour'
 where set_id in (select id from private.space_catalog_variant_sets where round_catalog_id=pg_temp.catalog() and state='preparing');
select pg_temp.age(interval '11 minutes');
select is(private.defer_catalog_round_videos(10), 1, 'the computer falls silent: the deadline sends the round on');
select ok(pg_temp.reason() = 'COMPUTER_SILENT' and pg_temp.live() = 0, 'and its sets stop');
select is(pg_temp.lifecycles(array(select jsonb_array_elements_text(pg_temp.v('kept-output'))::uuid)), 'trashed',
 'what they made goes to the trash');
select is(pg_temp.lifecycles(pg_temp.current_outputs()), 'active', 'the videos the catalog uses stay');
select is(pg_temp.end_plain(), 'partial:false', 'the table is written');

-- 6. A person's sets before the schedule's (20261231995000) -----------------------------------------
-- A second catalog of the space, one video, two variations; a person runs it while the first
-- catalog's scheduled round has sets waiting that were asked for earlier.
insert into seen select 'variation2', pg_temp.upload('sched-limit-variation-2', repeat('9',64), 310, 'VN 2_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink2', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('variation2')->>'id')::uuid);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=(pg_temp.v('variation2')->>'id')::uuid;
insert into seen select 'feedop2', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:sched-limit-2','catalog:sched-limit-2',(pg_temp.v('creativeB')->>'id')::uuid,pg_temp.root(),'VN 2_v1_catalog',now()+interval '1 hour',null) op;
insert into seen select 'feed2', public.service_commit_space_catalog_feed((pg_temp.v('feedop2')->>'operation_id')::uuid,pg_temp.owner(),'VN 2_v1_catalog',1024);
create function pg_temp.catalog2() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed2' $$;
select public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('creativeB')->>'id')::uuid,pg_temp.catalog2(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=2','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('7',32)||'.csv',
  'videoLink',pg_temp.v('variationlink2')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('7',32),'feedBytes',1024),pg_temp.owner());
update public.team_catalog_update_profiles set restitch = true, video_variant_count = 2 where catalog_material_id = pg_temp.catalog2();
insert into public.team_catalog_updater_items(catalog_material_id,team_id) values (pg_temp.catalog2(),pg_temp.team())
 on conflict (catalog_material_id) do nothing;
select pg_temp.computer_seen(interval '0 seconds');
select pg_temp.later(interval '25 hours');
select is(pg_temp.open_round(), 'schedule/running', 'the first catalog''s scheduled round opens');
select is(pg_temp.live(), 3::bigint, 'and asks for its sets');
update private.space_catalog_variant_sets set created_at = created_at - interval '10 minutes'
 where round_catalog_id = pg_temp.catalog() and state = 'preparing';
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog2()]), 1, 'ten minutes later a person runs the second catalog');
select private.queue_restitch_jobs(pg_temp.team());
select is((select count(*) from private.space_catalog_variant_sets where round_catalog_id = pg_temp.catalog2() and state = 'preparing'), 1::bigint,
 'its set is asked for, the youngest of the four');
insert into seen select 'picked', public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(71), 120);
select is((select s.round_catalog_id from private.space_catalog_variants v join private.space_catalog_variant_sets s on s.id = v.set_id
            where v.request_id = (pg_temp.v('picked')->>'requestId')::uuid), pg_temp.catalog2(),
 'the computer is handed the person''s variation first');
insert into seen select 'picked2', public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(72), 120);
select is((select s.round_catalog_id from private.space_catalog_variants v join private.space_catalog_variant_sets s on s.id = v.set_id
            where v.request_id = (pg_temp.v('picked2')->>'requestId')::uuid), pg_temp.catalog2(),
 'then the person''s second one');
insert into seen select 'picked3', public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(73), 120);
select is((select s.round_catalog_id from private.space_catalog_variants v join private.space_catalog_variant_sets s on s.id = v.set_id
            where v.request_id = (pg_temp.v('picked3')->>'requestId')::uuid), pg_temp.catalog(),
 'and only then the schedule''s');

-- 7. Whose computer makes a scheduled round's re-stitches (20261231995000) --------------------------
-- A member whose computer claimed work last. The catalog's last round by hand was the owner's.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05319770-0000-4000-8000-000000000002','authenticated','authenticated','sched-limit-member@test.invalid','{}','{}');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'05319770-0000-4000-8000-000000000002','admin');
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at)
 values (pg_temp.team(),'05319770-0000-4000-8000-000000000002','05319770-0000-4000-8000-0000000000e2',pg_temp.lease(98),clock_timestamp());
update private.team_recovery_delegations set last_claim_at = clock_timestamp() - interval '5 minutes' where actor_id = pg_temp.owner();
-- The cron has no signed-in person.
select set_config('request.jwt.claims', '', true);
select is((pg_temp.attempt()).trigger_kind, 'schedule', 'the first catalog''s scheduled round is open (fixture)');
select is(private.can(pg_temp.team(), 'process', '05319770-0000-4000-8000-000000000002'), true, 'the member may process (fixture)');
select is(private.catalog_r2_round_actor(pg_temp.catalog()), pg_temp.owner(),
 'the owner ran the catalog by hand last: the owner''s computer makes its scheduled round, not the one that claimed last');
update public.team_catalog_update_attempts set requested_by = '05319770-0000-4000-8000-000000000002'
 where catalog_material_id = pg_temp.catalog() and trigger_kind = 'manual';
select is(private.catalog_r2_round_actor(pg_temp.catalog()), '05319770-0000-4000-8000-000000000002'::uuid,
 'had the member run it by hand last, the member''s computer makes it — before the owner''s');
update private.team_recovery_delegations set last_claim_at = clock_timestamp() - interval '3 hours', created_at = clock_timestamp() - interval '1 day'
 where actor_id = '05319770-0000-4000-8000-000000000002';
select is(private.catalog_r2_round_actor(pg_temp.catalog()), pg_temp.owner(),
 'that computer silent for hours: the owner of the space');
update public.team_catalog_update_attempts set trigger_kind = 'retry', requested_by = null
 where catalog_material_id = pg_temp.catalog() and trigger_kind = 'manual';
delete from public.team_catalog_update_attempts where catalog_material_id = pg_temp.catalog() and trigger_kind = 'retry';
update private.team_recovery_delegations set last_claim_at = clock_timestamp(), created_at = clock_timestamp() - interval '1 day'
 where actor_id = '05319770-0000-4000-8000-000000000002';
select is(private.catalog_r2_round_actor(pg_temp.catalog()), pg_temp.owner(),
 'nobody ever ran it by hand: the owner of the space, as before');
update private.team_recovery_delegations set revoked_at = clock_timestamp() where actor_id = pg_temp.owner();
select is(private.catalog_r2_round_actor(pg_temp.catalog()), '05319770-0000-4000-8000-000000000002'::uuid,
 'no computer of either: whoever''s computer is there, as before');

select * from finish();
rollback;
