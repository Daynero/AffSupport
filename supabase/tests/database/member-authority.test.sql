begin;
select plan(18);

-- 20270228100000: nobody changes their own rights, nobody gives what they do not hold, and the
-- owner's row is out of reach. The long list of cases is tests/member-authority.test.ts; this is
-- the same rule through real roles, grants and JWT claims.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
select ('70228000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated',
       name||'@authority.test',now(),'{}','{}'
from (values (1,'owner'),(2,'admin'),(3,'steward'),(4,'steward2'),(5,'viewer'),(6,'guest')) as person(n,name);
insert into public.admin_users(user_id) values ('70228000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('70228000-0000-4000-8000-000000000011','Authority','70228000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role,permission_overrides) values
 ('70228000-0000-4000-8000-000000000011','70228000-0000-4000-8000-000000000001','admin','{}'),
 ('70228000-0000-4000-8000-000000000011','70228000-0000-4000-8000-000000000002','admin','{"delete":false}'),
 ('70228000-0000-4000-8000-000000000011','70228000-0000-4000-8000-000000000003','editor','{"manage_members":true}'),
 ('70228000-0000-4000-8000-000000000011','70228000-0000-4000-8000-000000000004','editor','{"manage_members":true}'),
 ('70228000-0000-4000-8000-000000000011','70228000-0000-4000-8000-000000000005','viewer','{}')
 on conflict do nothing;

create function pg_temp.act_as(n integer) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub','70228000-0000-4000-8000-00000000000'||n,'role','authenticated')::text, true);
$$;
create function pg_temp.person(n integer) returns uuid language sql immutable as $$
  select ('70228000-0000-4000-8000-00000000000'||n)::uuid;
$$;
create function pg_temp.space() returns uuid language sql immutable as $$
  select '70228000-0000-4000-8000-000000000011'::uuid;
$$;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
select pg_temp.act_as(3);
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(3),'admin','{}')$$,
 '42501','PERMISSION_DENIED','a member manager does not make themselves an admin');
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(4),'admin','{}')$$,
 '42501','PERMISSION_DENIED','nor an accomplice');
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(5),'viewer','{"delete":true}')$$,
 '42501','PERMISSION_DENIED','nor gives a permission they do not hold');
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(2),'viewer','{}')$$,
 '42501','PERMISSION_DENIED','nor lowers an admin');
select throws_ok($$select * from public.remove_member(pg_temp.space(),pg_temp.person(2))$$,
 '42501','PERMISSION_DENIED','nor removes one');
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(1),'viewer','{}')$$,
 '42501','PERMISSION_DENIED','the owner is out of reach');
select throws_ok($$select * from public.remove_member(pg_temp.space(),pg_temp.person(1))$$,
 '42501','OWNER_TRANSFER_REQUIRED','and cannot be removed');
select throws_ok($$select * from public.create_invitation(pg_temp.space(),'guest@authority.test','admin',decode(repeat('01',32),'hex'))$$,
 '42501','PERMISSION_DENIED','nor invites an admin');
select is((select base_role from public.update_membership(pg_temp.space(),pg_temp.person(5),'editor','{}')),
 'editor','what they hold they may give');

select pg_temp.act_as(2);
select throws_ok($$select * from public.update_membership(pg_temp.space(),pg_temp.person(2),'admin','{}')$$,
 '42501','PERMISSION_DENIED','an admin does not take back what the owner switched off');
select throws_ok($$select * from public.create_invitation(pg_temp.space(),'guest@authority.test','admin',decode(repeat('01',32),'hex'))$$,
 '42501','PERMISSION_DENIED','nor invites a fuller admin than themselves');
select is((select base_role from public.update_membership(pg_temp.space(),pg_temp.person(5),'admin','{"delete":false}')),
 'admin','an admin names another within their own rights');

select pg_temp.act_as(1);
select is((select permission_overrides from public.update_membership(pg_temp.space(),pg_temp.person(2),'admin','{}')),
 '{}'::jsonb,'the owner gives it back');
select throws_ok($$select private.member_authority_covers(pg_temp.space(),pg_temp.person(1),'admin','{}')$$,
 '42501',null,'the rule itself is not callable from outside');

-- An invitation that outlived its inviter's rights.
reset role;
insert into public.team_invitations(id,team_id,inviter_id,target_email,target_user_id,initial_role,state,expires_at,accept_token_hash)
values ('70228000-0000-4000-8000-000000000101',pg_temp.space(),pg_temp.person(3),'guest@authority.test',
 pg_temp.person(6),'admin','pending',now()+interval '1 day',extensions.digest('old','sha256'));
set local role authenticated;
select pg_temp.act_as(6);
select throws_ok($$select * from public.accept_invitation('70228000-0000-4000-8000-000000000101')$$,
 '22023','EXPIRED','an old invitation above its inviter brings nobody in');
select pg_temp.act_as(1);
select is((select state from public.resend_invitation('70228000-0000-4000-8000-000000000101',decode(repeat('02',32),'hex'))),
 'pending','the owner sends it again and vouches for it');
select pg_temp.act_as(6);
select is((select role from public.accept_invitation('70228000-0000-4000-8000-000000000101')),
 'admin','and it works');
reset role;
select ok(not has_table_privilege('authenticated','public.team_members','update')
 and not has_table_privilege('authenticated','public.team_members','insert'),
 'the membership table is written only by the functions');

select * from finish();
rollback;
