begin;
select plan(20);

-- 081: the catalog sheet editor (20261227400000). A save pins the cells it changes, holds the
-- catalog while it writes, and settles saved, failed (the pins go back as they were) or retry
-- (the background pass finishes it). A stale window, a bad value and the last shown product are
-- refused; typing back the automatic value pins nothing.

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
select throws_ok($$select public.service_catalog_sheet_context('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000002')$$,
 '42501','PERMISSION_DENIED','someone outside the space cannot open it');

select is(public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e001','w1',
  '{"revision":"","productCount":3,"changes":[{"row":0,"column":"title","value":"Мій товар"},{"row":1,"column":"availability","value":"out of stock"}],"current":[{"row":0,"column":"title","value":"Auto"},{"row":1,"column":"availability","value":"in stock"}]}'::jsonb)->>'leaseOwner',
 'w1','a save takes the catalog for its writer');
select is((select count(*)::int from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'),
 2,'and pins its cells at once');
select is((select auto_value from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'
  and row_index=0 and column_key='title'),'Auto','keeping the value Soty had there');
select ok(private.catalog_sheet_busy('08100000-0000-4000-8000-000000000102'),'the catalog is busy while the save is open');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e009','w9',
  '{"revision":"","productCount":3,"changes":[{"row":2,"column":"title","value":"x"}],"current":[]}'::jsonb)$$,
 'PT409','WRONG_STATE','so a second save waits');

select is(public.service_settle_catalog_sheet_edit('08100000-0000-4000-8000-00000000e001','w1','saved',null)->>'state',
 'saved','the writer settles it saved');
select is(private.catalog_sheet_revision('08100000-0000-4000-8000-000000000102'),'08100000-0000-4000-8000-00000000e001',
 'which is the sheet''s revision now');
select ok(not private.catalog_sheet_busy('08100000-0000-4000-8000-000000000102'),'and frees the catalog');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e009','w9',
  '{"revision":"","productCount":3,"changes":[{"row":2,"column":"title","value":"x"}],"current":[]}'::jsonb)$$,
 'PT409','SOURCE_CHANGED','a window opened before that save is refused');

select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e002','w2',
  jsonb_build_object('revision','08100000-0000-4000-8000-00000000e001','productCount',3,
   'changes','[{"row":0,"column":"title","revert":true}]'::jsonb,'current','[]'::jsonb));
select is((select count(*)::int from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'),
 1,'giving a cell back unpins it');
select public.service_settle_catalog_sheet_edit('08100000-0000-4000-8000-00000000e002','w2','failed','STORAGE_UNAVAILABLE');
select is((select value from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'
  and row_index=0 and column_key='title'),'Мій товар','a failed save puts the pins back as they were');

select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e003','w3',
  jsonb_build_object('revision','08100000-0000-4000-8000-00000000e001','productCount',3,
   'changes','[{"row":2,"column":"link","value":"https://shop.test/a"}]'::jsonb,'current','[]'::jsonb));
select public.service_settle_catalog_sheet_edit('08100000-0000-4000-8000-00000000e003','w3','retry','DELIVERY_UNAVAILABLE');
select is(jsonb_array_length(public.service_due_catalog_sheet_edits('bg',5)),1,
 'a save whose write is uncertain is handed to the background pass');
select is(public.service_settle_catalog_sheet_edit('08100000-0000-4000-8000-00000000e003','bg','saved',null)->>'state',
 'saved','which finishes it');

select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e004','w4',
  jsonb_build_object('revision','08100000-0000-4000-8000-00000000e003','productCount',3,
   'changes','[{"row":0,"column":"price","value":"12,5 грн"}]'::jsonb,'current','[]'::jsonb))$$,
 '22023','INVALID_INPUT','a price Meta would not read is refused');
select throws_ok($$select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e005','w5',
  jsonb_build_object('revision','08100000-0000-4000-8000-00000000e003','productCount',3,
   'changes','[{"row":0,"column":"availability","value":"out of stock"},{"row":2,"column":"availability","value":"out of stock"}]'::jsonb,'current','[]'::jsonb))$$,
 '22023','INVALID_INPUT','the last product shown cannot be taken off sale');

select public.service_begin_catalog_sheet_edit('08100000-0000-4000-8000-000000000011',
  '08100000-0000-4000-8000-000000000102','08100000-0000-4000-8000-000000000001',
  '08100000-0000-4000-8000-00000000e006','w6',
  jsonb_build_object('revision','08100000-0000-4000-8000-00000000e003','productCount',3,
   'changes','[{"row":2,"column":"title","value":"Same"}]'::jsonb,'current','[{"row":2,"column":"title","value":"Same"}]'::jsonb));
select is((select count(*)::int from public.team_catalog_sheet_pins where catalog_material_id='08100000-0000-4000-8000-000000000102'
  and row_index=2 and column_key='title'),0,'typing back what Soty wrote pins nothing');

select ok(not has_function_privilege('authenticated',
  'public.service_begin_catalog_sheet_edit(uuid,uuid,uuid,uuid,text,jsonb)','execute'),
 'only the service may begin a save');

select * from finish();
rollback;
