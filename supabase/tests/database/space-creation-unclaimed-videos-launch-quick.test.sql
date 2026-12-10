begin;
select plan(15);

-- catalog-flow 2.2 (20261231939500): the same rule for a launch's and a quick catalog's videos.
-- This file belongs to that migration alone: if it is not applied (it reverses the decision of
-- 2026-12-07 written in 20261230670000), drop this file with it.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0939500-0000-4000-8000-000000000001','authenticated','authenticated','unclaimed-videos-lq-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0939500-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0939500-0000-4000-8000-000000000011','Unclaimed videos LQ R2','c0939500-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0939500-0000-4000-8000-000000000011','c0939500-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0939500-0000-4000-8000-000000000101','c0939500-0000-4000-8000-000000000011','Unclaimed videos LQ R2','folder');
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

create function pg_temp.sweep() returns integer language sql as $$
  select (private.settle_unclaimed_space_creation_videos()->>'closed')::integer $$;
create function pg_temp.aged(n int, p_age interval) returns void language sql as $$
  update private.space_catalog_variant_sets set created_at = clock_timestamp() - p_age where id = pg_temp.id(7,n);
  update private.space_catalog_variants set updated_at = clock_timestamp() - p_age where set_id = pg_temp.id(7,n) $$;

select is(private.unclaimed_creation_video_origins(), array['standalone','quick','launch']::text[],
  'launches and quick catalogs are under the rule as well');

-- 1. No computer does the member's background work ----------------------------------------------
select pg_temp.quick(1);    select pg_temp.aged(1, interval '2 hours');
select pg_temp.quick(2);    select pg_temp.aged(2, interval '20 minutes');
select pg_temp.quick(3);    select pg_temp.aged(3, interval '2 hours');
select pg_temp.run(3, 0, 1, 'running');
select pg_temp.launch(4);   select pg_temp.aged(4, interval '2 hours');
update public.team_launch_generations set state = 'accepted', safe_error_code = null where id = pg_temp.id(5,4);
select pg_temp.launch(5);   select pg_temp.aged(5, interval '20 minutes');
update public.team_launch_generations set state = 'accepted', safe_error_code = null where id = pg_temp.id(5,5);

select is(pg_temp.sweep(), 2, 'the quick catalog and the launch nothing can start are closed');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).error_code, 'failed:AGENT_REQUIRED', 'the row ends failed: no computer does the work');
select is((pg_temp.intent(1)).state||':'||pg_temp.set_state(1)||':'||pg_temp.closure(1),
  'canceled:canceled:quick:no_computer:AGENT_REQUIRED', 'its creation and set are closed');
select is((pg_temp.row(2)).state||':'||(pg_temp.intent(2)).state, 'pending:interrupted', 'within the hour the row still waits');
select is((pg_temp.row(3)).state||':'||(pg_temp.intent(3)).state, 'pending:interrupted', 'a row whose video a page is making goes on');
select is((pg_temp.generation(4)).state||':'||(pg_temp.generation(4)).safe_error_code||':'||coalesce((pg_temp.generation(4)).next_attempt_at::text,'never'),
  'interrupted:AGENT_REQUIRED:never', 'the launch stops and says no computer does the work');
select is((pg_temp.intent(4)).state||':'||pg_temp.set_state(4)||':'||pg_temp.closure(4),
  'interrupted:preparing:launch:no_computer:AGENT_REQUIRED', 'its reservation and set stay for a retry');
select is((pg_temp.generation(5)).state, 'accepted', 'within the hour the launch still waits');
select is(pg_temp.sweep(), 0, 'nothing is closed twice');

-- 2. Background work that has claimed nothing for a day -----------------------------------------
select public.service_transition_team_operation((select operation_id from private.space_catalog_variants where set_id=pg_temp.id(7,3) and ordinal=0),
  'failed', 'failed', 100, null, 'PROCESS_FAILED', false);
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at) values
 (pg_temp.team(),pg_temp.owner(),pg_temp.id(2,901),sha256('creation-closures-lq'::bytea),clock_timestamp()-interval '30 hours');
select pg_temp.quick(6);    select pg_temp.aged(6, interval '30 hours');
select pg_temp.launch(7);   select pg_temp.aged(7, interval '30 hours');
update public.team_launch_generations set state = 'accepted', safe_error_code = null where id = pg_temp.id(5,7);
select pg_temp.quick(8);    select pg_temp.aged(8, interval '5 hours');

select is(pg_temp.sweep(), 2, 'a day-old quick catalog and launch whose computer claimed nothing for a day are closed');
select is((pg_temp.row(6)).state||':'||(pg_temp.row(6)).error_code||':'||pg_temp.closure(6),
  'failed:AGENT_STALLED:quick:no_computer:AGENT_STALLED', 'the row says the computer stopped answering');
select is((pg_temp.generation(7)).safe_error_code||':'||pg_temp.closure(7), 'AGENT_REQUIRED:launch:no_computer:AGENT_STALLED',
  'the launch is told in a code its contract knows; the closure keeps the true one');
select is((pg_temp.row(8)).state, 'pending', 'a row younger than a day still waits for that computer');

-- 3. The week rule is as it was -----------------------------------------------------------------
select ok(exists (select 1 from cron.job where jobname='soty-launch-videos-silent-week'
  and command='select private.stop_silent_launch_videos()'), 'the week of silence keeps its own job');

select * from finish();
rollback;
