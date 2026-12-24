begin;
select plan(50);

-- 20270221120000: a canceled quick catalog waits in the trash for seven days, «Скасувати» leaves what
-- is ready, and a catalog the person brought back is not taken again.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('0c5cd5b0-0000-4000-8000-000000000001','authenticated','authenticated','quick-owner@test.invalid','{}','{}'),
 ('0c5cd5b0-0000-4000-8000-000000000002','authenticated','authenticated','quick-stranger@test.invalid','{}','{}'),
 ('0c5cd5b0-0000-4000-8000-000000000003','authenticated','authenticated','quick-editor@test.invalid','{}','{}');
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('0c5cd5b0-0000-4000-8000-000000000001',1000000);
create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '0c5cd5b0-0000-4000-8000-000000000001'::uuid $$;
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
    'catalog:quick-0272-'||p_n::text,'catalog:quick-0272-'||p_n::text,p_source,p_parent,'clip catalog '||p_n::text,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'clip catalog '||p_n::text,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),p_source,(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n::text,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
create function pg_temp.catalog(p_n integer, p_source uuid) returns uuid language sql as $$ select pg_temp.catalog_in(p_n, p_source, pg_temp.root()) $$;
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
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Quick space','quick-space-key-1');
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;

create function pg_temp.key(p_n integer) returns uuid language sql as $$ select ('0c5cd5b0-0000-4000-8000-0000000001'||lpad(p_n::text,2,'0'))::uuid $$;
-- A batch: one row for every state; a ready row and a row that comes late name their catalog.
create function pg_temp.batch(p_n integer, p_rows jsonb) returns void language plpgsql as $$
declare v_attempt uuid; v_row jsonb; v_child uuid; n integer := 0;
begin
  insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key,command_digest)
   values (pg_temp.team(),pg_temp.owner(),pg_temp.key(p_n),repeat('d',64)) returning id into v_attempt;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    n := n + 1; v_child := gen_random_uuid();
    insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state,catalog_id)
     values (v_attempt,pg_temp.team(),n,v_child,'{}',v_row->>'state',case when v_row->>'state'='ready' then (v_row->>'catalog')::uuid end);
    if v_row ? 'catalog' then
      insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state,result)
       values (pg_temp.team(),pg_temp.owner(),pg_temp.id('V'),'product-catalog:'||v_child::text,repeat('a',64),'{}',(v_row->>'variant')::integer,'registered',
        jsonb_build_object('catalog',jsonb_build_object('materialId',v_row->>'catalog')));
    end if;
  end loop;
end $$;
create function pg_temp.rows(p_n integer) returns text language sql as $$
  select string_agg(r.state||case when r.canceled_at is not null then '*' else '' end, ' ' order by r.ordinal)
    from private.quick_catalog_rows r join private.quick_catalog_attempts a on a.id=r.attempt_id where a.attempt_key=pg_temp.key(p_n) $$;
create function pg_temp.clean() returns integer language sql as $$ select public.service_clean_canceled_quick_r2_catalogs(20) $$;
select set_config('request.jwt.claims', jsonb_build_object('sub',pg_temp.owner(),'role','authenticated','aal','aal2')::text, true) is not null as signed \gset

insert into seen select 'V', pg_temp.upload('quick-v-00000001', repeat('a',64), 400, 'V.mp4', 'explorer');
insert into seen select 'C'||n, jsonb_build_object('id', pg_temp.catalog(n, pg_temp.id('V'))) from generate_series(1,3) n;
update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team();
select pg_temp.batch(1, jsonb_build_array(
  jsonb_build_object('state','ready','catalog',pg_temp.id('C1'),'variant',1), jsonb_build_object('state','ready','catalog',pg_temp.id('C2'),'variant',2),
  jsonb_build_object('state','running'), jsonb_build_object('state','pending'), jsonb_build_object('state','failed')));
savepoint built;

-- 1. «Скасувати» stops what is not ready ---------------------------------------------------------
-- The running row is past its last fence: its catalog arrives after the cancel.
insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state)
 select pg_temp.team(),pg_temp.owner(),pg_temp.id('V'),'product-catalog:'||r.child_key::text,repeat('a',64),'{}',3,'finalized'
  from private.quick_catalog_rows r join private.quick_catalog_attempts a on a.id=r.attempt_id where a.attempt_key=pg_temp.key(1) and r.ordinal=3;
