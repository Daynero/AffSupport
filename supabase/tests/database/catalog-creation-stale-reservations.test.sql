begin;
select plan(32);

-- catalog-flow 2.2 (20261231937000): a creation abandoned in `reserved`, `planning` or `planned`
-- — which no recovery lane lists — is released once nobody has held or touched it for an hour and
-- nothing drives it any more: a standalone one, one whose launch is canceled or gone, one whose
-- quick-catalog row ended. A reservation that is held, fresh, past `planned`, or still driven by
-- a launch that can be retried or by a row being worked is left alone.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0937000-0000-4000-8000-000000000001','authenticated','authenticated','stale-reservations-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0937000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0937000-0000-4000-8000-000000000011','Stale reservations R2','c0937000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0937000-0000-4000-8000-000000000011','c0937000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0937000-0000-4000-8000-000000000101','c0937000-0000-4000-8000-000000000011','Stale reservations R2','folder');
update public.teams set storage_root_material_id='c0937000-0000-4000-8000-000000000101'
 where id='c0937000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0937000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0937000-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0937000-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0937000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0937000-0000-4000-8000-000000000011',
  'c0937000-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0937000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0937000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0937000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0937000-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0937000-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0937000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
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

create function pg_temp.sweep() returns integer language sql as $$
  select (private.close_stale_catalog_reservations()->>'closed')::integer $$;
-- A reservation with no set: creation n in p_state under p_key.
create function pg_temp.reservation(n int, p_key text, p_state text default 'reserved') returns uuid language plpgsql as $$
begin
  insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
  values (pg_temp.id(6,n),pg_temp.team(),pg_temp.video(n),pg_temp.owner(),p_key,'d'||n,'{}',1,'reserved');
  if p_state <> 'reserved' then
    update private.catalog_generation_intents set state = p_state where id = pg_temp.id(6,n);
  end if;
  return pg_temp.id(6,n);
end $$;
create function pg_temp.own(n int, p_state text default 'reserved') returns uuid language sql as $$
  select pg_temp.reservation(n, 'product-catalog:'||pg_temp.id(9,n)::text, p_state) $$;
-- Nobody has touched creation n for p_age; its lease, if it had one, lapsed p_lease ago.
create function pg_temp.idle(n int, p_age interval, p_lease interval default null) returns void language sql as $$
  update private.catalog_generation_intents
     set updated_at = clock_timestamp() - p_age,
         lease_owner = case when p_lease is null then null else gen_random_uuid() end,
         lease_expires_at = clock_timestamp() - p_lease
   where id = pg_temp.id(6,n) $$;
create function pg_temp.state(n int) returns text language sql as $$ select (pg_temp.intent(n)).state $$;

select ok(not has_function_privilege('authenticated', 'private.close_stale_catalog_reservations(integer,interval)', 'execute'),
  'the sweep is the server''s own');

-- 1. Standalone reservations -------------------------------------------------------------------
select pg_temp.own(1);                      select pg_temp.idle(1, interval '2 hours');
select pg_temp.own(2, 'planning');          select pg_temp.idle(2, interval '2 hours', interval '2 hours');
select pg_temp.own(3, 'planned');           select pg_temp.idle(3, interval '30 minutes');
select pg_temp.own(4, 'planned');           select pg_temp.idle(4, interval '2 hours', interval '-2 minutes');
select pg_temp.own(5);                      select pg_temp.idle(5, interval '2 hours', interval '10 minutes');
select pg_temp.own(6, 'interrupted');       select pg_temp.idle(6, interval '2 hours');
select pg_temp.own(7, 'create_started');    select pg_temp.idle(7, interval '2 hours');
-- Its set was admitted, then the worker died before saying it waits.
select pg_temp.standalone(8, 'planned');    select pg_temp.idle(8, interval '2 hours');
-- A Drive space's first videos have their own rule (20261226890000).
select pg_temp.own(9, 'planned');           select pg_temp.idle(9, interval '2 hours');
set local session_replication_role = replica;
insert into private.catalog_video_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_version,settings_snapshot,settings_digest,requested_count,product_count,recipe_revision,assignment_seed,assignment_version,state,executor_id,epoch)
 values (pg_temp.id(7,9),pg_temp.team(),pg_temp.owner(),pg_temp.id(6,9),pg_temp.video(9),'1','{}',repeat('b',64),1,4,1,repeat('c',64),1,'accepted',gen_random_uuid(),1);
set local session_replication_role = origin;

select is(pg_temp.sweep(), 3, 'the three abandoned reservations are released');
select is(pg_temp.state(1)||':'||(pg_temp.intent(1)).safe_error_code||':'||pg_temp.closure(1),
  'canceled:LEASE_EXPIRED:standalone:stale:LEASE_EXPIRED', 'a reservation nobody ever held again is released and says so');
select is(pg_temp.state(2)||':'||pg_temp.closure(2), 'canceled:standalone:stale:LEASE_EXPIRED', 'so is one whose lease lapsed two hours ago');
select ok((pg_temp.intent(1)).lease_expires_at is null and (pg_temp.intent(1)).next_attempt_at is null, 'nothing is left to resume');
select is(pg_temp.state(3), 'planned', 'a reservation touched within the hour is left alone');
select is(pg_temp.state(4), 'planned', 'so is one somebody holds now');
select is(pg_temp.state(5), 'reserved', 'and one held within the hour');
select is(pg_temp.state(6), 'interrupted', 'a creation that waits for its videos is not this sweep''s');
select is(pg_temp.state(7), 'create_started', 'nor one whose sheet has begun');
select is(pg_temp.state(8)||':'||pg_temp.set_state(8)||':'||pg_temp.closure(8), 'canceled:canceled:standalone:stale:LEASE_EXPIRED',
  'an abandoned reservation with a set is released with its set');
