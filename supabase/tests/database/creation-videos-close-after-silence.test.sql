begin;
select plan(67);

-- catalog-flow 2.2 (20261231939600, owner's decision of 2026-12-10): the videos of a launch and of
-- a quick catalog in an R2 space are closed after thirty minutes without a word from the computer
-- that makes them, counted from its last movement. Work that goes on is never closed, however
-- long; the stop keeps what was made, and «Повторити» takes it up.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0939500-0000-4000-8000-000000000001','authenticated','authenticated','creation-videos-silence-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0939500-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0939500-0000-4000-8000-000000000011','Creation videos silence R2','c0939500-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0939500-0000-4000-8000-000000000011','c0939500-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0939500-0000-4000-8000-000000000101','c0939500-0000-4000-8000-000000000011','Creation videos silence R2','folder');
update public.teams set storage_root_material_id='c0939500-0000-4000-8000-000000000101'
 where id='c0939500-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0939500-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0939500-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0939500-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0939500-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0939500-0000-4000-8000-000000000011',
  'c0939500-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0939500-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0939500-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0939500-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0939500-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0939500-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0939500-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
-- Creation n: its reservation (id(6,n)) under p_key and its set (id(7,n)) of two variations.
create function pg_temp.creation(n int, p_key text, p_state text default 'interrupted') returns uuid
language plpgsql as $$
begin
  insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
  values (pg_temp.id(6,n),pg_temp.team(),pg_temp.video(n),pg_temp.owner(),p_key,'d'||n,
    '{"catalogVideoProtocolVersion":1,"restitchEnabled":true}',1,'interrupted');
  perform public.service_admit_space_catalog_variants(pg_temp.team(), pg_temp.owner(), pg_temp.id(6,n), pg_temp.id(7,n),
    pg_temp.video(n), array[pg_temp.id(8,2*n), pg_temp.id(8,2*n+1)]::uuid[],
    public.service_space_catalog_variant_defaults(pg_temp.team(), pg_temp.owner()), repeat('d',64));
  if p_state <> 'interrupted' then
    update private.catalog_generation_intents set state = p_state where id = pg_temp.id(6,n);
  end if;
  return pg_temp.id(6,n);
end $$;
create function pg_temp.standalone(n int, p_state text default 'interrupted') returns uuid language sql as $$
  select pg_temp.creation(n, 'product-catalog:'||pg_temp.id(9,n)::text, p_state) $$;
-- A run of variation p_index of creation n, as its p_attempt-th attempt, in p_state with p_code.
create function pg_temp.run(n int, p_index int, p_attempt int, p_state text, p_code text default null) returns uuid
language plpgsql as $$
declare v_op uuid; v private.space_catalog_variants%rowtype;
begin
  select * into v from private.space_catalog_variants where set_id = pg_temp.id(7,n) and ordinal = p_index;
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
    'space-variant:'||v.request_id::text||':'||p_attempt, 'request:space-variant:'||v.request_id::text||':'||p_attempt,
    pg_temp.video(n), pg_temp.root(), 'restitched '||n||' '||p_index||' '||p_attempt||'.mp4', now()+interval '30 minutes', 400);
  perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
  if p_state = 'failed' then
    perform public.service_transition_team_operation(v_op, 'failed', 'failed', 100, null, p_code, false);
  end if;
  update private.space_catalog_variants set attempt = p_attempt, operation_id = v_op
   where set_id = pg_temp.id(7,n) and ordinal = p_index;
  return v_op;
end $$;
create function pg_temp.intent(n int) returns private.catalog_generation_intents language sql as $$
  select * from private.catalog_generation_intents where id = pg_temp.id(6,n) $$;
create function pg_temp.set_state(n int) returns text language sql as $$
  select state from private.space_catalog_variant_sets where id = pg_temp.id(7,n) $$;
create function pg_temp.closure(n int) returns text language sql as $$
  select origin||':'||reason||':'||code from private.creation_closures where intent_id = pg_temp.id(6,n) $$;
create function pg_temp.read(n int) returns jsonb language sql as $$
  select public.service_read_space_catalog_variants(pg_temp.team(), pg_temp.owner(), (pg_temp.intent(n)).request_key) $$;
