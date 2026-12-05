begin;
select plan(32);

-- Owner, 2026-12-04: next to «1–5 new products» a catalog may say an exact number. The number is
-- frozen with the round and every place that decides how many products a round adds follows it.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0960000-0000-4000-8000-000000000001','authenticated','authenticated','grow-count-owner@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0960000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0960000-0000-4000-8000-000000000011','Grow count','c0960000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0960000-0000-4000-8000-000000000011','c0960000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0960000-0000-4000-8000-000000000021','c0960000-0000-4000-8000-000000000001','grow-count','grow-count@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0960000-0000-4000-8000-000000000031','c0960000-0000-4000-8000-000000000011','c0960000-0000-4000-8000-000000000021','grow-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0960000-0000-4000-8000-000000000011') on conflict do nothing;

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
 select set_config('request.jwt.claims',case when p_user is null then '' else jsonb_build_object('sub',p_user,'role','authenticated')::text end,true);
$$;

-- A catalog of p_products products whose published video is a ready set of p_variants variations,
-- spread evenly. The rows are written as creation leaves them; its triggers are not under test.
create function pg_temp.catalog(p_name text,p_products integer,p_variants integer) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();intent uuid:=gen_random_uuid();vset uuid:=gen_random_uuid();
 target uuid;rows jsonb;out uuid;k integer;team constant uuid:='c0960000-0000-4000-8000-000000000011';
 actor constant uuid:='c0960000-0000-4000-8000-000000000001';
begin
 select jsonb_agg(gen_random_uuid()) into rows from generate_series(1,p_products);
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,team,'c0960000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0960000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',p_products,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view',jsonb_build_object('_catalogRecipeRowIds',rows));
 set local session_replication_role=replica;
 insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,result)
  values(intent,team,video,actor,'product-catalog:'||gen_random_uuid(),repeat('a',64),
   jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',true,'videoVariationCount',p_variants),
   1,'registered',jsonb_build_object('materialId',sheet),jsonb_build_object('outcome','created','videoShared',false,'catalog',jsonb_build_object('materialId',sheet)));
 insert into private.catalog_video_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_version,settings_snapshot,settings_digest,requested_count,product_count,recipe_revision,assignment_seed,assignment_version,state,epoch)
  values(vset,team,actor,intent,video,'1','{}',repeat('b',64),p_variants,p_products,1,repeat('c',64),1,'ready',1);
 insert into private.catalog_video_set_recipes(video_set_id,team_id,recipe_revision,product_count,assignment_seed,assignment_version)
  values(vset,team,1,p_products,repeat('c',64),1);
 insert into private.catalog_video_recipe_references(video_set_id,team_id,recipe_revision,catalog_intent_id,actor_id) values(vset,team,1,intent,actor);
 for k in 0..p_variants-1 loop
  out:=gen_random_uuid();
  insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
   (out,team,'c0960000-0000-4000-8000-000000000031','o-'||p_name||k,p_name||'-'||k||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
  insert into private.catalog_video_variants(video_set_id,team_id,video_variant_index,request_id,state,output_material_id) values(vset,team,k,gen_random_uuid(),'registered',out);
 end loop;
 insert into private.catalog_video_assignments(video_set_id,team_id,recipe_revision,recipe_row_id,video_variant_index)
  select vset,team,1,x.id::uuid,((x.o-1)%p_variants)::integer from jsonb_array_elements_text(rows) with ordinality x(id,o);
 insert into private.catalog_publication_targets(team_id,kind,video_set_id,recipe_revision) values(team,'video_set',vset,1) returning id into target;
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id)
  values(sheet,team,actor,1,'immediate',target);
 set local session_replication_role=origin;
 return sheet;
end $$;
-- The catalog's growth setting, then a round a worker holds.
create function pg_temp.round(p_catalog uuid,p_grow boolean,p_count integer) returns uuid language plpgsql as $$
declare attempt uuid;due timestamptz:=clock_timestamp();
begin
 update public.team_catalog_update_profiles set grow_products=p_grow,grow_count=p_count,restitch=false where catalog_material_id=p_catalog;
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,lease_owner,lease_expires_at)
  values(p_catalog,'c0960000-0000-4000-8000-000000000011',due,due,'worker',due+interval '5 minutes')
  on conflict(catalog_material_id) do update set round_due_at=excluded.round_due_at,next_attempt_at=excluded.next_attempt_at,lease_owner=excluded.lease_owner,lease_expires_at=excluded.lease_expires_at;
 select a.attempt_id into attempt from public.team_catalog_update_attempts a where a.catalog_material_id=p_catalog and a.round_due_at=due;
 return attempt;
