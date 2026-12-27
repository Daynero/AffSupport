begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(6);

-- 20270320160000 changed the body of public.restore_space: the trash of a space that comes back gets the days
-- it was away, and what a person threw away in the folder on their computer is found by that very time. A later
-- `create or replace` made of an older body would drop that without an error, so the living function is judged
-- here by what it does.
select to_regclass('private.space_folder_trashed') is null as no_folder \gset
\if :no_folder
select skip('a database without the migrations of the folder', 6);
\else

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0720000-0000-4000-8000-000000000001','authenticated','authenticated','folder-back@test.invalid','{}','{}');
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0720000-0000-4000-8000-000000000011','Folder','c0720000-0000-4000-8000-000000000001','r2',false);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0720000-0000-4000-8000-000000000011','c0720000-0000-4000-8000-000000000001','admin');
insert into public.space_tariffs(owner_email,owner_id,team_id,plan_code,extra_seats,ends_on) values
 ('folder-back@test.invalid','c0720000-0000-4000-8000-000000000001','c0720000-0000-4000-8000-000000000011',
  'lead',20,current_date + 30);
insert into public.team_materials(id,team_id,name,kind) values
 ('c0720000-0000-4000-8000-000000000020','c0720000-0000-4000-8000-000000000011','Folder','folder');
update public.teams set storage_root_material_id = 'c0720000-0000-4000-8000-000000000020'
 where id = 'c0720000-0000-4000-8000-000000000011';
insert into public.team_materials(id,team_id,parent_folder_id,name,kind) values
 ('c0720000-0000-4000-8000-000000000021','c0720000-0000-4000-8000-000000000011',
  'c0720000-0000-4000-8000-000000000020','Thrown away','folder');
select public.service_space_folder_enable('c0720000-0000-4000-8000-000000000011', true);

-- What waits for the commit of a request happens between two requests.
create function pg_temp.commit_point() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.mounted(p_token text) returns text language sql as $$
  select public.service_space_folder_mount('c0720000-0000-4000-8000-000000000001',
    'c0720000-0000-4000-8000-000000000011', 'pgtap-computer', repeat('e', 64), p_token) ->> 'kind';
$$;
select pg_temp.commit_point();

select is(pg_temp.mounted(repeat('1', 64)), 'ok', 'the space is a folder on a computer');
select is((
  select public.service_space_folder_trash(repeat('1', 64), repeat('e', 64), 'c0720000-0000-4000-8000-000000000031',
    s.epoch, 'c0720000-0000-4000-8000-000000000041', jsonb_build_array(jsonb_build_object(
      'id', 'c0720000-0000-4000-8000-000000000021', 'seen', s.seq))) ->> 'kind'
    from private.space_folder_streams s where s.team_id = 'c0720000-0000-4000-8000-000000000011'),
  'ok', 'a folder is thrown away there');
select pg_temp.commit_point();

-- Its owner deletes the space, and three days go by.
select set_config('request.jwt.claims',
  '{"sub":"c0720000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select ok from public.delete_space('c0720000-0000-4000-8000-000000000011');
select pg_temp.commit_point();
update private.space_removals
   set removed_at = removed_at - interval '3 days', purge_after = purge_after - interval '3 days'
 where team_ref = 'c0720000-0000-4000-8000-000000000011';
update public.team_materials set trashed_at = trashed_at - interval '3 days'
 where id = 'c0720000-0000-4000-8000-000000000021';
update private.space_folder_trashed set trashed_at = trashed_at - interval '3 days'
 where team_id = 'c0720000-0000-4000-8000-000000000011';

select results_eq(
  $$select ok, workspace_open from public.restore_space('c0720000-0000-4000-8000-000000000011')$$,
  $$values (true, true)$$, 'the space comes back open');
select pg_temp.commit_point();
select set_config('request.jwt.claims', '', true);
select ok((
  select x.trashed_at = t.trashed_at and x.trashed_at > now() - interval '1 day'
    from public.team_materials x
    join private.space_folder_trashed t on t.team_id = x.team_id and t.material_id = x.id
   where x.id = 'c0720000-0000-4000-8000-000000000021'),
  'the folder in the trash and the memory of who threw it away get the same days');

-- The deletion has closed the folder on the computer; the person opens it again and takes the gesture back.
select is(pg_temp.mounted(repeat('2', 64)) || ', ' || (
  public.service_space_folder_restore(repeat('2', 64), repeat('e', 64), 'c0720000-0000-4000-8000-000000000032',
    null, 'c0720000-0000-4000-8000-000000000041') ->> 'kind'), 'ok, ok', 'the computer takes it back');
select is((select lifecycle::text from public.team_materials where id = 'c0720000-0000-4000-8000-000000000021'),
  'active', 'and the folder is there again');

\endif
select * from finish();
rollback;
