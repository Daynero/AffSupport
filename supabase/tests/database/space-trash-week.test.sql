begin;
select plan(16);
-- 20270221100000: what was overdue on the day of the repair gets seven more days. Here the repair is
-- long past, so the clock works as on any other day.
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '400 days' $$;

-- 20270101300000: the trash of an R2 space keeps things for seven days (Drive: untouched), and a
-- deletion may skip the trash (service_delete_space_materials_for_good).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05786000-0000-4000-8000-000000000001','authenticated','authenticated','week-owner@test.invalid','{}','{}'),
 ('05786000-0000-4000-8000-000000000002','authenticated','authenticated','week-viewer@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05786000-0000-4000-8000-000000000001',100000);

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns uuid language sql as $$ select (value#>>'{}')::uuid from seen where label=p_label $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05786000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.viewer() returns uuid language sql as $$ select '05786000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint) returns uuid language plpgsql as $$
declare a jsonb;
begin
  a := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object('teamId',pg_temp.team(),'parentMaterialId',pg_temp.root(),
    'name','File '||p_key||'.png','contentType','image/png','bytes',p_bytes::text,'contentId',p_content,'ingress','explorer',
    'idempotencyKey','week-key-'||p_key||'-0000000','category','image','classificationSource','mime','fileExtension','png'));
  perform public.service_attach_space_upload((a->>'uploadId')::uuid, pg_temp.owner(), 'r2-'||p_key);
  perform public.service_mark_space_upload_completing((a->>'uploadId')::uuid, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return (public.service_complete_space_upload((a->>'uploadId')::uuid, pg_temp.team(), pg_temp.owner(), '{}'::jsonb)->>'id')::uuid;
end $$;
create function pg_temp.trash(p_id uuid) returns jsonb language sql as $$
  select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(), jsonb_build_object('action','trash','materialIds',jsonb_build_array(p_id))) $$;
create function pg_temp.forever(p_actor uuid, p_ids uuid[]) returns jsonb language sql as $$
  select public.service_delete_space_materials_for_good(p_actor, pg_temp.team(), jsonb_build_object('action','trash','materialIds',to_jsonb(p_ids))) $$;
create function pg_temp.alive(p_id uuid) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=p_id), 'gone') $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Week space','week-space-key-00001');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.viewer(),'viewer');

-- 1. Seven days ---------------------------------------------------------------------------------
insert into seen select 'old', to_jsonb(pg_temp.upload('old', repeat('1',64), 100));
insert into seen select 'young', to_jsonb(pg_temp.upload('young', repeat('2',64), 100));
select pg_temp.trash(pg_temp.v('old'));
select pg_temp.trash(pg_temp.v('young'));
update public.team_materials set trashed_at=now()-interval '8 days' where id=pg_temp.v('old');
update public.team_materials set trashed_at=now()-interval '6 days' where id=pg_temp.v('young');
select ok(private.space_storage_sweeper_has_work(), 'a trash past seven days is work for the sweeper');
select is(public.service_expire_space_trash(200), 1, 'one root older than seven days goes');
select is(pg_temp.alive(pg_temp.v('old')), 'gone', 'the older one is deleted for good');
select is(pg_temp.alive(pg_temp.v('young')), 'trashed', 'the younger one stays in the trash');
select is((select p.reason||':'||p.state from public.space_object_purges p join public.space_objects o on o.id=p.object_id
  where o.team_id=pg_temp.team() and o.content_id=repeat('1',64)), 'trash_expired:due', 'its object is queued for the sweeper');
update public.team_materials set trashed_at=now()-interval '7 days 1 minute' where id=pg_temp.v('young');
select is(public.service_expire_space_trash(200), 1, 'a day later it goes too');

-- A Drive space's trash is not touched, however old.
insert into public.teams(id,name,owner_id) values ('05786000-0000-4000-8000-000000000011','Week Drive','05786000-0000-4000-8000-000000000001');
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('05786000-0000-4000-8000-000000000021','05786000-0000-4000-8000-000000000001','week-drive','week-owner@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('05786000-0000-4000-8000-000000000031','05786000-0000-4000-8000-000000000011','05786000-0000-4000-8000-000000000021','week-root','Root','my_drive','connected',now());
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,lifecycle,trashed_at) values
 ('05786000-0000-4000-8000-000000000111','05786000-0000-4000-8000-000000000011','05786000-0000-4000-8000-000000000031','week-clip','week-root','Clip.mp4','file','video','video/mp4','trashed',now()-interval '40 days');
select is(public.service_expire_space_trash(200), 0, 'nothing in a Drive space expires');
select is(pg_temp.alive('05786000-0000-4000-8000-000000000111'), 'trashed', 'the Drive row stays');

-- 2. Past the trash ---------------------------------------------------------------------------------
insert into seen select 'a', to_jsonb(pg_temp.upload('a', repeat('3',64), 100));
insert into seen select 'b', to_jsonb(pg_temp.upload('b', repeat('4',64), 100));
select throws_ok($$select pg_temp.forever(pg_temp.viewer(), array[pg_temp.v('a')])$$, '42501', 'PERMISSION_DENIED', 'a viewer cannot delete for good');
select is(pg_temp.alive(pg_temp.v('a')), 'active', 'and nothing changed');
select is((pg_temp.forever(pg_temp.owner(), array[pg_temp.v('a')])->>'deleted'), '1', 'deleted for good in one step');
select is(pg_temp.alive(pg_temp.v('a')), 'gone', 'the row does not wait in the trash');
select is((select p.reason||':'||p.state from public.space_object_purges p join public.space_objects o on o.id=p.object_id
  where o.team_id=pg_temp.team() and o.content_id=repeat('3',64)), 'trash_emptied:due', 'its object is queued for the sweeper at once');
select throws_ok($$select public.service_delete_space_materials_for_good(pg_temp.owner(), '05786000-0000-4000-8000-000000000011', '{"action":"trash","materialIds":["05786000-0000-4000-8000-000000000111"]}'::jsonb)$$,
 '22023', 'INVALID_INPUT', 'a Drive space is refused');
-- The ordinary way still goes to the trash.
select pg_temp.trash(pg_temp.v('b'));
select is(pg_temp.alive(pg_temp.v('b')), 'trashed', 'without it a deletion lands in the trash as before');
select throws_ok($$select public.service_delete_space_materials_for_good(pg_temp.owner(), pg_temp.team(), jsonb_build_object('action','restore','materialIds',jsonb_build_array(pg_temp.v('b'))))$$,
 '22023', 'INVALID_INPUT', 'only the trash action may skip the trash');

select * from finish();
rollback;
