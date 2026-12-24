begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(69);

-- 20261224340000: every space has a way out. A member leaves; an owner with people in the space
-- hands it over first; an owner alone deletes it. 20270309100000: for seven days nothing it held is
-- touched and its owner may take it back as it was.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0710000-0000-4000-8000-000000000001','authenticated','authenticated','removal-solo@test.invalid','{}','{}'),
 ('c0710000-0000-4000-8000-000000000002','authenticated','authenticated','removal-lead@test.invalid','{}','{}'),
 ('c0710000-0000-4000-8000-000000000003','authenticated','authenticated','removal-member@test.invalid','{}','{}'),
 ('c0710000-0000-4000-8000-000000000004','authenticated','authenticated','removal-stranger@test.invalid','{}','{}');
-- The lead's space is open by its owner's admin role; the solo space by its tariff.
insert into public.admin_users(user_id) values('c0710000-0000-4000-8000-000000000002');
insert into public.teams(id,name,owner_id) values
 ('c0710000-0000-4000-8000-000000000011','Alone','c0710000-0000-4000-8000-000000000001'),
 ('c0710000-0000-4000-8000-000000000012','Shared','c0710000-0000-4000-8000-000000000002');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0710000-0000-4000-8000-000000000011','c0710000-0000-4000-8000-000000000001','admin'),
 ('c0710000-0000-4000-8000-000000000012','c0710000-0000-4000-8000-000000000002','admin'),
 ('c0710000-0000-4000-8000-000000000012','c0710000-0000-4000-8000-000000000003','editor');
insert into public.space_tariffs(id,owner_email,owner_id,team_id,plan_code,extra_seats,ends_on) values
 ('c0710000-0000-4000-8000-000000000021','removal-solo@test.invalid','c0710000-0000-4000-8000-000000000001',
  'c0710000-0000-4000-8000-000000000011','solo',1,current_date + 30);
insert into public.team_invitations(id,team_id,target_email,initial_role,inviter_id,accept_token_hash,expires_at) values
 ('c0710000-0000-4000-8000-000000000031','c0710000-0000-4000-8000-000000000011','invitee@test.invalid','editor',
  'c0710000-0000-4000-8000-000000000001',decode(repeat('ab',32),'hex'),now() + interval '7 days');
insert into private.google_drive_credentials
 (id,google_permission_id,google_account_email,scope,vault_secret_id,connected_by)
values ('c0710000-0000-4000-8000-000000000041','removal-pgtap','removal-solo@test.invalid',
 'https://www.googleapis.com/auth/drive.file',gen_random_uuid(),'c0710000-0000-4000-8000-000000000001');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state)
values ('c0710000-0000-4000-8000-000000000042','c0710000-0000-4000-8000-000000000011',
 'c0710000-0000-4000-8000-000000000041','root','Матеріали','my_drive','needs_reauth');
insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind) values
 ('c0710000-0000-4000-8000-000000000051','c0710000-0000-4000-8000-000000000011',
  'c0710000-0000-4000-8000-000000000042','drive-video','video.mp4','file');
insert into private.catalog_video_r2_copies(id,team_id,source_material_id,source_version,object_key,state,size_bytes,part_bytes)
values ('c0710000-0000-4000-8000-000000000061','c0710000-0000-4000-8000-000000000011',
 'c0710000-0000-4000-8000-000000000051','v1','v/removal-pgtap.mp4','ready',1048576,5242880);

insert into private.catalog_image_publications(team_id,sha256,size_bytes,mime,width,height,classification,state)
select 'c0710000-0000-4000-8000-000000000011',repeat(n::text,64),10,'image/png',1,1,'{}',case n when 1 then 'ready' else 'revoked' end
  from generate_series(1,2) n;
insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,mime,size_bytes,state,attempt_id,url)
values (gen_random_uuid(),'c0710000-0000-4000-8000-000000000011','c0710000-0000-4000-8000-000000000051','1',repeat('d',32),
 'c1/c0710000-0000-4000-8000-0000000000a1','image/png',50,'ready',gen_random_uuid(),'https://images.test/c1/c0710000-0000-4000-8000-0000000000a1');
insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,lifecycle,trashed_at) values
 ('c0710000-0000-4000-8000-000000000052','c0710000-0000-4000-8000-000000000011',
  'c0710000-0000-4000-8000-000000000042','drive-trashed','old.mp4','file','trashed',now());
insert into public.space_share_links(team_id,material_id,token,revoked_at)
select 'c0710000-0000-4000-8000-000000000011',id::uuid,repeat(n::text,43),revoked
  from (values (1,'c0710000-0000-4000-8000-000000000051',null),(2,'c0710000-0000-4000-8000-000000000051',now()),
        (3,'c0710000-0000-4000-8000-000000000052',null)) links(n,id,revoked);
insert into private.catalog_text_schedule(team_id,enabled,text_count,configured_by,next_run_at,next_attempt_at)
values ('c0710000-0000-4000-8000-000000000011',true,1,'c0710000-0000-4000-8000-000000000001',now() - interval '1 hour',now() - interval '1 hour');

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

set local role authenticated;

-- Who may see what the deletion would take.
select pg_temp.as_user('c0710000-0000-4000-8000-000000000001');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'otherMembers', '0',
  'an owner alone sees nobody else in the space');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'files', '1',
  'the preview counts the files the space indexed');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'storedVideos', '1',
  'the preview counts catalog videos stored in R2');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'storedPictures', '2',
  'and the pictures of its own that Facebook reads, not the withdrawn ones');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'sharedLinks', '1',
  'the links to files that open now, not the withdrawn one nor the one to a trashed file');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'tariff', 'true',
  'the preview says a paid tariff is bound');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')->>'driveFolder', 'Матеріали',
  'the preview names the Drive folder that stays');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000003');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000012'), '{"role":"editor"}'::jsonb,
  'a member learns only their role');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000004');
select throws_ok($$select public.get_space_removal_preview('c0710000-0000-4000-8000-000000000011')$$,
  'P0002', 'NOT_FOUND', 'a stranger cannot tell the space exists');

-- Who may delete.
select throws_ok($$select * from public.delete_space('c0710000-0000-4000-8000-000000000011')$$,
  'P0002', 'NOT_FOUND', 'a stranger cannot delete a space');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000003');
select throws_ok($$select * from public.delete_space('c0710000-0000-4000-8000-000000000012')$$,
  '42501', 'PERMISSION_DENIED', 'a member cannot delete the space they are in');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000002');
select is(public.get_space_removal_preview('c0710000-0000-4000-8000-000000000012')->>'otherMembers', '1',
  'an owner with a member sees them');
select throws_ok($$select * from public.delete_space('c0710000-0000-4000-8000-000000000012')$$,
  '42501', 'OWNER_TRANSFER_REQUIRED', 'an owner with people in the space hands it over first');

-- The owner alone deletes.
select pg_temp.as_user('c0710000-0000-4000-8000-000000000001');
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')), 'an owner alone deletes the space');
select ok(not exists(select 1 from public.list_my_teams() where id = 'c0710000-0000-4000-8000-000000000011'),
  'the deleted space leaves the owner''s list');
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')),
  'pressed again after a lost answer, it is deleted already');

reset role;
select is((select status from public.teams where id = 'c0710000-0000-4000-8000-000000000011'), 'archived',
  'the space is archived, not torn out from under its retained history');
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000021'), null::uuid,
  'the paid tariff is unbound, for the owner''s next space');