-- A quick-catalog row (attempt id(3,n), one row) whose creation is creation n.
create function pg_temp.quick(n int, p_state text default 'pending', p_code text default null) returns uuid
language plpgsql as $$
begin
  insert into private.quick_catalog_attempts(id,team_id,actor_id,attempt_key) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),pg_temp.id(4,n));
  insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state,error_code)
  values (pg_temp.id(3,n),pg_temp.team(),1,pg_temp.id(9,n),'{}',p_state,p_code);
  return pg_temp.creation(n, 'product-catalog:'||pg_temp.id(9,n)::text);
end $$;
create function pg_temp.row(n int) returns private.quick_catalog_rows language sql as $$
  select * from private.quick_catalog_rows where attempt_id = pg_temp.id(3,n) $$;
-- A launch generation (id(5,n)) waiting for the videos of creation n, as
-- service_wait_launch_catalog_video leaves it when a set cannot be proven.
create function pg_temp.launch(n int) returns uuid language plpgsql as $$
begin
  insert into public.team_launches(id,team_id,created_by,draft_config) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),'{}');
  insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
  values (pg_temp.id(4,n),pg_temp.team(),pg_temp.id(3,n),1,'generated','{"catalog":{"productCount":2}}','{"materialType":"video"}','https://offer.test/','https://offer.test/?s=1','{}',pg_temp.owner());
  insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state,stage,safe_error_code,next_attempt_at)
  values (pg_temp.id(5,n),pg_temp.team(),pg_temp.id(3,n),pg_temp.id(4,n),pg_temp.owner(),'launch-key-'||n,'digest','v1',
    'interrupted','catalog_planning','PROCESS_RESULT_UNCERTAIN',clock_timestamp()+interval '15 seconds');
  return pg_temp.creation(n, 'launch:'||pg_temp.id(5,n)::text||':catalog');
end $$;
create function pg_temp.generation(n int) returns public.team_launch_generations language sql as $$
  select * from public.team_launch_generations where id = pg_temp.id(5,n) $$;

create function pg_temp.sweep() returns text language sql as $$
  select (w->>'closed')||'/'||(w->>'released') from private.close_silent_creation_videos() w $$;
create function pg_temp.aged(n int, p_age interval) returns void language sql as $$
  update private.space_catalog_variant_sets set created_at = clock_timestamp() - p_age where id = pg_temp.id(7,n);
  update private.space_catalog_variants set updated_at = clock_timestamp() - p_age where set_id = pg_temp.id(7,n) $$;
create function pg_temp.accepted(n int) returns void language sql as $$
  update public.team_launch_generations set state = 'accepted', safe_error_code = null,
    next_attempt_at = clock_timestamp() where id = pg_temp.id(5,n) $$;
-- The member's background work: when it last asked for work and last probed.
create function pg_temp.computer(p_claim interval, p_probe interval default null) returns void language sql as $$
  delete from private.team_recovery_delegations where team_id = pg_temp.team();
  insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at,last_probe_at)
  values (pg_temp.team(),pg_temp.owner(),pg_temp.id(2,901),sha256('creation-videos-silence'::bytea),
    clock_timestamp()-p_claim, clock_timestamp()-p_probe) $$;
-- Variation p_index of creation n under a background job's lease, last renewed p_ago ago
-- (service_heartbeat_space_catalog_variant_job renews it for 120 s every 30 s).
create function pg_temp.heartbeat(n int, p_index int, p_ago interval) returns void language sql as $$
  update private.space_catalog_variants
     set job_id = pg_temp.id(2,800+n), lease_hash = sha256('lease'::bytea),
         lease_expires_at = clock_timestamp() - p_ago + interval '120 seconds',
         updated_at = clock_timestamp() - p_ago
   where set_id = pg_temp.id(7,n) and ordinal = p_index $$;
create function pg_temp.reopened(n int) returns timestamptz language sql as $$
  select reopened_at from private.creation_closures where intent_id = pg_temp.id(6,n) $$;
create function pg_temp.receipt_retry(n int) returns text language sql as $$
  select private.quick_catalog_receipt(pg_temp.id(3,n))#>>'{rows,0,retry}' $$;

select is(private.unclaimed_creation_video_origins(), array['standalone']::text[],
  'the hour and the day are a standalone creation''s rule alone again');
