begin;
select plan(4);

-- 20261228000000: someone outside the storage pilot, invited into a pilot space, is told the
-- space is in the pilot — not that it is suspended until a plan is renewed.
-- 20261229710000 / 20261231700000: a pilot space is open while its OWNER is a pilot, for whoever
-- of its members acts; the invitee's own pilot no longer matters then. Only a space whose owner
-- has left the pilot is closed, and someone outside the pilot is still told why.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('28000000-0000-4000-8000-000000000001','authenticated','authenticated','pilot-owner@test.invalid','{}','{}'),
 ('28000000-0000-4000-8000-000000000002','authenticated','authenticated','pilot-guest@test.invalid','{}','{}'),
 ('28000000-0000-4000-8000-000000000003','authenticated','authenticated','pilot-peer@test.invalid','{}','{}'),
 ('28000000-0000-4000-8000-000000000004','authenticated','authenticated','pilot-late@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('28000000-0000-4000-8000-000000000001',1000000000),
 ('28000000-0000-4000-8000-000000000003',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('28000000-0000-4000-8000-000000000011','Pilot space','28000000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('28000000-0000-4000-8000-000000000011','28000000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_invitations(id,team_id,inviter_id,target_email,target_user_id,initial_role,state,expires_at,accept_token_hash)
values
 ('28000000-0000-4000-8000-000000000101','28000000-0000-4000-8000-000000000011',
  '28000000-0000-4000-8000-000000000001','pilot-guest@test.invalid','28000000-0000-4000-8000-000000000002','editor','pending',now()+interval '1 day',
  extensions.digest('guest-token','sha256')),
 ('28000000-0000-4000-8000-000000000102','28000000-0000-4000-8000-000000000011',
  '28000000-0000-4000-8000-000000000001','pilot-peer@test.invalid','28000000-0000-4000-8000-000000000003','editor','pending',now()+interval '1 day',
  extensions.digest('peer-token','sha256')),
 ('28000000-0000-4000-8000-000000000103','28000000-0000-4000-8000-000000000011',
  '28000000-0000-4000-8000-000000000001','pilot-late@test.invalid','28000000-0000-4000-8000-000000000004','editor','pending',now()+interval '1 day',
  extensions.digest('late-token','sha256'));

-- The owner is a pilot: the space is open to whoever is invited.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-8000-000000000002","email":"pilot-guest@test.invalid","role":"authenticated"}',true);
select is((select role from public.accept_invitation('28000000-0000-4000-8000-000000000101')),'editor',
 'someone outside the pilot joins a space whose owner is a pilot');
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-8000-000000000003","email":"pilot-peer@test.invalid","role":"authenticated"}',true);
select is((select role from public.accept_invitation('28000000-0000-4000-8000-000000000102')),'editor',
 'a pilot user joins as invited');

-- The owner has left the pilot: the space is closed, and someone outside the pilot is told why.
reset role;
delete from public.storage_r2_pilots where user_id='28000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-8000-000000000004","email":"pilot-late@test.invalid","role":"authenticated"}',true);
select throws_ok($$select * from public.accept_invitation('28000000-0000-4000-8000-000000000103')$$,
 '42501','R2_PILOT_REQUIRED','with the owner out of the pilot, someone outside it is told the space is in the pilot');
reset role;
select is((select state from public.team_invitations where id='28000000-0000-4000-8000-000000000103'),'pending',
 'and the invitation stays open for when the space reopens');

select * from finish();
rollback;
