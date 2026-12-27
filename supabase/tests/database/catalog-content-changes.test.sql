begin;
select plan(27);

-- 091 wave 5 (20270126100000): «Change a catalog's content». A change needs edit and process,
-- answers a busy catalog with its word, holds the catalog the way the 081 editor does (so the
-- editor does not enter), keeps only what it changed and can be given back.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('09100000-0000-4000-8000-000000000001','authenticated','authenticated','content-owner@test.invalid','{}','{}'),
 ('09100000-0000-4000-8000-000000000002','authenticated','authenticated','content-editor@test.invalid','{}','{}'),
 ('09100000-0000-4000-8000-000000000003','authenticated','authenticated','content-runner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('09100000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('09100000-0000-4000-8000-000000000011','Content R2','09100000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role,permission_overrides) values
 ('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000001','admin','{}'),
 ('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000002','viewer','{"edit": true, "process": false}'),
 ('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000003','viewer','{"edit": false, "process": true}')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('09100000-0000-4000-8000-000000000101','09100000-0000-4000-8000-000000000011','Content R2','folder');
update public.teams set storage_root_material_id='09100000-0000-4000-8000-000000000101'
 where id='09100000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('09100000-0000-4000-8000-000000000201','09100000-0000-4000-8000-000000000011',repeat('9',64),1000,'video/mp4',
  't/09100000-0000-4000-8000-000000000011/o/'||repeat('9',64));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values
 ('09100000-0000-4000-8000-000000000103','09100000-0000-4000-8000-000000000011',
  '09100000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4','09100000-0000-4000-8000-000000000201');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values
 ('09100000-0000-4000-8000-000000000102','09100000-0000-4000-8000-000000000011',
  '09100000-0000-4000-8000-000000000101','Clip catalog','file','other',
  '09100000-0000-4000-8000-000000000103','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
values ('09100000-0000-4000-8000-000000000102','09100000-0000-4000-8000-000000000011','https://offer.test/?s=1',2,
  'https://catalog-videos-beta.soty.pp.ua/feeds/dddddddddddddddddddddddddddddddd.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4',
  '{"title":"A","description":"a","price":10,"imageLink":"https://i.test/a.png","rows":[{"title":"A","description":"a","price":10,"imageLink":"https://i.test/a.png"},{"title":"B","description":"b","price":12,"imageLink":"https://i.test/b.png"}]}');
select public.service_record_catalog_feed('09100000-0000-4000-8000-000000000102',repeat('d',32),1000,0);
insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch)
values ('09100000-0000-4000-8000-000000000102','09100000-0000-4000-8000-000000000011',true,true,false,false,false)
on conflict (catalog_material_id) do update set refresh_texts = true;
insert into public.team_catalog_updaters(team_id) values('09100000-0000-4000-8000-000000000011') on conflict do nothing;
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
values ('09100000-0000-4000-8000-000000000102','09100000-0000-4000-8000-000000000011','1d',now()+interval '1 day');

create function pg_temp.rev() returns text language sql as $$
  select (public.service_catalog_content_context('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000001',
    array['09100000-0000-4000-8000-000000000102']::uuid[],'price') -> 'catalogs' -> 0 ->> 'revision') $$;
create function pg_temp.begin(p_change uuid, p_kind text, p_patch jsonb, p_rev text default null) returns jsonb language sql as $$
  select public.service_begin_catalog_content_change('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000001',
    '09100000-0000-4000-8000-000000000102',p_change,'09100000-0000-4000-8000-0000000b0001','w1',
    jsonb_build_object('kind',p_kind,'params',jsonb_build_object('kind',p_kind),'revision',coalesce(p_rev,pg_temp.rev()),'patch',p_patch)) $$;
create function pg_temp.blocker() returns text language sql as $$
  select private.catalog_content_blocker('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000102') $$;

-- Rights: edit and process, both.
select throws_ok($$select public.service_catalog_content_context('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000002',
  array['09100000-0000-4000-8000-000000000102']::uuid[],'link')$$,'42501','PERMISSION_DENIED','edit alone is not enough');
select throws_ok($$select public.service_catalog_content_context('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000003',
  array['09100000-0000-4000-8000-000000000102']::uuid[],'link')$$,'42501','PERMISSION_DENIED','nor is process alone');
select ok(has_function_privilege('service_role','public.service_begin_catalog_content_change(uuid,uuid,uuid,uuid,uuid,text,jsonb)','execute')
  and not has_function_privilege('authenticated','public.service_begin_catalog_content_change(uuid,uuid,uuid,uuid,uuid,text,jsonb)','execute')
  and not has_function_privilege('service_role','private.catalog_content_write(uuid,text,jsonb,uuid,boolean)','execute'),
  'only the service role calls the change, nobody the writer directly');

-- Each blocker, its word.
select is(pg_temp.blocker(), null, 'a free catalog has no blocker');
update public.team_catalog_updater_items set round_due_at=now() where catalog_material_id='09100000-0000-4000-8000-000000000102';
select is(pg_temp.blocker(), 'queued', 'a round open is «queued»');
update public.team_catalog_updater_items set lease_owner='worker-1',lease_expires_at=now()+interval '1 minute'
 where catalog_material_id='09100000-0000-4000-8000-000000000102';
select is(pg_temp.blocker(), 'updating', 'a round holding the lease is «updating»');
update public.team_catalog_updater_items set round_due_at=null,lease_owner='catalog-variants:x',lease_expires_at=now()-interval '1 minute'
 where catalog_material_id='09100000-0000-4000-8000-000000000102';
select is(pg_temp.blocker(), 'restitch', 'a variants pass, even past its lease, is «restitch»');
update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null
 where catalog_material_id='09100000-0000-4000-8000-000000000102';
insert into private.catalog_sheet_edits(edit_id,team_id,catalog_material_id,actor_id,state,product_count,writes,before,counts)
values ('09100000-0000-4000-8000-0000000e0001','09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000102',
  '09100000-0000-4000-8000-000000000001','accepted',2,'[]','[]','{}');
select is(pg_temp.blocker(), 'editing', 'an open editor save is «editing»');
update private.catalog_sheet_edits set state='saved' where edit_id='09100000-0000-4000-8000-0000000e0001';
select is(pg_temp.blocker(), null, 'a saved editor save is no blocker');

-- A price change: records, profile, lease.
select is(pg_temp.begin('09100000-0000-4000-8000-0000000c0001','price','{"rows":[[1,{"price":15,"salePrice":11}]]}') ->> 'leaseOwner',
  'w1', 'a change takes the catalog for its writer');
select is((select settings_snapshot -> 'rows' -> 1 from public.team_product_catalogs where material_id='09100000-0000-4000-8000-000000000102'),
  '{"title":"B","description":"b","price":15,"salePrice":11,"imageLink":"https://i.test/b.png"}'::jsonb,
  'the row''s price and sale price are written, nothing else of it');
select is((select before from private.catalog_content_changes where change_id='09100000-0000-4000-8000-0000000c0001'),
  '{"dict":[12,null],"rows":[[1,"price",0],[1,"salePrice",1]],"profile":{"refreshTexts":true}}'::jsonb,
  '«before» holds only the changed fields, from a dictionary');
select is((select refresh_texts from public.team_catalog_update_profiles where catalog_material_id='09100000-0000-4000-8000-000000000102'),
  false, 'refresh texts is switched off');
select ok(private.catalog_sheet_busy('09100000-0000-4000-8000-000000000102'), 'the editor sees the catalog busy under the change''s lease');
select is(pg_temp.blocker(), 'editing', 'a second change is «editing»');
select is(private.catalog_content_blocker('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000102',
  '09100000-0000-4000-8000-0000000c0001'), null, 'the change itself (its repeat, the background pass) is not blocked by itself');
select throws_ok($$select pg_temp.begin('09100000-0000-4000-8000-0000000c0001','price','{"rows":[[1,{"price":16}]]}')$$,
  'PT409','REQUEST_REUSE_CONFLICT','the same change id with another action is a conflict');
select is(public.service_settle_catalog_content_change('09100000-0000-4000-8000-0000000c0001','w1','applied',null) ->> 'state',
  'applied', 'the writer settles it applied');
select ok(not private.catalog_sheet_busy('09100000-0000-4000-8000-000000000102'), 'and frees the catalog');
select throws_ok($$select pg_temp.begin('09100000-0000-4000-8000-0000000c0002','price','{"rows":[[0,{"price":20}]]}',repeat('0',64))$$,
  'PT409','SOURCE_CHANGED','a preview of another revision is told the catalog changed');

-- Undo.
select is(public.service_begin_catalog_content_undo('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000001',
  '09100000-0000-4000-8000-0000000c0001','09100000-0000-4000-8000-0000000c0009','u1') ->> 'changeKind', 'undo', 'an undo is a change of its own');
select is((select settings_snapshot -> 'rows' -> 1 from public.team_product_catalogs where material_id='09100000-0000-4000-8000-000000000102'),
  '{"title":"B","description":"b","price":12,"imageLink":"https://i.test/b.png"}'::jsonb, 'that writes the row back as it was');
select is((select refresh_texts from public.team_catalog_update_profiles where catalog_material_id='09100000-0000-4000-8000-000000000102'),
  true, 'and refresh texts back on');
select is(public.service_begin_catalog_content_undo('09100000-0000-4000-8000-000000000011','09100000-0000-4000-8000-000000000001',
  '09100000-0000-4000-8000-0000000c0001','09100000-0000-4000-8000-0000000c0008','u2') ->> 'state', 'undone',
  'a second undo answers that it is undone');

-- Control characters: refused as the preview refuses them.
select ok(not private.catalog_content_link_ok('https://a.test/' || chr(1)), 'a link with \x01 is refused');
select ok(not private.catalog_content_link_ok('https://a.test/' || chr(127)), 'a link with \x7f is refused');

-- The fence and the journal's own protection.
select ok(private.task_cleanup_coverage_verified()
  and exists(select 1 from pg_trigger where tgrelid='private.catalog_content_changes'::regclass and tgname='task_cleanup_reference_fence')
  and (select relrowsecurity and relforcerowsecurity from pg_class where oid='private.catalog_content_changes'::regclass),
  'the journal is row-secured and behind the cleanup fence');

select * from finish();
rollback;