select is((select revoked_at from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000021'), null::timestamptz,
  'and it is not spent');
select is((select state from public.team_invitations where id = 'c0710000-0000-4000-8000-000000000031'), 'pending',
  'an invitation waits with the space');
select is((select state from private.catalog_video_r2_copies where id = 'c0710000-0000-4000-8000-000000000061'), 'ready',
  'the video Facebook reads stays for the week');
select is((select count(*)::int from private.catalog_video_r2_purges where object_key = 'v/removal-pgtap.mp4'), 0,
  'and nothing is queued for purging');
select is((select purge_after - removed_at from private.space_removals
  where team_ref = 'c0710000-0000-4000-8000-000000000011'), interval '7 days', 'the space is due in seven days');
select is((select action from public.team_audit_events where team_id = 'c0710000-0000-4000-8000-000000000011'
  and action = 'team.deleted'), 'team.deleted', 'the deletion is in the space''s history');
select is((select count(*)::int from public.team_drive_connections where team_id = 'c0710000-0000-4000-8000-000000000011'), 1,
  'nothing about the Drive folder is touched');

-- The owner takes it back.
set local role authenticated;
select is((select name from public.list_removed_spaces()), 'Alone', 'the owner sees the space among the deleted ones');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000004');
select is((select count(*)::int from public.list_removed_spaces()), 0, 'a stranger sees none');
select throws_ok($$select * from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  'P0002', 'NOT_FOUND', 'and cannot bring it back');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000001');
reset role;
select ok(not private.catalog_text_schedule_due(), 'weekly texts that fell due wake nobody meanwhile');
select is(public.service_claim_catalog_text_schedule(2), '[]'::jsonb, 'nor are they written');
select ok((select enabled from private.catalog_text_schedule where team_id = 'c0710000-0000-4000-8000-000000000011'),
  'and stay switched on');
set local role authenticated;
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, true)$$, 'its owner can, and it is open');
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, true)$$, 'pressed again after a lost answer, it is back already');
select ok(exists(select 1 from public.list_my_teams() where id = 'c0710000-0000-4000-8000-000000000011'),
  'and it is in their list again');
select is((select count(*)::int from public.list_removed_spaces()), 0, 'no longer among the deleted');
reset role;
select ok(private.catalog_text_schedule_due(), 'its weekly texts go on');
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000021'),
  'c0710000-0000-4000-8000-000000000011'::uuid, 'with its tariff');
select is((select state from public.team_invitations where id = 'c0710000-0000-4000-8000-000000000031'), 'pending',
  'and with who was invited');

-- Its plan went to another space meanwhile: that one keeps it, and a smaller plan opens this one.
set local role authenticated;
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')), 'it can be deleted again');
reset role;
insert into public.teams(id,name,owner_id) values
 ('c0710000-0000-4000-8000-000000000013','Next','c0710000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0710000-0000-4000-8000-000000000013','c0710000-0000-4000-8000-000000000001','admin');
update public.space_tariffs set team_id = 'c0710000-0000-4000-8000-000000000013' where id = 'c0710000-0000-4000-8000-000000000021';
insert into public.space_tariffs(id,owner_email,owner_id,plan_code,ends_on) values
 ('c0710000-0000-4000-8000-000000000022','removal-solo@test.invalid','c0710000-0000-4000-8000-000000000001','solo',current_date + 10);
set local role authenticated;
select ok((select ok from public.restore_space('c0710000-0000-4000-8000-000000000011')), 'its owner takes it back once more');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000021'),
  'c0710000-0000-4000-8000-000000000013'::uuid, 'the plan stays where it is used');
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000022'),
  'c0710000-0000-4000-8000-000000000011'::uuid, 'the waiting one opens the space');
select is((select state from public.team_invitations where id = 'c0710000-0000-4000-8000-000000000031'), 'revoked',
  'and an invitation it has no seat for is withdrawn');

-- Two paid spaces, both deleted: both plans wait, and each space takes its own back.
set local role authenticated;
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')), 'one paid space is deleted');
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000013')), 'and the other one after it');
reset role;
select is((select count(*)::int from public.space_tariffs where owner_id = 'c0710000-0000-4000-8000-000000000001'
  and team_id is null and revoked_at is null), 2, 'both plans wait, none burns');
set local role authenticated;
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000013')), 'the second comes back open');
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')), 'so does the first');
reset role;
select results_eq($$select id, team_id from public.space_tariffs where owner_id = 'c0710000-0000-4000-8000-000000000001' order by id$$,
  $$values ('c0710000-0000-4000-8000-000000000021'::uuid, 'c0710000-0000-4000-8000-000000000013'::uuid),
           ('c0710000-0000-4000-8000-000000000022'::uuid, 'c0710000-0000-4000-8000-000000000011'::uuid)$$, 'each with its own plan');

