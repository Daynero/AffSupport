begin;
select plan(60);

-- 20261226830000: a variation run of an R2 space that never reached the computer (the claim's
-- answer was lost) is handed out again as it is — the same run, the same attempt — instead of
-- being failed and costing one of the variation's three attempts. Three such hand-outs per
-- variation; a run that did start, a run a page took over, a creation that no longer wants it
-- and a run past its hand-outs are treated as before. The sweep leaves such a run for the next
-- claim and gives up on it only after the long silence; the dialog is told at the same moment.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05791830-0000-4000-8000-000000000001','authenticated','authenticated','unstarted-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05791830-0000-4000-8000-000000000001',100000);

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05791830-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.lease(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.set1() returns uuid language sql as $$ select '05791830-0000-4000-8000-0000000000b1'::uuid $$;
create function pg_temp.key() returns text language sql as $$ select 'product-catalog:05791830-0000-4000-8000-0000000000a1'::text $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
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
-- One ticket of a run, issued `p_ago` ago (a test is one transaction; its clock does not move).
create function pg_temp.ticket(p_op uuid, p_purpose text, p_ago interval) returns void language plpgsql as $$
declare v_hash bytea := decode(md5(random()::text)||md5(random()::text), 'hex');
begin
  perform public.issue_team_transfer_grant(p_token_hash => v_hash,
    p_operation => p_op, p_team => pg_temp.team(), p_actor => pg_temp.owner(), p_purpose => p_purpose,
    p_material => (pg_temp.v('source')->>'id')::uuid, p_destination => pg_temp.root(), p_tool => 'restitch',
    p_max_range_bytes => 1048576, p_expires_at => now() + interval '6 hours', p_max_uses => 64);
  update private.team_transfer_grants set created_at = now() - p_ago where token_hash = v_hash;
end $$;
-- What team-recovery's claim step does for a leased variation: the run, its intent, the binding
-- under the lease, the two tickets.
create function pg_temp.open_job(p_claim jsonb, p_lease bytea) returns uuid language plpgsql as $$
declare v_op uuid;
begin
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:'||(p_claim->>'requestId')||':'||(p_claim->>'attempt'),
    'request:space-variant:'||(p_claim->>'requestId')||':'||(p_claim->>'attempt'),
    (p_claim->>'sourceMaterialId')::uuid, pg_temp.root(), 'clip restitched '||(p_claim->>'index')||' '||(p_claim->>'attempt')||'.mp4',
    now()+interval '30 minutes', 400);
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'Clip restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  perform public.service_bind_space_catalog_variant_job(pg_temp.team(), pg_temp.owner(), (p_claim->>'jobId')::uuid,
    p_lease, (p_claim->>'attempt')::integer, v_op);
  perform pg_temp.ticket(v_op, 'process_input', interval '1 hour');
  perform pg_temp.ticket(v_op, 'finalize', interval '1 hour');
  return v_op;
end $$;
-- The agent began the run: the one execution permission a run ever gives.
create function pg_temp.begin_run(p_op uuid) returns void language sql as $$
  insert into private.team_recovery_execution_fences(operation_id,team_id,actor_id,job_id)
  values (p_op, pg_temp.team(), pg_temp.owner(), gen_random_uuid());
$$;
create function pg_temp.finish_run(p_op uuid, p_content text) returns jsonb language plpgsql as $$
declare v_output jsonb;
begin
  v_output := pg_temp.upload('process_output_'||p_op::text, p_content, 150, 'Clip restitched.mp4', 'agent_output');
  return public.service_finalize_space_process_output(p_op, pg_temp.owner(), (v_output->>'uploadId')::uuid);
end $$;
create function pg_temp.claim(p_n integer) returns jsonb language sql as $$
  select public.service_claim_space_catalog_variant(pg_temp.team(), pg_temp.owner(), pg_temp.lease(p_n), 120) $$;
create function pg_temp.variant(p_index integer) returns private.space_catalog_variants language sql as $$
  select * from private.space_catalog_variants where set_id = pg_temp.set1() and ordinal = p_index $$;