select is(private.creation_videos_silence(), interval '30 minutes', 'thirty minutes of silence is the limit');

-- 1. No computer was ever heard: the wait is counted from the sets ---------------------------------
select pg_temp.quick(1);    select pg_temp.aged(1, interval '45 minutes');
select pg_temp.quick(2);    select pg_temp.aged(2, interval '20 minutes');
select pg_temp.quick(3);    select pg_temp.aged(3, interval '3 hours');
select pg_temp.run(3, 0, 1, 'running');
select pg_temp.launch(4);   select pg_temp.aged(4, interval '45 minutes');  select pg_temp.accepted(4);
select pg_temp.launch(5);   select pg_temp.aged(5, interval '20 minutes');  select pg_temp.accepted(5);
select pg_temp.standalone(10); select pg_temp.aged(10, interval '45 minutes');
-- A row its worker holds this moment is left for the next pass.
select pg_temp.quick(12);   select pg_temp.aged(12, interval '45 minutes');
update private.quick_catalog_rows set state = 'running', lease_owner = pg_temp.id(2,700),
  lease_until = clock_timestamp() + interval '60 seconds' where attempt_id = pg_temp.id(3,12);
-- A variation finished ten minutes ago is the computer's word too.
select pg_temp.quick(13);   select pg_temp.aged(13, interval '3 hours');
update private.space_catalog_variants set output_material_id = pg_temp.video(20), updated_at = clock_timestamp() - interval '10 minutes'
 where set_id = pg_temp.id(7,13) and ordinal = 0;

select is(pg_temp.sweep(), '2/0', 'a quick catalog and a launch silent for thirty minutes are closed');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).error_code, 'failed:AGENT_REQUIRED', 'the row ends failed: the computer does not answer');
select is((pg_temp.intent(1)).state||':'||pg_temp.set_state(1)||':'||pg_temp.closure(1),
  'interrupted:preparing:quick:no_computer:AGENT_REQUIRED', 'its creation and what was made stay for the retry');
select is(pg_temp.receipt_retry(1), 'true', 'the receipt row offers the retry');
select is((pg_temp.row(2)).state, 'pending', 'within thirty minutes the row still waits');
select is((pg_temp.row(3)).state, 'pending', 'a row whose video an open page has just started goes on, three hours in');
select is((pg_temp.row(12)).state, 'running', 'a row its worker holds is not taken from under it');
select is((pg_temp.row(13)).state, 'pending', 'a row whose computer finished a video ten minutes ago goes on');
select is((pg_temp.generation(4)).state||':'||(pg_temp.generation(4)).safe_error_code||':'||coalesce((pg_temp.generation(4)).next_attempt_at::text,'never'),
  'interrupted:AGENT_REQUIRED:never', 'the launch stops: the computer does not answer');
select is((pg_temp.intent(4)).state||':'||pg_temp.set_state(4)||':'||pg_temp.closure(4),
  'interrupted:preparing:launch:no_computer:AGENT_REQUIRED', 'its reservation and set stay for the retry');
select is((pg_temp.generation(5)).state, 'accepted', 'within thirty minutes the launch still waits');
select is(pg_temp.closure(10), null, 'a standalone creation is not under this rule');
select is(pg_temp.sweep(), '0/0', 'nothing is closed twice');
update private.quick_catalog_rows set state = 'pending', lease_owner = null, lease_until = null where attempt_id = pg_temp.id(3,12);
select is(pg_temp.sweep(), '1/0', 'the row is closed once its worker let it go');
-- A finished video is the computer's movement; thirty minutes after the last one, with nothing since, it is silence.
update private.space_catalog_variants set updated_at = clock_timestamp() - interval '31 minutes'
 where set_id = pg_temp.id(7,13) and ordinal = 0;
select is(pg_temp.sweep(), '1/0', 'thirty-one minutes after its last finished video the row is closed');
select is((pg_temp.row(13)).state||':'||(pg_temp.row(13)).error_code, 'failed:AGENT_REQUIRED', 'and says the computer does not answer');