select is((public.cancel_quick_catalog_unfinished(pg_temp.team(),pg_temp.key(1),pg_temp.owner()))->>'canceled','false','the batch stays');
select is(pg_temp.rows(1),'ready ready running* canceled* failed','only the unfinished rows are canceled, a running one ends its step first');
select is(private.quick_catalog_cleanup_due(),false,'nothing to clean');
select is(pg_temp.clean(),0,'and nothing is taken');
select is(pg_temp.life('C1')||' '||pg_temp.life('C2')||' '||pg_temp.public_video('V'),'active active ready','the ready catalogs live');

-- What arrives after the cancel is wanted by nobody: the trash, not the void.
update private.catalog_generation_intents i set state='registered',
   result=jsonb_build_object('catalog',jsonb_build_object('materialId',pg_temp.id('C3')))
  from private.quick_catalog_rows r join private.quick_catalog_attempts a on a.id=r.attempt_id
 where a.attempt_key=pg_temp.key(1) and r.ordinal=3 and i.request_key='product-catalog:'||r.child_key::text;
select is(private.quick_catalog_cleanup_due(),true,'a catalog that comes after the cancel is to be cleaned');
select is(pg_temp.clean(),1,'it is taken');
select is(pg_temp.life('C3')||' '||pg_temp.life('C1'),'trashed active','to the trash, and nobody else');
rollback to built;

-- 2. A ready row canceled by itself (the old web's bin) ------------------------------------------
select is(public.cancel_quick_catalog_row(pg_temp.team(),pg_temp.key(1),1,pg_temp.owner()) is not null,true,'one ready row canceled');
select is(pg_temp.clean(),1,'the clean-up takes its catalog');
select is(pg_temp.life('C1')||' '||pg_temp.life('C2')||' '||pg_temp.life('V')||' '||pg_temp.public_video('V'),'trashed active active ready','it waits in the trash, its address works');
select is(private.quick_catalog_cleanup_due(),false,'the clean-up is done');
select is(pg_temp.act('restore',array[pg_temp.id('C1')]),'ok','the person brings it back');
select is(private.quick_catalog_cleanup_due(),false,'and it is not looked for again');
select is(pg_temp.clean(),0,'nor taken again');
select is(pg_temp.life('C1'),'active','it lives');

-- 3. The whole batch deleted from the list -------------------------------------------------------
select pg_sleep(0.01) is not null as later \gset
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),pg_temp.owner()))->>'canceled','true','the batch deleted after that');
select is(pg_temp.clean(),1,'takes the catalogs nobody has brought back');
select is(pg_temp.life('C1')||' '||pg_temp.life('C2')||' '||pg_temp.life('C3'),'active trashed active','the returned one stays: a person asked for it');
select is(pg_temp.act('restore',array[pg_temp.id('C2')]),'ok','the other comes back');
select is(pg_temp.clean()||' '||pg_temp.life('C2'),'0 active','and stays');
create function pg_temp.ready() returns text language sql as $$
  select coalesce(string_agg(right(name,1),' ' order by name),'-') from private.meta_ready_catalogs where team_id=pg_temp.team() $$;
update public.team_product_catalogs set feed_written_at=now(), feed_bytes=1024 where team_id=pg_temp.team();
select is(pg_temp.ready(),'1 2 3','both can be uploaded to Meta again');
select is(pg_temp.act('trash',array[pg_temp.id('C1')]),'ok','one is deleted once more');
select pg_temp.age('C1',8);
select public.service_expire_space_trash(200) is not null as ran \gset
select is(pg_temp.life('C1')||' '||pg_temp.life('C2')||' '||pg_temp.public_video('V'),'gone active ready','after seven days it is erased');
rollback to built;

-- 3a. A catalog that lay in the trash before its batch was deleted -------------------------------
select is(pg_temp.act('trash',array[pg_temp.id('C1')]),'ok','one catalog is deleted by itself');
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),pg_temp.owner()))->>'canceled','true','then the batch');
select is(pg_temp.act('restore',array[pg_temp.id('C1')]),'ok','the person brings that one back at once');
select is(pg_temp.clean(),1,'the clean-up takes only the other');
select is(pg_temp.life('C1')||' '||pg_temp.life('C2'),'active trashed','and leaves the one brought back');
rollback to built;
select is(pg_temp.act('trash',array[pg_temp.id('C1')]),'ok','the same with one row');
select is(public.cancel_quick_catalog_row(pg_temp.team(),pg_temp.key(1),1,pg_temp.owner()) is not null,true,'canceled after its catalog was deleted');
select is(pg_temp.act('restore',array[pg_temp.id('C1')]),'ok','brought back');
select is(pg_temp.clean()||' '||pg_temp.life('C1'),'0 active','it stays');
rollback to built;

