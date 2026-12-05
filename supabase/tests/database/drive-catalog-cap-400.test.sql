begin;
select plan(25);

-- Owner, 2026-12-05: a Drive space makes catalogs of at most 400 products, an R2 space 2 500 —
-- by safeguards that bring the number down, not by errors.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0296000-0000-4000-8000-000000000001','authenticated','authenticated','cap-drive@test.invalid','{}','{}'),
 ('c0296000-0000-4000-8000-000000000002','authenticated','authenticated','cap-r2@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0296000-0000-4000-8000-000000000001');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('c0296000-0000-4000-8000-000000000002',1000000000);
insert into public.teams(id,name,owner_id) values
 ('c0296000-0000-4000-8000-000000000011','Cap Drive','c0296000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0296000-0000-4000-8000-000000000012','Cap R2','c0296000-0000-4000-8000-000000000002','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0296000-0000-4000-8000-000000000011','c0296000-0000-4000-8000-000000000001','admin'),
 ('c0296000-0000-4000-8000-000000000012','c0296000-0000-4000-8000-000000000002','admin')
on conflict do nothing;

select is(private.catalog_product_cap('c0296000-0000-4000-8000-000000000011'), 400, 'a Drive space holds 400 products a catalog');
select is(private.catalog_product_cap('c0296000-0000-4000-8000-000000000012'), 2500, 'an R2 space holds 2 500');

-- Copies of creatives are shared out again: each keeps at least one, together the cap.
select is((select sum((x->>'copies')::integer)::integer from jsonb_array_elements(
  private.catalog_copies_capped('[{"copies":2000,"pinned":2000},{"copies":499},{"copies":1}]', 400)) x), 400,
  'the copies add up to the cap');
select is(private.catalog_copies_capped('[{"copies":2000,"pinned":2000},{"copies":499},{"copies":1}]', 400),
  '[{"copies":319,"pinned":null},{"copies":80},{"copies":1}]'::jsonb,
  'each keeps its share and at least one, and a pinned number is let go');
select is(private.catalog_copies_capped('[{"copies":300},{"copies":100}]', 400), '[{"copies":300},{"copies":100}]'::jsonb,
  'copies that fit are left alone');
select is(private.catalog_request_capped('{"productCount":2500,"videoVariationCount":1,"creatives":[{"copies":2500}]}', 400),
  '{"productCount":400,"videoVariationCount":1,"creatives":[{"copies":400}]}'::jsonb, 'a request is brought down to the cap');
select is(private.catalog_request_capped('{"productCount":2500}', 2500), '{"productCount":2500}'::jsonb,
  'an R2 request keeps its 2 500');
select ok(private.catalog_request_capped(
  (select jsonb_build_object('productCount', 2500, 'creatives', jsonb_agg(jsonb_build_object('copies', 5))) from generate_series(1, 500)), 400) is null,
  'more creatives than the cap cannot be brought down');

-- The Edge Function's direct creation.
select is(public.service_cap_catalog_request('c0296000-0000-4000-8000-000000000011', 'c0296000-0000-4000-8000-000000000001', '{"productCount":1000}')->'productCount',
  '400'::jsonb, 'a direct creation in a Drive space is brought down');
select is(public.service_cap_catalog_request('c0296000-0000-4000-8000-000000000012', 'c0296000-0000-4000-8000-000000000002', '{"productCount":1000}')->'productCount',
  '1000'::jsonb, 'and left as it is in an R2 space');
select ok(not has_function_privilege('authenticated', 'public.service_cap_catalog_request(uuid,uuid,jsonb)', 'execute'),
  'only the Edge Function asks');
select is(public.service_cap_catalog_request('c0296000-0000-4000-8000-000000000011', 'c0296000-0000-4000-8000-000000000002', '{"productCount":1000}')->'productCount',
  '1000'::jsonb, 'someone outside the space learns nothing from it');

-- Quick catalogs: stored brought down; the R2 row as sent.
create function pg_temp.admit(p_team uuid, p_actor uuid, p_count integer) returns uuid language sql as $$
  select (public.service_admit_quick_catalogs(p_team, p_actor, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('teamId', p_team, 'sourceLink', 'https://example.invalid/',
      'productCount', p_count, 'creatives', jsonb_build_array(jsonb_build_object('copies', p_count)))))->>'id')::uuid
$$;
create temporary table admitted1 on commit drop as select pg_temp.admit('c0296000-0000-4000-8000-000000000011','c0296000-0000-4000-8000-000000000001',2500) as id;
select is((select r.request->>'productCount' from private.quick_catalog_rows r join admitted1 a on r.attempt_id = a.id), '400',
  'a quick catalog of a Drive space is admitted with 400 products');
