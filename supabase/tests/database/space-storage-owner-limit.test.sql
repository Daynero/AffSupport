begin;
select plan(48);

-- 20261229410000: new spaces live on Soty storage, for everyone. Defaults: 1 space, 25 GB each;
-- a pilot row overrides both. Someone without it creates under create_team's tariff rule. A deleted
-- (archived) space does not count; a retry of a creation already made still answers it; the
-- operator's space copy (service_create_r2_space) stays outside the number; an R2 space is not
-- handed to someone already at their limit.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05294000-0000-4000-8000-000000000001','authenticated','authenticated','limit-pilot@test.invalid','{}','{}'),
 ('05294000-0000-4000-8000-000000000002','authenticated','authenticated','limit-member@test.invalid','{}','{}'),
 ('05294000-0000-4000-8000-000000000003','authenticated','authenticated','limit-admin@test.invalid','{}','{}'),
 ('05294000-0000-4000-8000-000000000004','authenticated','authenticated','limit-plain@test.invalid','{}','{}'),
 ('05294000-0000-4000-8000-000000000005','authenticated','authenticated','limit-none@test.invalid','{}','{}');
update auth.users set email_confirmed_at=now() where id in
 ('05294000-0000-4000-8000-000000000004','05294000-0000-4000-8000-000000000005');
-- The plain person holds a tariff nobody has bound yet; the other holds none.
insert into public.space_tariffs(owner_email, plan_code, ends_on) values ('limit-plain@test.invalid','solo',current_date + 30);
insert into public.admin_users(user_id) values('05294000-0000-4000-8000-000000000003');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05294000-0000-4000-8000-000000000001',1000000000),
 ('05294000-0000-4000-8000-000000000002',1000000000);

create temporary table seen(label text, value jsonb);
grant all on seen to authenticated;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.pilot() returns uuid language sql as $$ select '05294000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.member() returns uuid language sql as $$ select '05294000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.plain() returns uuid language sql as $$ select '05294000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.team(p_label text) returns uuid language sql as $$ select (pg_temp.v(p_label)->>'teamId')::uuid $$;
create function pg_temp.create(p_user uuid, p_name text, p_key text) returns jsonb language sql as $$
  select public.service_create_r2_space_v2(p_user, p_name, p_key) $$;
create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_user::text, true), set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
grant execute on all functions in schema pg_temp to authenticated;

-- The create step asks before «Continue» who may create at all (20270119500000): the rule of the creation.
select ok(private.may_create_r2_space('05294000-0000-4000-8000-000000000001'), 'a pilot may');
select ok(private.may_create_r2_space('05294000-0000-4000-8000-000000000003'), 'an admin of Soty may');
select ok(private.may_create_r2_space('05294000-0000-4000-8000-000000000004'), 'the owner of a tariff no space holds may (claimed by the confirmed email)');
select ok(not private.may_create_r2_space('05294000-0000-4000-8000-000000000005'), 'a student with no tariff, no pilot seat and no admin may not');
select ok(not private.may_create_r2_space(null), 'nobody may not');
select throws_ok($$select pg_temp.create('05294000-0000-4000-8000-000000000005', 'Nope', 'limit-key-student-00001')$$, '42501', null,
 'and the creation refuses the same person');
update public.space_tariffs set ends_on = current_date - 2 where owner_email='limit-plain@test.invalid';
select ok(not private.may_create_r2_space('05294000-0000-4000-8000-000000000004'), 'an ended tariff does not allow');
update public.space_tariffs set ends_on = current_date + 30, revoked_at = now() where owner_email='limit-plain@test.invalid';
select ok(not private.may_create_r2_space('05294000-0000-4000-8000-000000000004'), 'a revoked one does not either');
update public.space_tariffs set revoked_at = null where owner_email='limit-plain@test.invalid';
select ok(private.may_create_r2_space('05294000-0000-4000-8000-000000000004'), 'a tariff given back allows again');
select set_config('request.jwt.claim.sub', '', true);
select ok(public.storage_r2_space_allowance() is null, 'a call without a person is told nothing');

select is((select max_spaces from public.storage_r2_pilots where user_id=pg_temp.pilot()), 1::smallint,
 'a pilot may own one space on Soty storage unless the admin says more');
select throws_ok($$update public.storage_r2_pilots set max_spaces=0 where user_id=pg_temp.pilot()$$, '23514', null,
 'not none');
