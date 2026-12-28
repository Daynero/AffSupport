begin;
select plan(46);

-- 20270420100000: what an R2 space holds is told to everybody in it, and what lies in the trash is
-- told beside it, counted in nothing. Two catalogs of one space share a video copy and a launch
-- picture; they are put into the trash and brought back the way a person does it. What is used and
-- what is in the trash always make the same sum; what is shared stays with the living catalog.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
select ('05740000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated',
  'everyone-'||n||'@test.invalid','{}','{}' from generate_series(1,6) as n;
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05740000-0000-4000-8000-000000000001',100000);

create temporary table seen(label text, value jsonb);
grant all on seen to authenticated;
create function pg_temp.who(n integer) returns uuid language sql as $$
  select ('05740000-0000-4000-8000-00000000000'||n)::uuid $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$
  select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (pg_temp.v('space')->>'teamId')::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select (pg_temp.v('space')->>'rootMaterialId')::uuid $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.who(1), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', 'explorer', 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.who(1), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.who(1), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.who(1),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
-- A catalog of the space with its feed (100) and two variations (10 each).
create function pg_temp.catalog(p_label text, p_video uuid, p_feed text) returns void language plpgsql as $$
declare v_catalog uuid := gen_random_uuid(); v_set uuid := gen_random_uuid(); v_output jsonb; i integer;
begin
  insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind)
  values (v_catalog, pg_temp.team(), pg_temp.root()::text, 'Catalog '||p_label, 'file', 'other', p_video, 'product_catalog');
  insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by)
  values (v_catalog, pg_temp.team(), 'https://offer.test/?s=1', 3,
    'https://catalog-videos-beta.soty.pp.ua/feeds/'||p_feed||'.csv', 'https://catalog-videos-beta.soty.pp.ua/v/x.mp4', '{}', pg_temp.who(1));
  perform public.service_record_catalog_feed(v_catalog, p_feed, 100, 0);
  insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
  values (v_set, pg_temp.team(), pg_temp.who(1), repeat('a',64), '{}', repeat('d',64), 2, 'ready', v_catalog);
  for i in 0..1 loop
    v_output := pg_temp.upload('variant-key-'||p_label||'-'||i||'-00000', lpad(to_hex(i), 32, '0')||p_feed, 10, p_label||' variation '||i||'.mp4');
    insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
    values (v_set, i, gen_random_uuid(), pg_temp.team(), (v_output->>'id')::uuid);
    perform private.space_material_ref_sync((v_output->>'id')::uuid);
    insert into seen values (p_label||i, jsonb_build_object('id', v_output->>'id'));
  end loop;
  insert into seen values (p_label, jsonb_build_object('id', v_catalog));
end $$;
-- A launch picture of the space, published, used by these catalogs.
create function pg_temp.picture(p_n integer, p_source uuid, p_bytes integer, p_catalogs uuid[]) returns void
language plpgsql as $$
declare v_id uuid := ('05740000-0000-4000-8000-0000000000a'||p_n)::uuid;
begin
  insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,attempt_id)
  values (v_id, pg_temp.team(), p_source, p_n::text, repeat(p_n::text,32), 'c1/'||v_id, gen_random_uuid());
  update private.launch_creative_images set state='ready', mime='image/jpeg', size_bytes=p_bytes,
    url='https://videos.test/c1/'||v_id where id=v_id;
  insert into private.launch_creative_image_uses(image_id,catalog_material_id,team_id)
  select v_id, used, pg_temp.team() from unnest(p_catalogs) as used;
end $$;
-- The real way into the trash and out of it.
create function pg_temp.act(p_who integer, p_action text, p_label text) returns text language sql as $$
  select public.service_mutate_space_materials(pg_temp.who(p_who), pg_temp.team(),
    jsonb_build_object('action',p_action,'materialIds',jsonb_build_array(pg_temp.id(p_label))))->>'kind' $$;
