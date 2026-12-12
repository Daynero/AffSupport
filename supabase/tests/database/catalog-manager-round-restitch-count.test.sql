begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(7);

-- 20261231890000 (production 2026-12-10, R2 space): while a person's round of an R2 catalog
-- re-stitches its creatives, the manager's snapshot says how many of those videos are ready
-- (`restitch_round` {ready, total}); without such sets the key is absent.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05318900-0000-4000-8000-000000000001','authenticated','authenticated','restitch-count-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05318900-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05318900-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.k(p_n integer) returns uuid language sql as $$ select (value#>>'{}')::uuid from seen where label='k'||p_n $$;
create function pg_temp.upload(p_key text, p_content text, p_name text)
returns uuid language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', '300', 'contentId', p_content, 'sha256', null,
    'ingress', 'explorer', 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return (public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))->>'id')::uuid;
end $$;
-- A feed catalog of the space's source video (as a Launch makes it).
create function pg_temp.make_catalog(p_n integer) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_id text := lpad(to_hex(p_n), 32, '9');
begin
  select op.operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'upload',
    'catalog:restitch-count-'||p_n, 'catalog:restitch-count-'||p_n, (pg_temp.v('source')#>>'{}')::uuid, pg_temp.root(),
    'Count '||p_n||'_catalog', now()+interval '1 hour', null) op;
  v_feed := public.service_commit_space_catalog_feed(v_op, pg_temp.owner(), 'Count '||p_n||'_catalog', 1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(), (pg_temp.v('source')#>>'{}')::uuid,
    (v_feed->>'materialId')::uuid, null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||v_id||'.csv',
      'videoLink',pg_temp.v('sourcelink')->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',v_id,'feedBytes',1024), pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
-- A re-stitch set of a catalog's round (20261231830000): one segment, p_count variations.
create function pg_temp.round_set(p_id uuid, p_catalog uuid, p_segment integer, p_count integer,
  p_state text default 'preparing', p_owned uuid default null) returns void language sql as $$
  insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,
    settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment)
  values (p_id, pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')#>>'{}')::uuid, repeat('a',64), '{}'::jsonb,
    repeat('d',64), p_count, p_state, p_owned, p_catalog, p_segment);
  insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id)
  select p_id, n - 1, gen_random_uuid(), pg_temp.team() from generate_series(1, p_count) n;
$$;
create function pg_temp.row_of(p_catalog uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(public.list_team_catalog_manager_snapshot(pg_temp.team())->'catalogs') e
  where e->>'catalog_id' = p_catalog::text $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Restitch count space','restitch-count-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', to_jsonb(pg_temp.upload('restitch-count-source', repeat('a',64), 'VN 9.mp4'));
insert into seen select 'sourcelink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')#>>'{}')::uuid);
insert into seen select 'k'||n, to_jsonb(pg_temp.make_catalog(n)) from generate_series(1,2) n;
insert into seen select 'made', to_jsonb(pg_temp.upload('restitch-count-made', repeat('b',64), 'VN 9_v1.mp4'));

select ok(strpos(pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure), '20261231890000') > 0
   and strpos(pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure), 'catalog_registry_video_set_ids') > 0,
 'the snapshot carries the count and keeps finding the sets together');
select ok(not (pg_temp.row_of(pg_temp.k(1)) ? 'restitch_round'), 'no re-stitch set: the row says nothing of one');

-- Two creatives, two variations each; one of the four is made.
select pg_temp.round_set('05318900-0000-4000-8000-0000000000a1', pg_temp.k(1), 0, 2);
select pg_temp.round_set('05318900-0000-4000-8000-0000000000a2', pg_temp.k(1), 1, 2);
select is(pg_temp.row_of(pg_temp.k(1))->'restitch_round', '{"ready":0,"total":4}'::jsonb, 'nothing made yet: 0 of 4');
update private.space_catalog_variants set output_material_id=(pg_temp.v('made')#>>'{}')::uuid
 where set_id='05318900-0000-4000-8000-0000000000a2' and ordinal=1;
select is(pg_temp.row_of(pg_temp.k(1))->'restitch_round', '{"ready":1,"total":4}'::jsonb, 'one made: 1 of 4');
select ok(not (pg_temp.row_of(pg_temp.k(2)) ? 'restitch_round'), 'another catalog of the space says nothing');

-- Sets that are no longer in the making do not count: the catalog's own, a canceled one.
select pg_temp.round_set('05318900-0000-4000-8000-0000000000b1', pg_temp.k(2), 0, 3, 'ready', pg_temp.k(2));
select pg_temp.round_set('05318900-0000-4000-8000-0000000000b2', pg_temp.k(2), 1, 3, 'canceled');
select ok(not (pg_temp.row_of(pg_temp.k(2)) ? 'restitch_round'), 'a set the catalog owns or a canceled one is not this round''s');

-- The swap confirmed: the sets belong to the catalog, the row is back to its stages.
update private.space_catalog_variant_sets set catalog_material_id=pg_temp.k(1), state='ready'
 where round_catalog_id=pg_temp.k(1);
select ok(not (pg_temp.row_of(pg_temp.k(1)) ? 'restitch_round'), 'once the sets are the catalog''s, the count is gone');

select * from finish();
rollback;
