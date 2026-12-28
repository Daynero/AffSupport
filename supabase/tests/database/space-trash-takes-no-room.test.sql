begin;
select plan(52);
-- 20270411110000: what goes to the trash of an R2 space gives its room back at once, a catalog leaves
-- with the copies Soty made for it, and all of it takes its room again when it comes back. The numbers
-- are checked each time against a count of the rows themselves, not against other counters.
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '400 days' $$;

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05110000-0000-4000-8000-000000000001','authenticated','authenticated','room@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05110000-0000-4000-8000-000000000001',100000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '05110000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'id')::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (pg_temp.v('space')->>'teamId')::uuid $$;
create function pg_temp.root() returns uuid language sql as $$ select (pg_temp.v('space')->>'rootMaterialId')::uuid $$;
create function pg_temp.admit(p_key text, p_content text, p_bytes bigint) returns jsonb language sql as $$
  select public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object('teamId',pg_temp.team(),'parentMaterialId',pg_temp.root(),
    'name',p_key||' restitched 1.mp4','contentType','video/mp4','bytes',p_bytes::text,'contentId',encode(sha256(p_content::bytea),'hex'),'sha256',null,
    'ingress','explorer','idempotencyKey','room-upload-key-0001-'||p_key,'category','video','classificationSource','mime','fileExtension','mp4')) $$;
create function pg_temp.put(p_label text, p_content text, p_bytes bigint) returns void language plpgsql as $$
declare v_upload uuid := (pg_temp.admit(p_label, p_content, p_bytes)->>'uploadId')::uuid;
begin
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-'||v_upload);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), encode(sha256(p_content::bytea),'hex'), repeat('e',32)||'-1');
  insert into seen select p_label, public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'));
end $$;
create function pg_temp.catalog(p_label text, p_n integer) returns void language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_link jsonb;
begin
  v_link := public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id('orig'));
  select operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
    'catalog:room-'||p_n,'catalog:room-'||p_n,pg_temp.id('orig'),pg_temp.root(),'catalog '||p_n,now()+interval '1 hour',null);
  v_feed := public.service_commit_space_catalog_feed(v_op,pg_temp.owner(),'catalog '||p_n,1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(),pg_temp.id('orig'),(v_feed->>'materialId')::uuid,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(p_n::text,32)||'.csv','videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',repeat(p_n::text,32),'feedBytes',1024),pg_temp.owner());
  insert into seen values (p_label, jsonb_build_object('id', v_feed->>'materialId'));
end $$;
-- A copy Soty re-stitched for the catalog, and the public video made of it.
create function pg_temp.made(p_label text, p_catalog text) returns void language plpgsql as $$
declare v_op uuid := gen_random_uuid(); v_set uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into public.team_operations(id,team_id,actor_id,kind,state,progress,result_material_id,destination_folder_id,idempotency_key,request_nonce,finished_at)
    values (v_op,pg_temp.team(),pg_temp.owner(),'process','succeeded',100,pg_temp.id(p_label),pg_temp.root(),'space-variant:'||v_op,'nonce-'||v_op,now());
  insert into private.team_operation_intents(operation_id,team_id,expected_name,tool_id) values (v_op,pg_temp.team(),p_label||' restitched 1.mp4','restitch');
  insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
    values (v_set,pg_temp.team(),pg_temp.owner(),pg_temp.id('orig'),repeat('d',64),'{}',repeat('a',64),1,'ready',pg_temp.id(p_catalog));
  insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id) values (v_set,0,gen_random_uuid(),pg_temp.team(),pg_temp.id(p_label));
  insert into public.team_material_links(team_id,source_material_id,derivative_material_id,relation,source_name_snapshot,created_by)
    values (pg_temp.team(),pg_temp.id('orig'),pg_temp.id(p_label),'processed_from','orig',pg_temp.owner());
  set local session_replication_role = origin;
  perform public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.id(p_label));
  perform private.space_catalog_use_copy(pg_temp.id(p_catalog), pg_temp.team(), pg_temp.id(p_label), true);
  update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.team() and state='planned';