create function pg_temp.sign_in(p_who integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.who(p_who)::text, true) $$;
create function pg_temp.summary() returns jsonb language sql as $$
  select public.get_space_storage_summary(pg_temp.team()) $$;
create function pg_temp.list(p_category text) returns jsonb language sql as $$
  select public.list_space_storage_items(pg_temp.team(), p_category, 'size', null, null, 100) $$;
-- What the owner is told now: kept under its label.
create function pg_temp.look(p_label text) returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(1);
  insert into seen values (p_label||':summary', pg_temp.summary()),
    (p_label||':catalogs', pg_temp.list('catalogs')), (p_label||':trash', pg_temp.list('trash'));
end $$;
create function pg_temp.segment(p_label text, p_category text) returns bigint language sql as $$
  select (s->>'bytes')::bigint from jsonb_array_elements(pg_temp.v(p_label||':summary')->'segments') as e(s)
  where s->>'category' = p_category $$;
create function pg_temp.scale(p_label text) returns text language sql as $$
  select pg_temp.segment(p_label,'catalogs')||' '||(pg_temp.v(p_label||':summary')->>'trashBytes')||' '||(pg_temp.v(p_label||':summary')->>'usedBytes') $$;
-- The segments, the trash among them, are what is used; the list of the trash is what lies there.
create function pg_temp.adds_up(p_label text) returns boolean language sql as $$
  select (select sum((s->>'bytes')::bigint) from jsonb_array_elements(pg_temp.v(p_label||':summary')->'segments') as e(s))
      = (pg_temp.v(p_label||':summary')->>'usedBytes')::bigint
    and pg_temp.segment(p_label,'trash') = 0
    and coalesce((select sum((i->>'bytes')::bigint) from jsonb_array_elements(pg_temp.v(p_label||':trash')->'items') as e(i)), 0)
      = (pg_temp.v(p_label||':summary')->>'trashBytes')::bigint
    and coalesce((select bool_and(i->>'freedBytes' = '0' and i->>'sharedBytes' = '0' and (i->>'trashed')::boolean)
      from jsonb_array_elements(pg_temp.v(p_label||':trash')->'items') as e(i)), true) $$;
create function pg_temp.names(p_label text, p_category text) returns text language sql as $$
  select coalesce(string_agg((i->>'name')||'='||(i->>'bytes'), ', ' order by i->>'name'),'')
  from jsonb_array_elements(pg_temp.v(p_label||':'||p_category)->'items') as e(i) $$;

create function pg_temp.freed(p_label text, p_name text) returns text language sql as $$
  select i->>'freedBytes' from jsonb_array_elements(pg_temp.v(p_label||':catalogs')->'items') as e(i) where i->>'name' = p_name $$;

create function pg_temp.until() returns table (id uuid, at timestamptz) language sql security definer as $$
  select m.id, private.space_trash_until(m.trashed_at) from public.team_materials as m
  where m.team_id = pg_temp.team() and m.lifecycle = 'trashed' and m.folder_trash_root is null $$;

-- The fixture -------------------------------------------------------------------------------------
insert into seen select 'space', public.service_create_r2_space(pg_temp.who(1),'Everyone space','everyone-space-key1');
insert into public.team_members(team_id,user_id,base_role) values
 (pg_temp.team(), pg_temp.who(2), 'editor'), (pg_temp.team(), pg_temp.who(3), 'viewer'),
 (pg_temp.team(), pg_temp.who(4), 'admin'), (pg_temp.team(), pg_temp.who(6), 'editor');