select throws_ok($$update public.storage_r2_pilots set max_spaces=51 where user_id=pg_temp.pilot()$$, '23514', null,
 'and not more than fifty');

insert into seen select 'first', pg_temp.create(pg_temp.pilot(), 'Limit one', 'limit-key-first-000001');
select ok((pg_temp.v('first')->>'teamId') is not null, 'the first space is made');
select throws_ok($$select pg_temp.create(pg_temp.pilot(), 'Limit two', 'limit-key-second-00001')$$, 'P0001', 'SPACE_LIMIT_REACHED',
 'a second one is refused');
select is(pg_temp.create(pg_temp.pilot(), 'Limit one', 'limit-key-first-000001')->>'teamId', pg_temp.v('first')->>'teamId',
 'a retry of the first creation still answers the space it made');
select is((select count(*)::integer from public.teams where owner_id=pg_temp.pilot() and storage_backend='r2'), 1,
 'and nothing more was made');
select ok(public.service_create_r2_space(pg_temp.pilot(), 'Limit copy', 'limit-key-copy-0000001') ? 'teamId',
 'the operator''s space copy creates through the old path, outside the limit');

-- The signed-in pilot sees the limit before trying.
set local role authenticated;
select pg_temp.as_user(pg_temp.pilot());
select is(public.storage_r2_space_allowance(), '{"maxSpaces":1,"ownedSpaces":2,"canCreate":true}'::jsonb,
 'the pilot is told the limit and how many spaces they own');
select pg_temp.as_user('05294000-0000-4000-8000-000000000003');
select is(public.storage_r2_space_allowance(), '{"maxSpaces":1,"ownedSpaces":0,"canCreate":true}'::jsonb,
 'someone without an override is told the default');
select throws_ok($$select public.service_create_r2_space_v2(pg_temp.pilot(), 'X', 'limit-key-browser-0001')$$, '42501', null,
 'the browser cannot create past the space-storage function');

-- The admin raises it.
select is(public.admin_add_storage_r2_pilot('limit-pilot@test.invalid', 2000000000, 5), pg_temp.pilot(),
 'the admin sets five spaces');
select is((select max_spaces||'/'||owned_spaces||'/'||max_space_bytes from public.admin_list_storage_r2_pilots()
  where user_id=pg_temp.pilot()), '5/2/2000000000', 'the list shows the limit, the count and the size');
select is(public.admin_add_storage_r2_pilot('limit-pilot@test.invalid', 3000000000), pg_temp.pilot(),
 'an older admin page changes only the size');
select is((select max_spaces||'/'||max_space_bytes from public.admin_list_storage_r2_pilots()
  where user_id=pg_temp.pilot()), '5/3000000000', 'and the number stays');
select throws_ok($$select public.admin_add_storage_r2_pilot('limit-pilot@test.invalid', 3000000000, 51)$$, '22023', 'INVALID_INPUT',
 'more than fifty is refused');
reset role;
select is((select max_spaces from private.storage_r2_pilot_events where user_id=pg_temp.pilot() order by id desc limit 1), 5::smallint,
 'the audit row records the number');

insert into seen select 'third', pg_temp.create(pg_temp.pilot(), 'Limit three', 'limit-key-third-000001');
insert into seen select 'fourth', pg_temp.create(pg_temp.pilot(), 'Limit four', 'limit-key-fourth-00001');
insert into seen select 'fifth', pg_temp.create(pg_temp.pilot(), 'Limit five', 'limit-key-fifth-000001');
select is((select count(*)::integer from public.teams where owner_id=pg_temp.pilot() and storage_backend='r2' and status='active'), 5,
 'a pilot with five creates up to five');
select throws_ok($$select pg_temp.create(pg_temp.pilot(), 'Limit six', 'limit-key-sixth-000001')$$, 'P0001', 'SPACE_LIMIT_REACHED',
 'and not past it');
update public.teams set status='archived' where id=pg_temp.team('fourth');
select ok(pg_temp.create(pg_temp.pilot(), 'Limit six', 'limit-key-sixth-000001') ? 'teamId',
 'a deleted space frees its place');
select is((select storage_pilot from public.teams where id=pg_temp.team('fifth')), true,
 'a pilot''s space is a pilot space, as before');
select is(private.space_capacity_bytes(pg_temp.team('fifth')), 3000000000::bigint, 'with the size of the override');

