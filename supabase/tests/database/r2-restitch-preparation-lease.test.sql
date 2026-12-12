begin;
select plan(12);

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05794000-0000-4000-8000-000000000001','authenticated','authenticated','lease-owner@test.invalid','{}','{}'),
 ('05794000-0000-4000-8000-000000000002','authenticated','authenticated','lease-peer@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('05794000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05794000-0000-4000-8000-000000000011','Pool R2','05794000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05794000-0000-4000-8000-000000000011','05794000-0000-4000-8000-000000000001','admin'),
 ('05794000-0000-4000-8000-000000000011','05794000-0000-4000-8000-000000000002','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05794000-0000-4000-8000-000000000101','05794000-0000-4000-8000-000000000011','Pool R2','folder');
update public.teams set storage_root_material_id='05794000-0000-4000-8000-000000000101'
 where id='05794000-0000-4000-8000-000000000011';

insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key)
values ('05794000-0000-4000-8000-000000000204','05794000-0000-4000-8000-000000000011',repeat('4',64),1000,
  'video/mp4','t/05794000-0000-4000-8000-000000000011/o/'||repeat('4',64));

insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,size_bytes,space_object_id)
values ('05794000-0000-4000-8000-000000000115','05794000-0000-4000-8000-000000000011',
  '05794000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4',1000,
  '05794000-0000-4000-8000-000000000204');

create function pg_temp.lease(p_token uuid, p_action text, p_revision text default repeat('4',64))
returns text language sql as $$
  select public.r2_restitch_preparation_lease(
    '05794000-0000-4000-8000-000000000011','05794000-0000-4000-8000-000000000115',
    p_revision,p_token,p_action,'{"detectorVersion":4,"profile":{"path":"source","width":640,"height":360,"frameRate":30,"durationSeconds":10}}'::jsonb);
$$;

select ok(not has_function_privilege('anon','public.r2_restitch_preparation_lease(uuid,uuid,text,uuid,text,jsonb)','execute'),
  'anon cannot execute the queue RPC');
set local role authenticated;
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000003',true);
select throws_ok($$select pg_temp.lease('05794000-0000-4000-8000-000000000232','claim')$$,
  '42501','RESTITCH_FORBIDDEN','outsider cannot claim');
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000001',true);
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','claim',repeat('5',64)),
  'stale','caller revision must match the committed object');
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','claim'),'claimed','first client claims');
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','renew'),'claimed','holder renews');

select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000002',true);
select is(pg_temp.lease('05794000-0000-4000-8000-000000000232','claim'),'busy','second client sees the active lease');
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','finish'),'stale','token alone does not authorize completion');
select is(public.set_material_restitch_prep('05794000-0000-4000-8000-000000000115',repeat('4',64),
  '{"detectorVersion":4,"profile":{"path":"source","width":640,"height":360,"frameRate":30,"durationSeconds":10}}'::jsonb),false,'legacy clients cannot write through a live lease');

reset role;
update private.r2_restitch_preparation_leases set expires_at = now() - interval '1 second';
set local role authenticated;
select is(pg_temp.lease('05794000-0000-4000-8000-000000000232','claim'),'claimed','peer recovers after expiry');
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000001',true);
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','finish'),'stale','expired holder cannot publish after takeover');
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000002',true);
select is(pg_temp.lease('05794000-0000-4000-8000-000000000232','finish'),'saved','peer commits the result');
select set_config('request.jwt.claim.sub','05794000-0000-4000-8000-000000000001',true);
select is(pg_temp.lease('05794000-0000-4000-8000-000000000231','claim'),'ready','first client sees the committed result');

reset role;
select * from finish();
rollback;