-- 2. Work that goes on is never closed, however long ----------------------------------------------
select pg_temp.launch(6);   select pg_temp.aged(6, interval '3 hours');  select pg_temp.accepted(6);
select pg_temp.quick(7);    select pg_temp.aged(7, interval '3 hours');
-- Its background work asked for work five minutes ago.
select pg_temp.computer(interval '5 minutes', interval '2 hours');
select is(pg_temp.sweep(), '0/0', 'three hours in, a computer that asked for work five minutes ago is waited for');
-- It asks for nothing now — it is stitching — and renews the lease of the video it works on.
select pg_temp.computer(interval '2 hours', interval '2 hours');
select pg_temp.heartbeat(6, 0, interval '20 seconds');
select is(pg_temp.sweep(), '0/0', 'three hours in, a video whose lease was renewed 20 seconds ago keeps everything open');
select is((pg_temp.generation(6)).state||':'||(pg_temp.row(7)).state, 'accepted:pending',
  'the launch being stitched and the row waiting behind it both go on');
-- The heartbeats stopped forty minutes ago.
select pg_temp.heartbeat(6, 0, interval '40 minutes');
select is(pg_temp.sweep(), '2/0', 'thirty minutes after the last heartbeat both are closed');
select is((pg_temp.generation(6)).state||':'||(pg_temp.generation(6)).safe_error_code, 'interrupted:AGENT_REQUIRED', 'the launch says the computer does not answer');
select is((pg_temp.row(7)).state||':'||(pg_temp.row(7)).error_code, 'failed:AGENT_REQUIRED', 'so does the row');
-- A probe alone is its word as well.
select pg_temp.launch(8);   select pg_temp.aged(8, interval '3 hours');  select pg_temp.accepted(8);
select pg_temp.computer(interval '2 hours', interval '10 minutes');
select is(pg_temp.sweep(), '0/0', 'a computer that probed ten minutes ago is waited for');
select pg_temp.computer(interval '2 hours', interval '31 minutes');
select is(pg_temp.sweep(), '1/0', 'thirty-one minutes after its last probe the launch is closed');

-- 3. «Повторити» ---------------------------------------------------------------------------------
-- A launch: its own Retry puts the generation back (retry_launch_generation); the wait starts anew.
select pg_temp.accepted(4);
select is(pg_temp.sweep(), '0/0', 'a launch taken up again is not closed at once');
select ok(pg_temp.reopened(4) is not null, 'its thirty minutes start from the retry');
update private.creation_closures set reopened_at = clock_timestamp() - interval '31 minutes' where intent_id = pg_temp.id(6,4);
select is(pg_temp.sweep(), '1/0', 'thirty minutes after the retry, still silent, it is closed again');
select is((pg_temp.generation(4)).state||':'||coalesce(pg_temp.reopened(4)::text,'none'), 'interrupted:none', 'and waits for the next retry');

-- A quick catalog's row: the member's own retry.
select pg_temp.quick(11, 'failed', 'PROCESS_FAILED');
set local role authenticated;
set local "request.jwt.claim.sub" = 'c0939500-0000-4000-8000-000000000001';
select throws_ok($$select public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,11), 1, pg_temp.owner())$$,
  '55000', 'WRONG_STATE', 'a row that failed for another reason is not retried');
select throws_ok($$select public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,1), 1, pg_temp.id(2,1))$$,
  '42501', 'PERMISSION_DENIED', 'nobody retries for another member');
select is(public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,1), 1, pg_temp.owner())#>>'{rows,0,state}', 'pending',
  'the retry puts the row back in the queue');
select is(public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,1), 1, pg_temp.owner())#>>'{rows,0,state}', 'pending',
  'asked twice, the answer is the same');
reset role;
set local "request.jwt.claim.sub" = '';
select is((pg_temp.row(1)).state||':'||coalesce((pg_temp.row(1)).error_code,'none')||':'||(pg_temp.row(1)).claims||':'||(pg_temp.intent(1)).state||':'||pg_temp.set_state(1),
  'pending:none:0:interrupted:preparing', 'the row goes on with the same creation and the same videos');
select is(pg_temp.receipt_retry(1), 'false', 'a row in the queue offers no retry');
select is(pg_temp.sweep(), '0/0', 'a row taken up again is not closed at once');
update private.creation_closures set reopened_at = clock_timestamp() - interval '31 minutes' where intent_id = pg_temp.id(6,1);
select is(pg_temp.sweep(), '1/0', 'thirty minutes after the retry, still silent, it is closed again');
select is((pg_temp.row(1)).state||':'||pg_temp.receipt_retry(1), 'failed:true', 'and offers the retry again');

