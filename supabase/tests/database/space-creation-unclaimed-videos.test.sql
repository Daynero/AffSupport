begin;
select plan(24);

-- catalog-flow 2.2 (20261231939000): first videos of an R2 space's creation that no computer ever
-- took are stopped on the terms a Drive space has (20261226890000): an hour without any
-- background work (AGENT_REQUIRED), a day of it claiming nothing (AGENT_STALLED). A creation
-- somebody began, a fresh one, one that has its catalog and an update round's set are left alone.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0939000-0000-4000-8000-000000000001','authenticated','authenticated','unclaimed-videos-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c0939000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0939000-0000-4000-8000-000000000011','Unclaimed videos R2','c0939000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0939000-0000-4000-8000-000000000011','c0939000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c0939000-0000-4000-8000-000000000101','c0939000-0000-4000-8000-000000000011','Unclaimed videos R2','folder');
update public.teams set storage_root_material_id='c0939000-0000-4000-8000-000000000101'
 where id='c0939000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c0939000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'c0939000-0000-4000-8000-000000000011',
  lpad(to_hex(n),64,'0'),1000*n,'video/mp4','t/c0939000-0000-4000-8000-000000000011/o/'||lpad(to_hex(n),64,'0'),'committed'
from generate_series(1,20) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c0939000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'c0939000-0000-4000-8000-000000000011',
  'c0939000-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('c0939000-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,20) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c0939000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c0939000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select 'c0939000-0000-4000-8000-000000000101'::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$
  select ('c0939000-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$
  select ('c0939000-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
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
-- The set of creation n was made p_age ago.
create function pg_temp.aged(n int, p_age interval) returns void language sql as $$
  update private.space_catalog_variant_sets set created_at = clock_timestamp() - p_age where id = pg_temp.id(7,n);
  update private.space_catalog_variants set updated_at = clock_timestamp() - p_age where set_id = pg_temp.id(7,n) $$;
create function pg_temp.state(n int) returns text language sql as $$
  select (pg_temp.intent(n)).state||':'||pg_temp.set_state(n) $$;

select ok(not has_function_privilege('authenticated', 'private.settle_unclaimed_space_creation_videos(integer)', 'execute'),
  'the sweep is the server''s own');

-- 1. No computer does the member's background work ----------------------------------------------
select pg_temp.standalone(1);  select pg_temp.aged(1, interval '2 hours');
select pg_temp.standalone(2);  select pg_temp.aged(2, interval '20 minutes');
-- One of its variations was begun on an open page.
select pg_temp.standalone(3);  select pg_temp.aged(3, interval '2 hours');
select pg_temp.run(3, 0, 1, 'running');
-- A variation that was handed out and never begun still counts as taken.
select pg_temp.standalone(4);  select pg_temp.aged(4, interval '2 hours');
update private.space_catalog_variants set unstarted_handouts = 1 where set_id = pg_temp.id(7,4) and ordinal = 0;
-- Its catalog is already made: nothing makes its variations any more, so its open set was closed as it
-- registered (20270323100000), and this sweep has nothing to do there.
select pg_temp.standalone(5);  select pg_temp.aged(5, interval '2 hours');
update private.catalog_generation_intents set state = 'registered', result = '{"outcome":"created"}' where id = pg_temp.id(6,5);
-- An update round's set is the round's.
select pg_temp.standalone(6);  select pg_temp.aged(6, interval '2 hours');
update private.space_catalog_variant_sets set catalog_intent_id = null, round_catalog_id = pg_temp.video(20), round_segment = 0
 where id = pg_temp.id(7,6);

select is(pg_temp.read(1)->>'waitReason', 'AGENT_REQUIRED', 'before the sweep the dialog says nothing is making the variations');
select is(pg_temp.sweep(), 1, 'only the creation nothing can start is closed');
select is(pg_temp.state(1)||':'||(pg_temp.intent(1)).safe_error_code||':'||pg_temp.closure(1),
  'canceled:canceled:AGENT_REQUIRED:standalone:no_computer:AGENT_REQUIRED', 'after an hour without any background work it is closed and says why');
select is(pg_temp.read(1)->>'state'||':'||(pg_temp.read(1)->>'cancelCode'), 'canceled:AGENT_REQUIRED', 'the dialog is told why it stopped');
select is(pg_temp.state(2), 'interrupted:preparing', 'within the hour it still waits');
select is(pg_temp.state(3), 'interrupted:preparing', 'a creation a page is making is left to it');
select is(pg_temp.state(4), 'interrupted:preparing', 'so is one that was handed out');
select is(pg_temp.state(5), 'registered:canceled', 'a creation that has its catalog stays registered, its open set closed with it');
select is(pg_temp.set_state(6), 'preparing', 'an update round''s set is not this sweep''s');
select is(pg_temp.sweep(), 0, 'a closed creation is not closed twice');

-- 2. The member's background work exists -------------------------------------------------------
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at,last_probe_at) values
 (pg_temp.team(),pg_temp.owner(),pg_temp.id(2,901),sha256('creation-closures'::bytea),clock_timestamp()-interval '2 hours',clock_timestamp()-interval '2 hours');
select pg_temp.standalone(7);  select pg_temp.aged(7, interval '2 hours');
select pg_temp.standalone(8);  select pg_temp.aged(8, interval '30 hours');
select is(pg_temp.read(7)->>'waitReason', null, 'with background work set up the dialog names no missing computer');
select is(pg_temp.sweep(), 0, 'a computer that claimed something today is waited for');
update private.team_recovery_delegations set last_claim_at = clock_timestamp() - interval '30 hours' where installation_id = pg_temp.id(2,901);
select is(pg_temp.sweep(), 0, 'a computer still busy with the member''s other videos is not gone');
select public.service_transition_team_operation((select operation_id from private.space_catalog_variants where set_id=pg_temp.id(7,3) and ordinal=0),
  'failed', 'failed', 100, null, 'PROCESS_FAILED', false);
select is(pg_temp.sweep(), 1, 'a day without a single claim and nothing in hand: the day-old creation is closed');
select is(pg_temp.state(8)||':'||pg_temp.closure(8), 'canceled:canceled:standalone:no_computer:AGENT_STALLED', 'as a computer that stopped answering');
select is(pg_temp.read(8)->>'cancelCode', 'AGENT_STALLED', 'which the dialog is told');
select is(pg_temp.state(7), 'interrupted:preparing', 'a creation younger than a day still waits for that computer');
-- Its background work is revoked: it has none.
update private.team_recovery_delegations set revoked_at = clock_timestamp() where installation_id = pg_temp.id(2,901);
select is(pg_temp.sweep(), 1, 'background work that was revoked is no computer');
select is(pg_temp.state(7)||':'||pg_temp.closure(7), 'canceled:canceled:standalone:no_computer:AGENT_REQUIRED', 'and the creation is closed as having none');

-- 3. Guards and the schedule -------------------------------------------------------------------
select throws_ok($$select private.settle_unclaimed_space_creation_videos(0)$$, 'INVALID_INPUT', 'an empty limit is refused');
select ok('standalone' = any (private.unclaimed_creation_video_origins()), 'standalone creations are under the rule');
select ok(exists (select 1 from cron.job where jobname='soty-space-creation-unclaimed-videos'
  and command='select private.settle_unclaimed_space_creation_videos()' and schedule='*/5 * * * *'), 'the sweep runs every five minutes');
-- The Drive rule this one mirrors is as it was.
select ok(exists (select 1 from cron.job where jobname='soty-catalog-unclaimed-first-videos'
  and command='select private.settle_catalog_unclaimed_initial_sets()'), 'the Drive rule keeps its own job');

select * from finish();
rollback;