create temporary table admitted2 on commit drop as select pg_temp.admit('c0296000-0000-4000-8000-000000000011','c0296000-0000-4000-8000-000000000001',900) as id;
select is((select r.request#>>'{creatives,0,copies}' from private.quick_catalog_rows r join admitted2 a on r.attempt_id = a.id), '400',
  'and its creative with 400 copies');
create temporary table admitted3 on commit drop as select pg_temp.admit('c0296000-0000-4000-8000-000000000012','c0296000-0000-4000-8000-000000000002',2500) as id;
select is((select r.request->>'productCount' from private.quick_catalog_rows r join admitted3 a on r.attempt_id = a.id), '2500',
  'a quick catalog of an R2 space keeps 2 500');

-- Launches: the draft is saved with the number it will make.
insert into public.team_launches(id,team_id,created_by,draft_config) values
 ('c0296000-0000-4000-8000-000000000101','c0296000-0000-4000-8000-000000000011','c0296000-0000-4000-8000-000000000001',
  '{"method":"catalog","catalog":{"productCount":1000,"restitchEnabled":true,"videoVariationCount":600},"creatives":[{"copies":900,"pinned":900},{"copies":100,"pinned":null}]}'),
 ('c0296000-0000-4000-8000-000000000102','c0296000-0000-4000-8000-000000000012','c0296000-0000-4000-8000-000000000002',
  '{"method":"catalog","catalog":{"productCount":1000,"restitchEnabled":false}}');
select is((select draft_config#>>'{catalog,productCount}' from public.team_launches where id='c0296000-0000-4000-8000-000000000101'),
  '400', 'a launch draft of a Drive space is saved with 400 products');
select is((select draft_config#>>'{catalog,videoVariationCount}' from public.team_launches where id='c0296000-0000-4000-8000-000000000101'),
  '400', 'and no more variations than products');
select is((select sum((x->>'copies')::integer)::integer from public.team_launches l, jsonb_array_elements(l.draft_config->'creatives') x
  where l.id='c0296000-0000-4000-8000-000000000101'), 400, 'and its creatives share the 400');
select is((select draft_config#>>'{catalog,productCount}' from public.team_launches where id='c0296000-0000-4000-8000-000000000102'),
  '1000', 'an R2 launch draft keeps its number');
update public.team_launches set draft_config = jsonb_set(draft_config, '{catalog,productCount}', '700')
  where id='c0296000-0000-4000-8000-000000000101';
select is((select draft_config#>>'{catalog,productCount}' from public.team_launches where id='c0296000-0000-4000-8000-000000000101'),
  '400', 'a later edit is brought down too');
select is(private.launch_config_capped('{"catalog":{"productCount":2500}}', 400), '{"catalog":{"productCount":400}}'::jsonb,
  'launch defaults are brought down the same way');

-- Creating: a new creation above the cap is refused; one already begun is not.
select throws_ok($$select public.service_begin_catalog_intent('c0296000-0000-4000-8000-000000000011', gen_random_uuid(),
    'c0296000-0000-4000-8000-000000000001', 'product-catalog:cap-new', '{"productCount":401,"catalogImageContractVersion":3}', gen_random_uuid())$$,
  '22023', 'INVALID_INPUT', 'a new Drive creation above 400 is refused');

-- Growing: the space's grow count, and the round's own cap.
select set_config('request.jwt.claims', jsonb_build_object('sub','c0296000-0000-4000-8000-000000000001','role','authenticated')::text, true);
set local role authenticated;
select is(public.set_team_catalog_updater_grow_count_as_actor('c0296000-0000-4000-8000-000000000011', 1000,
  'c0296000-0000-4000-8000-000000000001'), 400, 'a Drive space grows a catalog by 400 at most');
select is(public.set_team_catalog_updater_grow_count_as_actor('c0296000-0000-4000-8000-000000000011', null,
  'c0296000-0000-4000-8000-000000000001'), null::integer, 'clearing the number still clears it');
reset role;
select ok(pg_get_functiondef('private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure) ~ 'private.catalog_product_cap\(c.team_id\)-c.product_count'
  and pg_get_functiondef('private.capture_catalog_round_video_snapshot()'::regprocedure) ~ 'greatest\(c.product_count,least\(private.catalog_product_cap'
  and pg_get_functiondef('private.catalog_nonvideo_update_context(uuid,text)'::regprocedure) ~ 'c.product_count<private.catalog_product_cap\(c.team_id\)',
  'a round grows up to the space''s cap and never below what the catalog holds');

select * from finish();
rollback;
