begin;
select plan(29);

-- Vady bf7d77e6 (20270128600000): a creation whose re-stitched video found no room in the space
-- says so (STORAGE_QUOTA_EXCEEDED) on its row, its creation and its closure, though the page had
-- canceled the run without a code; and Vady does not count a full space as Soty's failure.
-- Every other end keeps its own code.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0128600-0000-4000-8000-000000000001','authenticated','authenticated','no-room-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0128600-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0128600-0000-4000-8000-000000000011','No room R2','c0128600-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0128600-0000-4000-8000-000000000011','c0128600-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0128600-0000-4000-8000-000000000101','c0128600-0000-4000-8000-000000000011','No room R2','folder');
update public.teams set storage_root_material_id='c0128600-0000-4000-8000-000000000101'
 where id='c0128600-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0128600-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0128600-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0128600-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0128600-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0128600-0000-4000-8000-000000000011',
  'c0128600-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0128600-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0128600-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0128600-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0128600-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0128600-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0128600-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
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
  values (pg_temp.id(4,n),pg_temp.team(),pg_temp.id(3,n),1,'generated','{"method":"catalog","catalog":{"productCount":2,"catalogVideoProtocolVersion":"1"}}','{"materialType":"video"}','https://offer.test/','https://offer.test/?s=1','{}',pg_temp.owner());
  insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state,stage,safe_error_code,next_attempt_at)
  values (pg_temp.id(5,n),pg_temp.team(),pg_temp.id(3,n),pg_temp.id(4,n),pg_temp.owner(),'launch-key-'||n,'digest','v1',
    'interrupted','catalog_planning','PROCESS_RESULT_UNCERTAIN',clock_timestamp()+interval '15 seconds');
  return pg_temp.creation(n, 'launch:'||pg_temp.id(5,n)::text||':catalog');
end $$;
create function pg_temp.generation(n int) returns public.team_launch_generations language sql as $$
  select * from public.team_launch_generations where id = pg_temp.id(5,n) $$;
create function pg_temp.sweep() returns integer language sql as $$
  select (private.close_failed_space_creation_videos()->>'closed')::integer $$;

-- The run as it stood on production: the agent declared the size, the space refused it for room
-- (service_admit_space_upload answers `quota`, the journal keeps it), the page canceled the run.
create function pg_temp.refused(n int, p_index int, p_attempt int, p_bytes bigint) returns uuid
language plpgsql as $$
declare v_op uuid; v_answer jsonb;
begin
  v_op := pg_temp.run(n, p_index, p_attempt, 'running');
  perform public.service_set_team_operation_intent(v_op, pg_temp.owner(), 'out.mp4', 'video/mp4', p_bytes, null, null, 'restitch', 2);
  v_answer := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', 'out '||n||'.mp4', 'contentType', 'video/mp4',
    'bytes', p_bytes::text, 'contentId', lpad(to_hex(1000*n+p_index),64,'0'), 'sha256', null, 'ingress', 'agent_output',
    'idempotencyKey', 'process_output_'||v_op::text,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  if v_answer->>'kind' = 'quota' then
    perform public.service_write_space_storage_journal(gen_random_uuid(), 1, 'admit', 'rejected', 'STORAGE_QUOTA_EXCEEDED',
      p_bytes, pg_temp.team(), 'agent_output', 'agent/1.8.5+114');
  end if;
  perform public.service_transition_team_operation(v_op, 'canceled', 'canceled', 100, null, null, false);
  return v_op;
end $$;
create function pg_temp.worker_ends(n int, p_code text default 'PROCESS_FAILED') returns text language plpgsql as $$
declare v_owner uuid := gen_random_uuid();
begin
  update private.quick_catalog_rows set state='running', lease_owner=v_owner, lease_until=clock_timestamp()+interval '2 minutes', claims=1
   where attempt_id=pg_temp.id(3,n);
  perform public.service_settle_quick_catalog_row(pg_temp.id(3,n), 1, v_owner, p_code, false);
  return (pg_temp.row(n)).state||':'||(pg_temp.row(n)).error_code;
end $$;
create function pg_temp.reported() returns text language sql as $$
  select coalesce(string_agg(c.cause_key, ',' order by c.cause_key), '-')
  from private.vady_check_catalog_creation_failed() c where c.team_id = pg_temp.team() $$;

create function pg_temp.reported_creation(n int) returns text language sql as $$
  select coalesce(string_agg(c.cause_key, ',' order by c.cause_key), '-')
  from private.vady_check_catalog_creation_failed() c
  where c.team_id = pg_temp.team() and c.evidence->'ids' ? pg_temp.id(6,n)::text $$;
create function pg_temp.checkpoint(n int, p_code text) returns void language sql as $$
  update private.catalog_generation_intents
     set checkpoint=checkpoint||jsonb_build_object('videoPreparationPending',false,'variantsFailed',true,'safeErrorCode',p_code),
         next_attempt_at=clock_timestamp()+interval '30 seconds'
   where id=pg_temp.id(6,n) $$;

select ok(not has_function_privilege('authenticated', 'private.space_variant_run_out_of_room(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.space_creation_out_of_room(uuid)', 'execute'),
  'why a run was refused is the server''s own');

-- 1. Production, 2026-12-26: three runs refused for room, each canceled by the page ----------------
select pg_temp.quick(1);
select pg_temp.refused(1, 0, 1, 60000001);
select pg_temp.refused(1, 0, 2, 60000002);
select ok(not private.space_creation_out_of_room(pg_temp.id(6,1)), 'a creation with a run left is not out of room yet');
select pg_temp.refused(1, 0, 3, 60000003);
select is((select state||':'||coalesce(error_code,'-') from public.team_operations o
  join private.space_catalog_variants v on v.operation_id=o.id where v.set_id=pg_temp.id(7,1) and v.ordinal=0),
  'canceled:-', 'the run itself says nothing, as on production');
