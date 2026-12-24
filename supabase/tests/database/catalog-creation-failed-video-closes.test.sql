begin;
select plan(55);

-- catalog-flow 2.2 (20261231935000, 20261231936000): a creation of an R2 space whose re-stitched
-- variation used its three runs is closed at once with the code that run failed with — the
-- person's own Stop for a standalone creation, the row `failed` for a quick catalog, the
-- generation stopped for a launch. A creation still being made, one somebody holds, one that has
-- its catalog, and an update round's set are left alone.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0935000-0000-4000-8000-000000000001','authenticated','authenticated','creation-closures-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0935000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0935000-0000-4000-8000-000000000011','Creation closures R2','c0935000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0935000-0000-4000-8000-000000000011','c0935000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0935000-0000-4000-8000-000000000101','c0935000-0000-4000-8000-000000000011','Creation closures R2','folder');
update public.teams set storage_root_material_id='c0935000-0000-4000-8000-000000000101'
 where id='c0935000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0935000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0935000-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0935000-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0935000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0935000-0000-4000-8000-000000000011',
  'c0935000-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0935000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0935000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0935000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0935000-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0935000-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0935000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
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

select ok(not has_function_privilege('authenticated', 'private.close_catalog_creation(uuid,text,text)', 'execute')
  and not has_function_privilege('authenticated', 'private.close_failed_space_creation_videos(integer)', 'execute')
  and not has_table_privilege('authenticated', 'private.creation_closures', 'select')
  and not has_table_privilege('authenticated', 'public.analytics_catalog_creation_closures', 'select'),
  'closing a creation and its record are the server''s own');
select ok(private.task_cleanup_coverage_verified(), 'the record keeps the cleanup inventory whole');

-- 1. Creations that are still being made ------------------------------------------------------
select pg_temp.standalone(1);
select pg_temp.run(1, 0, 2, 'failed', 'STITCH_TOOL_FAILED');
select is(private.space_catalog_variant_state((select v from private.space_catalog_variants v where set_id=pg_temp.id(7,1) and ordinal=0)),
  'pending', 'a variation with a run left waits for it');
select pg_temp.standalone(2);
select pg_temp.run(2, 0, 3, 'running');
select pg_temp.standalone(3);
select is(pg_temp.sweep(), 0, 'a creation with a run left, one being run and one not begun are not closed');
select is((pg_temp.intent(1)).state||':'||pg_temp.set_state(1), 'interrupted:preparing', 'the one with a run left goes on');
select is((pg_temp.intent(2)).state||':'||pg_temp.set_state(2), 'interrupted:preparing', 'the one on its third run goes on');
select is((pg_temp.intent(3)).state||':'||pg_temp.set_state(3), 'interrupted:preparing', 'the one not begun goes on');
select is((select count(*)::integer from private.creation_closures where team_id = pg_temp.team()), 0, 'and nothing is recorded as closed');

