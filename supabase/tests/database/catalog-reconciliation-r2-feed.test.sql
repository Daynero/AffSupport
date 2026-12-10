begin;
select plan(34);

-- 20261231910000: a round of an R2 catalog (057, a feed and no Drive file) whose write began and
-- then failed is «unknown» until a readback settles it. The first claim joined the catalog's
-- Drive connection, so such a round was claimed every five minutes and never handed out
-- (production 2026-12-09/10: nine catalogs stuck). service_claim_catalog_reconciliations_v2 hands
-- out the R2 round with its feed; Drive's rounds come out exactly as before, and the first claim
-- is left as it was for an edge function that still calls it.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('20261231-0900-4000-8000-000000000001','authenticated','authenticated','reconcile-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values('20261231-0900-4000-8000-000000000001',1000000000);
-- An admin owner keeps the Drive space open (private.team_workspace_allowed).
insert into public.admin_users(user_id) values('20261231-0900-4000-8000-000000000001');
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('20261231-0900-4000-8000-000000000011','Reconcile R2','20261231-0900-4000-8000-000000000001','r2',true);
insert into public.teams(id,name,owner_id) values
 ('20261231-0900-4000-8000-000000000012','Reconcile Drive','20261231-0900-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('20261231-0900-4000-8000-000000000011','20261231-0900-4000-8000-000000000001','admin'),
 ('20261231-0900-4000-8000-000000000012','20261231-0900-4000-8000-000000000001','admin')
 on conflict do nothing;

-- The R2 catalog: a feed recorded once (revision 1), no Drive connection.
insert into public.team_materials(id,team_id,name,kind) values
 ('20261231-0900-4000-8000-000000000101','20261231-0900-4000-8000-000000000011','Reconcile R2','folder');
update public.teams set storage_root_material_id='20261231-0900-4000-8000-000000000101'
 where id='20261231-0900-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values
 ('20261231-0900-4000-8000-000000000201','20261231-0900-4000-8000-000000000011',repeat('1',64),1000,'video/mp4',
  't/20261231-0900-4000-8000-000000000011/o/'||repeat('1',64));
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values
 ('20261231-0900-4000-8000-000000000103','20261231-0900-4000-8000-000000000011',
  '20261231-0900-4000-8000-000000000101','Clip.mp4','file','video','video/mp4','20261231-0900-4000-8000-000000000201');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values
 ('20261231-0900-4000-8000-000000000102','20261231-0900-4000-8000-000000000011',
  '20261231-0900-4000-8000-000000000101','Clip catalog','file','other',
  '20261231-0900-4000-8000-000000000103','product_catalog'),
 ('20261231-0900-4000-8000-000000000104','20261231-0900-4000-8000-000000000011',
  '20261231-0900-4000-8000-000000000101','Clip catalog 2','file','other',
  '20261231-0900-4000-8000-000000000103','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot) values
 ('20261231-0900-4000-8000-000000000102','20261231-0900-4000-8000-000000000011','https://offer.test/?s=1',3,
  'https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('c',32)||'.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4','{}'),
 ('20261231-0900-4000-8000-000000000104','20261231-0900-4000-8000-000000000011','https://offer.test/?s=1',3,
  'https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('d',32)||'.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4','{}');
select public.service_record_catalog_feed('20261231-0900-4000-8000-000000000102',repeat('c',32),9715,0);
select public.service_record_catalog_feed('20261231-0900-4000-8000-000000000104',repeat('d',32),9715,0);

-- A Drive catalog, as every catalog before 057.
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('20261231-0900-4000-8000-000000000021','20261231-0900-4000-8000-000000000001','recon-drive','reconcile-owner@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('20261231-0900-4000-8000-000000000031','20261231-0900-4000-8000-000000000012','20261231-0900-4000-8000-000000000021','recon-root','Root','my_drive','connected',now());
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type) values
 ('20261231-0900-4000-8000-000000000142','20261231-0900-4000-8000-000000000012','20261231-0900-4000-8000-000000000031',
  'recon-clip','recon-root','Clip.mp4','file','video','video/mp4');
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,companion_of,companion_kind) values
 ('20261231-0900-4000-8000-000000000141','20261231-0900-4000-8000-000000000012','20261231-0900-4000-8000-000000000031',
  'recon-sheet','recon-root','Clip catalog','file','other','application/vnd.google-apps.spreadsheet',
  '20261231-0900-4000-8000-000000000142','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
values ('20261231-0900-4000-8000-000000000141','20261231-0900-4000-8000-000000000012','https://offer.test/?s=1',3,
  'https://docs.google.com/spreadsheets/d/recon-sheet/edit','https://drive.google.com/file/d/x/view','{}');

-- Each catalog's round is due, claimed by a worker, begins its write and fails after it: the
-- path production took (service_mark_catalog_update_unknown after begin_write).
insert into public.team_catalog_updaters(team_id,state,next_run_at) values
 ('20261231-0900-4000-8000-000000000011','running',clock_timestamp()+interval '1 hour'),
 ('20261231-0900-4000-8000-000000000012','running',clock_timestamp()+interval '1 hour');
insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at) values
 ('20261231-0900-4000-8000-000000000102','20261231-0900-4000-8000-000000000011',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour'),
 ('20261231-0900-4000-8000-000000000104','20261231-0900-4000-8000-000000000011',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour'),
 ('20261231-0900-4000-8000-000000000141','20261231-0900-4000-8000-000000000012',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour');
update public.team_catalog_updater_items set lease_owner='catalog-updater:test',lease_expires_at=clock_timestamp()+interval '5 minutes'
 where catalog_material_id in ('20261231-0900-4000-8000-000000000102','20261231-0900-4000-8000-000000000104','20261231-0900-4000-8000-000000000141');
select ok(public.service_begin_catalog_update_write('20261231-0900-4000-8000-000000000102','catalog-updater:test',
 '20261231-0900-4000-8000-0000000000aa','1',1,null,3,'{"randomLinkVariation":true}'::jsonb),'the R2 round begins its write from feed revision 1');
select ok(public.service_begin_catalog_update_write('20261231-0900-4000-8000-000000000104','catalog-updater:test',
 '20261231-0900-4000-8000-0000000000bb','1',1,null,3,'{"randomLinkVariation":true}'::jsonb),'so does a second R2 round');
select ok(public.service_begin_catalog_update_write('20261231-0900-4000-8000-000000000141','catalog-updater:test',
 '20261231-0900-4000-8000-0000000000cc','7',1,null,3,'{"randomLinkVariation":true}'::jsonb),'and the Drive round from sheet version 7');
select ok(public.service_mark_catalog_update_unknown('20261231-0900-4000-8000-000000000102','catalog-updater:test','DRIVE_UNAVAILABLE'),
 'the first R2 round fails after its write: unknown');
select ok(public.service_mark_catalog_update_unknown('20261231-0900-4000-8000-000000000104','catalog-updater:test','DRIVE_UNAVAILABLE'),
 'so does the second');
select ok(public.service_mark_catalog_update_unknown('20261231-0900-4000-8000-000000000141','catalog-updater:test','DRIVE_UNAVAILABLE'),
 'and the Drive round');
select is((select count(*) from public.team_catalog_updater_items
 where reconciliation_required and next_attempt_at='infinity'::timestamptz and lease_owner is null),3::bigint,
 'all three wait for a readback, never retried on their own');

-- The first claim: Drive's round only; the R2 rounds are moved on five minutes and dropped.
create temporary table first_claim as select * from public.service_claim_catalog_reconciliations(10);
select is((select array_agg(catalog_material_id) from first_claim),array['20261231-0900-4000-8000-000000000141'::uuid],
 'the first claim hands out the Drive round alone, as before');
select is((select count(*) from private.catalog_update_reconciliations where next_check_at>clock_timestamp()),3::bigint,
 'yet it moves every due row on, the R2 ones too: why they never settled');

-- v2 claims the same due rows and hands out both kinds.
update private.catalog_update_reconciliations set next_check_at=clock_timestamp()-interval '1 second';
-- A round whose worker still holds the lease is not due.
update public.team_catalog_updater_items set lease_owner='catalog-updater:other',lease_expires_at=clock_timestamp()+interval '1 minute'
 where catalog_material_id='20261231-0900-4000-8000-000000000104';
create temporary table claimed as select * from public.service_claim_catalog_reconciliations_v2(10);
select is((select count(*) from claimed),2::bigint,'v2 hands out the R2 round and the Drive round, not a leased one');
select is((select feed_id from claimed where catalog_material_id='20261231-0900-4000-8000-000000000102'),repeat('c',32),
 'the R2 round comes with its feed');
select is((select feed_revision from claimed where catalog_material_id='20261231-0900-4000-8000-000000000102'),1::bigint,
 'and the feed revision on record');
select is((select marker::text||'/'||baseline_version from claimed where catalog_material_id='20261231-0900-4000-8000-000000000102'),
 '20261231-0900-4000-8000-0000000000aa/1','and the round''s marker and baseline');
select ok((select credential_id is null and drive_file_id is null from claimed where catalog_material_id='20261231-0900-4000-8000-000000000102'),
 'and no Drive file or credential');
select is((select row(marker,baseline_version,drive_file_id,resource_key,credential_id)::text from claimed where catalog_material_id='20261231-0900-4000-8000-000000000141'),
 (select row(marker,baseline_version,drive_file_id,resource_key,credential_id)::text from first_claim),
 'the Drive round comes out with exactly what the first claim gave');
select ok((select feed_id is null from claimed where catalog_material_id='20261231-0900-4000-8000-000000000141'),
 'and no feed');
select is((select count(*) from public.service_claim_catalog_reconciliations_v2(10)),0::bigint,
 'a claimed round is not handed out again within five minutes');
select is((select next_check_at>clock_timestamp() from private.catalog_update_reconciliations
 where catalog_material_id='20261231-0900-4000-8000-000000000104'),false,'the leased round was left as it was');

-- The readback of the first R2 round found its marker in the feed: delivered completes it.
select ok(public.service_resolve_catalog_reconciliation('20261231-0900-4000-8000-000000000102',
 '20261231-0900-4000-8000-0000000000aa','delivered','catalog-updater:recon'),'a delivered R2 round settles');
set constraints all immediate;
select is((select update_count from public.team_product_catalogs where material_id='20261231-0900-4000-8000-000000000102'),1,
 'the catalog counts the update the feed holds');
select is((select result from public.team_catalog_update_attempts where catalog_material_id='20261231-0900-4000-8000-000000000102'),'success',
 'the round is a success in the history, not «not confirmed»');
select is((select row(reconciliation_required,round_due_at is null,lease_owner is null)::text from public.team_catalog_updater_items
 where catalog_material_id='20261231-0900-4000-8000-000000000102'),'(f,t,t)','and the catalog is free for its next round');

-- The second R2 round's write never reached the feed (another marker, revision still 1):
-- unchanged runs the round again.
update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null
 where catalog_material_id='20261231-0900-4000-8000-000000000104';
select ok(public.service_resolve_catalog_reconciliation('20261231-0900-4000-8000-000000000104',
 '20261231-0900-4000-8000-0000000000bb','unchanged','catalog-updater:recon'),'an unchanged R2 round settles');
select is((select row(reconciliation_required,next_attempt_at<=clock_timestamp(),round_due_at is not null)::text
 from public.team_catalog_updater_items where catalog_material_id='20261231-0900-4000-8000-000000000104'),'(f,t,t)',
 'by running the same round again');
select is((select count(*) from private.catalog_update_reconciliations where catalog_material_id in
 ('20261231-0900-4000-8000-000000000102','20261231-0900-4000-8000-000000000104')),0::bigint,'neither R2 round waits any longer');

-- 20261231942000: a round of a picture-pool catalog was delivered (the feed holds its marker), but
-- by the readback its pictures can no longer be handed out (the pool's serving check is stale, a
-- picture left `ready`). The pool's own checks refused, so the readback raised on every try and
-- the round stayed «unknown» for ever. What is written is the truth: the round is a success.
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values
 ('20261231-0900-4000-8000-000000000106','20261231-0900-4000-8000-000000000011',
  '20261231-0900-4000-8000-000000000101','Clip catalog 3','file','other',
  '20261231-0900-4000-8000-000000000103','product_catalog');
insert into public.team_product_catalogs(material_id,team_id,source_link,product_count,sheet_url,video_link,settings_snapshot) values
 ('20261231-0900-4000-8000-000000000106','20261231-0900-4000-8000-000000000011','https://offer.test/?s=1',3,
  'https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('e',32)||'.csv','https://catalog-videos-beta.soty.pp.ua/v/x.mp4','{}');
select public.service_record_catalog_feed('20261231-0900-4000-8000-000000000106',repeat('e',32),9715,0);
insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at,lease_owner,lease_expires_at) values
 ('20261231-0900-4000-8000-000000000106','20261231-0900-4000-8000-000000000011',clock_timestamp()-interval '1 minute',
  clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour','catalog-updater:test',clock_timestamp()+interval '5 minutes');
select ok(public.service_begin_catalog_update_write('20261231-0900-4000-8000-000000000106','catalog-updater:test',
 '20261231-0900-4000-8000-0000000000dd','1',1,null,3,
 '{"randomLinkVariation":true,"rows":[{"pictureImage":{"kind":"global","assignmentId":"20261231-0900-4000-8000-0000000000ee"}}]}'::jsonb),
 'a pool catalog''s round begins its write, its rows carrying pool pictures');
select ok(public.service_mark_catalog_update_unknown('20261231-0900-4000-8000-000000000106','catalog-updater:test','DRIVE_UNAVAILABLE'),
 'and fails after it: unknown');
-- A new space joins the pool on creation (20261223320000); this one is in it either way.
insert into private.catalog_global_pilot_teams(team_id) values('20261231-0900-4000-8000-000000000011')
 on conflict (team_id) do nothing;
insert into private.catalog_global_identities(id,team_id,creation_intent,material_id) values
 ('20261231-0900-4000-8000-000000000301','20261231-0900-4000-8000-000000000011',gen_random_uuid(),'20261231-0900-4000-8000-000000000106');
insert into private.catalog_global_recipes(catalog_id,intent_id,scope,epoch,images,requested_count)
select '20261231-0900-4000-8000-000000000301',a.attempt_id,'refresh',0,
 '[{"kind":"global","assignmentId":"20261231-0900-4000-8000-0000000000ee"}]'::jsonb,1
from public.team_catalog_update_attempts a join public.team_catalog_updater_items i
  on i.catalog_material_id=a.catalog_material_id and i.round_due_at=a.round_due_at
where i.catalog_material_id='20261231-0900-4000-8000-000000000106';
select is((select count(*) from private.catalog_global_recipes where catalog_id='20261231-0900-4000-8000-000000000301'),1::bigint,
 'the round drew its pictures from the pool');
select throws_ok($$select public.service_catalog_image_validate_uses_v3('20261231-0900-4000-8000-000000000011',
 (select intent_id from private.catalog_global_recipes where catalog_id='20261231-0900-4000-8000-000000000301'))$$,
 'P0001','GLOBAL_IMAGE_READINESS_UNKNOWN','a day later the pool will not hand those pictures out again');
select ok(public.service_resolve_catalog_reconciliation('20261231-0900-4000-8000-000000000106',
 '20261231-0900-4000-8000-0000000000dd','delivered','catalog-updater:recon'),
 'yet the delivered round settles instead of raising on every readback');
select is((select result from public.team_catalog_update_attempts where catalog_material_id='20261231-0900-4000-8000-000000000106'),'success',
 'a success in the history: the feed holds it');
select is((select row(reconciliation_required,round_due_at is null)::text||'/'||
  (select count(*) from private.catalog_update_reconciliations where catalog_material_id='20261231-0900-4000-8000-000000000106')
 from public.team_catalog_updater_items where catalog_material_id='20261231-0900-4000-8000-000000000106'),'(f,t)/0',
 'and the catalog is free for its next round');

select ok(has_function_privilege('service_role','public.service_claim_catalog_reconciliations_v2(integer)','execute'),
 'the worker can claim');
select ok(not has_function_privilege('authenticated','public.service_claim_catalog_reconciliations_v2(integer)','execute')
 and not has_function_privilege('anon','public.service_claim_catalog_reconciliations_v2(integer)','execute'),
 'a browser cannot');

select * from finish();
rollback;