end $$;
create function pg_temp.spread(p_catalog uuid,p_attempt uuid) returns integer language sql as $$
 -- How unevenly the grown recipe uses the variations: the busiest minus the idlest.
 select max(n)-min(n) from (
  select count(z.recipe_row_id)::integer n
    from private.catalog_growth_video_recipes g
    join private.catalog_video_variants v on v.video_set_id=(g.target->>'videoSetId')::uuid
    left join private.catalog_video_assignments z on z.video_set_id=v.video_set_id and z.video_variant_index=v.video_variant_index
     and z.recipe_revision=(g.target->>'recipeRevision')::bigint
   where g.attempt_id=p_attempt group by v.video_variant_index) x;
$$;

-- 1. What a round reads as its number.
select is(private.catalog_round_grow_count('{"growProducts":true,"growCount":7}'),7,'a growing round with a number adds that number');
select is(private.catalog_round_grow_count('{"growProducts":true}'),null,'a growing round without a number keeps the old draw');
select is(private.catalog_round_grow_count('{"growProducts":false,"growCount":7}'),null,'a round that does not grow adds nothing');
select is(private.catalog_round_grow_count('{"growProducts":true,"growCount":2501}'),null,'a number out of range is not followed');
select is(private.catalog_round_grow_count('{"growProducts":true,"growCount":"7"}'),null,'nor is one that is not a number');

-- 2. The round keeps the number it started with.
create temporary table exact as select pg_temp.catalog('exact',4,2) id;
create temporary table exact_round as select pg_temp.round((select id from exact),true,3) id;
select is((select profile_snapshot->>'growCount' from public.team_catalog_update_attempts where attempt_id=(select id from exact_round)),'3','the number is frozen in the round''s snapshot');
select is(public.service_catalog_update_grow_count((select id from exact),'worker'),3,'the worker that holds the round reads it');
select is(public.service_catalog_update_grow_count((select id from exact),'another'),null,'a worker that does not hold the round reads nothing');

-- 3. A round without re-stitch on a catalog with a video set adds that many recipe rows.
select private.prepare_catalog_growth_video_recipe((select id from exact),'worker');
select is((select product_count from private.catalog_growth_video_recipes where attempt_id=(select id from exact_round)),7,'four products and three more');
select is((select jsonb_array_length(recipe_row_ids) from private.catalog_growth_video_recipes where attempt_id=(select id from exact_round)),7,'with a recipe row for each');
select is((select count(*)::integer from private.catalog_video_assignments z join private.catalog_growth_video_recipes g on z.video_set_id=(g.target->>'videoSetId')::uuid and z.recipe_revision=(g.target->>'recipeRevision')::bigint where g.attempt_id=(select id from exact_round)),7,'and a video for each');
select cmp_ok(pg_temp.spread((select id from exact),(select id from exact_round)),'<=',1,'the new rows go to the variations used least');

create temporary table plain as select pg_temp.catalog('plain',4,2) id;
create temporary table plain_round as select pg_temp.round((select id from plain),true,null) id;
select is((select profile_snapshot ? 'growCount' from public.team_catalog_update_attempts where attempt_id=(select id from plain_round)),false,'a catalog without a number freezes none');
select private.prepare_catalog_growth_video_recipe((select id from plain),'worker');
select is((select product_count from private.catalog_growth_video_recipes where attempt_id=(select id from plain_round)),5,'and grows by one, as before');

create temporary table full_sheet as select pg_temp.catalog('full',395,3) id;
create temporary table full_round as select pg_temp.round((select id from full_sheet),true,50) id;
select private.prepare_catalog_growth_video_recipe((select id from full_sheet),'worker');
select is((select product_count from private.catalog_growth_video_recipes where attempt_id=(select id from full_round)),400,'a sheet of a Drive space never goes past 400 products');

create temporary table off as select pg_temp.catalog('off',4,2) id;
create temporary table off_round as select pg_temp.round((select id from off),false,9) id;
select is((select profile_snapshot ? 'growCount' from public.team_catalog_update_attempts where attempt_id=(select id from off_round)),false,'a number kept by a catalog that does not grow is not frozen');