-- 2. A standalone creation: the third run failed ------------------------------------------------
select pg_temp.standalone(4);
select pg_temp.run(4, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
select pg_temp.run(4, 1, 1, 'running');
select is(pg_temp.read(4)->>'state'||':'||(pg_temp.read(4)->>'variantsFailed'), 'unknown:true',
  'before the sweep the dialog is only told a variation used its runs');
-- The same shape, held by a worker right now.
select pg_temp.standalone(5);
select pg_temp.run(5, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
update private.catalog_generation_intents set lease_owner = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '2 minutes'
 where id = pg_temp.id(6,5);
-- The same shape, its catalog already made.
select pg_temp.standalone(6);
select pg_temp.run(6, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
update private.catalog_generation_intents set state = 'registered', result = '{"outcome":"created"}' where id = pg_temp.id(6,6);
-- The same shape, its sheet being made.
select pg_temp.standalone(7, 'create_started');
select pg_temp.run(7, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
-- A variation that used its runs and left no code.
select pg_temp.standalone(8);
update private.space_catalog_variants set attempt = 3 where set_id = pg_temp.id(7,8) and ordinal = 1;
-- An update round's set is the round's.
select pg_temp.standalone(9);
select pg_temp.run(9, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
update private.space_catalog_variant_sets set catalog_intent_id = null, round_catalog_id = pg_temp.video(20), round_segment = 0
 where id = pg_temp.id(7,9);

select is(pg_temp.sweep(), 2, 'the two closable creations are closed in one pass');
select is((pg_temp.intent(4)).state||':'||(pg_temp.intent(4)).safe_error_code, 'canceled:STITCH_AUDIO_MISMATCH',
  'the creation is closed with the code its video failed with');
select is(pg_temp.set_state(4), 'canceled', 'its set is canceled');
select is((select o.state from public.team_operations o join private.space_catalog_variants v on v.operation_id=o.id
  where v.set_id=pg_temp.id(7,4) and v.ordinal=1), 'canceled', 'the run still being made is stopped');
select is(pg_temp.closure(4), 'standalone:video_failed:STITCH_AUDIO_MISMATCH', 'the closure says whose, why and the code');
select is(pg_temp.read(4)->>'state'||':'||(pg_temp.read(4)->>'cancelCode'), 'canceled:STITCH_AUDIO_MISMATCH',
  'the dialog is told the creation stopped and why');
select ok(not (pg_temp.read(4) ? 'variantsFailed'), 'and no longer asked to cancel it');
select is((select origin||':'||reason||':'||code||':'||intent_state from public.analytics_catalog_creation_closures
  where intent_id=pg_temp.id(6,4)), 'standalone:video_failed:STITCH_AUDIO_MISMATCH:canceled', 'analytics reads the closure');
select is((pg_temp.intent(8)).state||':'||(pg_temp.intent(8)).safe_error_code||':'||pg_temp.closure(8),
  'canceled:PROCESS_FAILED:standalone:video_failed:PROCESS_FAILED', 'a failure that left no code is closed as PROCESS_FAILED');
select is((pg_temp.intent(5)).state||':'||pg_temp.set_state(5), 'interrupted:preparing', 'a creation a worker holds is left to it');
select is((pg_temp.intent(6)).state||':'||pg_temp.set_state(6), 'registered:canceled', 'a creation that has its catalog stays registered, its open set closed with it');
select is((pg_temp.intent(7)).state||':'||pg_temp.set_state(7), 'create_started:preparing', 'nor one whose sheet is being made');
select is(pg_temp.set_state(9), 'preparing', 'an update round''s set is not this sweep''s');
select ok(not (pg_temp.read(5) ? 'cancelCode'), 'a creation not closed carries no cancel code');
select is(pg_temp.sweep(), 0, 'a closed creation is not closed twice');
update private.catalog_generation_intents set lease_expires_at = clock_timestamp() - interval '1 second' where id = pg_temp.id(6,5);
select is(pg_temp.sweep(), 1, 'once the worker lets go, its creation is closed too');
select is((pg_temp.intent(5)).state||':'||pg_temp.closure(5), 'canceled:standalone:video_failed:STITCH_AUDIO_MISMATCH', 'with the same code');
-- The reservation is free again: the same video can be given the same variant number.
select lives_ok($$insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
  values (pg_temp.id(6,104),pg_temp.team(),pg_temp.video(4),pg_temp.owner(),'product-catalog:'||pg_temp.id(9,104)::text,'d104','{}',1,'reserved')$$,
  'the closed creation gave its variant number back');

-- 3. A quick catalog ---------------------------------------------------------------------------
select pg_temp.quick(10);
select pg_temp.run(10, 0, 3, 'failed', 'STORAGE_QUOTA_EXCEEDED');
-- The worker met the failed variation first.
select pg_temp.quick(11, 'failed', 'PROCESS_FAILED');
select pg_temp.run(11, 1, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
-- The person stopped the row.
select pg_temp.quick(12, 'canceled');
update private.quick_catalog_rows set canceled_at = clock_timestamp() where attempt_id = pg_temp.id(3,12);
select pg_temp.run(12, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
-- A row whose video is still being made.
select pg_temp.quick(13);
select pg_temp.run(13, 0, 1, 'running');

select is(pg_temp.sweep(), 3, 'the quick catalogs with a failed variation are closed, the stopped one too');
select is((pg_temp.row(10)).state||':'||(pg_temp.row(10)).error_code, 'failed:STORAGE_QUOTA_EXCEEDED',
  'the waiting row ends failed with the video''s code');
select is((pg_temp.intent(10)).state||':'||pg_temp.set_state(10)||':'||pg_temp.closure(10),
  'canceled:canceled:quick:video_failed:STORAGE_QUOTA_EXCEEDED', 'its creation and set are closed');
select is(private.quick_catalog_receipt(pg_temp.id(3,10))#>>'{rows,0,errorCode}', 'STORAGE_QUOTA_EXCEEDED', 'the page reads that code');
select is((pg_temp.row(11)).state||':'||(pg_temp.row(11)).error_code, 'failed:STITCH_AUDIO_MISMATCH',
  'a row the worker ended as «could not process» now says why');
select is((pg_temp.intent(11)).state, 'canceled', 'and its creation no longer stands open');
select is((pg_temp.row(12)).state||':'||coalesce((pg_temp.row(12)).error_code,'-')||':'||(pg_temp.intent(12)).state,
  'canceled:-:canceled', 'a row the person stopped stays canceled; its dead creation is closed (20261231997200)');
select is((pg_temp.row(13)).state||':'||(pg_temp.intent(13)).state||':'||pg_temp.set_state(13),
  'pending:interrupted:preparing', 'a row whose video is being made goes on waiting');

-- 4. A launch ----------------------------------------------------------------------------------
select pg_temp.launch(14);
select pg_temp.run(14, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
select pg_temp.launch(15);
select pg_temp.run(15, 0, 3, 'failed', 'STORAGE_QUOTA_EXCEEDED');
-- A worker holds this one.
select pg_temp.launch(16);
select pg_temp.run(16, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
update public.team_launch_generations set state = 'running', lease_owner = 'worker', lease_expires_at = clock_timestamp() + interval '2 minutes'
 where id = pg_temp.id(5,16);
-- This one already stopped for its own reason.
select pg_temp.launch(17);
select pg_temp.run(17, 0, 3, 'failed', 'STITCH_AUDIO_MISMATCH');
update public.team_launch_generations set safe_error_code = 'SOURCE_CHANGED', next_attempt_at = null where id = pg_temp.id(5,17);
-- This one waits for videos that are still being made.
select pg_temp.launch(18);
select pg_temp.run(18, 0, 1, 'running');

update public.team_launch_generations set next_attempt_at = clock_timestamp() - interval '1 second' where id = pg_temp.id(5,14);
select ok(exists (select 1 from jsonb_array_elements(public.service_list_launch_catalog_recovery(10)) e
  where e->>'generationId' = pg_temp.id(5,14)::text), 'before the sweep recovery takes the waiting launch again and again');
select is(pg_temp.sweep(), 2, 'the two waiting launches with a failed variation are stopped');
select is((pg_temp.generation(14)).state||':'||(pg_temp.generation(14)).safe_error_code||':'||(pg_temp.generation(14)).retryable
  ||':'||coalesce((pg_temp.generation(14)).next_attempt_at::text,'never'),
  'interrupted:STITCH_AUDIO_MISMATCH:false:never', 'the generation stops with the video''s code and is not relisted');
select ok(not exists (select 1 from jsonb_array_elements(public.service_list_launch_catalog_recovery(10)) e
  where e->>'generationId' = pg_temp.id(5,14)::text), 'recovery no longer takes it');
select is((pg_temp.intent(14)).state||':'||pg_temp.set_state(14), 'interrupted:preparing',
  'its reservation and set stay: a retry reuses them');
select is(pg_temp.closure(14), 'launch:video_failed:STITCH_AUDIO_MISMATCH', 'the closure is recorded');
select ok(exists (select 1 from public.team_launch_signals where launch_id = pg_temp.id(3,14)), 'and the launch''s page is signalled');
select is((pg_temp.generation(15)).safe_error_code||':'||pg_temp.closure(15), 'PROCESS_FAILED:launch:video_failed:STORAGE_QUOTA_EXCEEDED',
  'a code the launch contract cannot carry is told in its words; the closure keeps the true one');
select is((pg_temp.generation(16)).state||':'||coalesce((pg_temp.generation(16)).safe_error_code,'-'), 'running:PROCESS_RESULT_UNCERTAIN',
  'a generation a worker holds is left to it');
select is((pg_temp.generation(17)).safe_error_code, 'SOURCE_CHANGED', 'a generation stopped for its own reason keeps it');
select is((pg_temp.generation(18)).state||':'||(pg_temp.generation(18)).safe_error_code, 'interrupted:PROCESS_RESULT_UNCERTAIN',
  'a launch whose videos are being made goes on waiting');
select is(pg_temp.sweep(), 0, 'a stopped launch is not stopped again');
-- The person retries: the generation is accepted again with the same reservation and set.
update public.team_launch_generations set state = 'accepted', stage = 'preparing', safe_error_code = null, next_attempt_at = clock_timestamp()
 where id = pg_temp.id(5,14);
select is(pg_temp.sweep(), 1, 'a retried launch whose variation is still failed is stopped again');
select is((pg_temp.generation(14)).state||':'||(pg_temp.generation(14)).safe_error_code, 'interrupted:STITCH_AUDIO_MISMATCH', 'with the same code');

-- 5. The codes a launch may be told ------------------------------------------------------------
select is(private.launch_creation_stop_code('RESTITCH_SCREEN_FETCH_FAILED')||':'||private.launch_creation_stop_code('AGENT_STALLED')
  ||':'||private.launch_creation_stop_code('AGENT_REQUIRED')||':'||private.launch_creation_stop_code('SOMETHING_NEW'),
  'RESTITCH_SCREEN_FETCH_FAILED:AGENT_REQUIRED:AGENT_REQUIRED:PROCESS_FAILED', 'only codes the launch contract knows reach a generation');

-- 6. Guards and the schedule -------------------------------------------------------------------
select throws_ok($$select private.close_failed_space_creation_videos(0)$$, 'INVALID_INPUT', 'an empty limit is refused');
select throws_ok($$select private.close_catalog_creation(pg_temp.id(6,1), 'because', 'PROCESS_FAILED')$$, 'INVALID_INPUT', 'an unknown reason is refused');
select is(private.close_catalog_creation(gen_random_uuid(), 'video_failed', 'PROCESS_FAILED'), 'skipped', 'a creation that is not there is skipped');
select is(private.close_catalog_creation(pg_temp.id(6,6), 'video_failed', 'PROCESS_FAILED'), 'skipped', 'so is one that has its catalog, asked directly');
select ok(exists (select 1 from cron.job where jobname='soty-catalog-creation-failed-videos'
  and command='select private.close_failed_space_creation_videos()' and schedule='* * * * *'), 'the sweep runs every minute');

select * from finish();
rollback;