select is(pg_temp.worker_ends(1), 'failed:STORAGE_QUOTA_EXCEEDED', 'the row says at once that there is no room');
select is(private.quick_catalog_receipt(pg_temp.id(3,1))#>>'{rows,0,errorCode}', 'STORAGE_QUOTA_EXCEEDED', 'and so reads the page');
select pg_temp.checkpoint(1, 'PROCESS_FAILED');
select is((pg_temp.intent(1)).checkpoint->>'safeErrorCode', 'STORAGE_QUOTA_EXCEEDED', 'the creation is parked with the same code');
select is((pg_temp.intent(1)).next_attempt_at, 'infinity'::timestamptz, 'and is not taken up again by itself');
update private.catalog_generation_intents set next_attempt_at=clock_timestamp()+interval '30 seconds' where id=pg_temp.id(6,1);
select is((pg_temp.intent(1)).next_attempt_at, 'infinity'::timestamptz, 'nor after a later write');
select is(pg_temp.reported(), '-', 'Vady reports nothing: a full space is the person''s to free');
select is(pg_temp.sweep(), 1, 'the sweep closes the creation');
select is((pg_temp.intent(1)).state||':'||(pg_temp.intent(1)).safe_error_code||':'||pg_temp.closure(1),
  'canceled:STORAGE_QUOTA_EXCEEDED:quick:video_failed:STORAGE_QUOTA_EXCEEDED', 'with the true code');
select is((pg_temp.row(1)).error_code, 'STORAGE_QUOTA_EXCEEDED', 'the row keeps it');
select is(pg_temp.reported(), '-', 'and Vady still reports nothing');

-- 2. The dialog's creation, with no row: the sweep alone -------------------------------------------
select pg_temp.standalone(2);
select pg_temp.refused(2, 1, 3, 60000004);
select is(pg_temp.sweep(), 1, 'a creation of the dialog is closed too');
select is(pg_temp.read(2)->>'cancelCode', 'STORAGE_QUOTA_EXCEEDED', 'and the dialog is told there is no room');

-- 3. What is not a full space keeps its own word ---------------------------------------------------
-- Refused once, let in on a later try, then ended otherwise.
select pg_temp.quick(3);
insert into private.space_storage_journal(operation_id,attempt,stage,outcome,code,bytes,team_id,ingress,client,occurred_at)
 values (gen_random_uuid(),1,'admit','rejected','STORAGE_QUOTA_EXCEEDED',1234,pg_temp.team(),'agent_output','agent/1.8.5+114',clock_timestamp()+interval '1 second');
select pg_temp.refused(3, 0, 3, 1234);
select is(pg_temp.worker_ends(3), 'failed:PROCESS_FAILED', 'a run that was let in did not end for want of room');
-- The space did refuse other files for room, not this run's.
select pg_temp.quick(4);
select pg_temp.run(4, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
select is(pg_temp.worker_ends(4), 'failed:PROCESS_FAILED', 'a run without a refusal of its own keeps the worker''s word');
select ok(pg_temp.reported() like '%quick_row_failed:process_failed%', 'and Vady still reports a real failure');
select is(pg_temp.sweep(), 2, 'both are closed');
select is((pg_temp.row(4)).error_code, 'STITCH_AUDIO_MISMATCH', 'with the code the run failed with');
select is(pg_temp.closure(3), 'quick:video_failed:PROCESS_FAILED', 'or PROCESS_FAILED when it left none');
-- A variation that has a code of its own.
select pg_temp.quick(5);
select pg_temp.refused(5, 0, 3, 60000005);
update private.space_catalog_variants set failure_code='RESTITCH_SCREEN_UNSUPPORTED' where set_id=pg_temp.id(7,5) and ordinal=0;
select is(pg_temp.worker_ends(5), 'failed:PROCESS_FAILED', 'a variation''s own code is not covered up');
select is(pg_temp.sweep(), 1, 'its creation is closed');
select is((pg_temp.row(5)).error_code, 'RESTITCH_SCREEN_UNSUPPORTED', 'with that code');


-- 4. A launch: its generation keeps the word its contract knows, the closure and Vady the true one --
select pg_temp.launch(6);
select pg_temp.refused(6, 0, 3, 60000006);
select pg_temp.checkpoint(6, 'PROCESS_FAILED');
select is(pg_temp.sweep(), 1, 'a launch short of room is stopped');
select is((pg_temp.generation(6)).safe_error_code||':'||pg_temp.closure(6), 'PROCESS_FAILED:launch:video_failed:STORAGE_QUOTA_EXCEEDED',
  'its closure says there was no room');
select is((pg_temp.intent(6)).state||':'||pg_temp.reported_creation(6), 'interrupted:-', 'and Vady does not report its standing creation');

-- 5. The park of a creation whose variation did not end for want of room ---------------------------
select pg_temp.standalone(7);
select pg_temp.run(7, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
select pg_temp.checkpoint(7, 'STORAGE_QUOTA_EXCEEDED');
select ok((pg_temp.intent(7)).next_attempt_at < 'infinity'::timestamptz, 'another step short of room is tried again');
select pg_temp.checkpoint(7, 'PROCESS_FAILED');
select is((pg_temp.intent(7)).next_attempt_at||':'||((pg_temp.intent(7)).checkpoint->>'safeErrorCode'), 'infinity:PROCESS_FAILED',
  'a failed variation parks as before');

select * from finish();
rollback;