create function pg_temp.lapse(p_index integer, p_ago interval) returns void language sql as $$
  update private.space_catalog_variants set lease_expires_at = now() - p_ago where set_id = pg_temp.set1() and ordinal = p_index $$;
create function pg_temp.op_state(p_label text) returns text language sql as $$
  select o.state || coalesce(':' || o.error_code, '') from public.team_operations o where o.id = (pg_temp.v(p_label)#>>'{}')::uuid $$;
create function pg_temp.read() returns jsonb language sql as $$
  select public.service_read_space_catalog_variants(pg_temp.team(), pg_temp.owner(), pg_temp.key()) $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Unstarted space','unstarted-space-key-1');
insert into seen select 'source', pg_temp.upload('unstarted-source-01', repeat('a',64), 400, 'Clip.mp4', 'explorer');
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state) values
 ('05791830-0000-4000-8000-0000000000a1',pg_temp.team(),(pg_temp.v('source')->>'id')::uuid,pg_temp.owner(),
  pg_temp.key(),'d1','{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',1,'interrupted');
select public.service_admit_space_catalog_variants(pg_temp.team(), pg_temp.owner(),
 '05791830-0000-4000-8000-0000000000a1', pg_temp.set1(), (pg_temp.v('source')->>'id')::uuid,
 array['05791830-0000-4000-8000-0000000000c0','05791830-0000-4000-8000-0000000000c1','05791830-0000-4000-8000-0000000000c2',
       '05791830-0000-4000-8000-0000000000c3','05791830-0000-4000-8000-0000000000c4']::uuid[],
 public.service_space_catalog_variant_defaults(pg_temp.team(), pg_temp.owner()), repeat('d',64));

-- A run silent because its computer slept is requeued on the same attempt, 24 times at most
-- (20261230680000, tests/space-variant-sleep-sql.test.ts). This file proves the sweep's and the
-- claim's own rule, which applies past that bound: every variation here has used its requeues.
update private.space_catalog_variants set silent_requeues = 24 where set_id = pg_temp.set1();

-- 1. A run whose answer was lost is handed out again as it is ----------------------------------
insert into seen select 'claim0', pg_temp.claim(1);
select is(pg_temp.v('claim0')->>'index'||':'||(pg_temp.v('claim0')->>'attempt'), '0:1', 'the first variation is leased for its first run');
select ok(not (pg_temp.v('claim0') ? 'operationId'), 'a first hand-out names no run');
insert into seen select 'op0', to_jsonb(pg_temp.open_job(pg_temp.v('claim0'), pg_temp.lease(1))::text);
select ok(private.space_catalog_variant_rehand(pg_temp.variant(0)), 'a run nobody began, used or was handed since is one that never started');
select is(private.sweep_space_catalog_variant_runs(interval '0 seconds', interval '0 seconds'), 0, 'while its lease lives the sweep leaves it');
select pg_temp.lapse(0, interval '1 second');
insert into seen select 'claim0b', pg_temp.claim(2);
select is(pg_temp.v('claim0b')->>'index'||':'||(pg_temp.v('claim0b')->>'attempt'), '0:1',
 'the next claim is handed the same variation for the same attempt, before the four never claimed');
