begin;
select plan(5);

-- A cancelled video set says when it was cancelled (20261231934600). The statements that cancel
-- a set left `updated_at` at the set's creation, so audits read «cancelled at birth».
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0934600-0000-4000-8000-000000000001','authenticated','authenticated','set-cancel-time@test.invalid','{}','{}');
insert into public.teams(id,name,owner_id) values
 ('c0934600-0000-4000-8000-000000000011','Set cancel time','c0934600-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0934600-0000-4000-8000-000000000011','c0934600-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0934600-0000-4000-8000-000000000021','c0934600-0000-4000-8000-000000000001','set-cancel-time','set-cancel-time@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0934600-0000-4000-8000-000000000031','c0934600-0000-4000-8000-000000000011','c0934600-0000-4000-8000-000000000021','cancel-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0934600-0000-4000-8000-000000000011') on conflict (team_id) do nothing;

create temporary table made(name text primary key,set_id uuid not null);
-- A catalog with a round, and the round's video set made an hour ago that nothing has touched
-- since. The set goes in as a restored row would: its own triggers are not part of this test.
create function pg_temp.set_of(p_name text) returns void language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();new_set uuid:=gen_random_uuid();round uuid;
 born constant timestamptz:=clock_timestamp()-interval '1 hour';
 team constant uuid:='c0934600-0000-4000-8000-000000000011';
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,team,'c0934600-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1',repeat('a',32),'active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0934600-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',3,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at)
  values(sheet,team,clock_timestamp(),clock_timestamp());
 select a.attempt_id into round from public.team_catalog_update_attempts a where a.catalog_material_id=sheet and a.result='running';
 set local session_replication_role=replica;
 insert into private.catalog_video_sets(id,team_id,actor_id,catalog_material_id,update_attempt_id,source_material_id,source_version,settings_snapshot,settings_digest,
   requested_count,product_count,recipe_revision,assignment_seed,assignment_version,state,created_at,updated_at)
 values(new_set,team,'c0934600-0000-4000-8000-000000000001',sheet,round,video,'1','{}',repeat('a',64),2,3,1,repeat('b',64),1,'accepted',born,born);
 set local session_replication_role=origin;
 insert into made(name,set_id) values(p_name,new_set);
end $$;
select pg_temp.set_of('round-cancel');
select pg_temp.set_of('asked');
select pg_temp.set_of('other-step');

select ok((select bool_and(s.updated_at=s.created_at) from private.catalog_video_sets s where s.id in (select set_id from made)),'a set nobody claimed has the update time of its creation');

-- The round's own cancel (the video deadline, a person's stop).
select private.cancel_catalog_round_sets((select set_id from made where name='round-cancel'));
select is((select s.state from private.catalog_video_sets s where s.id=(select set_id from made where name='round-cancel')),'canceled','the round''s cancel cancels the set');
select ok((select s.updated_at>clock_timestamp()-interval '1 minute' and s.created_at<clock_timestamp()-interval '59 minutes' from private.catalog_video_sets s where s.id=(select set_id from made where name='round-cancel')),'and the set says when: now, not at its creation');

-- The same UPDATE written out in the functions around it.
update private.catalog_video_sets set state='cancel_requested',revision=revision+1 where id=(select set_id from made where name='asked');
select ok((select s.updated_at>clock_timestamp()-interval '1 minute' from private.catalog_video_sets s where s.id=(select set_id from made where name='asked')),'a cancel that is only asked for is stamped too');

-- Any other step leaves the time to its statement.
update private.catalog_video_sets set state='preparing',revision=revision+1 where id=(select set_id from made where name='other-step');
select ok((select s.updated_at=s.created_at from private.catalog_video_sets s where s.id=(select set_id from made where name='other-step')),'another step is not stamped: its statement sets the time itself');

select * from finish();
rollback;
