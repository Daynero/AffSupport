begin;
select plan(10);
-- Production 1.8.2 click test (2026-12-09): a launch deleted with the bin still opened by its
-- address. get_launch now refuses a deleted launch with NOT_FOUND. (20261231860000)
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1860000-0000-4000-8000-000000000001','authenticated','authenticated','archived-owner@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c1860000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c1860000-0000-4000-8000-000000000011','Archived launch fixture','c1860000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000001','admin') on conflict do nothing;
-- Two launches with a result each: 101 stays, 102 is deleted.
create function pg_temp.launch(n integer) returns void language plpgsql as $$
declare launch uuid:=('c1860000-0000-4000-8000-00000000010'||n)::uuid;revision uuid:=('c1860000-0000-4000-8000-00000000020'||n)::uuid;
begin
 insert into public.team_launches(id,team_id,created_by,draft_config) values(launch,'c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000001','{"originalUrl":"https://offer.example.invalid/"}');
 insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
  values(revision,'c1860000-0000-4000-8000-000000000011',launch,1,'generated','{"method":"other"}','{"materialType":"video"}',
   'https://offer.example.invalid/','https://offer.example.invalid/?s=1','{}','c1860000-0000-4000-8000-000000000001');
 update public.team_launches set active_revision_id=revision where id=launch;
end $$;
select pg_temp.launch(1);select pg_temp.launch(2);

select set_config('request.jwt.claim.sub','c1860000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"c1860000-0000-4000-8000-000000000001","role":"authenticated"}',true);

select is(public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000102')->>'id',
  'c1860000-0000-4000-8000-000000000102','a launch reads before it is deleted');
select lives_ok($$select public.archive_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000102',
  (select aggregate_version::text from public.team_launches where id='c1860000-0000-4000-8000-000000000102'),'archived-not-found-1',false)$$,
  'the bin deletes it with one call');
select ok((select archived_at is not null from public.team_launches where id='c1860000-0000-4000-8000-000000000102'),
  'the delete is written at once');

select throws_ok($$select public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000102')$$,
  'P0002','NOT_FOUND','a deleted launch does not open by its address');
select throws_ok($$select public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000102','c1860000-0000-4000-8000-000000000202')$$,
  'P0002','NOT_FOUND','nor does one of its results');
select throws_ok($$select public.archive_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000102','2','archived-not-found-2',false)$$,
  'P0002','NOT_FOUND','a second delete is told it is gone, as before');

select is(public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000101')->>'id',
  'c1860000-0000-4000-8000-000000000101','a launch that is not deleted reads as before');
select is(public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000101')->'activeRevision'->>'id',
  'c1860000-0000-4000-8000-000000000201','with its result');
select is(public.get_launch('c1860000-0000-4000-8000-000000000011','c1860000-0000-4000-8000-000000000101','c1860000-0000-4000-8000-000000000201')->'activeRevision'->>'id',
  'c1860000-0000-4000-8000-000000000201','and a chosen result of it too');

select is((select (length(d)-length(replace(d,'20261231860000','')))/14
  from (select pg_get_functiondef('private.get_launch_pre_assignment(uuid,uuid,uuid)'::regprocedure) d) x),1,
  'the patched seam is marked once');

select * from finish();
rollback;
