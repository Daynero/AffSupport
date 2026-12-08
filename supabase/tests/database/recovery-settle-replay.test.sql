begin;
select plan(37);

-- 20261231720000: a settle whose reply was lost is asked again with the credential it closed, and is
-- answered as the first one was — instead of AUTH_REQUIRED, which parks the space's background work
-- for an hour («потрібне налаштування») although the work is done. Nothing else is reachable with
-- that credential: heartbeat, checkpoint and every claim action are refused as before; a repeat
-- changes nothing; the record answers only while its run is finished, and ends after 30 minutes or
-- with its delegation (a revocation bumps the version; a deleted delegation takes it along).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05812720-0000-4000-8000-000000000001','authenticated','authenticated','settle-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05812720-0000-4000-8000-000000000001',100000);

create temporary table seen(label text, value jsonb);
insert into seen select 'space', public.service_create_r2_space('05812720-0000-4000-8000-000000000001','Settle space','settle-space-key-0001');
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05812720-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.h(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.op(p_n integer) returns uuid language sql as $$ select ('05812720-0000-4000-8000-0000000000a'||p_n)::uuid $$;
create function pg_temp.job(p_n integer) returns uuid language sql as $$ select ('05812720-0000-4000-8000-0000000000b'||p_n)::uuid $$;
create function pg_temp.input(p_n integer) returns jsonb language sql as $$
 select jsonb_build_object('operationId',pg_temp.op(p_n),'jobId',pg_temp.job(p_n),'protocolVersion',2) $$;
create function pg_temp.call(p_action text, p_n integer, p_input jsonb default null) returns jsonb language sql as $$
 select public.service_team_recovery(p_action, pg_temp.h(p_n), coalesce(p_input, pg_temp.input(p_n))) $$;

-- One delegation of the owner's computer; four runs, each with its own execute credential.
insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash) values
 ('05812720-0000-4000-8000-0000000000d1',pg_temp.team(),pg_temp.owner(),'05812720-0000-4000-8000-0000000000e1',pg_temp.h(100));
insert into public.team_operations(id,team_id,actor_id,kind,state,stage,progress,idempotency_key,request_nonce) values
 (pg_temp.op(1),pg_temp.team(),pg_temp.owner(),'process','running','awaiting_agent',0,'settle-replay-op-1','settle-replay-nonce-1'),
 (pg_temp.op(2),pg_temp.team(),pg_temp.owner(),'process','running','awaiting_agent',0,'settle-replay-op-2','settle-replay-nonce-2'),
 (pg_temp.op(3),pg_temp.team(),pg_temp.owner(),'process','running','awaiting_agent',0,'settle-replay-op-3','settle-replay-nonce-3'),
 (pg_temp.op(4),pg_temp.team(),pg_temp.owner(),'process','running','awaiting_agent',0,'settle-replay-op-4','settle-replay-nonce-4');
insert into private.team_recovery_credentials(hash,delegation_id,version,audience,expires_at,operation_id,job_id,epoch)
select pg_temp.h(n),'05812720-0000-4000-8000-0000000000d1',1,'execute',clock_timestamp()+interval '5 minutes',pg_temp.op(n),pg_temp.job(n),0
from generate_series(1,4) n;

-- 1. The schema ------------------------------------------------------------------------------------
select has_table('private','recovery_settled_credentials','settled credentials are recorded');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.recovery_settled_credentials'::regclass),'the record forces RLS');
select ok(not has_table_privilege('service_role','private.recovery_settled_credentials','SELECT,INSERT,UPDATE,DELETE')
 and not has_table_privilege('authenticated','private.recovery_settled_credentials','SELECT,INSERT,UPDATE,DELETE')
 and not has_table_privilege('anon','private.recovery_settled_credentials','SELECT'),'no API role reads or writes the record');
select ok(not exists(select 1 from private.task_cleanup_reference_tables() where table_name='recovery_settled_credentials'),
 'the record is outside the attachment cleanup inventory');
select ok(private.task_cleanup_coverage_verified(),'attachment cleanup coverage is still verified');

-- 2. The lost reply, and the settle asked again ----------------------------------------------------
update public.team_operations set state='succeeded',stage='completed',progress=100,finished_at=now() where id=pg_temp.op(1);
select is(pg_temp.call('settle',1)->>'operationState','succeeded','the run settles');
select ok((select expires_at<=clock_timestamp() from private.team_recovery_credentials where hash=pg_temp.h(1)),
 'the credential expires at settle exactly as before');
-- The minute sweep deletes an expired credential (private.sweep_workspace_recovery).
delete from private.team_recovery_credentials where hash=pg_temp.h(1);
insert into seen select 'record', to_jsonb(r) from private.recovery_settled_credentials r where hash=pg_temp.h(1);
select is(pg_temp.call('authorize_execute',1)->>'operationId',pg_temp.op(1)::text,
 'the repeat is authorized as the first one was (team-recovery asks authorize_execute first)');
select is(pg_temp.call('authorize_execute',1,jsonb_build_object('jobId',pg_temp.job(1)))->>'jobId',pg_temp.job(1)::text,
 'and as drive-ops asks it for the updater complete');
select is(pg_temp.call('settle',1) - 'outputRecorded',
 jsonb_build_object('actorId',pg_temp.owner(),'teamId',pg_temp.team(),'installationId','05812720-0000-4000-8000-0000000000e1',
  'delegationId','05812720-0000-4000-8000-0000000000d1','operationId',pg_temp.op(1),'jobId',pg_temp.job(1),'operationState','succeeded'),
 'the settle asked again is answered as the first one: settled, not AUTH_REQUIRED');