-- 4. What nobody retried ---------------------------------------------------------------------------
select is(private.creation_close_plan(pg_temp.id(6,1), 'stale'), null,
  'the abandoned-reservation rule leaves a stopped row''s creation for the retry');
update private.creation_closures set closed_at = clock_timestamp() - interval '8 days' where intent_id = pg_temp.id(6,1);
select is(pg_temp.sweep(), '0/1', 'a week without a retry releases it');
select is((pg_temp.intent(1)).state||':'||pg_temp.set_state(1)||':'||(pg_temp.row(1)).state||':'||pg_temp.closure(1),
  'canceled:canceled:failed:quick:stale:AGENT_REQUIRED', 'its creation and set are closed; the row stays as it ended');
select is(pg_temp.receipt_retry(1), 'false', 'and the retry is no longer offered');

-- 6. A creation that finishes after its row was stopped (20261231971000) --------------------------
-- Beta 2026-12-10: the computer woke, the creation registered the catalog, and the row stayed
-- «не вдалося» with no retry; making it again would have made a second catalog.
create function pg_temp.made(n int) returns uuid language plpgsql as $$
declare m uuid := pg_temp.id(5,500+n);
begin
  insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type)
  values (m,pg_temp.team(),pg_temp.root(),'catalog '||n,'folder',null,null);
  insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values (m,pg_temp.team(),'https://offer.test/',2,'https://feeds.test/'||n||'.csv','https://videos.test/'||n||'.mp4','{}');
  return m;
end $$;
-- The creation of quick row n, stopped for silence (a closure and a failed row), not yet finished.
create function pg_temp.stopped(n int) returns void language plpgsql as $$
begin
  perform pg_temp.quick(n, 'failed', 'AGENT_REQUIRED');
  insert into private.creation_closures(intent_id,team_id,origin,reason,code)
  values (pg_temp.id(6,n),pg_temp.team(),'quick','no_computer','AGENT_REQUIRED');
end $$;
create function pg_temp.finish(n int) returns void language plpgsql as $$
declare m uuid := pg_temp.made(n);
begin
  update private.catalog_generation_intents
     set state = 'registered', result = jsonb_build_object('catalog', jsonb_build_object('materialId', m))
   where id = pg_temp.id(6,n);
end $$;
create function pg_temp.settle_late() returns integer language sql as $$
  select private.settle_late_registered_quick_rows() $$;

select pg_temp.stopped(14);
select pg_temp.stopped(15);
select pg_temp.stopped(16);
select pg_temp.stopped(17);
select pg_temp.stopped(18);
select is(pg_temp.settle_late(), 0, 'nothing is settled while no creation has finished');
select is((pg_temp.row(14)).state||':'||pg_temp.receipt_retry(14), 'failed:true', 'a stopped row offers the retry meanwhile');

select pg_temp.finish(14);
select is((pg_temp.row(14)).state||':'||coalesce((pg_temp.row(14)).error_code,'none')||':'||((pg_temp.row(14)).catalog_id = pg_temp.id(5,514))::text,
  'ready:none:true', 'a creation that finishes after the stop turns its row ready with that catalog');
select ok((pg_temp.row(14)).lease_owner is null and (pg_temp.row(14)).lease_until is null, 'the row holds no lease');
select is(private.quick_catalog_receipt(pg_temp.id(3,14))#>>'{rows,0,state}'||':'||(private.quick_catalog_receipt(pg_temp.id(3,14))#>>'{rows,0,catalogId}'),
  'ready:'||pg_temp.id(5,514)::text, 'the page reads the catalog');
select is(pg_temp.receipt_retry(14), 'false', 'and no retry is offered for it');
select is(pg_temp.closure(14), 'quick:no_computer:AGENT_REQUIRED', 'the closure stays as the record of the stop');
select is(pg_temp.settle_late(), 0, 'asked again, nothing changes');

set local role authenticated;
set local "request.jwt.claim.sub" = 'c0939500-0000-4000-8000-000000000001';
select throws_ok($$select public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,14), 1, pg_temp.owner())$$,
  '55000', 'WRONG_STATE', 'a retry of a made catalog is refused, it makes no second one');
