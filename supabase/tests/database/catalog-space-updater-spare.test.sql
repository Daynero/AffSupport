begin;
select plan(34);

-- 20261227200000: the catalog updater's spare video in an R2 space. The job a catalog with
-- auto-update and re-stitch asks for is claimed for the member's background Soty; its run is a
-- tool run of the space; the finalized output becomes the catalog's spare, linked by its public
-- R2 copy; a round takes the spare only once that copy is ready; a retired copy leaves the space.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05272000-0000-4000-8000-000000000001','authenticated','authenticated','spare-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05272000-0000-4000-8000-000000000001',1000000);
insert into public.teams(id,name,owner_id) values
 ('05272000-0000-4000-8000-000000000012','Spare Drive','05272000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05272000-0000-4000-8000-000000000012','05272000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05272000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.lease(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed' $$;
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
-- The run space-storage opens for a claimed spare, bound under its lease.
create function pg_temp.open_run(p_claim jsonb, p_lease bytea, p_n integer) returns uuid language plpgsql as $$
declare v_op uuid;
begin
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'updater-'||(p_claim->>'jobId')||'-lease'||p_n::text, 'request:updater-'||(p_claim->>'jobId')||'-lease'||p_n::text,
    (p_claim->>'videoMaterialId')::uuid, pg_temp.root(), 'clip restitched '||p_n::text||'.mp4',
    now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'Clip restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  if not public.service_bind_restitch_job_operation((p_claim->>'jobId')::uuid, p_lease, v_op) then
    raise exception 'BIND_REFUSED';
  end if;
  return v_op;
end $$;
create function pg_temp.finish_run(p_op uuid, p_content text) returns jsonb language plpgsql as $$
declare v_output jsonb;
begin
  v_output := pg_temp.upload('process_output_'||p_op::text, p_content, 150, 'Clip restitched.mp4', 'agent_output', pg_temp.root());
  return public.service_finalize_space_process_output(p_op, pg_temp.owner(), (v_output->>'uploadId')::uuid)
    || jsonb_build_object('outputId', v_output->>'id');
end $$;

-- A catalog of one video in an R2 space, with auto-update and re-stitch on.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Spare space','spare-space-key-1');
insert into seen select 'source', pg_temp.upload('spare-source-0001', repeat('a',64), 400, 'Clip.mp4', 'explorer', pg_temp.root());
insert into seen select 'sourcelink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')->>'id')::uuid);
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:spare-0272-1','catalog:spare-0272-1',(pg_temp.v('source')->>'id')::uuid,pg_temp.root(),'clip catalog 1',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'clip catalog 1',1024);
select public.service_link_space_catalog_feed(pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.catalog(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('7',32)||'.csv',
  'videoLink',pg_temp.v('sourcelink')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('7',32),'feedBytes',1024),pg_temp.owner());
update public.team_catalog_update_profiles set restitch = true where catalog_material_id = pg_temp.catalog();
insert into public.team_catalog_updaters(team_id,state,update_interval,restitch,started_at)
 values (pg_temp.team(),'running','1d',true,now())
 on conflict (team_id) do update set state='running', restitch=true, update_interval='1d';
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
 values (pg_temp.catalog(),pg_temp.team(),'1d',now()+interval '1 day')
 on conflict (catalog_material_id) do update set update_interval='1d';
select private.queue_restitch_jobs(pg_temp.team());

-- 1. The claim ---------------------------------------------------------------------------------
select is((select state from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog()),'queued',
 'a catalog with auto-update and re-stitch asks for its next video');
select throws_ok($$select public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), '\x01'::bytea, 120)$$,
 'INVALID_INPUT','a lease hash is 32 bytes');
select throws_ok($$select public.service_claim_space_restitch_job('05272000-0000-4000-8000-000000000012', pg_temp.owner(), pg_temp.lease(1), 120)$$,
 'STORAGE_BACKEND_MISMATCH','a Drive space is never claimed here');
insert into seen select 'claim1', public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(1), 120);
select is(pg_temp.v('claim1')->>'jobId', pg_temp.catalog()::text,'the job is named by its catalog');
select is(pg_temp.v('claim1')->>'videoMaterialId', pg_temp.v('source')->>'id','and names the catalog''s video');
select is((select state from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog()),'leased','the job is leased');
select is(public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(2), 120), null,
 'nothing else is handed out while it is held');
select is(public.service_space_job_is_updater_spare(pg_temp.catalog()), true,'its steps are known as the updater''s');
select is(public.service_space_job_is_updater_spare(gen_random_uuid()), false,'a variation''s lease id is not');

-- 2. The run and its output --------------------------------------------------------------------
insert into seen select 'op1', to_jsonb(pg_temp.open_run(pg_temp.v('claim1'), pg_temp.lease(1), 1)::text);
select is(public.service_heartbeat_restitch_job(pg_temp.owner(), pg_temp.catalog(), pg_temp.lease(1), 120), false,
 'a heartbeat keeps the lease (false: not told to stop)');