-- Someone without an override: one space of 25 GB, under the tariff rule of every space.
select throws_ok($$select pg_temp.create('05294000-0000-4000-8000-000000000005', 'No tariff', 'limit-key-none-000001')$$,
 '42501', 'PERMISSION_DENIED', 'without a tariff (and not an administrator) no space is made, as with Drive');
insert into seen select 'plain', pg_temp.create(pg_temp.plain(), 'Plain one', 'limit-key-plain-000001');
select is((select storage_backend||':'||storage_pilot from public.teams where id=pg_temp.team('plain')), 'r2:false',
 'a person without an override makes an ordinary space on Soty storage');
select is((select count(*)::integer from public.space_tariffs where owner_id=pg_temp.plain() and team_id=pg_temp.team('plain')), 1,
 'it takes one of their tariffs');
select ok(private.team_workspace_allowed(pg_temp.team('plain')), 'so it is open');
select is(private.space_capacity_bytes(pg_temp.team('plain')), 30000000000::bigint, 'with 30 GB: the solo tariff it takes sets the size');
insert into public.space_tariffs(owner_email, plan_code, ends_on) values ('limit-plain@test.invalid','solo',current_date + 60);
select throws_ok($$select pg_temp.create(pg_temp.plain(), 'Plain two', 'limit-key-plain-000002')$$, 'P0001', 'SPACE_LIMIT_REACHED',
 'their second space is refused, a tariff in hand or not');
select is((select count(*)::integer from public.space_tariffs where owner_email='limit-plain@test.invalid' and team_id is null), 1,
 'and leaves their other tariff unbound');
select is((select count(*)::integer from public.team_members m join public.teams t on t.id=m.team_id
  where t.id=pg_temp.team('plain') and m.user_id=pg_temp.plain() and m.base_role='admin'), 1, 'its creator is its member');

-- Ownership: the member already owns one space and may own one.
insert into seen select 'members', pg_temp.create(pg_temp.member(), 'Member own', 'limit-key-member-00001');
insert into public.team_members(team_id,user_id,base_role)
 select (value->>'teamId')::uuid, pg_temp.member(), 'editor' from seen where label in ('first','third');
insert into public.teams(id,name,owner_id) values ('05294000-0000-4000-8000-000000000021','Limit drive',pg_temp.pilot());
insert into public.team_members(team_id,user_id,base_role) values
 ('05294000-0000-4000-8000-000000000021',pg_temp.pilot(),'admin'),
 ('05294000-0000-4000-8000-000000000021',pg_temp.member(),'editor');
set local role authenticated;
select pg_temp.as_user(pg_temp.pilot());
select throws_ok(format($$select * from public.transfer_ownership(%L, %L, 'editor')$$, pg_temp.v('first')->>'teamId', pg_temp.member()),
 'P0001', 'SPACE_LIMIT_REACHED', 'an R2 space is not handed to someone at their limit');
select lives_ok($$select * from public.transfer_ownership('05294000-0000-4000-8000-000000000021', pg_temp.member(), 'editor')$$,
 'a Drive space is handed over as before');
reset role;
select is((select owner_id from public.teams where id=(pg_temp.v('first')->>'teamId')::uuid), pg_temp.pilot(), 'the R2 one keeps its owner');
update public.storage_r2_pilots set max_spaces=2 where user_id=pg_temp.member();
set local role authenticated;
select pg_temp.as_user(pg_temp.pilot());
select lives_ok(format($$select * from public.transfer_ownership(%L, %L, 'editor')$$, pg_temp.v('third')->>'teamId', pg_temp.member()),
 'with room for one more, it is handed over');
select pg_temp.as_user(pg_temp.member());
select is(public.storage_r2_space_allowance(), '{"maxSpaces":2,"ownedSpaces":2,"canCreate":true}'::jsonb, 'and counts as theirs');
reset role;
-- Taking an override away puts its owner back on the defaults.
update public.storage_r2_pilots set removed_at=now() where user_id=pg_temp.member();
select is(private.space_capacity_bytes(pg_temp.team('members')), 25000000000::bigint,
 'a removed override no longer sizes their spaces');
select is(private.r2_space_limit(pg_temp.member()), 1, 'nor counts their spaces');
select ok(exists(select 1 from public.team_error_codes where code='SPACE_LIMIT_REACHED'), 'the code is registered');

select * from finish();
rollback;