select is(pg_temp.state(9), 'planned', 'a Drive creation''s first videos are left to their own rule');
select lives_ok($$insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state)
  values (pg_temp.id(6,101),pg_temp.team(),pg_temp.video(1),pg_temp.owner(),'product-catalog:'||pg_temp.id(9,101)::text,'d101','{}',1,'reserved')$$,
  'the released reservation gave its variant number back');
select is(pg_temp.sweep(), 0, 'a released reservation is not released twice');
select is((private.close_stale_catalog_reservations(20, interval '20 minutes')->>'closed')::integer, 1, 'a shorter window, asked for, takes the younger one');
select is(pg_temp.state(3), 'canceled', 'which is then released');

-- 2. A launch's reservation --------------------------------------------------------------------
create function pg_temp.generation_state(n int, p_state text) returns void language plpgsql as $$
begin
  insert into public.team_launches(id,team_id,created_by,draft_config) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),'{}');
  insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
  values (pg_temp.id(4,n),pg_temp.team(),pg_temp.id(3,n),1,'generated','{"catalog":{"productCount":2}}','{"materialType":"video"}','https://offer.test/','https://offer.test/?s=1','{}',pg_temp.owner());
  insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state)
  values (pg_temp.id(5,n),pg_temp.team(),pg_temp.id(3,n),pg_temp.id(4,n),pg_temp.owner(),'launch-key-'||n,'digest','v1',p_state);
  perform pg_temp.reservation(n, 'launch:'||pg_temp.id(5,n)::text||':catalog');
  perform pg_temp.idle(n, interval '2 hours');
end $$;
select pg_temp.generation_state(10, 'canceled');
select pg_temp.generation_state(11, 'interrupted');
select pg_temp.generation_state(12, 'failed');
select pg_temp.generation_state(13, 'canceled_with_cleanup_pending');
-- A launch that is gone altogether.
select pg_temp.reservation(14, 'launch:'||pg_temp.id(5,14)::text||':catalog');
select pg_temp.idle(14, interval '2 hours');

select is(pg_temp.sweep(), 2, 'the reservations of a canceled and of a vanished launch are released');
select is(pg_temp.state(10)||':'||pg_temp.closure(10), 'canceled:launch:stale:PROCESS_CANCELED', 'a canceled launch''s reservation says it was canceled');
select is(pg_temp.state(14)||':'||pg_temp.closure(14), 'canceled:launch:stale:PROCESS_CANCELED', 'so does one whose launch is gone');
select is(pg_temp.state(11), 'reserved', 'a launch that can be retried keeps its reservation');
select is(pg_temp.state(12), 'reserved', 'a failed launch can be retried too');
select is(pg_temp.state(13), 'reserved', 'a launch still cleaning up is left to its cleanup');
select is((select state from public.team_launch_generations where id=pg_temp.id(5,10)), 'canceled', 'the launch itself is not touched');

-- 3. A quick catalog's reservation -------------------------------------------------------------
create function pg_temp.quick_row(n int, p_state text, p_code text default null, p_canceled boolean default false) returns void language plpgsql as $$
begin
  insert into private.quick_catalog_attempts(id,team_id,actor_id,attempt_key) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),pg_temp.id(4,n));
  insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state,error_code)
  values (pg_temp.id(3,n),pg_temp.team(),1,pg_temp.id(9,n),'{}',p_state,p_code);
  perform pg_temp.own(n, 'planned');
  perform pg_temp.idle(n, interval '2 hours');
  if p_canceled then
    update private.quick_catalog_rows set canceled_at = clock_timestamp() where attempt_id = pg_temp.id(3,n);
  end if;
end $$;
select pg_temp.quick_row(15, 'failed', 'RATE_LIMITED');
select pg_temp.quick_row(16, 'pending');
select pg_temp.quick_row(17, 'running');
select pg_temp.quick_row(18, 'canceled', null, true);

select is(pg_temp.sweep(), 2, 'the reservations of an ended and of a stopped row are released');
select is(pg_temp.state(15)||':'||pg_temp.closure(15), 'canceled:quick:stale:RATE_LIMITED', 'a failed row''s reservation carries the row''s own code');
select is(pg_temp.state(18)||':'||pg_temp.closure(18), 'canceled:quick:stale:PROCESS_CANCELED', 'a stopped row''s says it was canceled');
select is(pg_temp.state(16), 'planned', 'a row still waiting drives its own creation');
select is(pg_temp.state(17), 'planned', 'so does one being worked');
select is((select state||':'||error_code from private.quick_catalog_rows where attempt_id=pg_temp.id(3,15)), 'failed:RATE_LIMITED', 'the ended row keeps its code');

-- 4. Guards and the schedule -------------------------------------------------------------------
select throws_ok($$select private.close_stale_catalog_reservations(0)$$, 'INVALID_INPUT', 'an empty limit is refused');
select throws_ok($$select private.close_stale_catalog_reservations(20, interval '-1 second')$$, 'INVALID_INPUT', 'a negative window is refused');
select ok(exists (select 1 from cron.job where jobname='soty-catalog-creation-stale-reservations'
  and command='select private.close_stale_catalog_reservations()' and schedule='*/5 * * * *'), 'the sweep runs every five minutes');

select * from finish();
rollback;
