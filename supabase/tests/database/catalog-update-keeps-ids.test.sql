begin;
select plan(27);

-- Owner, 2026-12-05: a catalog may keep its product IDs when it updates; changing them stays the
-- default. The choice is frozen with the round, and the worker is told the IDs on record.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0970000-0000-4000-8000-000000000001','authenticated','authenticated','keep-ids-owner@test.invalid','{}','{}'),
 ('c0970000-0000-4000-8000-000000000002','authenticated','authenticated','keep-ids-other@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0970000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0970000-0000-4000-8000-000000000011','Keep ids','c0970000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0970000-0000-4000-8000-000000000011','c0970000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0970000-0000-4000-8000-000000000021','c0970000-0000-4000-8000-000000000001','keep-ids','keep-ids@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0970000-0000-4000-8000-000000000031','c0970000-0000-4000-8000-000000000011','c0970000-0000-4000-8000-000000000021','keep-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0970000-0000-4000-8000-000000000011') on conflict do nothing;

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
 select set_config('request.jwt.claims',case when p_user is null then '' else jsonb_build_object('sub',p_user,'role','authenticated')::text end,true);
$$;

-- A catalog of p_products products with p_snapshot as its record. With p_created, its creation
-- kept the sheet's rows (two heading rows, then one row per product whose first cell is the ID).
create function pg_temp.catalog(p_name text,p_products integer,p_snapshot jsonb,p_created jsonb) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();team constant uuid:='c0970000-0000-4000-8000-000000000011';
 actor constant uuid:='c0970000-0000-4000-8000-000000000001';
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,team,'c0970000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0970000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',p_products,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view',p_snapshot);
 if p_created is not null then
  set local session_replication_role=replica;
  insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,result)
   values(gen_random_uuid(),team,video,actor,'product-catalog:'||gen_random_uuid(),repeat('a',64),'{}',
    1,'registered',jsonb_build_object('materialId',sheet,'sheetRows',p_created),jsonb_build_object('outcome','created','catalog',jsonb_build_object('materialId',sheet)));
  set local session_replication_role=origin;
 end if;
 return sheet;
end $$;
create function pg_temp.sheet_rows(variadic p_ids text[]) returns jsonb language sql as $$
 select '[[{"t":"string","v":"about"}],[{"t":"string","v":"id"}]]'::jsonb
        || (select jsonb_agg(jsonb_build_array(jsonb_build_object('t','string','v',id)) order by o) from unnest(p_ids) with ordinality x(id,o));
$$;
-- The catalog's choice, then a round a worker holds.
create function pg_temp.round(p_catalog uuid,p_change boolean) returns uuid language plpgsql as $$
declare attempt uuid;due timestamptz:=clock_timestamp();
begin
 update public.team_catalog_update_profiles set change_ids=p_change,restitch=false where catalog_material_id=p_catalog;
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,lease_owner,lease_expires_at)
  values(p_catalog,'c0970000-0000-4000-8000-000000000011',due,due,'worker',due+interval '5 minutes')
  on conflict(catalog_material_id) do update set round_due_at=excluded.round_due_at,next_attempt_at=excluded.next_attempt_at,lease_owner=excluded.lease_owner,lease_expires_at=excluded.lease_expires_at;
 select a.attempt_id into attempt from public.team_catalog_update_attempts a where a.catalog_material_id=p_catalog and a.round_due_at=due;
 return attempt;
end $$;

-- 1. Changing IDs is the default, and such a round reads as it always did.
create temporary table plain as select pg_temp.catalog('plain',3,'{"_catalogPublicIds":["a","b","c"]}',null) id;
select is((select change_ids from public.team_catalog_update_profiles where catalog_material_id=(select id from plain)),true,'a catalog changes its IDs unless told otherwise');
create temporary table plain_round as select pg_temp.round((select id from plain),true) id;
select is((select profile_snapshot ? 'changeIds' from public.team_catalog_update_attempts where attempt_id=(select id from plain_round)),false,'a round that changes IDs freezes nothing new');
select is(public.service_catalog_update_kept_ids((select id from plain),'worker'),null,'and its worker is told to change them');

-- 2. A round of a catalog that keeps its IDs is told the IDs on record.
create temporary table kept as select pg_temp.catalog('kept',3,'{"_catalogPublicIds":["a","b","c"]}',null) id;
create temporary table kept_round as select pg_temp.round((select id from kept),false) id;
select is((select profile_snapshot->'changeIds' from public.team_catalog_update_attempts where attempt_id=(select id from kept_round)),'false'::jsonb,'the choice is frozen in the round''s snapshot');
select is(public.service_catalog_update_kept_ids((select id from kept),'worker'),'{"ids":["a","b","c"]}'::jsonb,'the worker that holds the round reads the catalog''s IDs');
select is(public.service_catalog_update_kept_ids((select id from kept),'another'),null,'a worker that does not hold the round reads nothing');
update public.team_catalog_update_profiles set change_ids=true where catalog_material_id=(select id from kept);
select is(public.service_catalog_update_kept_ids((select id from kept),'worker'),'{"ids":["a","b","c"]}'::jsonb,'a round keeps the choice it started with');

