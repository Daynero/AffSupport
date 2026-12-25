insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05cd5b00-0000-4000-8000-000000000001','authenticated','authenticated','twins-owner@test.invalid','{}','{}'),
 ('05cd5b00-0000-4000-8000-000000000002','authenticated','authenticated','twins-stranger@test.invalid','{}','{}');
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05cd5b00-0000-4000-8000-000000000001',100000000000);
create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05cd5b00-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.upload_in(p_parent uuid, p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', p_parent, 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$ select pg_temp.upload_in(pg_temp.root(), p_key, p_content, p_bytes, p_name, p_ingress) $$;
create function pg_temp.catalog_in(p_n integer, p_source uuid, p_parent uuid) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_link jsonb;
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), p_source);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
    'catalog:twins-0272-'||p_n::text,'catalog:twins-0272-'||p_n::text,p_source,p_parent,'clip catalog '||p_n::text,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'clip catalog '||p_n::text,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),p_source,(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n::text,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
create function pg_temp.catalog(p_n integer, p_source uuid) returns uuid language sql as $$ select pg_temp.catalog_in(p_n, p_source, pg_temp.root()) $$;
create function pg_temp.folder(p_parent uuid, p_name text) returns jsonb language sql as $$
  select jsonb_build_object('id', public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','create_folder','parentMaterialId',p_parent,'name',p_name))->'materials'->0->>'id') $$;
create function pg_temp.act(p_action text, p_ids uuid[]) returns text language sql as $$
  select public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action',p_action,'materialIds',to_jsonb(p_ids)))->>'kind' $$;
create function pg_temp.empty(p_ids uuid[]) returns jsonb language sql as $$
  select public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), p_ids) $$;
create function pg_temp.life(p_label text) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.public_video(p_label text) returns text language sql as $$
  select coalesce((select string_agg(state, ',') from private.catalog_video_r2_copies where source_material_id=pg_temp.id(p_label)),'gone') $$;
create function pg_temp.age(p_label text, p_days integer) returns void language sql as $$
  update public.team_materials set trashed_at=now()-make_interval(days=>p_days) where id=pg_temp.id(p_label) $$;
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Twins space','twins-space-key-1');
do $$ begin for i in 1..90 loop
  perform pg_temp.upload('weigh-key-'||lpad(i::text,8,'0'), lpad(to_hex(i),64,'c'), 1000+i, 'f'||i||'.mp4', 'explorer');
end loop; end $$;
create temp table mine as select id, row_number() over (order by name) n from public.team_materials where team_id = pg_temp.team() and kind='file';
select 'files', count(*) from mine;
do $$ begin perform pg_temp.act('trash', (select array_agg(id) from mine)); end $$;
select 'trashed', count(*) from public.team_materials where team_id=pg_temp.team() and lifecycle='trashed';