end $$;
create function pg_temp.act(p_action text, variadic p_labels text[]) returns text language sql as $$
  select 'kind '||(public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action',p_action,'materialIds',(select jsonb_agg(pg_temp.id(l)) from unnest(p_labels) l)))->>'kind') $$;
create function pg_temp.used() returns bigint language sql as $$ select private.space_used_bytes(pg_temp.team()) $$;
-- What stands outside the trash, by the rows themselves; and whether every counter says the same.
create function pg_temp.standing() returns bigint language sql as $$
  select (coalesce((select sum(o.byte_size) from public.space_objects o where o.team_id=pg_temp.team() and o.state='committed'
      and exists (select 1 from public.team_materials m where m.space_object_id=o.id and m.lifecycle='active')),0)
   + coalesce((select sum(c.feed_bytes) from public.team_product_catalogs c join public.team_materials m on m.id=c.material_id
      where c.team_id=pg_temp.team() and m.lifecycle='active'),0)
   + coalesce((select sum(c.size_bytes) from private.catalog_video_r2_copies c where c.team_id=pg_temp.team() and c.state='ready'
      and (not exists (select 1 from private.catalog_video_r2_uses u where u.copy_id=c.id)
        or exists (select 1 from private.catalog_video_r2_uses u join public.team_materials m on m.id=u.catalog_material_id where u.copy_id=c.id and m.lifecycle='active'))),0)
   + coalesce((select sum(i.size_bytes) from private.launch_creative_images i where i.team_id=pg_temp.team() and i.state='ready'
      and exists (select 1 from private.launch_creative_image_uses u join public.team_materials m on m.id=u.catalog_material_id where u.image_id=i.id and m.lifecycle='active')),0))::bigint $$;
create function pg_temp.books() returns text language sql as $$
  select case when pg_temp.used() = pg_temp.standing()
     and pg_temp.used() = (select coalesce(sum(bytes),0) from public.space_storage_usage where team_id=pg_temp.team())
     and pg_temp.used() - coalesce((select sum(size_bytes) from private.launch_creative_images where team_id=pg_temp.team() and space_counted and charged_to is null),0)
       = (select coalesce(sum(bytes),0) from private.space_author_usage where team_id=pg_temp.team())
    then 'right' else format('used %s, standing %s, authors %s', pg_temp.used(), pg_temp.standing(),
      (select sum(bytes) from private.space_author_usage where team_id=pg_temp.team())) end $$;
create function pg_temp.lies(variadic p_labels text[]) returns text language sql as $$
  select string_agg(coalesce(m.lifecycle,'gone')||case when m.folder_trash_root is null then '' else ' under '||coalesce((select s.label from seen s where s.value->>'id'=m.folder_trash_root::text),'?') end, ', ' order by l.n)
    from unnest(p_labels) with ordinality l(label,n) left join public.team_materials m on m.id=pg_temp.id(l.label) $$;
create function pg_temp.limit_to(p_free bigint) returns void language sql as $$
  update public.storage_r2_pilots set max_space_bytes = pg_temp.used() + p_free where user_id=pg_temp.owner() $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Room space','room-space-key-0001');
select set_config('request.jwt.claim.sub', pg_temp.owner()::text, true);
select pg_temp.put('orig','orig',5000);
select pg_temp.put('file','file',1000);
select pg_temp.put('mine','mine',3001), pg_temp.put('both','both',3002), pg_temp.put('kept','kept',3003), pg_temp.put('old-copy','old-copy',3004);
select pg_temp.catalog('gone',1), pg_temp.catalog('stays',2), pg_temp.catalog('old',3);
select pg_temp.made('mine','gone'), pg_temp.made('both','gone'), pg_temp.made('kept','gone'), pg_temp.made('old-copy','old');
-- «both» is shown by an active catalog too; «kept» got a name of its own from a person.
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
  select pg_temp.id('stays'), pg_temp.id('both'), c.id, c.team_id from private.catalog_video_r2_copies c where c.source_material_id=pg_temp.id('both');
update public.team_materials set name='My own name.mp4' where id=pg_temp.id('kept');
insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,mime,size_bytes,state,url,attempt_id)
  select '05110000-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.id('orig'),'1',repeat('a',32),'c1/05110000-0000-4000-8000-0000000000a1','image/jpeg',800,'reserved',null,gen_random_uuid();
insert into private.launch_creative_image_uses(image_id,catalog_material_id,team_id) values ('05110000-0000-4000-8000-0000000000a1',pg_temp.id('gone'),pg_temp.team());
update private.launch_creative_images set state='ready', url='https://videos.test/c1/05110000-0000-4000-8000-0000000000a1' where id='05110000-0000-4000-8000-0000000000a1';
select is(pg_temp.books(), 'right', 'the numbers are right before anything is deleted');
insert into seen select 'full', to_jsonb(pg_temp.used());