-- 3. A record that does not name every product once is no record.
create temporary table short as select pg_temp.catalog('short',3,'{"_catalogPublicIds":["a","b"]}',null) id;
select pg_temp.round((select id from short),false);
select is(public.service_catalog_update_kept_ids((select id from short),'worker'),'{"ids":null}'::jsonb,'too few IDs are not followed');
create temporary table twice as select pg_temp.catalog('twice',3,'{"_catalogPublicIds":["a","b","a"]}',null) id;
select pg_temp.round((select id from twice),false);
select is(public.service_catalog_update_kept_ids((select id from twice),'worker'),'{"ids":null}'::jsonb,'nor is an ID named twice');
create temporary table blank as select pg_temp.catalog('blank',3,'{"_catalogPublicIds":["a","",7]}',null) id;
select pg_temp.round((select id from blank),false);
select is(public.service_catalog_update_kept_ids((select id from blank),'worker'),'{"ids":null}'::jsonb,'nor an empty one or one that is not text');

-- 4. A catalog that was never updated still reads as it was created.
create temporary table fresh as select pg_temp.catalog('fresh',2,'{}',pg_temp.sheet_rows('first','second')) id;
select pg_temp.round((select id from fresh),false);
select is(public.service_catalog_update_kept_ids((select id from fresh),'worker'),'{"ids":["first","second"]}'::jsonb,'its creation is the record');
create temporary table moved as select pg_temp.catalog('moved',2,'{}',pg_temp.sheet_rows('first','second')) id;
update public.team_product_catalogs set update_count=1 where material_id=(select id from moved);
select pg_temp.round((select id from moved),false);
select is(public.service_catalog_update_kept_ids((select id from moved),'worker'),'{"ids":null}'::jsonb,'after an update its creation says nothing');
create temporary table grown as select pg_temp.catalog('grown',3,'{}',pg_temp.sheet_rows('first','second')) id;
select pg_temp.round((select id from grown),false);
select is(public.service_catalog_update_kept_ids((select id from grown),'worker'),'{"ids":null}'::jsonb,'nor does a creation of another size');
create temporary table bare as select pg_temp.catalog('bare',2,'{}',null) id;
select pg_temp.round((select id from bare),false);
select is(public.service_catalog_update_kept_ids((select id from bare),'worker'),'{"ids":null}'::jsonb,'a catalog without any record says so');
select ok(not has_function_privilege('authenticated','public.service_catalog_update_kept_ids(uuid,text)','execute') and has_function_privilege('service_role','public.service_catalog_update_kept_ids(uuid,text)','execute'),'only the service asks for them');

-- 5. Saying the choice.
select pg_temp.as_user('c0970000-0000-4000-8000-000000000001');
create temporary table said as select pg_temp.catalog('said',3,'{}',null) id;
select is(public.patch_team_catalog_update_profile('c0970000-0000-4000-8000-000000000011',(select id from said),1,'{"changeIds":false}')->'changeIds','false'::jsonb,'the catalog''s settings take the choice');
select is((select change_ids from public.list_team_catalog_update_profiles('c0970000-0000-4000-8000-000000000011') where catalog_material_id=(select id from said)),false,'the profile list says it');
select is((select (p->>'change_ids')::boolean from jsonb_array_elements(public.list_team_catalog_manager_snapshot('c0970000-0000-4000-8000-000000000011')->'profiles') p where p->>'catalog_material_id'=(select id from said)::text),false,'and so does the manager''s snapshot');
select ok(has_function_privilege('authenticated','public.list_team_catalog_update_profiles(uuid)','execute') and not has_function_privilege('anon','public.list_team_catalog_update_profiles(uuid)','execute'),'the list keeps its grants');
select throws_ok($$select public.patch_team_catalog_update_profile('c0970000-0000-4000-8000-000000000011',(select id from said),2,'{"changeIds":"no"}')$$,'22023','INVALID_INPUT','text is refused');
select throws_ok($$select public.patch_team_catalog_update_profile('c0970000-0000-4000-8000-000000000011',(select id from said),2,'{"changeIds":null}')$$,'22023','INVALID_INPUT','and so is nothing');
select is(public.patch_team_catalog_update_profile('c0970000-0000-4000-8000-000000000011',(select id from said),2,'{"refreshTexts":false}')->'changeIds','false'::jsonb,'another setting leaves the choice as it was');
select is(public.patch_team_catalog_update_profile('c0970000-0000-4000-8000-000000000011',(select id from said),3,'{"changeIds":true}')->'changeIds','true'::jsonb,'and it goes back');

-- 6. The space's default for new catalogs.
select is(public.get_team_catalog_updater_change_ids('c0970000-0000-4000-8000-000000000011'),true,'a space changes IDs by default');
select is(public.set_team_catalog_updater_change_ids_as_actor('c0970000-0000-4000-8000-000000000011',false,'c0970000-0000-4000-8000-000000000001'),false,'a space says its choice');
create temporary table born as select pg_temp.catalog('born',2,'{}',null) id;
select is((select change_ids from public.team_catalog_update_profiles where catalog_material_id=(select id from born)),false,'a new catalog starts with the space''s choice');
select throws_ok($$select public.set_team_catalog_updater_change_ids_as_actor('c0970000-0000-4000-8000-000000000011',true,'c0970000-0000-4000-8000-000000000002')$$,'42501','PERMISSION_DENIED','nobody says it in another''s name');

select * from finish();
rollback;