select is((select to_jsonb(r) from private.recovery_settled_credentials r where hash=pg_temp.h(1)),(select value from seen where label='record'),
 'a repeat records nothing new and extends nothing');
select is((select count(*)::integer from private.team_recovery_credentials where hash=pg_temp.h(1)),0,'and revives no credential');

-- 3. Nothing else is reachable with the settled credential ------------------------------------------
select throws_ok($$select pg_temp.call('heartbeat',1)$$,'42501','AUTH_REQUIRED','a heartbeat is refused as before');
select throws_ok($$select pg_temp.call('checkpoint',1)$$,'42501','AUTH_REQUIRED','a checkpoint is refused as before');
select throws_ok($$select public.service_begin_team_recovery_execution(pg_temp.h(1),pg_temp.input(1))$$,'42501','AUTH_REQUIRED',
 'execution cannot begin with it');
select throws_ok($$select pg_temp.call('authorize_claim',1)$$,'42501','AUTH_REQUIRED','a claim authorization is refused as before');
select throws_ok($$select pg_temp.call('claim',1,jsonb_build_object('requestId',gen_random_uuid(),'protocolVersion',2,'teamWorkspaceContract',3))$$,
 '42501','AUTH_REQUIRED','a claim is refused as before');
select throws_ok($$select pg_temp.call('register_claim',1,jsonb_build_object('requestId',gen_random_uuid(),'protocolVersion',2))$$,
 '42501','AUTH_REQUIRED','a claim registration is refused as before');
select throws_ok($$select pg_temp.call('settle',1,jsonb_build_object('operationId',pg_temp.op(2),'jobId',pg_temp.job(1),'protocolVersion',2))$$,
 '42501','AUTH_REQUIRED','another operation is refused');
select throws_ok($$select pg_temp.call('settle',1,jsonb_build_object('operationId',pg_temp.op(1),'jobId',pg_temp.job(2),'protocolVersion',2))$$,
 'P0001','PERMISSION_DENIED','another job is refused');

-- 4. Other outcome data cannot change what the first settle stored ---------------------------------
select is(pg_temp.call('report_failure',1,pg_temp.input(1)||'{"failureCode":"RESTITCH_SCREEN_UNAVAILABLE"}')->>'operationState','succeeded',
 'a repeat that reports a failure leaves the succeeded run as it was');
select is((select state||'/'||coalesce(error_code,'-') from public.team_operations where id=pg_temp.op(1)),'succeeded/-','its stored result is unchanged');
select is(pg_temp.call('settle',1,pg_temp.input(1)||'{"failureCode":"PROCESS_FAILED","outcome":"failed"}')->>'operationState','succeeded',
 'and so does a settle with other data');

-- 5. A failed run settles again too; a run not finished, or never settled, is not reachable ------
update public.team_operations set state='failed',stage='failed',progress=100,error_code='PROCESS_FAILED',finished_at=now() where id=pg_temp.op(2);
select is(pg_temp.call('settle',2)->>'operationState','failed','a failed run settles');
select is(pg_temp.call('settle',2)->>'operationState','failed','and its settle asked again is answered');
-- A finished operation cannot be reopened (TERMINAL_OPERATION_IMMUTABLE); the record still answers
-- only while its operation is finished: a settle of a run that is still open has no replay.
select is(pg_temp.call('settle',3)->>'operationState','running','a settle of a run still open closes its credential');
select throws_ok($$select pg_temp.call('authorize_execute',3)$$,'42501','AUTH_REQUIRED','and that run is not reachable through it');
select throws_ok($$select pg_temp.call('report_failure',3,pg_temp.input(3)||'{"failureCode":"RESTITCH_SCREEN_UNAVAILABLE"}')$$,
 '42501','AUTH_REQUIRED','nor can its failure be reported');
select is((select state from public.team_operations where id=pg_temp.op(3)),'running','the open run is untouched');
-- A credential that only expired (no settle) has no replay.
update public.team_operations set state='succeeded',stage='completed',progress=100,finished_at=now() where id=pg_temp.op(4);
update private.team_recovery_credentials set expires_at=clock_timestamp()-interval '1 second' where hash=pg_temp.h(4);
select throws_ok($$select pg_temp.call('settle',4)$$,'42501','AUTH_REQUIRED','a credential that expired without a settle is refused as before');

-- 6. The record ends --------------------------------------------------------------------------------
-- After 30 minutes.
update private.recovery_settled_credentials set replay_until=clock_timestamp()-interval '1 second' where hash=pg_temp.h(1);
select throws_ok($$select pg_temp.call('settle',1)$$,'42501','AUTH_REQUIRED','after 30 minutes the settle is refused');
select throws_ok($$select pg_temp.call('authorize_execute',1)$$,'42501','AUTH_REQUIRED','and so is its authorization');
-- The next settle deletes records past their time.
update private.team_recovery_credentials set expires_at=clock_timestamp()+interval '5 minutes' where hash=pg_temp.h(4);
select is(pg_temp.call('settle',4)->>'operationState','succeeded','another run settles');
select is((select count(*)::integer from private.recovery_settled_credentials where hash=pg_temp.h(1)),0,'and an old record is deleted');
-- A revoked delegation (signing out, a new setup) ends the record with the delegation's version.
update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1 where id='05812720-0000-4000-8000-0000000000d1';
select throws_ok($$select pg_temp.call('settle',2)$$,'42501','AUTH_REQUIRED','a revoked delegation ends the record');
select is((select count(*)::integer from private.recovery_settled_credentials),3,'records of a delegation are kept until their time or the delegation');
delete from private.team_recovery_delegations where id='05812720-0000-4000-8000-0000000000d1';
select is((select count(*)::integer from private.recovery_settled_credentials),0,'and go with it');

select * from finish();
rollback;