-- 1. A file ------------------------------------------------------------------------------------------
select is(pg_temp.act('trash','file'), 'kind ok', 'a file goes to the trash');
select is((pg_temp.v('full')#>>'{}')::bigint - pg_temp.used(), 1000::bigint, 'and its room is free at once');
select is(pg_temp.books(), 'right', 'every counter says so');
select ok(exists(select 1 from public.space_objects where id=(select space_object_id from public.team_materials where id=pg_temp.id('file')) and state='committed')
  and not exists(select 1 from public.space_object_purges where team_id=pg_temp.team()), 'the file itself is still there');
select pg_temp.limit_to(999);
select throws_ok($$select pg_temp.act('restore','file')$$, '55000', 'STORAGE_QUOTA_EXCEEDED', 'one byte short, it does not come back');
select is(pg_temp.lies('file'), 'trashed', 'and stays in the trash');
select is(pg_temp.admit('again','file',1000)->>'kind', 'quota', 'the same bytes uploaded again need their room too');
select pg_temp.limit_to(1000);
select is(pg_temp.act('restore','file'), 'kind ok', 'with room for it, it comes back');
select is(pg_temp.used(), (pg_temp.v('full')#>>'{}')::bigint, 'and takes its room again');
select is(pg_temp.books(), 'right', 'every counter says so');
update public.storage_r2_pilots set max_space_bytes=100000 where user_id=pg_temp.owner();

-- 2. A catalog -----------------------------------------------------------------------------------------
select is(pg_temp.act('trash','gone'), 'kind ok', 'a catalog goes to the trash');
select is(pg_temp.lies('gone','mine','both','kept'), 'trashed, trashed under gone, active, active',
 'its copy goes under it; what an active catalog shows and what a person named stay');
select is((pg_temp.v('full')#>>'{}')::bigint - pg_temp.used(), (1024 + 3001 + 3001 + 3003 + 800)::bigint,
 'the feed, the copy, two public videos and the picture are free at once');
select is(pg_temp.books(), 'right', 'every counter says so');
select is((select count(*)::integer from private.catalog_video_r2_copies where team_id=pg_temp.team() and state='ready'
  and source_material_id in (pg_temp.id('mine'),pg_temp.id('both'),pg_temp.id('kept'))), 3, 'the public videos stay up while it can come back');
select private.space_trash_companions(pg_temp.team(), array[pg_temp.id('gone')]);
select private.space_catalog_settle(pg_temp.team(), pg_temp.id('gone'));
select is(pg_temp.books(), 'right', 'settled again, nothing is taken off twice');
select public.service_record_catalog_feed(pg_temp.id('gone'), (select feed_id from public.team_product_catalogs where material_id=pg_temp.id('gone')),
  1500, (select feed_revision from public.team_product_catalogs where material_id=pg_temp.id('gone')));
select is(pg_temp.books(), 'right', 'a feed written for it meanwhile takes no room');
select pg_temp.limit_to(5000);
select throws_ok($$select pg_temp.act('restore','gone')$$, '55000', 'STORAGE_QUOTA_EXCEEDED', 'without room for all of it, it does not come back');
select is(pg_temp.lies('gone','mine'), 'trashed, trashed under gone', 'and nothing of it moved');
update public.storage_r2_pilots set max_space_bytes=100000 where user_id=pg_temp.owner();
select is(pg_temp.act('restore','gone'), 'kind ok', 'with room for it, it comes back');
select is(pg_temp.lies('gone','mine','both','kept'), 'active, active, active, active', 'with its copy');
select is(pg_temp.used(), (pg_temp.v('full')#>>'{}')::bigint - 1024 + (select feed_bytes from public.team_product_catalogs where material_id=pg_temp.id('gone')),
 'and takes its room again');
select is(pg_temp.books(), 'right', 'every counter says so');

-- 3. A public video two catalogs show --------------------------------------------------------------------
select pg_temp.act('trash','gone'), pg_temp.act('trash','stays');
select is(pg_temp.books(), 'right', 'with both catalogs in the trash the shared video takes no room');
select is(pg_temp.act('restore','stays'), 'kind ok', 'one of them comes back');
select is(pg_temp.books(), 'right', 'and the video counts again, once');

-- 4. Erased for good ----------------------------------------------------------------------------------------
create function pg_temp.busy() returns trigger language plpgsql as $$ begin raise exception 'busy' using errcode='55P03'; end $$;
select pg_temp.act('trash','file');
create trigger zz_busy before delete on public.team_materials for each row when (old.name like 'file %') execute function pg_temp.busy();
insert into seen select 'emptied', public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('gone'),pg_temp.id('file')]);
select is(pg_temp.v('emptied')->>'deleted', '1', 'the catalog is erased');
select is(pg_temp.v('emptied')->>'remaining', '1', 'a file somebody works on is said to be still to do');
select is(coalesce(pg_temp.v('emptied')->>'held','0'), '0', 'and not to be held');
select is(pg_temp.lies('gone','both','file'), 'gone, active, trashed', 'the copy of an active catalog stays');
select is(pg_temp.books(), 'right', 'erasing frees nothing twice');
select is((select count(*)::integer from private.space_catalog_uncounted where catalog_id=pg_temp.id('gone')), 0, 'and leaves no mark behind');
drop trigger zz_busy on public.team_materials;
select is(public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id('file')])->>'deleted', '1', 'a moment later the file goes too');

-- 5. What was in the trash before ------------------------------------------------------------------------------
-- As the rows stood on the day: the file counted as trash, the catalog alone, its copy among the files.
select pg_temp.put('old-file','old-file',1200);
select pg_temp.act('trash','old-file');
update public.space_object_refs set counted=true where owner_id=pg_temp.id('old-file');
update public.team_materials set lifecycle='trashed', trashed_at=now()-interval '2 days' where id=pg_temp.id('old');
select is(pg_temp.used() - pg_temp.standing(), (1200 + 1024 + 3004)::bigint, 'the trash of before still takes room');
select ok(private.space_trash_waits(pg_temp.team()) and private.space_storage_sweeper_has_work(), 'which is work for the sweeper');
select is(public.service_expire_space_trash(200), 0, 'it erases nothing');
select is(pg_temp.lies('old','old-copy','old-file'), 'trashed, trashed under old, trashed', 'the copy lies under its catalog');
select is((select trashed_at from public.team_materials where id=pg_temp.id('old-copy')), (select trashed_at from public.team_materials where id=pg_temp.id('old')),
 'for as long as the catalog does');
select is(pg_temp.books(), 'right', 'and the room is free, with nobody asking');
select ok(not private.space_trash_waits(pg_temp.team()), 'after which the trash waits for nothing');
select is(pg_temp.act('restore','old'), 'kind ok', 'such a catalog comes back as well');
select is(pg_temp.lies('old','old-copy')||' '||pg_temp.books(), 'active, active right', 'with its copy and its room');

-- 6. A file in the trash gets other bytes ------------------------------------------------------------------------
select pg_temp.put('swap','swap',1700), pg_temp.put('lying','lying',400), pg_temp.put('spare','spare',90);
select pg_temp.act('trash','lying');
insert into seen select 'before-swap', to_jsonb(pg_temp.used());
select private.space_exchange_material_objects(pg_temp.team(), pg_temp.id('swap'), pg_temp.id('lying'), null);
select is(pg_temp.used() - (pg_temp.v('before-swap')#>>'{}')::bigint, (400 - 1700)::bigint, 'two files change places: the one outside the trash is what counts');
select is(pg_temp.books(), 'right', 'every counter says so');
select is((select string_agg(category||' '||counted, ', ') from public.space_object_refs where owner_id=pg_temp.id('lying')), 'trash false', 'the one in the trash still takes no room');
select private.space_exchange_material_objects(pg_temp.team(), pg_temp.id('swap'), pg_temp.id('lying'), null);
select is(pg_temp.used(), (pg_temp.v('before-swap')#>>'{}')::bigint, 'and back');
select private.space_replace_material_object(pg_temp.team(), pg_temp.id('lying'),
  (select space_object_id from public.team_materials where id=pg_temp.id('spare')), null, '{}');
select is(pg_temp.used()||' '||pg_temp.books(), (pg_temp.v('before-swap')#>>'{}')||' right', 'new content of a file in the trash takes no room either');
select pg_temp.act('trash','spare');
select is((pg_temp.v('before-swap')#>>'{}')::bigint - pg_temp.used(), 90::bigint, 'bytes two files share are free when both are in the trash');
select pg_temp.act('restore','lying','spare');
select is(pg_temp.used()||' '||pg_temp.books(), (pg_temp.v('before-swap')#>>'{}')||' right', 'and count once when both are back');

-- 7. ------------------------------------------------------------------------------------------------------------
select ok(private.task_cleanup_coverage_verified(), 'the search for files of finished tasks still covers every table');
select ok(not has_table_privilege('authenticated','private.space_catalog_uncounted','select')
  and not has_function_privilege('authenticated','private.space_catalog_settle(uuid,uuid)','execute'), 'nobody outside reads or runs any of it');
select * from finish();
rollback;
