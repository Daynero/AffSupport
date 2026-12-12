begin;
select plan(4);

-- 057 beta acceptance 2026-11-28 (20261226430000): a video of an R2 space has no Drive version or
-- checksum, so list_video_text_variants answered NOT_FOUND (HTTP 500 on every preview) and the
-- pane offered «Transcribe» again over a transcript that was already there. The version of an R2
-- video is its content id (as the agent's sourceVersion is); a Drive video is unchanged.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05746000-0000-4000-8000-000000000001','authenticated','authenticated','text-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05746000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05746000-0000-4000-8000-000000000011','Text R2','05746000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05746000-0000-4000-8000-000000000011','05746000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05746000-0000-4000-8000-000000000100','05746000-0000-4000-8000-000000000011','Root','folder');
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('05746000-0000-4000-8000-000000000301','05746000-0000-4000-8000-000000000011',repeat('a',64),10,'video/mp4',
  't/05746000-0000-4000-8000-000000000011/o/'||repeat('a',64)),
 ('05746000-0000-4000-8000-000000000302','05746000-0000-4000-8000-000000000011',repeat('b',64),3,'text/plain',
  't/05746000-0000-4000-8000-000000000011/o/'||repeat('b',64));
insert into public.team_materials(id,team_id,name,kind,category,mime_type,space_object_id,size_bytes,parent_folder_id) values
 ('05746000-0000-4000-8000-000000000101','05746000-0000-4000-8000-000000000011','clip.mp4','file','video','video/mp4',
  '05746000-0000-4000-8000-000000000301',10,'05746000-0000-4000-8000-000000000100');
insert into public.team_materials(id,team_id,name,kind,category,mime_type,space_object_id,size_bytes,companion_of,companion_kind,
  transcript_ingest_state,transcript_text,transcript_truncated,parent_folder_id) values
 ('05746000-0000-4000-8000-000000000102','05746000-0000-4000-8000-000000000011','clip.txt','file','transcript','text/plain',
  '05746000-0000-4000-8000-000000000302',3,'05746000-0000-4000-8000-000000000101','transcript','full','hey',false,
  '05746000-0000-4000-8000-000000000100');

set local role authenticated;
select set_config('request.jwt.claim.sub','05746000-0000-4000-8000-000000000001',true);
select lives_ok($$select public.list_video_text_variants('05746000-0000-4000-8000-000000000011','05746000-0000-4000-8000-000000000101')$$,
 'an R2 video is read, not NOT_FOUND');
select is(public.list_video_text_variants('05746000-0000-4000-8000-000000000011','05746000-0000-4000-8000-000000000101')->>'sourceVersion',
 repeat('a',64),'its version is its content id');
select is(public.list_video_text_variants('05746000-0000-4000-8000-000000000011','05746000-0000-4000-8000-000000000101')#>>'{variants,0,text}',
 'hey','and its transcript companion is its text');
reset role;
select ok(strpos(pg_get_functiondef('public.list_video_text_variants(uuid,uuid)'::regprocedure),
 'nullif(video.drive_version,''''), nullif(video.checksum,'''')') > 0,'a Drive video keeps its Drive version first');

select * from finish();
rollback;
