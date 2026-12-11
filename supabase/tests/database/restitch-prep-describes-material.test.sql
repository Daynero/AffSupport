begin;
select plan(12);
-- catalog-flow (2026-12-10): a preparation record whose profile was read from a file of another
-- size than its material is not kept, whoever writes it. An agent before 1.8.2 handed back a
-- neighbour's findings when two re-stitches ran at once; the version was the run's own.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05945000-0000-4000-8000-000000000001','authenticated','authenticated','prep-identity@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('05945000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05945000-0000-4000-8000-000000000011','Identity R2','05945000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05945000-0000-4000-8000-000000000011','05945000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05945000-0000-4000-8000-000000000101','05945000-0000-4000-8000-000000000011','Identity R2','folder');
update public.teams set storage_root_material_id='05945000-0000-4000-8000-000000000101'
 where id='05945000-0000-4000-8000-000000000011';

-- Two videos of one space: «TR 95» (46 687 054 bytes) and its neighbour «TR 94» (38 061 956).
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('05945000-0000-4000-8000-000000000201','05945000-0000-4000-8000-000000000011',repeat('a',64),46687054,
  'video/mp4','t/05945000-0000-4000-8000-000000000011/o/'||repeat('a',64)),
 ('05945000-0000-4000-8000-000000000202','05945000-0000-4000-8000-000000000011',repeat('b',64),38061956,
  'video/mp4','t/05945000-0000-4000-8000-000000000011/o/'||repeat('b',64));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,size_bytes,space_object_id) values
 ('05945000-0000-4000-8000-000000000111','05945000-0000-4000-8000-000000000011',
  '05945000-0000-4000-8000-000000000101','TR 95.mp4','file','video','video/mp4',46687054,
  '05945000-0000-4000-8000-000000000201'),
 ('05945000-0000-4000-8000-000000000112','05945000-0000-4000-8000-000000000011',
  '05945000-0000-4000-8000-000000000101','TR 94.mp4','file','video','video/mp4',38061956,
  '05945000-0000-4000-8000-000000000202');
insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce,finished_at) values
 ('05945000-0000-4000-8000-000000000301','05945000-0000-4000-8000-000000000011','05945000-0000-4000-8000-000000000001','process','succeeded','05945000-0000-4000-8000-000000000111','prep-identity-1','prep-identity-nonce-1',now());


