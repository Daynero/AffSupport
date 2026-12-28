begin;
select plan(19);
-- 20270421100000: the trash of an R2 space keeps a deleted thing for one day; what was deleted before
-- that migration keeps the seven days it was promised.

select ok(private.space_trash_day_since() <= clock_timestamp(), 'the moment is written down');
select is(private.space_trash_until(private.space_trash_day_since() - interval '1 second'),
  private.space_trash_day_since() - interval '1 second' + interval '7 days', 'a second before it: seven days');
select is(private.space_trash_until(private.space_trash_day_since()),
  private.space_trash_day_since() + interval '1 day', 'from that moment on: one');
select is(private.space_trash_until(null), null, 'nothing deleted, no date');
select ok(not has_function_privilege(who, 'private.space_trash_day_since()', 'execute'), who || ' may not ask for the moment')
  from unnest(array['anon', 'authenticated', 'service_role']) as who;

-- Here the change was made three days ago, and the repair of 20270221100000 long before.
create or replace function private.space_trash_day_since() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '3 days' $$;
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '400 days' $$;

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05787000-0000-4000-8000-000000000001','authenticated','authenticated','day-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05787000-0000-4000-8000-000000000001',100000);
create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '05787000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns uuid language sql as $$ select (value#>>'{}')::uuid from seen where label=p_label $$;
create function pg_temp.trashed(p_key text, p_digit text, p_ago interval) returns void language plpgsql as $$
declare a jsonb; m uuid;
begin
  a := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object('teamId',pg_temp.team(),'parentMaterialId',pg_temp.root(),
    'name',p_key||'.png','contentType','image/png','bytes','100','contentId',repeat(p_digit,64),'ingress','explorer',
    'idempotencyKey','day-key-'||p_key||'-00000000','category','image','classificationSource','mime','fileExtension','png'));
  perform public.service_attach_space_upload((a->>'uploadId')::uuid, pg_temp.owner(), 'r2-'||p_key);
  perform public.service_mark_space_upload_completing((a->>'uploadId')::uuid, pg_temp.team(), pg_temp.owner(), repeat(p_digit,64), repeat('e',32)||'-1');
  m := (public.service_complete_space_upload((a->>'uploadId')::uuid, pg_temp.team(), pg_temp.owner(), '{}'::jsonb)->>'id')::uuid;
  perform public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',jsonb_build_array(m)));
  update public.team_materials set trashed_at = now() - p_ago where id = m;
  insert into seen values (p_key, to_jsonb(m));
end $$;
create function pg_temp.alive(p_key text) returns text language sql as $$
  select coalesce((select lifecycle from public.team_materials where id=pg_temp.v(p_key)), 'gone') $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Day space','day-space-key-000001');
select pg_temp.trashed('promised', '1', interval '6 days 23 hours');
select pg_temp.trashed('justbefore', '2', interval '3 days 1 minute');
select pg_temp.trashed('fresh', '3', interval '23 hours');
select ok(not private.space_storage_sweeper_has_work(), 'nothing is over yet');
select is(public.service_expire_space_trash(200), 0, 'and nothing goes');

-- What the person reads is the same date.
select set_config('request.jwt.claim.sub', pg_temp.owner()::text, true),
       set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
select is((select delete_after from public.list_team_trashed_materials_v2(pg_temp.team()) where id = pg_temp.v('promised')),
  now() + interval '1 hour', 'deleted under the seven days: an hour of them is left');
select is((select delete_after from public.list_team_trashed_materials_v2(pg_temp.team()) where id = pg_temp.v('fresh')),
  now() + interval '1 hour', 'deleted under the one day: an hour of it is left');

update public.team_materials set trashed_at = now() - interval '25 hours' where id = pg_temp.v('fresh');
select ok(private.space_storage_sweeper_has_work(), 'a day later the sweeper has work');
select is(public.service_expire_space_trash(200), 1, 'one thing goes');
select is(pg_temp.alive('fresh'), 'gone', 'the one with a day');
select is(pg_temp.alive('justbefore'), 'trashed', 'deleted a minute before the change, it stays on its third day');
select is(pg_temp.alive('promised'), 'trashed', 'and so does the one on its seventh');
update public.team_materials set trashed_at = now() - interval '7 days 1 minute' where id = pg_temp.v('promised');
select is(public.service_expire_space_trash(200), 1, 'after seven days it goes');
select is(pg_temp.alive('promised'), 'gone', 'and is erased');
select is(public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
  jsonb_build_object('action','restore','materialIds',jsonb_build_array(pg_temp.v('justbefore')))) is not null
  and pg_temp.alive('justbefore') = 'active', true, 'what still lies there comes back');
select * from finish();
rollback;
