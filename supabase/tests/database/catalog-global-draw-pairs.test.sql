begin;
select plan(16);

-- 20261231650000: a draw whose rows name different garment-and-colour pairs is matched to the
-- pool's pictures in set statements, not row by row against a 750 ms clock (production
-- 2026-12-08: a 300-product catalog of 218 pairs over 598 classified pictures failed with
-- GLOBAL_IMAGE_POOL_UNAVAILABLE three times and passed once with the same rows). A row whose
-- pair no picture has is IMAGE_TEXT_PAIRING_CONFLICT; an empty pool stays POOL_UNAVAILABLE.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05310000-0000-4000-8000-000000000001','authenticated','authenticated','draw-pairs@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05310000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05310000-0000-4000-8000-000000000011','Draw pairs','05310000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05310000-0000-4000-8000-000000000011','05310000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into private.catalog_global_pilot_teams(team_id) values ('05310000-0000-4000-8000-000000000011')
 on conflict do nothing;
update private.catalog_global_policy
   set environment='beta', media_origin='https://img.test', routing_revision='pairs-r1',
       serving_revision='pairs-r1', serving_verified_at=now()
 where singleton;

-- 40 pairs; pair p has 1 + p%3 pictures (79 in all), every one classified.
create temporary table pair_def as
select p, (array['T-Shirt','Tank Top','Polo Shirt','Oxford Shirt','Blouse','Hoodie','Sweatshirt','Cardigan','Sweater','Turtleneck','Crop Top','Midi Dress','Maxi Dress','Wrap Dress','Slip Dress','Shirt Dress','Jumpsuit','Pleated Skirt','Mini Skirt','Chinos','Cargo Pants','Wide Leg Jeans','Slim Jeans','Joggers','Shorts','Leggings','Bomber Jacket','Denim Jacket','Puffer Jacket','Trench Coat','Blazer','Overshirt'])[p%32+1] g,
  (array['black','white'])[p/32+1] c
from generate_series(0,39) p;
insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,
  state,active,content_proof_revision,content_verified_at,content_expires_at)
select id,'beta','g1/'||id::text,md5(id::text)||md5(p::text||'-'||k::text),'image/jpeg',1000,800,800,
  jsonb_build_object('vocabularyVersion','catalog-clothing-v1','mode','matched','garment',g,'color',c),
  'ready',true,'pairs-r1',now(),now()+interval '1 day'
from (select gen_random_uuid() id, d.p, d.g, d.c, k from pair_def d cross join lateral generate_series(0,d.p%3) k) s;
insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state)
select i.id,1,'https://img.test/g/'||replace(i.id::text,'-','')||'.jpg',1,'ready'
from private.catalog_global_images i where i.content_proof_revision='pairs-r1';

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label $$;
create function pg_temp.draw(p_catalog text, p_intent text, p_count integer, p_pairs jsonb) returns jsonb language sql as $$
  select public.service_catalog_global_allocate('05310000-0000-4000-8000-000000000001','05310000-0000-4000-8000-000000000011',
    p_catalog::uuid,p_intent::uuid,p_count,private.catalog_global_epoch('05310000-0000-4000-8000-000000000011'),'refresh',p_pairs) $$;
-- Rows of different pairs: row r asks for pair (r*7)%40.
create function pg_temp.rows(p_count integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('garment',d.g,'color',d.c) order by r) from generate_series(0,p_count-1) r join pair_def d on d.p=(r*7)%40 $$;
-- Rows whose picture is not of the pair the row asked for.
create function pg_temp.mismatched(p_label text, p_pairs jsonb) returns bigint language sql as $$
  select count(*) from jsonb_array_elements(pg_temp.v(p_label)->'images') with ordinality x(e,o)
  where (e->'classification'->>'garment',e->'classification'->>'color')
    is distinct from (p_pairs->(o::int-1)->>'garment',p_pairs->(o::int-1)->>'color') $$;

-- 400 rows over 40 pairs: the largest draw, every row its own pair's picture.
insert into seen select 'big', pg_temp.draw('05310000-0000-4000-8000-0000000000c1','05310000-0000-4000-8000-0000000000a1',400,pg_temp.rows(400));
select is(jsonb_array_length(pg_temp.v('big')->'images'), 400, 'a draw of 400 rows over 40 pairs hands out 400 pictures');
select is(pg_temp.mismatched('big',pg_temp.rows(400)), 0::bigint, 'each row gets a picture of the garment and colour it asked for');
select is((select count(distinct e->>'imageId') from jsonb_array_elements(pg_temp.v('big')->'images') e), 79::bigint,
  'a pair uses all of its own pictures before repeating one');
select is((select count(*) from private.catalog_global_assignments where catalog_id='05310000-0000-4000-8000-0000000000c1'), 79::bigint,
  'one assignment per picture, however many rows show it');
