begin;
select plan(17);

-- 20270305110000 (bulk catalogs audit, О6): the space closes in the middle of a round, seven hours
-- pass, the sweepers run, the space is paid for — the schedule and the round are there.
-- Catalogs: 1 plain round, 2 round with a re-stitch request, 3 one-off round without a schedule,
-- 4 its round ended during the pause anyway, 5 a round nothing owns (the sweepers' own work).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c5305110-0000-4000-8000-000000000001','authenticated','authenticated','paused-round@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c5305110-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c5305110-0000-4000-8000-000000000011','Paused round','c5305110-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c5305110-0000-4000-8000-000000000011','c5305110-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c5305110-0000-4000-8000-000000000100','c5305110-0000-4000-8000-000000000011','Root','folder');
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('c5305110-0000-4000-8000-00000000030'||n)::uuid,'c5305110-0000-4000-8000-000000000011',repeat(n::text,64),10,'video/mp4',
  't/c5305110-0000-4000-8000-000000000011/o/'||repeat(n::text,64),'committed' from generate_series(1,5) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('c5305110-0000-4000-8000-00000000010'||n)::uuid,'c5305110-0000-4000-8000-000000000011','c5305110-0000-4000-8000-000000000100',
  'clip '||n,'file','video','video/mp4',('c5305110-0000-4000-8000-00000000030'||n)::uuid,10 from generate_series(1,5) n;
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,companion_of,companion_kind)
select ('c5305110-0000-4000-8000-00000000020'||n)::uuid,'c5305110-0000-4000-8000-000000000011','c5305110-0000-4000-8000-000000000100',
  'catalog '||n,'file','other','text/csv',('c5305110-0000-4000-8000-00000000010'||n)::uuid,'product_catalog' from generate_series(1,5) n;
insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by)
select ('c5305110-0000-4000-8000-00000000020'||n)::uuid,'c5305110-0000-4000-8000-000000000011',('c5305110-0000-4000-8000-00000000010'||n)::uuid,
  'https://offer.test/',3,'https://feeds.test/'||n||'.csv','https://videos.test/'||n,'{}','c5305110-0000-4000-8000-000000000001' from generate_series(1,5) n;

create function pg_temp.team() returns uuid language sql as $$ select 'c5305110-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c5305110-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.c(n integer) returns uuid language sql as $$ select ('c5305110-0000-4000-8000-00000000020'||n)::uuid $$;
create function pg_temp.a(n integer) returns uuid language sql as $$ select ('c5305110-0000-4000-8000-00000000040'||n)::uuid $$;
create function pg_temp.due() returns timestamptz language sql as $$ select date_trunc('hour',now())-interval '7 hours' $$;
create function pg_temp.result(n integer) returns text language sql as $$
  select result from public.team_catalog_update_attempts where attempt_id=pg_temp.a(n) $$;
create function pg_temp.item(n integer) returns text language sql as $$
  select coalesce(update_interval,'-')||':'||case when round_due_at is null then 'no round' when round_due_at=pg_temp.due() then 'its round' else 'another' end
    ||':'||case when tariff_pause_id is null then 'open' else 'paused' end
  from public.team_catalog_updater_items where catalog_material_id=pg_temp.c(n) $$;

insert into public.team_catalog_updaters(team_id) values (pg_temp.team()) on conflict do nothing;
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at,round_due_at)
select pg_temp.c(n),pg_temp.team(),case when n<>3 then '1d' end,case when n<>3 then now()+interval '1 day' end,pg_temp.due() from generate_series(1,4) n;
-- A one-off round belongs to the person signed in (private.recovery_attempt_actor).
select set_config('request.jwt.claim.sub',pg_temp.owner()::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.owner(),'role','authenticated')::text,true);
-- The rounds' own attempts, under known ids and seven hours old.
delete from public.team_catalog_update_attempts where team_id=pg_temp.team();
insert into public.team_catalog_update_attempts(attempt_id,catalog_material_id,team_id,round_due_at,trigger_kind,requested_by,started_at)
select pg_temp.a(n),pg_temp.c(n),pg_temp.team(),pg_temp.due(),case when n=3 then 'manual' else 'schedule' end,pg_temp.owner(),now()-interval '7 hours'
from generate_series(1,5) n;
insert into private.catalog_updater_variant_requests(request_id,team_id,actor_id,catalog_material_id,attempt_id,source_material_id,
  requested_count,product_count,profile_version,executor_id,settings_snapshot,provider_context,recipe_row_ids,child_request_ids,assignment_seed)
values (pg_temp.a(2),pg_temp.team(),pg_temp.owner(),pg_temp.c(2),pg_temp.a(2),'c5305110-0000-4000-8000-000000000102',
  1,3,1,pg_temp.owner(),'{}','{}','[]','[]',repeat('a',64));

-- The space closes in the middle of the rounds.
update public.storage_r2_pilots set removed_at=now() where user_id=pg_temp.owner();
select is(private.apply_tariff_pauses(pg_temp.team()), 1, 'the space is paused');
select is(pg_temp.item(1), '-:no round:paused', 'the pause takes the round off its catalog');
select ok(private.catalog_round_paused_by_tariff(pg_temp.c(1),pg_temp.due()), 'and remembers it');
select ok(not private.catalog_round_paused_by_tariff(pg_temp.c(1),pg_temp.due()-interval '1 day'), 'that round only');

-- Seven hours in, every sweeper.
select public.service_sweep_catalog_updater_rounds(50);
select private.settle_catalog_round_limits(100);
select private.settle_catalog_stuck_shapes(100);
select private.close_stalled_catalog_rounds(50);
select is(pg_temp.result(1), 'running', 'a paused attempt is not swept');
select is(pg_temp.result(2), 'running', 'nor the one with a re-stitch');
select ok((select canceled_at is null from private.catalog_updater_variant_requests where request_id=pg_temp.a(2)), 'whose request stays');
select is(pg_temp.result(3), 'running', 'nor a one-off one');
select is(pg_temp.result(5), 'cancelled', 'a round nothing owns is still swept');
select ok(not exists (select 1 from private.vady_check_catalog_attempt_stuck() v where v.subject_key='attempt:'||pg_temp.a(1)::text),
 'and nobody is told a paused one is stuck');
-- One round ends during the pause all the same (the pauses of before this migration).
update public.team_catalog_update_attempts set result='cancelled',ended_at=now() where attempt_id=pg_temp.a(4);

-- Payment.
update public.storage_r2_pilots set removed_at=null where user_id=pg_temp.owner();
select lives_ok('select private.restore_tariff_catalog_schedules(pg_temp.team())', 'the space is paid for');
select is(pg_temp.item(1), '1d:its round:open', 'the schedule is back with its round');
select is(pg_temp.item(2), '1d:its round:open', 'and the re-stitched one');
select is(pg_temp.item(3), '-:its round:open', 'a one-off round goes on without a schedule');
select is(pg_temp.item(4), '1d:no round:open', 'an ended round costs the schedule nothing');
select ok((select bool_and(next_run_at<=clock_timestamp()) from public.team_catalog_updater_items
  where catalog_material_id in (pg_temp.c(1),pg_temp.c(4))), 'the schedules are due at once');
select ok(not has_function_privilege('authenticated','private.catalog_round_paused_by_tariff(uuid,timestamptz)','execute'), 'the predicate is the server''s own');

select * from finish();
rollback;
