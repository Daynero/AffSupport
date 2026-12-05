begin;
select plan(6);

-- 20261227210000: the videos re-stitching made, for a member who may view the space — a
-- re-stitch run's output, a catalog's copy whose provenance row is gone, never another space's.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05272100-0000-4000-8000-000000000001','authenticated','authenticated','outputs-owner@test.invalid','{}','{}'),
 ('05272100-0000-4000-8000-000000000002','authenticated','authenticated','outputs-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05272100-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05272100-0000-4000-8000-000000000011','Outputs A','05272100-0000-4000-8000-000000000001','r2',true),
 ('05272100-0000-4000-8000-000000000012','Outputs B','05272100-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05272100-0000-4000-8000-000000000011','05272100-0000-4000-8000-000000000001','admin'),
 ('05272100-0000-4000-8000-000000000012','05272100-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05272100-0000-4000-8000-000000000101','05272100-0000-4000-8000-000000000011','Outputs A','folder'),
 ('05272100-0000-4000-8000-000000000102','05272100-0000-4000-8000-000000000012','Outputs B','folder');
update public.teams set storage_root_material_id='05272100-0000-4000-8000-000000000101' where id='05272100-0000-4000-8000-000000000011';
update public.teams set storage_root_material_id='05272100-0000-4000-8000-000000000102' where id='05272100-0000-4000-8000-000000000012';
create function pg_temp.video(p_id uuid, p_team uuid, p_name text, p_n integer) returns void language plpgsql as $$
declare v_object uuid := gen_random_uuid();
begin
  insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
  values (v_object,p_team,lpad(to_hex(p_n),64,'0'),100,'video/mp4','t/'||p_team::text||'/o/'||lpad(to_hex(p_n),64,'0'),'committed');
  insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
  values (p_id,p_team,(select storage_root_material_id::text from public.teams where id=p_team),p_name,'file','video','video/mp4',v_object,100);
end $$;
select pg_temp.video('05272100-0000-4000-8000-0000000000a1','05272100-0000-4000-8000-000000000011','Clip.mp4',1);
select pg_temp.video('05272100-0000-4000-8000-0000000000a2','05272100-0000-4000-8000-000000000011','Clip restitched 1.mp4',2);
select pg_temp.video('05272100-0000-4000-8000-0000000000a3','05272100-0000-4000-8000-000000000011','Clip compressed.mp4',3);
select pg_temp.video('05272100-0000-4000-8000-0000000000b1','05272100-0000-4000-8000-000000000012','Other.mp4',4);
select pg_temp.video('05272100-0000-4000-8000-0000000000b2','05272100-0000-4000-8000-000000000012','Other restitched 1.mp4',5);
insert into public.team_material_links(team_id,source_material_id,derivative_material_id,relation,source_name_snapshot,tool_id,tool_contract_version,created_by) values
 ('05272100-0000-4000-8000-000000000011','05272100-0000-4000-8000-0000000000a1','05272100-0000-4000-8000-0000000000a2','processed_from','Clip.mp4','restitch',2,'05272100-0000-4000-8000-000000000001'),
 ('05272100-0000-4000-8000-000000000011','05272100-0000-4000-8000-0000000000a1','05272100-0000-4000-8000-0000000000a3','processed_from','Clip.mp4','compressor',1,'05272100-0000-4000-8000-000000000001'),
 ('05272100-0000-4000-8000-000000000012','05272100-0000-4000-8000-0000000000b1','05272100-0000-4000-8000-0000000000b2','processed_from','Other.mp4','restitch',2,'05272100-0000-4000-8000-000000000001');

select ok(not has_function_privilege('anon','public.list_team_restitch_outputs(uuid)','execute'),'not for a visitor');
select throws_ok($$select public.list_team_restitch_outputs('05272100-0000-4000-8000-000000000011')$$,
 'RESTITCH_FORBIDDEN','nobody signed in is told nothing');
select set_config('request.jwt.claims','{"sub":"05272100-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($$select public.list_team_restitch_outputs('05272100-0000-4000-8000-000000000011')$$,
 'RESTITCH_FORBIDDEN','nor is a person outside the space');
select set_config('request.jwt.claims','{"sub":"05272100-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is(public.list_team_restitch_outputs('05272100-0000-4000-8000-000000000011'),
 array['05272100-0000-4000-8000-0000000000a2']::uuid[],
 'a member is told the re-stitched copy — not the original, not another tool''s output, not another space''s');
select is(public.list_team_restitch_outputs('05272100-0000-4000-8000-000000000012'),
 array['05272100-0000-4000-8000-0000000000b2']::uuid[],'each space has its own');
delete from public.team_material_links where team_id='05272100-0000-4000-8000-000000000012';
select is(public.list_team_restitch_outputs('05272100-0000-4000-8000-000000000012'),'{}'::uuid[],
 'a space with none answers an empty list');

select * from finish();
rollback;