reset role;
set local "request.jwt.claim.sub" = '';
select is((select count(*) from private.catalog_generation_intents where team_id = pg_temp.team() and request_key = 'product-catalog:'||pg_temp.id(9,14)::text), 1::bigint,
  'one creation, one catalog');

-- Only what was stopped for silence, and only a catalog that exists.
update private.quick_catalog_rows set state = 'failed', error_code = 'PROCESS_FAILED' where attempt_id = pg_temp.id(3,15);
delete from private.creation_closures where intent_id = pg_temp.id(6,15);
select pg_temp.finish(15);
select is((pg_temp.row(15)).state||':'||(pg_temp.row(15)).error_code, 'failed:PROCESS_FAILED', 'a row that failed for another reason is left as it is');

update private.quick_catalog_rows set canceled_at = clock_timestamp(), state = 'canceled', error_code = null where attempt_id = pg_temp.id(3,16);
select pg_temp.finish(16);
select is((pg_temp.row(16)).state, 'canceled', 'a row the person canceled stays canceled');

select pg_temp.finish(17);
update private.quick_catalog_rows set state = 'failed', error_code = 'AGENT_REQUIRED', catalog_id = null where attempt_id = pg_temp.id(3,17);
delete from public.team_product_catalogs where material_id = pg_temp.id(5,517);
select is(pg_temp.settle_late(), 0, 'a catalog that is gone is not claimed by the row');
select is((pg_temp.row(17)).state, 'failed', 'the row stays failed');

-- The job takes what the registration's own pass skipped: a row somebody held at that moment.
update private.catalog_generation_intents set state = 'interrupted', result = null where id = pg_temp.id(6,18);
select is((pg_temp.row(18)).state, 'failed', 'a stopped row waits while its creation is open');
alter table private.catalog_generation_intents disable trigger catalog_registered_settles_stopped_quick_row;
select pg_temp.finish(18);
alter table private.catalog_generation_intents enable trigger catalog_registered_settles_stopped_quick_row;
select is((pg_temp.row(18)).state, 'failed', 'with the registration''s pass missed, the row still stands failed');
select is(pg_temp.settle_late(), 1, 'the job settles it');
select is((pg_temp.row(18)).state, 'ready', 'and the row is ready');
select ok(exists (select 1 from cron.job where jobname='soty-quick-late-registered' and schedule='*/2 * * * *'
  and command='select private.settle_late_registered_quick_rows()'), 'the job runs every two minutes');

-- 7. «Cancel» of the batch takes the stopped row too (20270321100000) ------------------------------
-- The form has it back by then: «Retry» left at it made the same catalog twice.
select pg_temp.stopped(19);
insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request,state,error_code)
  select r.attempt_id,r.team_id,v.ordinal,r.request,v.state,v.code from private.quick_catalog_rows r,
    (values (2,'ready',null),(3,'failed','PROCESS_FAILED')) v(ordinal,state,code)
   where r.attempt_id = pg_temp.id(3,19) and r.ordinal = 1;
set local role authenticated;
set local "request.jwt.claim.sub" = 'c0939500-0000-4000-8000-000000000001';
select is((select string_agg(r->>'state', ':' order by r->>'ordinal') from jsonb_array_elements(
    public.cancel_quick_catalog_unfinished(pg_temp.team(), pg_temp.id(4,19), pg_temp.owner())->'rows') r),
  'canceled:ready:failed', 'the stopped row is canceled; what is ready and what failed for good stay');
select throws_ok($$select public.retry_quick_catalog_row(pg_temp.team(), pg_temp.id(4,19), 1, pg_temp.owner())$$,
  '55000', 'WRONG_STATE', 'and it cannot be taken up again');
reset role;
set local "request.jwt.claim.sub" = '';
select isnt(pg_temp.set_state(19), 'preparing', 'its videos are not made for nobody');

-- 5. The jobs --------------------------------------------------------------------------------------
select ok(exists (select 1 from cron.job where jobname='soty-creation-videos-silent' and schedule='*/5 * * * *'
  and command='select private.close_silent_creation_videos()'), 'the rule runs every five minutes');
select ok(exists (select 1 from cron.job where jobname='soty-launch-videos-silent-week'
  and command='select private.stop_silent_launch_videos()'), 'the week of silence keeps its own job');

select * from finish();
rollback;
