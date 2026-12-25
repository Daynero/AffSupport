begin;
select plan(12);
update private.guest_space_settings set enabled = true;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08710000-0000-4000-8000-000000000001','authenticated','authenticated','guest-one@test.invalid','{}','{}');

select is((select count(*)::int from private.guest_spaces where user_id='08710000-0000-4000-8000-000000000001'),1,
  'a new person gets one guest space');
select is((select storage_backend from public.teams t join private.guest_spaces g on g.team_id=t.id
  where g.user_id='08710000-0000-4000-8000-000000000001'),'r2','on Soty storage');
select ok(private.team_workspace_allowed((select team_id from private.guest_spaces
  where user_id='08710000-0000-4000-8000-000000000001')),'open without a tariff');
select is(private.space_capacity_bytes((select team_id from private.guest_spaces
  where user_id='08710000-0000-4000-8000-000000000001')),300000000::bigint,'300 MB');
select is(public.service_meta_upload('08710000-0000-4000-8000-000000000001',
  (select team_id from private.guest_spaces where user_id='08710000-0000-4000-8000-000000000001'),'enabled'),
  'true'::jsonb,'Uploads are open in it');
select is(private.create_guest_space('08710000-0000-4000-8000-000000000001'),null,'never a second one');

-- A plan from an administrator or a code gives its own storage; the 300 MB are back when it ends.
insert into public.space_tariffs(owner_email,owner_id,team_id,plan_code,ends_on,source,claimed_at,bound_at)
 select 'guest-one@test.invalid',user_id,team_id,'solo',private.kyiv_today()+30,'manual',now(),now()
 from private.guest_spaces where user_id='08710000-0000-4000-8000-000000000001';
select is(private.space_capacity_bytes((select team_id from private.guest_spaces
  where user_id='08710000-0000-4000-8000-000000000001')),
  (select storage_gb_per_seat*base_seats*1000000000::bigint from public.tariff_plans where code='solo'),
  'a guest with a plan has the storage of the plan');
select is(private.r2_space_limit('08710000-0000-4000-8000-000000000001'),1,'and one space, as before');
update public.space_tariffs set revoked_at=now() where owner_email='guest-one@test.invalid';
select is(private.space_capacity_bytes((select team_id from private.guest_spaces
  where user_id='08710000-0000-4000-8000-000000000001')),300000000::bigint,'300 MB again without it');

-- Someone with a limit of their own already gets nothing.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08710000-0000-4000-8000-000000000002','authenticated','authenticated','guest-two@test.invalid','{}','{}');
delete from private.guest_spaces where user_id='08710000-0000-4000-8000-000000000002';
select is(private.create_guest_space('08710000-0000-4000-8000-000000000002'),null,
  'not for a person who already has a pilot row');

-- Off: nothing.
update private.guest_space_settings set enabled = false;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08710000-0000-4000-8000-000000000003','authenticated','authenticated','guest-three@test.invalid','{}','{}');
select is((select count(*)::int from private.guest_spaces where user_id='08710000-0000-4000-8000-000000000003'),0,
  'off means no guest space');
select is((select count(*)::int from public.teams where owner_id='08710000-0000-4000-8000-000000000003'),0,
  'and no space at all');
select * from finish();
rollback;
