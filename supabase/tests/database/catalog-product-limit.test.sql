begin;
select plan(43);

-- Owner, 2026-12-05: a catalog is not held to 400 products. 20261227600000 moves every guard of
-- a catalog's row count to 2 500 and leaves the count of different videos and pictures at 400.

-- 1. Tables: each takes 2 500 rows and says so; none still says 400 about products.
select ok(pg_get_constraintdef(c.oid) ~ '\m2500\M' and pg_get_constraintdef(c.oid) !~ '\m400\M',
  c.conrelid::regclass || '.' || c.conname || ' holds 2 500')
from pg_constraint c
where c.conname in (
  'team_product_catalogs_product_count_check', 'catalog_content_receipt_valid',
  'catalog_growth_video_recipes_check', 'catalog_publication_baseline_checks_product_count_check',
  'catalog_publication_target_segments_check', 'catalog_publication_target_segments_row_count_check',
  'catalog_update_content_recipes_recipe_check', 'catalog_updater_variant_requests_product_count_check',
  'catalog_updater_variant_segments_check', 'catalog_updater_variant_segments_row_count_check',
  'catalog_variant_round_snapshots_product_count_check', 'catalog_video_set_recipes_product_count_check',
  'catalog_video_sets_product_count_check', 'launch_catalog_video_segments_check',
  'launch_catalog_video_segments_row_count_check')
order by c.conname;

-- A segment of a long catalog starts past row 399 (20261231730000; production, 2026-12-07: the
-- third creative of a 3 x 200 launch starts at row 400 and was refused).
select ok(pg_get_constraintdef(c.oid) ~ '\m2499\M', c.conname || ' lets a segment start up to row 2 499')
from pg_constraint c
where c.conname in (
  'catalog_publication_target_segments_row_start_check', 'catalog_updater_variant_segments_row_start_check',
  'launch_catalog_video_segments_row_start_check')
order by c.conname;

-- 2. What stays at 400: how many different videos or pictures there are, and one pool draw.
select ok(pg_get_constraintdef(c.oid) ~ '\m400\M', c.conname || ' stays at 400')
from pg_constraint c
where c.conname in (
  'catalog_updater_variant_requests_requested_count_check', 'catalog_variant_round_snapshots_requested_count_check',
  'launch_catalog_video_segments_variant_count_check', 'space_catalog_variant_sets_variant_count_check',
  'team_catalog_update_profiles_video_variant_count_check', 'catalog_global_recipes_requested_count_check')
order by c.conname;

-- 3. Functions: no guard of a product count is left at 400.
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by 1), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and p.prosrc ~ '(n not between 1 and 400|products>400|product_count<400|product_count>=400|400-c\.product_count|products:=least\(400|p_product_count between 1 and 400|productCount''[^\n]{0,40}\m400\M|''product_count'', 1, 400|''copies'', 400|planned not between 1 and 400|generated not between 0 and 400|requested_count and 400)'),
  '', 'no function still holds a product count to 400');

-- 4. Pictures down a catalog longer than one draw.
create function pg_temp.names(p jsonb) returns text language sql as $$
  select string_agg(x.value ->> 'n', ',' order by x.ordinality) from jsonb_array_elements(p) with ordinality x
$$;
select is(pg_temp.names(private.catalog_spread_images('[{"n":"a"},{"n":"b"},{"n":"c"}]', 8, '[]')),
  'a,b,c,a,b,c,a,b', 'the drawn pictures are shown again, in order');
select is(pg_temp.names(private.catalog_spread_images('[{"n":"a"},{"n":"b"},{"n":"c"}]', 3, null)),
  'a,b,c', 'a catalog as long as the draw is the draw');
select is(pg_temp.names(private.catalog_spread_images(
  '[{"n":"hood1","classification":{"mode":"matched","garment":"Hoodie","color":"red"}},
    {"n":"jeans","classification":{"mode":"matched","garment":"Jeans","color":"blue"}},
    {"n":"hood2","classification":{"mode":"matched","garment":"Hoodie","color":"red"}},
    {"n":"plain","classification":{"mode":"unclassified"}}]', 10,
  '[null,null,null,null,{"garment":"Hoodie","color":"red"},{"garment":"Hoodie","color":"red"},
    {"garment":"Jeans","color":"blue"},{"garment":null,"color":null},
    {"garment":"Coat","color":"green"},{"garment":"Hoodie","color":"red"}]')),
  'hood1,jeans,hood2,plain,hood1,hood2,jeans,plain,hood1,hood2',
  'a later row takes a drawn picture of its own garment and colour, else the next in order');
select is(jsonb_array_length(private.catalog_spread_images(
  (select jsonb_agg(jsonb_build_object('n', g)) from generate_series(1, 400) g), 2500, '[]')),
  2500, 'one draw of 400 fills a catalog of 2 500');

-- 5. The draw takes the new count and refuses the next one.
select throws_ok(
  $$select public.service_draw_product_catalog_images_v2('00000000-0000-4000-8000-000000000001', 2501)$$,
  'INVALID_INPUT');
