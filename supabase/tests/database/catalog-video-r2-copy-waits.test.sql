begin;
select plan(17);

-- A catalog of an R2 space keeps its video while the copy of the video's new content is made
-- (20261231500000). The round that finds the new copy not ready confirms nothing (the worker half
-- is tests/catalog-updater-feed.test.ts), so the copy the feed links stays in use; the new copy
-- waits for the next round however long it is — a day, a week — and that round switches.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05760000-0000-4000-8000-000000000001','authenticated','authenticated','owner42@test.invalid','{}','{}'),
 ('05760000-0000-4000-8000-000000000002','authenticated','authenticated','editor42@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05760000-0000-4000-8000-000000000001',10000),
 ('05760000-0000-4000-8000-000000000002',10000);
update private.catalog_video_r2_config set enabled=true, policy_confirmed_at=now(),
 public_origin='https://catalog-videos.test';

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '05760000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.editor() returns uuid language sql as $$ select '05760000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p $$;
create function pg_temp.op(p text) returns uuid language sql as $$ select (value->>'operation_id')::uuid from seen where label=p $$;
create function pg_temp.cid(p text) returns text language sql as $$ select repeat(p,64) $$;
create function pg_temp.copy_state(p_version text) returns text language sql as $$
  select state from private.catalog_video_r2_copies where team_id=pg_temp.team() and source_version=p_version
   and state not in ('deleted','failed') $$;
create function pg_temp.used_copy() returns text language sql as $$
  select copy.source_version from private.catalog_video_r2_uses use join private.catalog_video_r2_copies copy on copy.id=use.copy_id
   where use.catalog_material_id=pg_temp.v('feed') and use.source_material_id=pg_temp.v('source') $$;
create function pg_temp.admit(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text)
returns jsonb language sql as $$
  select public.service_admit_space_upload(pg_temp.editor(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4')) $$;
create function pg_temp.complete(p_upload uuid, p_content text) returns jsonb language plpgsql as $$
begin
  perform public.service_attach_space_upload(p_upload, pg_temp.editor(), 'r2-upload-' || p_upload::text);
  perform public.service_mark_space_upload_completing(p_upload, pg_temp.team(), pg_temp.editor(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(p_upload, pg_temp.team(), pg_temp.editor(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
    || jsonb_build_object('uploadId', p_upload);
end $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text)
returns jsonb language sql as $$
  select pg_temp.complete((pg_temp.admit(p_key, p_content, p_bytes, p_name, 'explorer')->>'uploadId')::uuid, p_content) $$;
create function pg_temp.round_resolves() returns jsonb language sql as $$
  select public.service_catalog_video_r2_resolve_current(pg_temp.v('feed'), pg_temp.v('source')) $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Catalog copy space','catalog-copy-waits-space-1');
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),pg_temp.editor(),'editor');
insert into seen select 'source', pg_temp.upload('source-key-000000001',pg_temp.cid('a'),1000,'Clip.mp4');
insert into seen select 'other', pg_temp.upload('other-key-0000000001',pg_temp.cid('e'),700,'Other.mp4');
insert into seen select 'feed', pg_temp.upload('feed-key-00000000001',pg_temp.cid('f'),10,'Feed.mp4');
insert into private.catalog_video_r2_preferences(catalog_material_id,team_id,enabled) values (pg_temp.v('feed'),pg_temp.team(),true);

-- The video's content changes under its catalog (an overwrite made before a catalog took it,
-- or any later way): the catalog still links its copy of the old content.
insert into seen select 'op1', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.editor(),
 'process', 'overwrite-run-key-0001', 'request:overwrite-run-key-0001', pg_temp.v('source'), pg_temp.root(), 'clip.mp4',
 now()+interval '30 minutes', 1000) op;
select public.service_set_team_operation_intent(pg_temp.op('op1'), pg_temp.editor(), 'Clip.mp4', 'video/mp4', null, null,
 pg_temp.v('source'), 'compressor', 3);
select public.service_bind_space_process_source(pg_temp.op('op1'), pg_temp.editor());
select public.service_transition_team_operation(pg_temp.op('op1'), 'running', 'awaiting_agent', 0, null, null, false);
insert into private.catalog_video_r2_copies(team_id,source_material_id,requested_by_catalog,source_version,size_bytes,part_bytes,state,ready_at)
values (pg_temp.team(),pg_temp.v('source'),pg_temp.v('feed'),pg_temp.cid('a'),1000,5242880,'ready',now()-interval '30 days');
select pg_temp.complete((pg_temp.admit('process_output_'||pg_temp.op('op1'),pg_temp.cid('b'),400,'Clip.mp4','agent_output')->>'uploadId')::uuid,
 pg_temp.cid('b'));
-- The catalog takes its copy only now, so the overwrite above was not kept beside (20261231400000).
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
select pg_temp.v('feed'),pg_temp.v('source'),id,pg_temp.team() from private.catalog_video_r2_copies where source_version=pg_temp.cid('a');
-- A copy nobody waits for: retired as always.
insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state,ready_at)
values (pg_temp.team(),pg_temp.v('other'),pg_temp.cid('e'),700,5242880,'ready',now()-interval '30 days');

