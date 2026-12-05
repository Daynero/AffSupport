begin;
select plan(3);

-- 20261228000000: someone outside the storage pilot, invited into a pilot space, is told the
-- space is in the pilot — not that it is suspended until a plan is renewed.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('28000000-0000-4000-8000-000000000001','authenticated','authenticated','pilot-owner@test.invalid','{}','{}'),
 ('28000000-0000-4000-8000-000000000002','authenticated','authenticated','pilot-guest@test.invalid','{}','{}'),
 ('28000000-0000-4000-8000-000000000003','authenticated','authenticated','pilot-peer@test.invalid','{}','{}');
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
  extensions.digest('peer-token','sha256'));

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-8000-000000000002","email":"pilot-guest@test.invalid","role":"authenticated"}',true);
select throws_ok($$select * from public.accept_invitation('28000000-0000-4000-8000-000000000101')$$,
 '42501','R2_PILOT_REQUIRED','someone outside the pilot is told the space is in the pilot');
reset role;
select is((select state from public.team_invitations where id='28000000-0000-4000-8000-000000000101'),'pending',
 'and the invitation stays open for when they are added');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-8000-000000000003","email":"pilot-peer@test.invalid","role":"authenticated"}',true);
select is((select role from public.accept_invitation('28000000-0000-4000-8000-000000000102')),'editor',
 'a pilot user joins as invited');

select * from finish();
rollback;