select is((select sum(issued_seq) from private.catalog_global_images where content_proof_revision='pairs-r1'), 79::numeric,
  'each picture issues one slot to the catalog');
select is((select counts from private.catalog_global_journal where flow_id='05310000-0000-4000-8000-0000000000a1' and stage='allocated'),
  '{"rows": 400, "distinct": 79}'::jsonb, 'the journal records the draw');
insert into seen select 'again', pg_temp.draw('05310000-0000-4000-8000-0000000000c1','05310000-0000-4000-8000-0000000000a1',400,pg_temp.rows(400));
select is(pg_temp.v('again')->'images', pg_temp.v('big')->'images', 'the same intent answers the same recipe');

-- Rows that ask for nothing take the pictures no pair took first.
insert into seen select 'mixed', pg_temp.draw('05310000-0000-4000-8000-0000000000c2','05310000-0000-4000-8000-0000000000a2',15,
  (select jsonb_agg(case when r<10 then jsonb_build_object('garment',d.g,'color',d.c) else 'null'::jsonb end order by r)
   from generate_series(0,14) r cross join pair_def d where d.p=2));
select is((select count(*) from jsonb_array_elements(pg_temp.v('mixed')->'images') with ordinality x(e,o)
  where o>10 and e->'classification'->>'garment'=(select g from pair_def where p=2) and e->'classification'->>'color'=(select c from pair_def where p=2)), 0::bigint,
  'rows that ask for nothing do not take the pictures a pair took');
select is((select count(distinct e->>'imageId') from jsonb_array_elements(pg_temp.v('mixed')->'images') with ordinality x(e,o) where o>10), 5::bigint,
  'and they are all different');

-- A pair no picture has: the kept text cannot be matched, whatever the retry.
select throws_ok($$select pg_temp.draw('05310000-0000-4000-8000-0000000000c3','05310000-0000-4000-8000-0000000000a3',3,
  '[{"garment":"Hoodie","color":"black"},{"garment":"Trench Coat","color":"plum"},null]'::jsonb)$$,
  'IMAGE_TEXT_PAIRING_CONFLICT', 'a row whose pair has no picture is a pairing conflict, not an unavailable pool');
select throws_ok($$select pg_temp.draw('05310000-0000-4000-8000-0000000000c4','05310000-0000-4000-8000-0000000000a4',2,
  '[{"garment":null,"color":null},{"garment":null,"color":null}]'::jsonb)$$,
  'IMAGE_TEXT_PAIRING_CONFLICT', 'so is a row that names no single pair when every picture is classified');
select is((select count(*) from private.catalog_global_identities where id in ('05310000-0000-4000-8000-0000000000c3','05310000-0000-4000-8000-0000000000c4')), 0::bigint,
  'a refused draw leaves nothing behind');

-- An unclassified picture fits any row.
insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,
  state,active,content_proof_revision,content_verified_at,content_expires_at)
values ('05310000-0000-4000-8000-0000000000f1','beta','g1/05310000-0000-4000-8000-0000000000f1',repeat('e',64),'image/jpeg',1000,800,800,
  '{"vocabularyVersion":"catalog-clothing-v1","mode":"unclassified","garment":null,"color":null,"reason":"missing"}',
  'ready',true,'pairs-r1',now(),now()+interval '1 day');
insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state)
values ('05310000-0000-4000-8000-0000000000f1',1,'https://img.test/g/0531unclassified.jpg',1,'ready');
insert into seen select 'free', pg_temp.draw('05310000-0000-4000-8000-0000000000c5','05310000-0000-4000-8000-0000000000a5',2,
  '[{"garment":"Hoodie","color":"black"},{"garment":"Trench Coat","color":"plum"}]'::jsonb);
select is(pg_temp.v('free')->'images'->1->>'imageId', '05310000-0000-4000-8000-0000000000f1',
  'a pair with no picture of its own takes an unclassified picture');
select is(pg_temp.v('free')->'images'->0->'classification'->>'garment', 'Hoodie',
  'while a pair with its own pictures keeps to them');

-- No usable picture at all: the pool is unavailable.
update private.catalog_global_images set active=false where content_proof_revision='pairs-r1';
select throws_ok($$select pg_temp.draw('05310000-0000-4000-8000-0000000000c6','05310000-0000-4000-8000-0000000000a6',2,
  '[{"garment":"Hoodie","color":"black"},null]'::jsonb)$$,
  'GLOBAL_IMAGE_POOL_UNAVAILABLE', 'an empty pool is still GLOBAL_IMAGE_POOL_UNAVAILABLE');

select ok(pg_get_functiondef('public.service_catalog_global_allocate(uuid,uuid,uuid,uuid,integer,bigint,text,jsonb)'::regprocedure)
  !~ 'milliseconds', 'no clock bound decides whether a draw is refused');

select * from finish();
rollback;
