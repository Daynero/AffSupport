begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(4);

-- 20261231700000: a member acts on a pilot space's storage while the space's OWNER is a pilot
-- (private.require_space_actor), as private.team_workspace_allowed has judged since 20261229710000.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05319000-0000-4000-8000-000000000001','authenticated','authenticated','pilot-owner-1@test.invalid','{}','{}'),
 ('05319000-0000-4000-8000-000000000002','authenticated','authenticated','pilot-member-1@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05319000-0000-4000-8000-000000000001',1000000);
create temporary table seen(value jsonb);
insert into seen select public.service_create_r2_space('05319000-0000-4000-8000-000000000001','Pilot owner space','pilot-owner-space-0001');
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen $$;
update public.teams set storage_pilot=true where id=pg_temp.team();
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'05319000-0000-4000-8000-000000000002','editor') on conflict do nothing;
select lives_ok($$ select private.require_space_actor(pg_temp.team(),'05319000-0000-4000-8000-000000000002','upload') $$,
 'a member outside the pilot acts in a space whose owner is a pilot');
select lives_ok($$ select private.require_space_actor(pg_temp.team(),'05319000-0000-4000-8000-000000000001','upload') $$,
 'and so does the owner');
delete from public.storage_r2_pilots where user_id='05319000-0000-4000-8000-000000000001';
select throws_ok($$ select private.require_space_actor(pg_temp.team(),'05319000-0000-4000-8000-000000000002','upload') $$,
 '42501','R2_PILOT_REQUIRED','an owner out of the pilot closes it to the members');
select throws_ok($$ select private.require_space_actor(pg_temp.team(),'05319000-0000-4000-8000-000000000001','upload') $$,
 '42501','R2_PILOT_REQUIRED','and to the owner');
select * from finish();
rollback;