select is(pg_temp.v('claim0b')->>'operationId', pg_temp.v('op0')#>>'{}', 'and names the run it already has');
select is((pg_temp.v('claim0b')->>'destinationFolderId')::uuid, pg_temp.root(), 'and the folder that run writes to');
select is(pg_temp.v('claim0b') - 'jobId' - 'operationId' - 'destinationFolderId', pg_temp.v('claim0') - 'jobId',
 'everything else is what the first hand-out said');
select isnt(pg_temp.v('claim0b')->>'jobId', pg_temp.v('claim0')->>'jobId', 'under a lease of its own');
select is(pg_temp.op_state('op0'), 'running', 'the run is not failed');
select is((pg_temp.variant(0)).attempt||':'||(pg_temp.variant(0)).unstarted_handouts||':'||((pg_temp.variant(0)).operation_id = (pg_temp.v('op0')#>>'{}')::uuid),
 '1:1:true', 'the attempt is not spent; the hand-out is counted');
select ok((pg_temp.variant(0)).lease_hash = pg_temp.lease(2) and (pg_temp.variant(0)).lease_expires_at > clock_timestamp() + interval '100 seconds',
 'the variation is held by the new lease');
select is(public.service_heartbeat_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim0')->>'jobId')::uuid, pg_temp.lease(1), 120)->>'cancel',
 'true', 'the lease that was lost is told to stop');
select is(public.service_space_catalog_variant_run(pg_temp.team(), pg_temp.owner(), pg_temp.set1(), 0)->>'state', 'background',
 'a page waits for the agent again');
-- Function code from before this migration opens the run again under its own key and binds it.
select is((select reused::text || ':' || (operation_id = (pg_temp.v('op0')#>>'{}')::uuid)::text
  from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:05791830-0000-4000-8000-0000000000c0:1', 'request:space-variant:05791830-0000-4000-8000-0000000000c0:1',
    (pg_temp.v('source')->>'id')::uuid, pg_temp.root(), 'clip restitched 0 1.mp4', now()+interval '30 minutes', 400)),
 'true:true', 'opening it again under its key finds the same run');
select is(public.service_bind_space_catalog_variant_job(pg_temp.team(), pg_temp.owner(), (pg_temp.v('claim0b')->>'jobId')::uuid,
  pg_temp.lease(2), 1, (pg_temp.v('op0')#>>'{}')::uuid)->>'bound', 'true', 'and binding it again is the binding it already is');

-- 2. Three such hand-outs, then the old rule ---------------------------------------------------
select pg_temp.ticket((pg_temp.v('op0')#>>'{}')::uuid, 'process_input', interval '1 hour');
select pg_temp.lapse(0, interval '1 second');
insert into seen select 'claim0c', pg_temp.claim(3);
select pg_temp.lapse(0, interval '1 second');
insert into seen select 'claim0d', pg_temp.claim(4);
select is(pg_temp.v('claim0c')->>'operationId'||':'||(pg_temp.v('claim0d')->>'operationId'),
 (pg_temp.v('op0')#>>'{}')||':'||(pg_temp.v('op0')#>>'{}'), 'a second and a third lost answer are handed the run again');
select is((pg_temp.variant(0)).attempt||':'||(pg_temp.variant(0)).unstarted_handouts, '1:3', 'still the first attempt, three hand-outs counted');
select pg_temp.lapse(0, interval '1 second');
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(0)), 'past three the run is no longer one to hand out again');
insert into seen select 'claim0e', pg_temp.claim(5);
select is(pg_temp.op_state('op0'), 'failed:PROCESS_FAILED', 'the next claim fails it, as a lapsed lease''s run always was');
select is(pg_temp.v('claim0e')->>'index'||':'||(pg_temp.v('claim0e')->>'attempt')||':'||(pg_temp.v('claim0e') ? 'operationId'),
 '0:2:false', 'and leases the variation for its second attempt, with a run still to open');
select throws_ok($$update private.space_catalog_variants set unstarted_handouts = 4 where set_id = pg_temp.set1() and ordinal = 0$$,
 '23514', null, 'the count cannot pass three');
insert into seen select 'op0b', to_jsonb(pg_temp.open_job(pg_temp.v('claim0e'), pg_temp.lease(5))::text);
select pg_temp.begin_run((pg_temp.v('op0b')#>>'{}')::uuid);
select is(pg_temp.finish_run((pg_temp.v('op0b')#>>'{}')::uuid, repeat('b',64))->>'state', 'succeeded', 'the second attempt is made');
select public.service_complete_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim0e')->>'jobId')::uuid, pg_temp.lease(5));

-- 3. The sweep leaves it for the claim; the dialog is told when it used to be ------------------
insert into seen select 'claim1', pg_temp.claim(6);
insert into seen select 'op1', to_jsonb(pg_temp.open_job(pg_temp.v('claim1'), pg_temp.lease(6))::text);
select pg_temp.lapse(1, interval '1 minute');
select is(private.sweep_space_catalog_variant_runs(interval '2 hours', interval '0 seconds'), 0,
 'a never-started run past its lease is not swept by the short window');
select is(pg_temp.op_state('op1'), 'running', 'it stays open for the next claim');
select is(pg_temp.read()->'retry', null, 'a minute after the lease lapsed the dialog says nothing yet');
select pg_temp.lapse(1, interval '11 minutes');
select is(pg_temp.read()->>'waitReason', 'AGENT_STALLED', 'ten minutes after, it is told Soty stopped answering');
select is(pg_temp.read()->'retry', '{"attempt":1,"of":3}'::jsonb, 'and that the first attempt is still owed');
select is(pg_temp.read()->>'state', 'preparing', 'the creation is still preparing');
select is(private.sweep_space_catalog_variant_runs(interval '0 seconds', interval '0 seconds'), 1,
 'after the long silence the run is given up on');
select is(pg_temp.op_state('op1'), 'failed:AGENT_STALLED', 'failed as a stalled agent');
select ok((pg_temp.variant(1)).job_id is null, 'its lease is cleared');
select is(pg_temp.read()->'retry', '{"attempt":2,"of":3}'::jsonb, 'and the dialog names the next attempt, as before');

-- 4. A run that did start is failed as before --------------------------------------------------
insert into seen select 'claim1b', pg_temp.claim(7);
select is(pg_temp.v('claim1b')->>'index'||':'||(pg_temp.v('claim1b')->>'attempt'), '1:2', 'the swept variation is leased for attempt 2');
insert into seen select 'op1b', to_jsonb(pg_temp.open_job(pg_temp.v('claim1b'), pg_temp.lease(7))::text);
select pg_temp.begin_run((pg_temp.v('op1b')#>>'{}')::uuid);
select pg_temp.lapse(1, interval '1 second');
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(1)), 'a run an agent began is not one that never started');
select is(private.sweep_space_catalog_variant_runs(interval '2 hours', interval '0 seconds'), 1, 'the sweep closes it by the short window');
select is(pg_temp.op_state('op1b'), 'failed:AGENT_STALLED', 'as a stalled agent');
insert into seen select 'claim1c', pg_temp.claim(8);
select is(pg_temp.v('claim1c')->>'index'||':'||(pg_temp.v('claim1c')->>'attempt')||':'||(pg_temp.v('claim1c') ? 'operationId'),
 '1:3:false', 'and its third attempt is a new run');
insert into seen select 'op1c', to_jsonb(pg_temp.open_job(pg_temp.v('claim1c'), pg_temp.lease(8))::text);
select pg_temp.begin_run((pg_temp.v('op1c')#>>'{}')::uuid);
select is(pg_temp.finish_run((pg_temp.v('op1c')#>>'{}')::uuid, repeat('c',64))->>'state', 'succeeded', 'which is made');
select public.service_complete_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim1c')->>'jobId')::uuid, pg_temp.lease(8));

-- 5. Every other sign that something happened ---------------------------------------------------
insert into seen select 'claim2', pg_temp.claim(9);
insert into seen select 'op2', to_jsonb(pg_temp.open_job(pg_temp.v('claim2'), pg_temp.lease(9))::text);
select pg_temp.lapse(2, interval '1 minute');
select ok(private.space_catalog_variant_rehand(pg_temp.variant(2)), 'the third variation''s run never started either');
update private.team_transfer_grants set uses = 1 where operation_id = (pg_temp.v('op2')#>>'{}')::uuid and purpose = 'process_input';
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(2)), 'a used ticket means a computer has it');
update private.team_transfer_grants set uses = 0 where operation_id = (pg_temp.v('op2')#>>'{}')::uuid;
select pg_temp.ticket((pg_temp.v('op2')#>>'{}')::uuid, 'finalize', interval '0 seconds');
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(2)), 'tickets issued after the lease lapsed mean a page took the run over');
delete from private.team_transfer_grants where operation_id = (pg_temp.v('op2')#>>'{}')::uuid and created_at > now() - interval '30 seconds';
select ok(private.space_catalog_variant_rehand(pg_temp.variant(2)), '(without them it is one again)');
insert into seen select 'out2', public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', 'Clip restitched.mp4',
    'contentType', 'video/mp4', 'bytes', '150', 'contentId', repeat('f',64), 'sha256', null,
    'ingress', 'agent_output', 'idempotencyKey', 'process_output_'||(pg_temp.v('op2')#>>'{}'),
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(2)), 'an output upload means the run produced something');
insert into seen select 'claim2b', pg_temp.claim(10);
select is(pg_temp.op_state('op2'), 'failed:PROCESS_FAILED', 'such a run is failed by the next claim, as before');
select is(pg_temp.v('claim2b')->>'index'||':'||(pg_temp.v('claim2b')->>'attempt')||':'||(pg_temp.v('claim2b') ? 'operationId'),
 '2:2:false', 'and the variation goes on to its second attempt');
select ok(not private.space_catalog_variant_rehand(pg_temp.variant(2)), 'a lease with no run open is nothing to hand out again');

-- 6. A hand-out that hands nothing is held and not counted --------------------------------------
insert into seen select 'claim3', pg_temp.claim(13);
insert into seen select 'op3', to_jsonb(pg_temp.open_job(pg_temp.v('claim3'), pg_temp.lease(13))::text);
select pg_temp.lapse(3, interval '1 second');
insert into seen select 'claim3b', pg_temp.claim(14);
select is(pg_temp.v('claim3b')->>'index'||':'||(pg_temp.v('claim3b')->>'operationId'), '3:'||(pg_temp.v('op3')#>>'{}'),
 'the fourth variation''s lost run is handed out again');
select is((pg_temp.variant(3)).unstarted_handouts, 1, 'and counted');
select is(public.service_defer_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim3b')->>'jobId')::uuid, pg_temp.lease(99), 3600)->>'deferred',
 'false', 'another lease holds nothing');
select is(public.service_defer_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim3b')->>'jobId')::uuid, pg_temp.lease(14), 3600)->>'deferred',
 'true', 'with no pictures to draw it is held, as a variation with no run is');
select ok((pg_temp.variant(3)).lease_expires_at > now() + interval '50 minutes' and (pg_temp.variant(3)).unstarted_handouts = 0,
 'for the hour, and the hand-out that handed nothing is given back');
select is(pg_temp.op_state('op3')||':'||(pg_temp.variant(3)).attempt, 'running:1', 'its run stays open on the first attempt');
select is(private.sweep_space_catalog_variant_runs(interval '0 seconds', interval '0 seconds'), 0, 'and the sweep leaves a held run alone');
insert into seen select 'claim4', pg_temp.claim(15);
insert into seen select 'op4', to_jsonb(pg_temp.open_job(pg_temp.v('claim4'), pg_temp.lease(15))::text);
select pg_temp.lapse(4, interval '1 second');
insert into seen select 'claim4b', pg_temp.claim(16);
select pg_temp.begin_run((pg_temp.v('op4')#>>'{}')::uuid);
select is(public.service_defer_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim4b')->>'jobId')::uuid, pg_temp.lease(16), 3600)->>'deferred',
 'false', 'a run an agent began is not held');
select ok((pg_temp.variant(4)).unstarted_handouts = 1 and (pg_temp.variant(4)).lease_expires_at < now() + interval '5 minutes',
 'and nothing of it changes');

-- 7. A creation that no longer wants it ---------------------------------------------------------
select public.service_complete_space_catalog_variant_job(pg_temp.owner(), (pg_temp.v('claim2b')->>'jobId')::uuid, pg_temp.lease(10));
insert into seen select 'claim2c', pg_temp.claim(11);
insert into seen select 'op2c', to_jsonb(pg_temp.open_job(pg_temp.v('claim2c'), pg_temp.lease(11))::text);
select pg_temp.lapse(2, interval '1 second');
select ok(private.space_catalog_variant_rehand(pg_temp.variant(2)), 'a never-started run of a wanted creation would be handed out again');
update private.space_catalog_variant_sets set state = 'canceled' where id = pg_temp.set1();
select is(pg_temp.claim(12), null, 'a canceled creation hands nothing out');
select is(pg_temp.op_state('op2c'), 'failed:PROCESS_FAILED', 'and its open run is closed, as before');
select ok((pg_temp.variant(2)).job_id is null and (pg_temp.variant(2)).unstarted_handouts = 0, 'with the lease cleared and no hand-out counted');

select * from finish();
rollback;