insert into seen select 'done1', pg_temp.finish_run((pg_temp.v('op1')#>>'{}')::uuid, repeat('b',64));
select is(pg_temp.v('done1')->>'state','succeeded','the agent''s run finalizes');
select is((select role from public.team_catalog_restitch_copies where material_id=(pg_temp.v('done1')->>'outputId')::uuid),
 'spare','the output is the catalog''s spare');
select ok((select shared_link like 'https://videos.test/%' from public.team_catalog_restitch_copies
  where material_id=(pg_temp.v('done1')->>'outputId')::uuid),'linked by its public R2 address');
select is((select count(*)::integer from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog()),0,
 'the job is done with');
select is((select count(*)::integer from private.catalog_video_r2_uses where catalog_material_id=pg_temp.catalog()
  and source_material_id=(pg_temp.v('done1')->>'outputId')::uuid),1,'the catalog uses the spare''s public copy from now on');
select ok(exists(select 1 from public.team_catalog_restitch_copies where operation_id=(pg_temp.v('op1')#>>'{}')::uuid),
 'team-recovery reads the output as recorded');

-- 3. When the spare counts ---------------------------------------------------------------------
select is(private.catalog_spare_public_state((pg_temp.v('done1')->>'outputId')::uuid),'pending',
 'its public copy is planned, not yet filled');
select is(private.catalog_has_usable_spare(pg_temp.catalog()), true,'the catalog has its spare already (the button is green)');
update public.team_catalog_updater_items set round_due_at=now(), next_attempt_at=now() where catalog_material_id=pg_temp.catalog();
insert into seen select 'round-early', coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('spare-test-worker', 50, 60) claimed
  where claimed.catalog_material_id=pg_temp.catalog()), '{"missed":true}'::jsonb);
select is(pg_temp.v('round-early')->>'catalog_material_id', pg_temp.catalog()::text,'a round that is due is claimed');
select is(pg_temp.v('round-early')->>'spare_material_id', null,'before the copy is ready it keeps the video it has');
update public.team_catalog_updater_items set lease_owner=null, lease_expires_at=null, next_attempt_at=now() where catalog_material_id=pg_temp.catalog();
insert into seen select 'events-before', to_jsonb((select count(*) from public.team_catalog_events
  where team_id=pg_temp.team() and material_id=pg_temp.catalog() and event_kind='upserted'));
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=(pg_temp.v('done1')->>'outputId')::uuid;
select is(private.catalog_spare_public_state((pg_temp.v('done1')->>'outputId')::uuid),'ready','the copy is filled');
select is((select count(*)::integer from public.team_catalog_events where team_id=pg_temp.team() and material_id=pg_temp.catalog()
  and event_kind='upserted'), (pg_temp.v('events-before')#>>'{}')::integer + 1,'the manager is told');
insert into seen select 'round-ready', coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('spare-test-worker', 50, 60) claimed
  where claimed.catalog_material_id=pg_temp.catalog()), '{"missed":true}'::jsonb);
select is(pg_temp.v('round-ready')->>'spare_material_id', pg_temp.v('done1')->>'outputId','the next round takes the spare');
select is(pg_temp.v('round-ready')->>'spare_link',
 (select shared_link from public.team_catalog_restitch_copies where material_id=(pg_temp.v('done1')->>'outputId')::uuid),
 'with the address its sheet will carry');

-- 4. A spare whose public copy failed is made again ----------------------------------------------
update private.catalog_video_r2_copies set state='failed' where source_material_id=(pg_temp.v('done1')->>'outputId')::uuid;
select is(private.catalog_has_usable_spare(pg_temp.catalog()), false,'a spare nobody can open is no spare');
select private.queue_restitch_jobs(pg_temp.team());
select is((select role from public.team_catalog_restitch_copies where material_id=(pg_temp.v('done1')->>'outputId')::uuid),
 'retired','it is retired');
select is((select state from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog()),'queued','and asked for again');

-- 5. Old copies leave the space ------------------------------------------------------------------
-- What a person renamed is theirs; what the batch transcript asked about does not hold it (20270411210000).
savepoint renamed;
update public.team_materials set name='Mine now.mp4' where id=(pg_temp.v('done1')->>'outputId')::uuid;
select is(public.service_retire_space_restitch_copies(10), 0,'a retired copy a person renamed stays');
select ok((select delete_attempts=0 and next_delete_at > now()+interval '23 hours' from public.team_catalog_restitch_copies
  where material_id=(pg_temp.v('done1')->>'outputId')::uuid), 'and does not wake the worker every minute');
rollback to renamed;
insert into public.team_library_requirements(team_id,source_material_id,source_version,kind,variant)
 values (pg_temp.team(),(pg_temp.v('done1')->>'outputId')::uuid,'v1','transcription','original');
select is(public.service_retire_space_restitch_copies(10), 1,'a retired copy of an R2 space is removed');
select ok(not exists(select 1 from public.team_materials where id=(pg_temp.v('done1')->>'outputId')::uuid)
  and not exists(select 1 from public.team_catalog_restitch_copies where material_id=(pg_temp.v('done1')->>'outputId')::uuid),
 'its file and its record are gone');

-- 6. A lapsed lease, and the member's background work as the claimant ---------------------------
insert into seen select 'claim2', public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(3), 120);
insert into seen select 'op2', to_jsonb(pg_temp.open_run(pg_temp.v('claim2'), pg_temp.lease(3), 2)::text);
update private.catalog_restitch_jobs set lease_expires_at = now() - interval '1 second' where catalog_material_id=pg_temp.catalog();
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
 values (pg_temp.team(), pg_temp.owner(), gen_random_uuid(), pg_temp.lease(99));
select is(public.service_claim_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(4), 120), null,
 'a browser claim steps aside for the member''s background Soty');
insert into seen select 'claim3', public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(5), 120);
select is(pg_temp.v('claim3')->>'jobId', pg_temp.catalog()::text,'the background claim takes the job again');
select is((select state from public.team_operations where id=(pg_temp.v('op2')#>>'{}')::uuid),'failed',
 'and the run the lapsed lease left open is closed');

select * from finish();
rollback;