update public.team_members set status='removed', removed_at=now() where team_id=pg_temp.team() and user_id=pg_temp.who(6);
insert into seen select 'a', pg_temp.upload('everyone-a-key-001', repeat('1',64), 1000, 'Clip A.mp4');
insert into seen select 'b', pg_temp.upload('everyone-b-key-001', repeat('2',64), 2000, 'Clip B.mp4');
insert into seen select 'c', pg_temp.upload('everyone-c-key-001', repeat('3',64), 300, 'Clip C.mp4');
insert into seen select 'done', to_jsonb(pg_temp.act(1, 'trash', 'c'));
select pg_temp.catalog('one', pg_temp.id('a'), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
select pg_temp.catalog('two', pg_temp.id('b'), 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
insert into private.catalog_video_r2_copies(id,team_id,source_material_id,source_version,size_bytes,part_bytes)
values ('05740000-0000-4000-8000-0000000000c1', pg_temp.team(), pg_temp.id('a'), 'space-v1:'||repeat('1',64), 700, 5242880);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where id='05740000-0000-4000-8000-0000000000c1';
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id) values
 (pg_temp.id('one'), pg_temp.id('a'), '05740000-0000-4000-8000-0000000000c1', pg_temp.team()),
 (pg_temp.id('two'), pg_temp.id('a'), '05740000-0000-4000-8000-0000000000c1', pg_temp.team());
select pg_temp.picture(1, pg_temp.id('a'), 40, array[pg_temp.id('one'), pg_temp.id('two')]);
select pg_temp.picture(2, pg_temp.id('b'), 50, array[pg_temp.id('one')]);

-- 1. Before the trash -----------------------------------------------------------------------------
select pg_temp.look('before');
select is(pg_temp.scale('before'), '1030 300 4030',
 'catalogs: feeds 200, variations 40, the copy 700, pictures 90; the deleted clip lies in the trash and is not used');
select ok(pg_temp.adds_up('before'), 'the segments are what is used, the list is what the trash holds');
select is(pg_temp.names('before','catalogs'), 'Catalog one=910, Catalog two=860', 'both catalogs are listed with the catalogs');
select is(pg_temp.names('before','trash'), 'Clip C.mp4=300', 'the trash holds the clip');
select ok(not (pg_temp.v('before:summary') ? 'space'), 'a summary of the whole space carries no second key');

select is(pg_temp.freed('before','Catalog two'), '120', 'deleting catalog two would free what it does not share');

-- 2. One in the trash -----------------------------------------------------------------------------
select is(pg_temp.act(1, 'trash', 'one'), 'ok', 'catalog one is deleted');
select pg_temp.look('one');
select is(pg_temp.scale('one'), '860 470 3860',
 'its feed, variations and its own picture leave the space for the trash; what catalog two also uses stays');
select ok(pg_temp.adds_up('one'), 'both sums hold');
select is(pg_temp.names('one','catalogs'), 'Catalog two=860', 'the list of catalogs has the live one only');
select is(pg_temp.names('one','trash'), 'Catalog one=170, Clip C.mp4=300',
 'the deleted one is in the list of the trash, once, and none of its files stands beside it');
select is(pg_temp.freed('one','Catalog two'), '860', 'and with catalog one in the trash, all of it');
select is((pg_temp.v('one:trash')->>'total'), '2', 'and the total says two');

-- 3. Both in the trash ----------------------------------------------------------------------------
select is(pg_temp.act(1, 'trash', 'two'), 'ok', 'catalog two is deleted');
select pg_temp.look('both');
select is(pg_temp.scale('both'), '0 1330 3000', 'the shared copy and picture go with the last catalog, once');
select ok(pg_temp.adds_up('both'), 'both sums hold: a shared copy is in one row');
select is(pg_temp.names('both','catalogs'), '', 'no catalog is listed with the catalogs');
select is((pg_temp.v('both:trash')->>'total'), '3', 'both are in the trash');

-- 4. Both restored --------------------------------------------------------------------------------
select is(pg_temp.act(1, 'restore', 'one') || pg_temp.act(1, 'restore', 'two'), 'okok', 'both come back');
select pg_temp.look('after');
select is(pg_temp.scale('after'), pg_temp.scale('before'), 'the scale is as it was');
select ok(pg_temp.adds_up('after'), 'and both sums');
select is(pg_temp.names('after','catalogs'), pg_temp.names('before','catalogs'), 'and so is the list of catalogs');
select is(pg_temp.names('after','trash'), pg_temp.names('before','trash'), 'and of the trash');

-- 5. A variation in the trash by itself is counted once -------------------------------------------
select is(pg_temp.act(1, 'trash', 'one0'), 'ok', 'a variation file is deleted by itself');
select pg_temp.look('file');
select is(pg_temp.scale('file'), '1020 310 4020', 'its ten bytes are in the trash');
select is(pg_temp.act(1, 'trash', 'one'), 'ok', 'then its catalog');
select pg_temp.look('filecat');
select is(pg_temp.scale('filecat'), '860 470 3860', 'and the variation is not counted twice');
select ok(pg_temp.adds_up('filecat'), 'both sums hold');
select is(pg_temp.names('filecat','trash'), 'Catalog one=160, Clip C.mp4=300, one variation 0.mp4=10',
 'the file deleted before its catalog is listed by itself only');
select is(pg_temp.act(1, 'restore', 'one') || pg_temp.act(1, 'restore', 'one0'), 'okok', 'both come back');
select pg_temp.look('back');
select is(pg_temp.scale('back'), pg_temp.scale('before'), 'into the space, as before');
select is(pg_temp.names('back','catalogs') || ' / ' || pg_temp.names('back','trash'),
 pg_temp.names('before','catalogs') || ' / ' || pg_temp.names('before','trash'), 'in both lists');

-- 6. Who reads ------------------------------------------------------------------------------------
insert into seen select 'done', to_jsonb(pg_temp.act(1, 'trash', 'one'));
select pg_temp.look('owner');
set local role authenticated;
select pg_temp.sign_in(2);
select is(pg_temp.summary(), pg_temp.v('owner:summary'), 'an editor is told what the owner is');
select is(jsonb_build_array(pg_temp.list('catalogs'), pg_temp.list('trash')),
 jsonb_build_array(pg_temp.v('owner:catalogs'), pg_temp.v('owner:trash')), 'the lists too');
select pg_temp.sign_in(3);
select is(pg_temp.summary(), pg_temp.v('owner:summary'), 'a viewer is told what the owner is');
select is(jsonb_build_array(pg_temp.list('catalogs'), pg_temp.list('trash')),
 jsonb_build_array(pg_temp.v('owner:catalogs'), pg_temp.v('owner:trash')), 'the lists too');
select pg_temp.sign_in(4);
select is(pg_temp.summary(), pg_temp.v('owner:summary'), 'an admin is told what the owner is');
select is(jsonb_build_array(pg_temp.list('catalogs'), pg_temp.list('trash')),
 jsonb_build_array(pg_temp.v('owner:catalogs'), pg_temp.v('owner:trash')), 'the lists too');
select pg_temp.sign_in(5);
select throws_ok($$select pg_temp.summary()$$, 'PERMISSION_DENIED', 'a stranger reads no numbers');
select throws_ok($$select pg_temp.list('trash')$$, 'PERMISSION_DENIED', 'and no list');
select pg_temp.sign_in(6);
select throws_ok($$select pg_temp.summary()$$, 'PERMISSION_DENIED', 'nor does a former member');
select throws_ok($$select pg_temp.list('catalogs')$$, 'PERMISSION_DENIED', 'nor a list');
reset role;
select throws_ok($$select pg_temp.act(3, 'trash', 'two')$$, 'PERMISSION_DENIED', 'a viewer deletes nothing');
select throws_ok($$select pg_temp.act(3, 'restore', 'one')$$, 'PERMISSION_DENIED', 'and restores nothing');

-- 7. When it goes ---------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.sign_in(3);
select is((select array_agg(t.delete_after order by t.id) from public.list_team_trashed_materials_v2(pg_temp.team()) as t),
 (select array_agg(private_until.at order by private_until.id) from pg_temp.until() as private_until),
 'the trash says of each thing the moment the sweeper goes by');
select ok((select bool_and(t.delete_after > t.trashed_at) from public.list_team_trashed_materials_v2(pg_temp.team()) as t),
 'which is after it was deleted');
reset role;

select * from finish();
rollback;
