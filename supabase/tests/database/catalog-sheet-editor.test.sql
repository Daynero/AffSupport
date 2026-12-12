begin;
select plan(17);

-- 081: the catalog sheet editor (20261227400000, one-off since 20261228800000). A save holds the
-- catalog while it writes its cells and settles saved, failed or retry (the background pass
-- finishes it). It pins nothing: the next update rebuilds every cell. A window opened before a
-- save is refused, and so is a bad value; an ID can be typed.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08100000-0000-4000-8000-000000000001','authenticated','authenticated','sheet-owner@test.invalid','{}','{}'),
 ('08100000-0000-4000-8000-000000000002','authenticated','authenticated','sheet-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('08100000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('08100000-0000-4000-8000-000000000011','Sheet R2','08100000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('08100000-0000-4000-8000-000000000011','08100000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('08100000-0000-4000-8000-000000000101','08100000-0000-4000-8000-000000000011','Sheet R2','folder');
update public.teams set storage_root_material_id='08100000-0000-4000-8000-000000000101'
 where id='08100000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('08100000-0000-4000-8000-000000000201','08100000-0000-4000-8000-000000000011',repeat('2',64),1000,'video/mp4',
  't/08100000-0000-4000-8000-000000000011/o/'||repeat('2',64));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values
 ('08100000-0000-4000-8000-000000000103','08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4','08100000-0000-4000-8000-000000000201');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values
 ('08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000101','Clip catalog','file','other',
  '08100000-0000-4000-8000-000000000103','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
values ('08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000011','https://offer.test/?s=1',3,
  'https://catalog-videos-beta.soty.pp.ua/feeds/cccccccccccccccccccccccccccccccc.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4','{}');
select public.service_record_catalog_feed('08100000-0000-4000-8000-000000000102',repeat('c',32),1000,0);


select ok(private.task_cleanup_coverage_verified(), 'the cleanup fence covers the editor''s tables');

select is(public.service_catalog_sheet_context('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001')->>'backend','r2',
 'an R2 catalog is read from its feed');
select is(public.service_catalog_sheet_context('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001')->'pins','[]'::jsonb,
 'and carries no pins');
select throws_ok($$select public.service_catalog_sheet_context('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000002')$$,
 '42501','PERMISSION_DENIED','someone outside the space cannot open it');

select is(public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e001','w1',
  '{"revision":"","productCount":3,"changes":[{"row":0,"column":"title","value":"Мій товар"},{"row":1,"column":"availability","value":"out of stock"},{"row":2,"column":"id","value":"my-own-id-3"}]}'::jsonb)->>'leaseOwner',
 'w1','a save takes the catalog for its writer');
select is((select count(*)::int from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'),
 0,'and pins nothing: the next update rebuilds every cell');
select is((select jsonb_array_length(writes) from private.catalog_sheet_edits where edit_id='08100000-0000-4000-8000-00000000e001'),
 3,'it writes every cell it names, the ID among them');
select ok(private.catalog_sheet_busy('08100000-0000-4000-8000-000000000102'),'the catalog is busy while the save is open');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e009','w9',
  '{"revision":"","productCount":3,"changes":[{"row":2,"column":"title","value":"x"}]}'::jsonb)$$,
 'PT409','WRONG_STATE','so a second save waits');

select is(public.service_settle_catalog_sheet_edit('08100000-0000-4000-8000-00000000e001','w1','saved',null)->>'state',
 'saved','the writer settles it saved');
select is(private.catalog_sheet_revision('08100000-0000-4000-8000-000000000102'),'08100000-0000-4000-8000-00000000e001',
 'which is the sheet''s revision now');
select ok(not private.catalog_sheet_busy('08100000-0000-4000-8000-000000000102'),'and frees the catalog');

select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e002','w2',
  '{"revision":"","productCount":3,"changes":[{"row":2,"column":"title","value":"x"}]}'::jsonb)$$,
 'PT409','SOURCE_CHANGED','a window opened before that save is told the sheet changed');

select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e003','w3',
  '{"revision":"08100000-0000-4000-8000-00000000e001","productCount":3,"changes":[{"row":0,"column":"title","revert":true}]}'::jsonb)$$,
 '22023','INVALID_INPUT','there is no pin to give back');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e004','w4',
  '{"revision":"08100000-0000-4000-8000-00000000e001","productCount":3,"changes":[{"row":0,"column":"price","value":"12,5 грн"}]}'::jsonb)$$,
 '22023','INVALID_INPUT','a price Meta would not read is refused');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e005','w5',
  '{"revision":"08100000-0000-4000-8000-00000000e001","productCount":3,"changes":[{"row":0,"column":"id","value":"  "}]}'::jsonb)$$,
 '22023','INVALID_INPUT','and so is an empty ID');

select is(public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e006','w6',
  '{"revision":"08100000-0000-4000-8000-00000000e001","productCount":3,"changes":[{"row":1,"column":"availability","value":"in stock"}]}'::jsonb)->'writes',
 '[{"row":1,"column":"availability","value":"in stock"}]'::jsonb,
 'restoring a row writes «in stock» itself');

select * from finish();
rollback;
