begin;
select plan(26);

-- catalog-flow 2.3 (20261231938000): a quick-catalog row that stops to wait is counted, and one
-- that has waited two hours with nothing being made for it ends failed. A wait for its videos or
-- their computer is not bounded here: the week rule (20261230670000) owns that one.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0938000-0000-4000-8000-000000000001','authenticated','authenticated','idle-wait-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0938000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0938000-0000-4000-8000-000000000011','Idle wait R2','c0938000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0938000-0000-4000-8000-000000000011','c0938000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0938000-0000-4000-8000-000000000101','c0938000-0000-4000-8000-000000000011','Idle wait R2','folder');
update public.teams set storage_root_material_id='c0938000-0000-4000-8000-000000000101'
 where id='c0938000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0938000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0938000-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0938000-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0938000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0938000-0000-4000-8000-000000000011',
  'c0938000-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0938000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0938000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0938000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0938000-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0938000-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0938000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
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

-- A quick-catalog row (attempt id(3,n), one row) the worker p_owner holds.
create function pg_temp.owner_id() returns uuid language sql as $$ select 'c0938000-0000-4000-8000-00000000f001'::uuid $$;
create function pg_temp.held(n int) returns void language plpgsql as $$
begin
  if not exists (select 1 from private.quick_catalog_attempts where id = pg_temp.id(3,n)) then
    insert into private.quick_catalog_attempts(id,team_id,actor_id,attempt_key) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),pg_temp.id(4,n));
    insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request) values (pg_temp.id(3,n),pg_temp.team(),1,pg_temp.id(9,n),'{}');
  end if;
  -- What service_claim_quick_catalog_rows leaves.
  update private.quick_catalog_rows set state = 'running', claims = claims + 1, lease_owner = pg_temp.owner_id(),
    lease_until = clock_timestamp() + interval '90 seconds', updated_at = clock_timestamp()
   where attempt_id = pg_temp.id(3,n);
end $$;
create function pg_temp.yield(n int, p_release boolean default false) returns boolean language sql as $$
  select public.service_settle_quick_catalog_row(pg_temp.id(3,n), 1, pg_temp.owner_id(), null, true, true, p_release) $$;
create function pg_temp.idle_for(n int, p_age interval) returns void language sql as $$
  update private.quick_catalog_rows set idle_since = clock_timestamp() - p_age where attempt_id = pg_temp.id(3,n) $$;

select is(private.quick_catalog_idle_limit(), interval '2 hours', 'a row may wait on nothing for two hours');

-- 1. A wait with nothing being made for the row ------------------------------------------------
select pg_temp.held(1);
select ok(pg_temp.yield(1, true), 'a row that stops to wait is settled');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).claims||':'||(pg_temp.row(1)).yields, 'pending:0:1',
  'it waits without spending a claim, and the wait is counted');
select ok((pg_temp.row(1)).idle_since is not null, 'the first such wait starts its clock');
select pg_temp.idle_for(1, interval '90 minutes');
select pg_temp.held(1);
select ok(pg_temp.yield(1), 'within the limit it may wait again');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).yields, 'pending:2', 'and stays pending');
select ok((pg_temp.row(1)).idle_since < clock_timestamp() - interval '89 minutes', 'the clock is not restarted by another wait');
select pg_temp.idle_for(1, interval '3 hours');
select pg_temp.held(1);
select ok(pg_temp.yield(1), 'past the limit the wait is settled as well');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).error_code||':'||(pg_temp.row(1)).yields, 'failed:LAUNCH_RESULT_UNCERTAIN:3',
  'the row ends failed with the code the claims bound uses');
select ok((pg_temp.row(1)).lease_owner is null and (pg_temp.row(1)).lease_until is null, 'and gives its lease back');
select is(private.quick_catalog_receipt(pg_temp.id(3,1))#>>'{rows,0,state}'||':'||(private.quick_catalog_receipt(pg_temp.id(3,1))#>>'{rows,0,errorCode}'),
  'failed:LAUNCH_RESULT_UNCERTAIN', 'the page reads the ended row');
select ok(not pg_temp.yield(1), 'a row that ended is not settled again');

-- 2. A wait for its videos is not this limit's --------------------------------------------------
select pg_temp.held(2);
select pg_temp.creation(2, 'product-catalog:'||pg_temp.id(9,2)::text);
select ok(private.request_videos_computer(pg_temp.team(), pg_temp.owner(), 'product-catalog:'||pg_temp.id(9,2)::text) is not null,
  'its variations wait for a computer');
select pg_temp.idle_for(2, interval '3 hours');
select ok(pg_temp.yield(2), 'a row whose videos wait for a computer is settled');
select is((pg_temp.row(2)).state||':'||(pg_temp.row(2)).yields, 'pending:1', 'and goes on waiting, however long nothing else moved');
select ok((pg_temp.row(2)).idle_since is null, 'a wait for videos clears the clock');
-- The week rule is the bound of that wait, and is as it was.
select ok(exists (select 1 from cron.job where jobname='soty-launch-videos-silent-week'
  and command='select private.stop_silent_launch_videos()'), 'the week of silence keeps its own job');
-- Its set is closed (a failed variation, the person's Stop): nothing is being made any more.
update private.space_catalog_variant_sets set state = 'canceled' where id = pg_temp.id(7,2);
select pg_temp.held(2);
select ok(pg_temp.yield(2), 'once nothing is being made the wait counts again');
select ok((pg_temp.row(2)).idle_since is not null and (pg_temp.row(2)).state = 'pending', 'from that moment');

-- 3. What does not wait is as it was ------------------------------------------------------------
select pg_temp.held(3);
select ok(public.service_settle_quick_catalog_row(pg_temp.id(3,3), 1, pg_temp.owner_id(), 'RATE_LIMITED', true, false, false), 'a failed pass worth a retry is settled');
select is((pg_temp.row(3)).state||':'||(pg_temp.row(3)).claims||':'||(pg_temp.row(3)).yields||':'||(pg_temp.row(3)).error_code,
  'pending:1:0:RATE_LIMITED', 'it spends its claim and counts no wait');
update private.quick_catalog_rows set claims = 23 where attempt_id = pg_temp.id(3,3);
select pg_temp.held(3);
select ok(public.service_settle_quick_catalog_row(pg_temp.id(3,3), 1, pg_temp.owner_id(), 'RATE_LIMITED', true, false, false), 'the twenty-fourth claim is settled');
select is((pg_temp.row(3)).state||':'||(pg_temp.row(3)).error_code, 'failed:RATE_LIMITED', 'and ends the row, as before');
select pg_temp.held(4);
update private.quick_catalog_rows set canceled_at = clock_timestamp() where attempt_id = pg_temp.id(3,4);
select pg_temp.idle_for(4, interval '3 hours');
select ok(pg_temp.yield(4), 'a stopped row that waits is settled');
select is((pg_temp.row(4)).state||':'||coalesce((pg_temp.row(4)).error_code,'-'), 'canceled:-', 'as canceled, not as failed');
select pg_temp.held(5);
select throws_ok($$select public.service_settle_quick_catalog_row(pg_temp.id(3,5), 1, pg_temp.owner_id(), 'NOT_A_CODE', true, true, false)$$,
  'INVALID_INPUT', 'a code nobody knows is still refused');

select * from finish();
rollback;