-- A plan that ended yesterday does not stay behind on a deleted space; without one it comes back closed.
update public.space_tariffs set ends_on = private.kyiv_today() - 1 where id = 'c0710000-0000-4000-8000-000000000022';
set local role authenticated;
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')), 'a space in its days of grace is deleted');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000022'), null::uuid,
  'its plan waits for a renewal without it');
update public.space_tariffs set revoked_at = now() where id = 'c0710000-0000-4000-8000-000000000022';
set local role authenticated;
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, false)$$, 'with no plan left it comes back closed, and says so');

-- The person keeps that one after all and deletes the other: the plan that waits then opens it.
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000013')), 'the space that holds a plan is deleted');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000004');
select throws_ok($$select * from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  'P0002', 'NOT_FOUND', 'a stranger cannot open a closed space');
select pg_temp.as_user('c0710000-0000-4000-8000-000000000001');
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, true)$$, 'asked for again, the closed space opens');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000021'),
  'c0710000-0000-4000-8000-000000000011'::uuid, 'with the plan that waited');
set local role authenticated;
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000013')$$,
  $$values (true, false)$$, 'and the other one would come back without it');
reset role;

-- One in its days of grace, the other paid for: neither takes the other's plan.
insert into public.space_tariffs(id,owner_email,owner_id,team_id,plan_code,ends_on) values
 ('c0710000-0000-4000-8000-000000000023','removal-solo@test.invalid','c0710000-0000-4000-8000-000000000001',
  'c0710000-0000-4000-8000-000000000013','solo',private.kyiv_today() - 1);
set local role authenticated;
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')) and
  (select ok from public.delete_space('c0710000-0000-4000-8000-000000000013')), 'both are deleted');
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000013')), 'the one in grace comes back open');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000023'),
  'c0710000-0000-4000-8000-000000000013'::uuid, 'with its own plan');
set local role authenticated;
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')), 'and the paid one with the other');

-- A plan nobody else waits for goes before its own that ended.
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000013')), 'the one in grace is deleted again');
reset role;
insert into public.space_tariffs(id,owner_email,owner_id,plan_code,ends_on) values
 ('c0710000-0000-4000-8000-000000000024','removal-solo@test.invalid','c0710000-0000-4000-8000-000000000001','solo',private.kyiv_today() + 40);
set local role authenticated;
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000013')), 'a new plan was bought meanwhile');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000024'),
  'c0710000-0000-4000-8000-000000000013'::uuid, 'and the space comes back with that one');

-- Its own opens nothing any more, and the only live one waits for another deleted space.
set local role authenticated;
select ok((select ok from public.delete_space('c0710000-0000-4000-8000-000000000013')) and
  (select ok from public.delete_space('c0710000-0000-4000-8000-000000000011')), 'both are deleted once more');
reset role;
update public.space_tariffs set ends_on = private.kyiv_today() - 10
 where id in ('c0710000-0000-4000-8000-000000000023', 'c0710000-0000-4000-8000-000000000024');
set local role authenticated;
select ok((select workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000013')),
  'the space opens with the live plan, not closed with its own that ended');

-- A space made by its owner's own storage limit: when the limit is gone, no plan opens it.
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, false)$$, 'the other one comes back closed');
reset role;
update public.teams set storage_pilot = true where id = 'c0710000-0000-4000-8000-000000000011';
insert into public.space_tariffs(id,owner_email,owner_id,plan_code,ends_on) values
 ('c0710000-0000-4000-8000-000000000025','removal-solo@test.invalid','c0710000-0000-4000-8000-000000000001','solo',private.kyiv_today() + 50);
set local role authenticated;
select results_eq($$select ok, workspace_open from public.restore_space('c0710000-0000-4000-8000-000000000011')$$,
  $$values (true, false)$$, 'made by a storage limit, it stays closed');
reset role;
select is((select team_id from public.space_tariffs where id = 'c0710000-0000-4000-8000-000000000025'), null,
  'and does not hold the plan that waits');

select * from finish();
rollback;
