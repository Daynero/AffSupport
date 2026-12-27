begin;
select plan(31);
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08700000-0000-4000-8000-000000000001','authenticated','authenticated','sheet-owner@test.invalid','{}','{}'),
 ('08700000-0000-4000-8000-000000000002','authenticated','authenticated','sheet-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('08700000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('08700000-0000-4000-8000-000000000011','Sheet R2','08700000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('08700000-0000-4000-8000-000000000011','08700000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('08700000-0000-4000-8000-000000000101','08700000-0000-4000-8000-000000000011','Sheet R2','folder');
update public.teams set storage_root_material_id='08700000-0000-4000-8000-000000000101'
 where id='08700000-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('08700000-0000-4000-8000-000000000201','08700000-0000-4000-8000-000000000011',repeat('2',64),1000,'video/mp4',
  't/08700000-0000-4000-8000-000000000011/o/'||repeat('2',64));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values
 ('08700000-0000-4000-8000-000000000103','08700000-0000-4000-8000-000000000011',
  '08700000-0000-4000-8000-000000000101','Clip.mp4','file','video','video/mp4','08700000-0000-4000-8000-000000000201');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values
 ('08700000-0000-4000-8000-000000000102','08700000-0000-4000-8000-000000000011',
  '08700000-0000-4000-8000-000000000101','Clip catalog','file','other',
  '08700000-0000-4000-8000-000000000103','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
values ('08700000-0000-4000-8000-000000000102','08700000-0000-4000-8000-000000000011','https://offer.test/?s=1',3,
  'https://catalog-videos-beta.soty.pp.ua/feeds/cccccccccccccccccccccccccccccccc.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4','{}');
select public.service_record_catalog_feed('08700000-0000-4000-8000-000000000102',repeat('c',32),1000,0);


insert into public.team_accounts(id,team_id,created_by,name) values
 ('08700000-0000-4000-8000-000000000012','08700000-0000-4000-8000-000000000011','08700000-0000-4000-8000-000000000001','Social');
create function pg_temp.meta(action text,val text default null,attempt int default 1) returns jsonb language sql as $$
  select public.service_meta_upload('08700000-0000-4000-8000-000000000001','08700000-0000-4000-8000-000000000011',
    action,'08700000-0000-4000-8000-000000000012','08700000-0000-4000-8000-000000000102','123',
    ('08700000-0000-4000-8000-00000000000'||attempt)::uuid,val)
$$;
select throws_ok($$select pg_temp.meta('options')$$,'P0001','FORBIDDEN','not enrolled');
insert into private.meta_upload_enrollment values ('08700000-0000-4000-8000-000000000011');
select ok(not has_function_privilege('authenticated','public.service_meta_upload(uuid,uuid,text,uuid,uuid,text,uuid,text)','execute'),'service only');
select throws_ok($$select public.service_meta_upload('08700000-0000-4000-8000-000000000002','08700000-0000-4000-8000-000000000011','options')$$,'P0001','FORBIDDEN','stranger');
select is(pg_temp.meta('enabled'),'true'::jsonb,'pilot available to owner');
select ok(public.analytics_properties_are_safe_v2('{"nav_to_screen":"team_uploads"}'::jsonb),'uploads navigation accepted');
select pg_temp.meta('connect','old-secret');
create temp table first_secret as select vault_secret_id from private.meta_connections where social='08700000-0000-4000-8000-000000000012';
select pg_temp.meta('connect','test-only');
select ok(not exists(select from vault.secrets where id in(select vault_secret_id from first_secret)),'replacement purges old token');
select ok(pg_temp.meta('options')::text not like '%test-only%', 'options omit secrets');
select is(pg_temp.meta('options')->'catalogs'->0->>'name','Clip catalog','ready');
select is(pg_temp.meta('token'),'{"token":"test-only","identified":false}'::jsonb,'vault');
select pg_temp.meta('identify','555');
select is(pg_temp.meta('token')->'identified','true'::jsonb,'hand-connected social learns its Meta account');
select is(pg_temp.meta('claim')->>'claimed','true','first writer');
select is(pg_temp.meta('claim',null,2)->>'stage','catalog','duplicate blocked');
select pg_temp.meta('catalog','111');
select pg_temp.meta('rejected');
select is(pg_temp.meta('claim',null,2)->>'catalog','111','retry only feed');
select throws_ok($$select pg_temp.meta('feed','222')$$,'P0001','STALE','fenced');
select pg_temp.meta('feed','222',2);
select is(pg_temp.meta('claim')->>'stage','linked','no replay');
create temp table last_secret as select vault_secret_id from private.meta_connections where social='08700000-0000-4000-8000-000000000012';
select pg_temp.meta('disconnect');
select ok(not exists(select from vault.secrets where id in(select vault_secret_id from last_secret)),'disconnect purges token');
select throws_ok($$select pg_temp.meta('token')$$,'P0001','DISCONNECTED','revoked');
select ok(private.task_cleanup_coverage_verified(),'cleanup fence');

-- Connection links: the page behind them has no session, only the code.
select ok(not has_function_privilege('anon','public.service_meta_connect(text,text,text,text,text)','execute'),'link page goes through the service');
create temp table links(code text);
insert into links select public.service_meta_upload('08700000-0000-4000-8000-000000000001','08700000-0000-4000-8000-000000000011','link')->>'code';
select matches((select code from links),'^[0-9a-f]{64}$','link code');
select ok(not exists(select from private.meta_connect_links where encode(code_hash,'hex')=(select code from links)),'only a hash is stored');
select is(public.service_meta_connect((select code from links),'check'),'{}'::jsonb,'fresh link works');
select throws_ok($$select public.service_meta_connect(repeat('0',64),'check')$$,'P0001','EXPIRED','unknown code');
select throws_ok($$select public.service_meta_upload('08700000-0000-4000-8000-000000000002','08700000-0000-4000-8000-000000000011','link')$$,'P0001','FORBIDDEN','stranger cannot make a link');
insert into links select public.service_meta_upload('08700000-0000-4000-8000-000000000001','08700000-0000-4000-8000-000000000011','link')->>'code';
select throws_ok(format('select public.service_meta_connect(%L,%L)',(select code from links limit 1),'check'),'P0001','EXPIRED','a new link replaces the old');
delete from links where code=(select code from links limit 1);
select is(public.service_meta_connect((select code from links),'connect','777','Social','long-enough-test-token')->>'name','Social 2','new social named after the profile, without clashing');
select is((select count(*)::int from private.meta_connections c join public.team_accounts a on a.id=c.social
  where a.team_id='08700000-0000-4000-8000-000000000011' and c.meta_user='777' and c.actor='08700000-0000-4000-8000-000000000001'),1,'connected for the owner who made the link');
select public.service_meta_connect((select code from links),'connect','777','Renamed','another-test-token-xx');
select is((select count(*)::int from public.team_accounts where team_id='08700000-0000-4000-8000-000000000011'),2,'same Meta account reuses its social');
select is((select decrypted_secret from vault.decrypted_secrets s join private.meta_connections c on c.vault_secret_id=s.id where c.meta_user='777'),'another-test-token-xx','token replaced');
select ok(public.service_meta_upload('08700000-0000-4000-8000-000000000001','08700000-0000-4000-8000-000000000011','options')::text like '%"Social 2", "connected": true%','owner sees it connected');
update private.meta_connect_links set expires_at=now()-interval '1 second';
select throws_ok(format('select public.service_meta_connect(%L,%L)',(select code from links),'check'),'P0001','EXPIRED','link expires');
select * from finish();
rollback;
