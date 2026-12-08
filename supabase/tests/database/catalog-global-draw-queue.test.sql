begin;
select plan(8);

-- 20261229000000: a draw of the shared picture pool takes its turn (one advisory lock per pool
-- environment, waited for up to six seconds) instead of skipping the pictures other draws hold.
-- Eight draws at once are measured outside pgTAP (one session cannot wait for itself); here: the
-- draw still works, takes the turn, answers a repeated intent before the queue, and leaves the
-- caller's lock_timeout as it was.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05290000-0000-4000-8000-000000000001','authenticated','authenticated','draw-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05290000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05290000-0000-4000-8000-000000000011','Draw queue','05290000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05290000-0000-4000-8000-000000000011','05290000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into private.catalog_global_pilot_teams(team_id) values ('05290000-0000-4000-8000-000000000011')
 on conflict do nothing;
update private.catalog_global_policy
   set environment='beta', media_origin='https://img.test', routing_revision='queue-r1',
       serving_revision='queue-r1', serving_verified_at=now()
 where singleton;
insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,
  state,active,content_proof_revision,content_verified_at,content_expires_at)
select id,'beta','g1/'||id::text,md5(id::text)||md5(n::text),'image/jpeg',1000,800,800,
  jsonb_build_object('vocabularyVersion','catalog-clothing-v1','mode','unclassified','garment',null,'color',null,'reason','missing'),
  'ready',true,'queue-r1',now(),now()+interval '1 day'
from (select gen_random_uuid() id, n from generate_series(1,30) n) g;
insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state)
select i.id,1,'https://img.test/g/'||replace(i.id::text,'-','')||'.jpg',1,'ready'
from private.catalog_global_images i where i.content_proof_revision='queue-r1';

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label $$;
create function pg_temp.draw() returns jsonb language sql as $$
  select public.service_catalog_global_allocate('05290000-0000-4000-8000-000000000001','05290000-0000-4000-8000-000000000011',
    '05290000-0000-4000-8000-0000000000c1','05290000-0000-4000-8000-0000000000a1',20,
    private.catalog_global_epoch('05290000-0000-4000-8000-000000000011'),'create','[]'::jsonb) $$;
-- The turn: the advisory lock of this pool environment, as pg_locks shows a bigint key.
create function pg_temp.has_turn() returns boolean language sql as $$
  select exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.objsubid=1
    and l.classid=((k>>32)&4294967295)::oid and l.objid=(k&4294967295)::oid)
  from (select hashtextextended('catalog-global-draw:beta',520) k) key $$;

select ok(not pg_temp.has_turn(), 'no turn is held before a draw');
set local lock_timeout = '2s';
insert into seen select 'first', pg_temp.draw();
select is(jsonb_array_length(pg_temp.v('first')->'images'), 20, 'a draw hands out the pictures it was asked for');
select is(pg_temp.v('first')->>'reused', 'false', 'as a new recipe');
select ok(pg_temp.has_turn(), 'it took the pool''s turn, held until its transaction ends');
select is(current_setting('lock_timeout'), '2s', 'and the caller''s lock_timeout is as it was');
insert into seen select 'again', pg_temp.draw();
select is(pg_temp.v('again')->>'reused', 'true', 'the same intent answers the same recipe');
select is(pg_temp.v('again')->'images', pg_temp.v('first')->'images', 'with the same pictures');
select ok(pg_get_functiondef('public.service_catalog_global_allocate(uuid,uuid,uuid,uuid,integer,bigint,text,jsonb)'::regprocedure)
  ~ E'set_config\\(''lock_timeout'',''6s'',true\\);\\s+perform pg_advisory_xact_lock\\(hashtextextended\\(''catalog-global-draw:''[^\\n]*\\n\\s*perform set_config\\(''lock_timeout'',''50ms'',true\\);\\s+started:=clock_timestamp\\(\\);',
  'the wait is bounded at six seconds, and the draw''s own work starts with the turn');

select * from finish();
rollback;
