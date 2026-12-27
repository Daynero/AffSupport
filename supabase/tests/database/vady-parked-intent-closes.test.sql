begin;
select plan(14);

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

-- Vady 2026-12-12: an intent parked by the variantsFailed checkpoint (next_attempt_at = infinity,
-- 20261231997000) is still closed by the failed-video sweep: the person's Stop semantics, after
-- which «Повторити» starts a fresh creation with a new request key and a new set.
select pg_temp.standalone(1);
select pg_temp.run(1, 0, 3, 'failed', 'STITCH_TOOL_FAILED');
select pg_temp.run(1, 1, 3, 'failed', 'STITCH_TOOL_FAILED');
update private.catalog_generation_intents
   set checkpoint = checkpoint || '{"videoPreparationPending":false,"variantsFailed":true,"safeErrorCode":"PROCESS_FAILED"}',
       next_attempt_at = now() + interval '30 seconds'
 where id = pg_temp.id(6,1);
select is((pg_temp.intent(1)).next_attempt_at, 'infinity'::timestamptz, 'the failed checkpoint parks the intent');
select ok(pg_temp.sweep() >= 1, 'the sweep still takes a parked intent');
select is((pg_temp.intent(1)).state||':'||pg_temp.set_state(1), 'canceled:canceled', 'its set and creation are closed (nothing deleted)');
select is(pg_temp.closure(1), 'standalone:video_failed:STITCH_TOOL_FAILED', 'with the code the run failed with');
select is((select count(*)::integer from private.catalog_generation_intents where team_id=pg_temp.team() and state='canceled'),1,'one canceled creation');

-- A quick creation whose attempt the person stopped (prod 9a4ed457): closed, its row left canceled.
select pg_temp.quick(2);
select pg_temp.run(2, 0, 3, 'failed', 'STITCH_TOOL_FAILED');
select pg_temp.run(2, 1, 3, 'failed', 'STITCH_TOOL_FAILED');
update private.quick_catalog_attempts set canceled_at = now() where id = pg_temp.id(3,2);
update private.quick_catalog_rows set state = 'canceled' where attempt_id = pg_temp.id(3,2);
-- A stopped quick creation with a live lease is left alone.
select pg_temp.quick(3);
select pg_temp.run(3, 0, 3, 'failed', 'STITCH_TOOL_FAILED');
select pg_temp.run(3, 1, 3, 'failed', 'STITCH_TOOL_FAILED');
update private.quick_catalog_attempts set canceled_at = now() where id = pg_temp.id(3,3);
update private.quick_catalog_rows set state = 'canceled' where attempt_id = pg_temp.id(3,3);
update private.catalog_generation_intents set lease_owner = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '2 minutes' where id = pg_temp.id(6,3);
select ok(private.close_failed_space_creation_videos(100) is not null, 'the sweep runs over the stopped quick creations');
select is((pg_temp.intent(2)).state||':'||pg_temp.set_state(2), 'canceled:canceled', 'stopped quick creation: set and creation closed');
select is((pg_temp.row(2)).state, 'canceled', 'its row stays canceled, not failed');
select is((pg_temp.intent(3)).state||':'||pg_temp.set_state(3), 'interrupted:preparing', 'a held one is left alone');
select is(pg_temp.closure(2), 'quick:video_failed:STITCH_TOOL_FAILED', 'recorded as closed for the failed video');

-- Vady 2026-12-13 (bf7d77e6, 20270102100000): a row that had already failed keeps the moment it
-- failed when a later sweep closes its creation — otherwise a days-old failure reads as a new one.
select pg_temp.quick(4, 'failed', 'PROCESS_FAILED');
select pg_temp.run(4, 0, 3, 'failed', 'STITCH_TOOL_FAILED');
select pg_temp.run(4, 1, 3, 'failed', 'STITCH_TOOL_FAILED');
update private.quick_catalog_attempts set canceled_at = now() - interval '3 days' where id = pg_temp.id(3,4);
update private.quick_catalog_rows set updated_at = now() - interval '3 days' where attempt_id = pg_temp.id(3,4);
select ok(private.close_failed_space_creation_videos(100) is not null, 'the sweep runs over an already failed row');
select is((pg_temp.intent(4)).state||':'||pg_temp.set_state(4), 'canceled:canceled', 'its set and creation are closed');
select is((pg_temp.row(4)).state||':'||(pg_temp.row(4)).error_code, 'failed:STITCH_TOOL_FAILED', 'the row learns the code the video failed with');
select is((pg_temp.row(4)).updated_at, now() - interval '3 days', 'and keeps the moment it failed');

select * from finish();
rollback;