-- A Drive space: one video whose size the index knows, and one it does not (nothing to compare).
-- An admin account stands in for a paid space: private.can asks for workspace access first.
insert into public.admin_users(user_id) values('05945000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('05945000-0000-4000-8000-000000000012','Identity Drive','05945000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('05945000-0000-4000-8000-000000000012','05945000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('05945000-0000-4000-8000-000000000021','05945000-0000-4000-8000-000000000001','prep-identity','prep-identity@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('05945000-0000-4000-8000-000000000031','05945000-0000-4000-8000-000000000012','05945000-0000-4000-8000-000000000021','identity-root','Identity root','my_drive','connected',now());
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,mime_type,drive_version,size_bytes) values
 ('05945000-0000-4000-8000-000000000121','05945000-0000-4000-8000-000000000012','05945000-0000-4000-8000-000000000031','identity-video-1','identity-root','Drive video.mp4','file','video/mp4','v7',46687054),
 ('05945000-0000-4000-8000-000000000122','05945000-0000-4000-8000-000000000012','05945000-0000-4000-8000-000000000031','identity-video-2','identity-root','Drive unknown.mp4','file','video/mp4','v3',null);

create function pg_temp.finding(p_version text, p_bytes bigint, p_end numeric default 12)
returns jsonb language sql as $$
  select jsonb_build_object(
    'driveVersion',p_version,'detectorVersion',4,'detectedStartSeconds',0.05,'detectedEndSeconds',p_end,
    'profile',jsonb_build_object('path','/tmp/soty-team-process-x/source.bin','sizeBytes',p_bytes,
      'width',1080,'height',1080,'frameRate',30,'durationSeconds',98));
$$;
create function pg_temp.kept_bytes(p_material uuid) returns bigint language sql as $$
  select (source_profile->>'sizeBytes')::bigint from public.team_material_restitch_prep
   where material_id=p_material;
$$;

select ok(not has_function_privilege('anon','private.restitch_prep_describes_material()','execute')
  and not has_function_privilege('authenticated','private.restitch_prep_describes_material()','execute')
  and not has_function_privilege('service_role','private.restitch_prep_describes_material()','execute'),
  'nobody calls the trigger function from outside');

-- The production shape: the run downloaded TR 95 (its content id), and reports TR 94's profile.
select lives_ok($$select public.service_record_material_restitch_prep(
  '05945000-0000-4000-8000-000000000301',pg_temp.finding(repeat('a',64),38061956))$$,
  'a finding about another file does not fail the finalize that carries it');
select is((select count(*)::int from public.team_material_restitch_prep
  where material_id='05945000-0000-4000-8000-000000000111'),0,
  'a neighbour''s profile under this video''s content id is not kept');

select ok(public.service_record_material_restitch_prep(
  '05945000-0000-4000-8000-000000000301',pg_temp.finding(repeat('a',64),46687054)),
  'the video''s own finding is stored');
select is(pg_temp.kept_bytes('05945000-0000-4000-8000-000000000111'),46687054::bigint,
  'with the profile of its own bytes');

-- A newer detector may replace a record, but not with another file's profile.
select lives_ok($$select public.service_record_material_restitch_prep(
  '05945000-0000-4000-8000-000000000301',
  pg_temp.finding(repeat('a',64),38061956,99)||'{"detectorVersion":5}')$$,
  'a later crossed finding is refused quietly too');
select is((select row(detector_version,detected_end_seconds,(source_profile->>'sizeBytes')::bigint)::text
  from public.team_material_restitch_prep where material_id='05945000-0000-4000-8000-000000000111'),
  row(4,12::numeric,46687054::bigint)::text,'and the good record stays as it was');

-- The page's writer goes through the same table.
set local role authenticated;
select set_config('request.jwt.claim.sub','05945000-0000-4000-8000-000000000001',true);
select lives_ok($$select public.set_material_restitch_prep('05945000-0000-4000-8000-000000000112',
  repeat('b',64),pg_temp.finding(repeat('b',64),46687054))$$,
  'a page that stores another file''s profile is not failed');
reset role;
select is((select count(*)::int from public.team_material_restitch_prep
  where material_id='05945000-0000-4000-8000-000000000112'),0,'and nothing is stored for it');

-- A Drive video is judged by the size its index holds.
insert into public.team_material_restitch_prep(material_id,team_id,drive_version,detector_version,
  detected_start_seconds,detected_end_seconds,source_profile,unsupported_reason)
values
 ('05945000-0000-4000-8000-000000000121','05945000-0000-4000-8000-000000000012','v7',4,0,12,
  '{"path":"source","sizeBytes":38061956,"width":640,"height":360}'::jsonb,null);
select is((select count(*)::int from public.team_material_restitch_prep
  where material_id='05945000-0000-4000-8000-000000000121'),0,
  'a Drive video does not keep a profile of another size either');
-- Nothing to compare with: written as before.
insert into public.team_material_restitch_prep(material_id,team_id,drive_version,detector_version,
  detected_start_seconds,detected_end_seconds,source_profile,unsupported_reason)
values
 ('05945000-0000-4000-8000-000000000122','05945000-0000-4000-8000-000000000012','v3',4,0,0,
  '{"path":"source","sizeBytes":5,"width":640,"height":360}'::jsonb,null);
select is(pg_temp.kept_bytes('05945000-0000-4000-8000-000000000122'),5::bigint,
  'a material of unknown size keeps what was read');
update public.team_material_restitch_prep
   set source_profile=null, unsupported_reason='video-codec', drive_version=repeat('a',64)
 where material_id='05945000-0000-4000-8000-000000000111';
select is((select unsupported_reason from public.team_material_restitch_prep
  where material_id='05945000-0000-4000-8000-000000000111'),'video-codec',
  'a refusal carries no profile and is kept');
select * from finish();
rollback;
