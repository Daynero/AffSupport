begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);

-- Owner, 2026-12-05: the name colour belongs to the ad account, not to its place in the social.
insert into auth.users(id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('c0284000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'colour-owner@test.invalid', '{}', '{}'),
  ('c0284000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'colour-mate@test.invalid', '{}', '{}');
-- A pilot space opens without a tariff, as in quick-catalog-admission.test.sql.
insert into public.storage_r2_pilots(user_id, max_space_bytes) values
  ('c0284000-0000-4000-8000-000000000001', 1000000000),
  ('c0284000-0000-4000-8000-000000000002', 1000000000);
insert into public.teams(id, name, owner_id, storage_backend, storage_pilot) values
  ('c0284000-0000-4000-8000-000000000011', 'Colour test', 'c0284000-0000-4000-8000-000000000001', 'r2', true);
insert into public.team_members(team_id, user_id, base_role) values
  ('c0284000-0000-4000-8000-000000000011', 'c0284000-0000-4000-8000-000000000001', 'admin'),
  ('c0284000-0000-4000-8000-000000000011', 'c0284000-0000-4000-8000-000000000002', 'admin')
on conflict do nothing;

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  select set_config('request.jwt.claim.sub', p_user::text, true);
$$;
create function pg_temp.color_of(p_agent uuid, p_user uuid) returns integer language sql as $$
  select coalesce((select name_color from public.team_account_preferences
                   where agent_id = p_agent and user_id = p_user), 0)
$$;
create function pg_temp.version_of(p_agent uuid, p_user uuid) returns bigint language sql as $$
  select coalesce((select version from public.team_account_preferences
                   where agent_id = p_agent and user_id = p_user), 0)
$$;

select pg_temp.as_user('c0284000-0000-4000-8000-000000000001');
set local role authenticated;
create temporary table ids on commit drop as
select (public.create_team_account(p_team => 'c0284000-0000-4000-8000-000000000011',
                                   p_name => 'Colour social', p_timezone => 'Europe/Kyiv')).id as social;
alter table ids add column first uuid, add column second uuid;
update ids set first = (public.add_team_account_agent(p_team => 'c0284000-0000-4000-8000-000000000011',
  p_account => social, p_agent_id => 'rk-first', p_timezone => 'Europe/Kyiv')->>'id')::uuid;
update ids set second = (public.add_team_account_agent(p_team => 'c0284000-0000-4000-8000-000000000011',
  p_account => social, p_agent_id => 'rk-second', p_timezone => 'Europe/Kyiv')->>'id')::uuid;

-- Both people colour the first ad account.
select public.set_team_account_name_color('c0284000-0000-4000-8000-000000000011', first, 4, '0', gen_random_uuid()) from ids;
select pg_temp.as_user('c0284000-0000-4000-8000-000000000002');
select public.set_team_account_name_color('c0284000-0000-4000-8000-000000000011', first, 2, '0', gen_random_uuid()) from ids;
select pg_temp.as_user('c0284000-0000-4000-8000-000000000001');

-- The same ID again (spacing only) keeps the colour.
select public.update_team_account_agent('c0284000-0000-4000-8000-000000000011', first, ' rk-first ') from ids;
reset role;
select is(pg_temp.color_of(first, 'c0284000-0000-4000-8000-000000000001'), 4,
  'the same ad account keeps its colour') from ids;

-- A new ad account in the same row starts without a colour, for everyone.
set local role authenticated;
select public.update_team_account_agent('c0284000-0000-4000-8000-000000000011', first, 'rk-next') from ids;
reset role;
select is(pg_temp.color_of(first, 'c0284000-0000-4000-8000-000000000001'), 0,
  'a new ad account in the row starts without the old colour') from ids;
select is(pg_temp.color_of(first, 'c0284000-0000-4000-8000-000000000002'), 0,
  'for every person who coloured the old one') from ids;
select is(pg_temp.version_of(first, 'c0284000-0000-4000-8000-000000000001'), 2::bigint,
  'the version moves forward, so a page holding the old colour takes the new one') from ids;
select is(pg_temp.color_of(second, 'c0284000-0000-4000-8000-000000000001'), 0,
  'the next ad account was never given the colour') from ids;

-- A colour change still in flight for the old ad account does not land on the new one.
set local role authenticated;
select throws_ok(
  format($$select public.set_team_account_name_color('c0284000-0000-4000-8000-000000000011', %L, 5, '1', gen_random_uuid())$$,
         (select first from ids)),
  'PT409', 'ACCOUNT_PREFERENCE_CONFLICT', 'a colour change made for the old ad account is refused');

reset role;
-- The row's own read (what the edit returns to the page) says the same.
select is((private.team_agent_json((select first from ids))->>'name_color')::integer, 0,
  'the ad account reads without a colour');

-- Deleting an ad account takes its colour with it, as before.
select pg_temp.as_user('c0284000-0000-4000-8000-000000000001');
set local role authenticated;
select public.set_team_account_name_color('c0284000-0000-4000-8000-000000000011', second, 3, '0', gen_random_uuid()) from ids;
select public.delete_team_account_agent('c0284000-0000-4000-8000-000000000011', first) from ids;
reset role;
select is(pg_temp.color_of(second, 'c0284000-0000-4000-8000-000000000001'), 3,
  'the next ad account keeps its own colour when the one before it is deleted') from ids;

select * from finish();
rollback;