-- 1. A round while the new copy is being made -------------------------------------------------
insert into seen select 'round1', pg_temp.round_resolves();
select is((select value->>'state' from seen where label='round1'),'planned','the round plans a copy of the new content');
select ok((select value->>'url' is null from seen where label='round1'),'which has no address yet: the worker keeps the feed''s');
select is(pg_temp.copy_state(pg_temp.cid('a')),'ready','the copy the feed links is still there');
select is(pg_temp.used_copy(),pg_temp.cid('a'),'and still the catalog''s');

-- 2. The new copy is made and waits, a day and a week ----------------------------------------
update private.catalog_video_r2_copies set state='ready', ready_at=now()-interval '1 day'
 where team_id=pg_temp.team() and source_version=pg_temp.cid('b');
select ok(private.catalog_video_r2_awaits_round((select id from private.catalog_video_r2_copies where source_version=pg_temp.cid('b'))),
 'the new copy waits for its catalog''s round');
select ok(not private.catalog_video_r2_awaits_round((select id from private.catalog_video_r2_copies where source_version=pg_temp.cid('a'))),
 'the old one is not a waiting copy (it is in use)');
select public.service_catalog_video_r2_retire_orphans();
select is(pg_temp.copy_state(pg_temp.cid('b')),'ready','a day later the new copy is not taken for an orphan');
select is(pg_temp.copy_state(pg_temp.cid('e')),'retiring','a copy nobody waits for still is');
update private.catalog_video_r2_copies set ready_at=now()-interval '8 days'
 where team_id=pg_temp.team() and source_version=pg_temp.cid('b');
select public.service_catalog_video_r2_retire_orphans();
select is(pg_temp.copy_state(pg_temp.cid('b')),'ready','nor a week later');
select is(pg_temp.copy_state(pg_temp.cid('a')),'ready','the feed''s copy is never released meanwhile');

-- 3. The next round links the new copy and releases the old one -------------------------------
insert into seen select 'round2', pg_temp.round_resolves();
select is((select value->>'state' from seen where label='round2'),'ready','the next round finds the new copy ready');
select ok((select value->>'url' like 'https://catalog-videos.test/v/%' from seen where label='round2'),'with its address');
select public.service_catalog_video_r2_confirm_use(pg_temp.v('feed'),'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId',pg_temp.v('source'),'sourceVersion',pg_temp.cid('b'))),null);
select is(pg_temp.used_copy(),pg_temp.cid('b'),'the catalog now uses the new copy');
select ok((select state='retiring' and retire_reason='replaced' and retire_after>now()+interval '5 hours'
 from private.catalog_video_r2_copies where source_version=pg_temp.cid('a')),'the old one goes, after the usual grace');

-- 4. A copy whose catalog is gone waits for nothing --------------------------------------------
update private.catalog_video_r2_copies set state='ready', retire_after=null, retire_reason=null
 where source_version=pg_temp.cid('a');
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.v('feed');
select ok(not private.catalog_video_r2_awaits_round((select id from private.catalog_video_r2_copies where source_version=pg_temp.cid('b'))),
 'without a catalog that links the file, a copy is an orphan again');

-- 5. The patched body keeps what it had --------------------------------------------------------
select ok(strpos(pg_get_functiondef('public.service_catalog_video_r2_retire_orphans()'::regprocedure),'catalog_video_r2_awaits_round') > 0,
 'the orphan sweep asks whether a copy waits');
select ok(strpos(pg_get_functiondef('public.service_catalog_video_r2_retire_orphans()'::regprocedure),'settle_row_deferred') > 0,
 'and still settles failed rows as 20261207396000 made it');

select * from finish();
rollback;
