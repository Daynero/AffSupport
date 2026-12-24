begin;
select plan(26);

-- 20270305130000 (independent review №10 and №13): a quick batch whose space closed before it was
-- made waits for payment instead of failing, and the sender's day is the date of its names.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c5313000-0000-4000-8000-000000000001','authenticated','authenticated','quick-waits@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c5313000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c5313000-0000-4000-8000-000000000011','Quick waits','c5313000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c5313000-0000-4000-8000-000000000011','c5313000-0000-4000-8000-000000000001','admin')
 on conflict do nothing;

create function pg_temp.team() returns uuid language sql as $$ select 'c5313000-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.worker() returns uuid language sql as $$ select 'c5313000-0000-4000-8000-0000000000f1'::uuid $$;
create function pg_temp.open_space(p_open boolean) returns void language sql as $$
  update public.storage_r2_pilots set removed_at=case when p_open then null else now() end
   where user_id='c5313000-0000-4000-8000-000000000001' $$;
create function pg_temp.request(p_link text, p_extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('teamId',pg_temp.team(),'sourceLink',p_link,'productCount',1) || p_extra $$;
create temporary table batch as
  select (public.service_admit_quick_catalogs(pg_temp.team(),'c5313000-0000-4000-8000-000000000001',
    'c5313000-0000-4000-8000-000000000003',
    jsonb_build_array(pg_temp.request('https://one.invalid/','{"nameDate":"2026-12-31"}'),
                      pg_temp.request('https://two.invalid/','{}'),
                      pg_temp.request('https://three.invalid/','{"nameDate":"yesterday"}')))->>'id')::uuid as id;
create function pg_temp.row(p_ordinal integer) returns private.quick_catalog_rows language sql as $$
  select r.* from private.quick_catalog_rows r join batch on batch.id=r.attempt_id where r.ordinal=p_ordinal $$;
create function pg_temp.claim(p_limit integer) returns jsonb language sql as $$
  select public.service_claim_quick_catalog_rows(pg_temp.worker(), p_limit, (select id from batch), 4000) $$;
create function pg_temp.settle(p_ordinal integer, p_code text) returns boolean language sql as $$
  select public.service_settle_quick_catalog_row((select id from batch), p_ordinal, pg_temp.worker(), p_code, false) $$;

-- 1. The sender's day --------------------------------------------------------------------------------
select is((pg_temp.row(1)).request#>>'{nameSnapshot,date}','2026-12-31','the sender''s day dates the names');
select ok(not (pg_temp.row(1)).request ? 'nameDate','no key an older worker would refuse');
select is((pg_temp.row(2)).request#>>'{nameSnapshot,date}',to_char(now() at time zone 'UTC','YYYY-MM-DD'),
  'without it, the server''s day');
select is((pg_temp.row(3)).request#>>'{nameSnapshot,date}',to_char(now() at time zone 'UTC','YYYY-MM-DD'),
  'a day that is none is not taken');
select is((public.service_admit_quick_catalogs(pg_temp.team(),'c5313000-0000-4000-8000-000000000001',
    'c5313000-0000-4000-8000-000000000003',
    jsonb_build_array(pg_temp.request('https://one.invalid/','{"nameDate":"2026-12-31"}'),
                      pg_temp.request('https://two.invalid/','{}'),
                      pg_temp.request('https://three.invalid/','{"nameDate":"yesterday"}')))->>'id')::uuid,
  (select id from batch),'sent again, it is the same batch');

-- 2. The space closes ---------------------------------------------------------------------------------
select is(jsonb_array_length(pg_temp.claim(1)->'rows'),1,'an open space''s row is taken');
select pg_temp.open_space(false);
select ok(not private.team_workspace_allowed(pg_temp.team()),'the space is closed');
select ok(pg_temp.settle(1,'PERMISSION_DENIED'),'the row in the middle meets the closed door');
select is((pg_temp.row(1)).state||':'||(pg_temp.row(1)).claims,'pending:0','it waits and no claim is spent');
select is((pg_temp.row(1)).error_code,null,'and says no error');
select is(pg_temp.claim(4)->'rows','[]'::jsonb,'nobody takes a closed space''s row');
select is(pg_temp.claim(4)->>'dueLeft','0','nor is another worker woken for it');
select is(private.wake_space_quick_catalogs(pg_temp.team()),0,'a closed space wakes nothing');
update private.quick_catalog_rows set updated_at=now()-interval '1 hour', idle_since=now()-interval '3 hours'
  where attempt_id=(select id from batch);
select is((select count(*)::int from private.vady_check_catalog_creation_stuck()
  where team_id=pg_temp.team()),0,'a row that waits for payment is not a stuck one');

-- 3. The space is paid for ----------------------------------------------------------------------------
select pg_temp.open_space(true);
select lives_ok('select private.restore_tariff_catalog_schedules(pg_temp.team())','the space is paid for');
select is((pg_temp.row(1)).idle_since,null,'the time it stood closed is not the row''s');
select is(jsonb_array_length(pg_temp.claim(4)->'rows'),3,'every row goes on by itself');
select ok(pg_temp.settle(1,'PERMISSION_DENIED'),'an open space''s refusal');
select is((pg_temp.row(1)).state,'failed','is the person''s own, and final');

-- 4. 20270321100000: paid for between the refusal and its answer --------------------------------------
with pause as (insert into private.workspace_pauses(team_id,state) values (pg_temp.team(),'recovery_registered')
  returning id,team_id,epoch)
insert into private.workspace_recoveries(pause_id,team_id,epoch) select id,team_id,epoch from pause;
select ok(pg_temp.settle(2,'PERMISSION_DENIED'),'refused while closed, answered just after the payment');
select is((pg_temp.row(2)).state||':'||(pg_temp.row(2)).claims,'pending:1','it goes round again, the claim is spent');
select ok((pg_temp.row(2)).next_attempt_at>clock_timestamp(),'a moment later, not at once');
update private.quick_catalog_rows set state='running',claims=5,lease_owner=pg_temp.worker(),
  lease_until=clock_timestamp()+interval '1 minute' where attempt_id=(select id from batch) and ordinal=2;
select lives_ok($q$select pg_temp.settle(2,'PERMISSION_DENIED')$q$,'the fifth time');
select is((pg_temp.row(2)).state,'failed','a real refusal ends');
update private.workspace_recoveries set registered_at=clock_timestamp()-interval '16 minutes'
  where team_id=pg_temp.team();
select lives_ok($q$select pg_temp.settle(3,'PERMISSION_DENIED')$q$,'long after the payment');
select is((pg_temp.row(3)).state,'failed','the refusal is the person''s own');

select * from finish();
rollback;