-- 3b. A round that makes video variations plans its rows for the same number.
create function pg_temp.variation_round(p_catalog uuid,p_count integer) returns uuid language plpgsql as $$
declare attempt uuid;due timestamptz:=clock_timestamp();
begin
 update public.team_catalog_update_profiles set grow_products=true,grow_count=p_count,restitch=true,video_variant_count=2 where catalog_material_id=p_catalog;
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at)
  values(p_catalog,'c0960000-0000-4000-8000-000000000011',due,due)
  on conflict(catalog_material_id) do update set round_due_at=excluded.round_due_at,next_attempt_at=excluded.next_attempt_at;
 select a.attempt_id into attempt from public.team_catalog_update_attempts a where a.catalog_material_id=p_catalog and a.round_due_at=due;
 return attempt;
end $$;
create temporary table varied as select pg_temp.catalog('varied',4,2) id;
create temporary table varied_round as select pg_temp.variation_round((select id from varied),6) id;
select is((select product_count from private.catalog_variant_round_snapshots where attempt_id=(select id from varied_round)),10,'a round of variations plans four products and six more');
select is((select jsonb_array_length(recipe_row_ids) from private.catalog_variant_round_snapshots where attempt_id=(select id from varied_round)),10,'with a recipe row for each');
create temporary table varied_plain as select pg_temp.catalog('varied-plain',4,2) id;
create temporary table varied_plain_round as select pg_temp.variation_round((select id from varied_plain),null) id;
select is((select product_count from private.catalog_variant_round_snapshots where attempt_id=(select id from varied_plain_round)),5,'and one more without a number, as before');

-- 4. Saying the number.
select pg_temp.as_user('c0960000-0000-4000-8000-000000000001');
create temporary table said as select pg_temp.catalog('said',4,1) id;
select is(public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),1,'{"growProducts":true,"growCount":12}')->>'growCount','12','the catalog''s settings take a number');
select is((select grow_count from public.list_team_catalog_update_profiles('c0960000-0000-4000-8000-000000000011') where catalog_material_id=(select id from said)),12,'the profile list says it');
select is((select (p->>'grow_count')::integer from jsonb_array_elements(public.list_team_catalog_manager_snapshot('c0960000-0000-4000-8000-000000000011')->'profiles') p where p->>'catalog_material_id'=(select id from said)::text),12,'and so does the manager''s snapshot');
select ok(has_function_privilege('authenticated','public.list_team_catalog_update_profiles(uuid)','execute') and not has_function_privilege('anon','public.list_team_catalog_update_profiles(uuid)','execute'),'the list keeps its grants');
select throws_ok($$select public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),2,'{"growCount":0}')$$,'22023','INVALID_INPUT','zero is not a number of products');
select throws_ok($$select public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),2,'{"growCount":2501}')$$,'22023','INVALID_INPUT','2 500 is the most');
select throws_ok($$select public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),2,'{"growCount":2.5}')$$,'22023','INVALID_INPUT','a fraction is refused');
select throws_ok($$select public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),2,'{"growCount":"12"}')$$,'22023','INVALID_INPUT','text is refused');
select is(public.patch_team_catalog_update_profile('c0960000-0000-4000-8000-000000000011',(select id from said),2,'{"growCount":null}')->'growCount','null'::jsonb,'null goes back to the 1–5 draw');
select is((select grow_products from public.team_catalog_update_profiles where catalog_material_id=(select id from said)),true,'and leaves the growth tick as it was');

-- 5. The space's default for new catalogs.
select is(public.set_team_catalog_updater_grow_count_as_actor('c0960000-0000-4000-8000-000000000011',9,'c0960000-0000-4000-8000-000000000001'),9,'a space says its number');
select public.set_team_catalog_updater_grow('c0960000-0000-4000-8000-000000000011',true);
select is(public.get_team_catalog_updater_grow_count('c0960000-0000-4000-8000-000000000011'),9,'and reads it back');
create temporary table born as select pg_temp.catalog('born',4,1) id;
select is((select grow_count::integer from public.team_catalog_update_profiles where catalog_material_id=(select id from born)),9,'a new catalog starts with the space''s number');

select * from finish();
rollback;
