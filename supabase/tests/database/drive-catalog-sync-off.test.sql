begin;
-- 20270101200000: Google spaces are no longer read. The session setting stays unset, as in production.
select plan(19);

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('d5000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'sync-off@example.test', '{}', '{}'),
       ('d5000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'sync-off-stranger@example.test', '{}', '{}');
insert into public.admin_users (user_id) values ('d5000000-0000-4000-8000-000000000001');
insert into public.storage_r2_pilots (user_id, max_space_bytes)
values ('d5000000-0000-4000-8000-000000000001', 1000000000);
insert into public.teams (id, name, owner_id) values
  ('d5000000-0000-4000-8000-000000000011', 'Sync off drive', 'd5000000-0000-4000-8000-000000000001');
insert into public.teams (id, name, owner_id, storage_backend, storage_pilot) values
  ('d5000000-0000-4000-8000-000000000012', 'Sync off r2', 'd5000000-0000-4000-8000-000000000001', 'r2', true);
insert into public.team_members (team_id, user_id, base_role) values
  ('d5000000-0000-4000-8000-000000000011', 'd5000000-0000-4000-8000-000000000001', 'admin'),
  ('d5000000-0000-4000-8000-000000000012', 'd5000000-0000-4000-8000-000000000001', 'admin')
  on conflict do nothing;
insert into private.google_drive_credentials
  (id, connected_by, google_permission_id, google_account_email, vault_secret_id, scope)
values ('d5000000-0000-4000-8000-000000000021', 'd5000000-0000-4000-8000-000000000001',
  'sync-off', 'sync-off@example.test', gen_random_uuid(), 'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections
  (id, team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, initial_sync_state, change_page_token)
values ('d5000000-0000-4000-8000-000000000031', 'd5000000-0000-4000-8000-000000000011',
  'd5000000-0000-4000-8000-000000000021', 'root', 'Root', 'my_drive', 'connected', 'ready', 'cursor-1');
insert into public.team_materials (team_id, connection_id, drive_file_id, parent_folder_id, name, kind)
values ('d5000000-0000-4000-8000-000000000011', 'd5000000-0000-4000-8000-000000000031',
  'doctors', 'root', 'Doctors', 'folder');
insert into private.catalog_sync_jobs (id, connection_id, job_kind, phase, cursor, next_attempt_at)
values ('d5000000-0000-4000-8000-000000000041', 'd5000000-0000-4000-8000-000000000031',
  'incremental', 'incremental', '{}', now() - interval '1 minute');

select ok(private.drive_catalog_sync_off(), 'the switch is off by default');
select ok(private.drive_catalog_sync_off('d5000000-0000-4000-8000-000000000011'), 'it applies to a Google space');
select ok(not private.drive_catalog_sync_off('d5000000-0000-4000-8000-000000000012'), 'it does not apply to an R2 space');

-- The claim: nothing leased, nothing touched.
select is((select count(*)::integer from public.service_claim_catalog_sync_work('sync-off-worker', 3, 60)), 0,
  'the claim hands a Google space no work');
select is((select state || ':' || coalesce(lease_owner, '-') || ':' || attempts || ':' || run_count
  from private.catalog_sync_jobs where id = 'd5000000-0000-4000-8000-000000000041'), 'pending:-:0:0',
  'the waiting job is not leased, counted or failed');

-- Wake: false and nothing moved.
select set_config('request.jwt.claim.sub', 'd5000000-0000-4000-8000-000000000001', true);
update private.catalog_sync_jobs set idle_polls = 4, next_attempt_at = now() + interval '1 hour'
where id = 'd5000000-0000-4000-8000-000000000041';
select is(public.wake_team_catalog_sync('d5000000-0000-4000-8000-000000000011'), false, 'wake does nothing for a Google space');
select is((select idle_polls::integer from private.catalog_sync_jobs where id = 'd5000000-0000-4000-8000-000000000041'), 4,
  'and leaves the idle job asleep');
select is(public.wake_team_catalog_sync('d5000000-0000-4000-8000-000000000012'), false, 'wake on an R2 space is as before');

-- Resync: no row, no job, no error.
select is((select count(*)::integer from public.request_team_catalog_resync(
  'd5000000-0000-4000-8000-000000000011', 'sync-off-request-1')), 1, 'a full resync of a Google space answers with one neutral row');
select is((select count(*)::integer from public.request_team_folder_resync(
  'd5000000-0000-4000-8000-000000000011', 'doctors', 'sync-off-request-2')), 1, 'a folder resync answers with one neutral row');
select is((select outcome || ':' || initial_sync_state from public.request_team_folder_resync(
  'd5000000-0000-4000-8000-000000000011', 'doctors', 'sync-off-request-2b')), 'noop:scanning', 'in the old shape');
select is((select status from public.get_team_folder_resync_status('d5000000-0000-4000-8000-000000000011', gen_random_uuid())),
  'succeeded', 'and that job reads as done');
select is((select count(*)::integer from private.catalog_sync_jobs where connection_id = 'd5000000-0000-4000-8000-000000000031'), 1,
  'no job was added');
select throws_ok($$select * from public.request_team_catalog_resync('d5000000-0000-4000-8000-000000000012', 'sync-off-request-3')$$,
  'P0002', 'NOT_FOUND', 'an R2 space still meets the old body (no Drive connection)');
select set_config('request.jwt.claim.sub', 'd5000000-0000-4000-8000-000000000002', true);
select throws_ok($$select * from public.request_team_catalog_resync('d5000000-0000-4000-8000-000000000011', 'sync-off-request-4')$$,
  '42501', 'PERMISSION_DENIED', 'permission checks still come first');

-- The cron's probe: only a Google space is due, so the worker is not called.
update private.catalog_sync_jobs set next_attempt_at = now() - interval '1 minute'
where id = 'd5000000-0000-4000-8000-000000000041';
select is(private.invoke_catalog_sync_worker(), null::bigint, 'with only Google jobs due, the edge worker is not called');

-- With the setting on, the same database syncs: the gate is the only thing in the way.
set local soty.drive_catalog_sync = 'on';
update private.catalog_sync_jobs set next_attempt_at = now() + interval '1 hour'
where id = 'd5000000-0000-4000-8000-000000000041';
select set_config('request.jwt.claim.sub', 'd5000000-0000-4000-8000-000000000001', true);
select is(public.wake_team_catalog_sync('d5000000-0000-4000-8000-000000000011'), true, 'with the setting on, wake works');
select is((select count(*)::integer from public.service_claim_catalog_sync_work('sync-off-worker', 3, 60)), 1,
  'with the setting on, the claim takes the job');
select is((select count(*)::integer from public.request_team_folder_resync(
  'd5000000-0000-4000-8000-000000000011', 'doctors', 'sync-off-request-5')), 1, 'with the setting on, resync queues');

select * from finish();
rollback;