-- 4. Nothing ready -------------------------------------------------------------------------------
select pg_temp.batch(2, '[{"state":"pending"},{"state":"failed"}]'::jsonb);
select is((public.cancel_quick_catalog_unfinished(pg_temp.team(),pg_temp.key(2),pg_temp.owner()))->>'canceled','true','a batch with nothing ready goes whole');
select is((public.cancel_quick_catalog_unfinished(pg_temp.team(),pg_temp.key(3),pg_temp.owner()))->>'canceled','true','one that is not admitted yet is fenced');
select throws_ok($$select public.cancel_quick_catalog_unfinished(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000002')$$,'42501','PERMISSION_DENIED','another person''s batch is refused');
select is(has_function_privilege('anon','public.cancel_quick_catalog_unfinished(uuid,uuid,uuid)','execute'),false,'a stranger cannot call it');
rollback to built;

-- 5. Who may not delete does not delete a ready catalog this way either --------------------------
insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'0c5cd5b0-0000-4000-8000-000000000003','editor');
update private.quick_catalog_attempts set actor_id='0c5cd5b0-0000-4000-8000-000000000003' where attempt_key=pg_temp.key(1);
select pg_temp.batch(2, '[{"state":"pending"},{"state":"failed"}]'::jsonb);
update private.quick_catalog_attempts set actor_id='0c5cd5b0-0000-4000-8000-000000000003' where attempt_key=pg_temp.key(2);
select set_config('request.jwt.claims', '{"sub":"0c5cd5b0-0000-4000-8000-000000000003","role":"authenticated","aal":"aal2"}', true) is not null as editor \gset
select is(private.can(pg_temp.team(),'upload')::text||' '||private.can(pg_temp.team(),'delete')::text,'true false','an editor makes catalogs and does not delete them');
savepoint editor;
select throws_ok($$select public.cancel_quick_catalog_row(pg_temp.team(),pg_temp.key(1),1,'0c5cd5b0-0000-4000-8000-000000000003')$$,'42501','PERMISSION_DENIED','a ready row is refused');
select is(pg_temp.rows(1),'ready ready running pending failed','and nothing changed');
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000003'))->>'canceled','false','an older web cancels the batch: it stays');
select is(pg_temp.rows(1)||' '||pg_temp.clean()::text,'ready ready running* canceled* failed 0','what is not made yet stops, what is ready lives');
update private.quick_catalog_rows r set state='canceled' from private.quick_catalog_attempts a where a.id=r.attempt_id and a.attempt_key=pg_temp.key(1) and r.ordinal=3;
select throws_ok($$select public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000003')$$,'42501','PERMISSION_DENIED','with only ready catalogs left it is refused');
rollback to editor;
select is(public.cancel_quick_catalog_row(pg_temp.team(),pg_temp.key(1),4,'0c5cd5b0-0000-4000-8000-000000000003') is not null,true,'a row still waiting is canceled');
select is((public.cancel_quick_catalog_unfinished(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000003'))->>'canceled','false','«Скасувати» works for an editor');
select is(pg_temp.rows(1)||' '||pg_temp.clean()::text,'ready ready running* canceled* failed 0','and leaves what is ready');
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(2),'0c5cd5b0-0000-4000-8000-000000000003'))->>'canceled','true','a batch with nothing ready goes');
rollback to editor;
update public.team_materials set lifecycle='trashed', trashed_at=now() where id in (pg_temp.id('C1'),pg_temp.id('C2'));
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000003'))->>'canceled','true','so does one whose catalogs are in the trash already');
select is(has_function_privilege('authenticated','private.quick_catalog_delete_refused(uuid,integer)','execute'),false,'the check is not callable from outside');
rollback to editor;
-- A Drive space keeps its old rule: a cancel there touches no ready catalog.
create or replace function private.space_is_r2(p_team uuid) returns boolean language sql stable set search_path = '' as $$ select false $$;
select is((public.cancel_quick_catalog_attempt(pg_temp.team(),pg_temp.key(1),'0c5cd5b0-0000-4000-8000-000000000003'))->>'canceled','true','in a Drive space an editor cancels the batch as before');

select * from finish();
rollback;