select lives_ok(
  $$select public.service_draw_product_catalog_images_v2('00000000-0000-4000-8000-000000000001', 2500)$$,
  'a space draws for 2 500 products');
select ok(not has_function_privilege('authenticated', 'private.catalog_spread_images(jsonb,integer,jsonb)', 'execute'),
  'the spreading helper is not callable by a signed-in user');
select ok(pg_get_functiondef('public.service_draw_product_catalog_images_v3(uuid,integer,uuid,text,uuid,jsonb)'::regprocedure)
  ~ 'p_attempt,400,epoch', 'the shared pool is still asked for 400 pictures at most');

-- 5a. Guards that read the count as text take it past three digits.
select ok(private.catalog_diagnostic_int_v1('2500'::jsonb, 1, 2500), 'a diagnostic count of 2 500 is a number');
select ok(not private.catalog_diagnostic_int_v1('2501'::jsonb, 1, 2500), 'a diagnostic count of 2 501 is not');
select is(private.catalog_content_diagnostic_receipt(
  '{"content_policy_version":1,"planned_row_count":2500,"automatic_row_count":2000,"retained_row_count":500}'::jsonb,
  2500)->>'status', 'frozen', 'a content receipt of 2 500 rows is read');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','private')
    and p.proname in ('service_link_product_catalog_companion','catalog_diagnostic_int_v1','catalog_content_diagnostic_receipt')
    and p.prosrc like '%{1,3}%'), 0, 'no catalog guard holds a count to three digits');

-- 6. A quick batch as a whole: 50 000 products together, checked before anything is written.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0276000-0000-4000-8000-000000000001','authenticated','authenticated','batch-limit@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('c0276000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c0276000-0000-4000-8000-000000000011','Batch limit','c0276000-0000-4000-8000-000000000001','r2',true);
insert into private.launch_name_templates(team_id,catalog) values
 ('c0276000-0000-4000-8000-000000000011','[{"kind":"text","text":"original"}]');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0276000-0000-4000-8000-000000000011','c0276000-0000-4000-8000-000000000001','admin') on conflict do nothing;
create function pg_temp.batch(p_catalogs integer, p_products integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('teamId','c0276000-0000-4000-8000-000000000011',
    'sourceLink','https://example.invalid/','productCount',p_products))
  from generate_series(1, p_catalogs)
$$;
select throws_ok(
  $$select public.service_admit_quick_catalogs('c0276000-0000-4000-8000-000000000011',
      'c0276000-0000-4000-8000-000000000001', gen_random_uuid(), pg_temp.batch(21, 2500))$$,
  '22023', 'INVALID_INPUT', 'twenty-one catalogs of 2 500 are more than a batch takes');
select throws_ok(
  $$select public.service_admit_quick_catalogs('c0276000-0000-4000-8000-000000000011',
      'c0276000-0000-4000-8000-000000000001', gen_random_uuid(), pg_temp.batch(100, 501))$$,
  '22023', 'INVALID_INPUT', 'a hundred catalogs of 501 are more than a batch takes');
select lives_ok(
  $$select public.service_admit_quick_catalogs('c0276000-0000-4000-8000-000000000011',
      'c0276000-0000-4000-8000-000000000001', gen_random_uuid(), pg_temp.batch(20, 2500))$$,
  'twenty catalogs of 2 500 are admitted');

-- 7. The pictures of a finished update are checked one by one, however often they repeat.
-- A picture that is not published is told so (IMAGE_PUBLICATION_REVOKED); before, 401 rows were
-- refused for their number alone (INVALID_RESPONSE).
create function pg_temp.picture(p_n integer) returns jsonb language sql as $$
  select jsonb_build_object('kind','r2',
    'publicationId', 'c0276000-0000-4000-8000-' || lpad(p_n::text, 12, '0'),
    'poolEntryId', 'c0276001-0000-4000-8000-' || lpad(p_n::text, 12, '0'),
    'publicUrl','https://example.invalid/p.jpg','classification','{}'::jsonb,'revision',1)
$$;
select throws_ok(
  $$select public.service_catalog_image_validate_rows_v2('c0276000-0000-4000-8000-000000000011',
      (select jsonb_agg(pg_temp.picture(1)) from generate_series(1, 2500)))$$,
  'IMAGE_PUBLICATION_REVOKED', 'one picture on 2 500 rows is checked as one picture');
select throws_ok(
  $$select public.service_catalog_image_validate_rows_v2('c0276000-0000-4000-8000-000000000011',
      (select jsonb_agg(pg_temp.picture(g)) from generate_series(1, 900) g))$$,
  'IMAGE_PUBLICATION_REVOKED', '900 different pictures are checked 400 at a time');
select throws_ok(
  $$select public.service_catalog_image_validate_rows_v2('c0276000-0000-4000-8000-000000000011',
      (select jsonb_agg(pg_temp.picture(1)) from generate_series(1, 3)) || '[7]'::jsonb)$$,
  'INVALID_RESPONSE', 'a row that is not a picture is still refused');

select * from finish();
rollback;
