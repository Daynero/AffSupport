begin;
select plan(31);

-- 20270305100000 (bulk catalogs audit, О1 and О2): the publication of an R2 catalog that stopped.
-- «Опублікувати ще раз» asks the space, not a Drive; a closed space makes the job wait and payment
-- puts it in the queue; no room is a wait with a reason that ends by itself; the ten-minute
-- self-retry knows an R2 catalog; the day-old closer leaves alone what only waits.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c5305100-0000-4000-8000-000000000001','authenticated','authenticated','waits-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c5305100-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c5305100-0000-4000-8000-000000000011','Waits R2','c5305100-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c5305100-0000-4000-8000-000000000011','c5305100-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('c5305100-0000-4000-8000-000000000101','c5305100-0000-4000-8000-000000000011','Waits R2','folder');
update public.teams set storage_root_material_id='c5305100-0000-4000-8000-000000000101'
 where id='c5305100-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state) values
 ('c5305100-0000-4000-8000-000000000201','c5305100-0000-4000-8000-000000000011',repeat('3',64),5000,'video/mp4',
  't/c5305100-0000-4000-8000-000000000011/o/'||repeat('3',64),'committed');
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes) values
 ('c5305100-0000-4000-8000-000000000103','c5305100-0000-4000-8000-000000000011',
  'c5305100-0000-4000-8000-000000000101','clip.mp4','file','video','video/mp4','c5305100-0000-4000-8000-000000000201',5000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.team() returns uuid language sql as $$ select 'c5305100-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select 'c5305100-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.video() returns uuid language sql as $$ select 'c5305100-0000-4000-8000-000000000103'::uuid $$;
create function pg_temp.worker() returns uuid language sql as $$ select 'c5305100-0000-4000-8000-0000000000f1'::uuid $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (pg_temp.v('commit')->>'materialId')::uuid $$;
create function pg_temp.job() returns private.catalog_video_publication_jobs language sql as $$
  select * from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.catalog() order by revision desc limit 1 $$;
create function pg_temp.policy() returns private.catalog_video_publication_policies language sql as $$
  select * from private.catalog_video_publication_policies where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.r2_claim() returns jsonb language sql as $$
  select public.service_claim_space_catalog_publication_jobs(pg_temp.worker(), 3)->'items' $$;
create function pg_temp.publication(p_due timestamptz) returns jsonb language sql as $$
  select jsonb_build_object('mode','scheduled','localDateTime','2026-12-01T10:00','timeZone','Europe/Kyiv',
    'resolvedOffset','+02:00','dueAt',to_char(p_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) $$;

-- The creation: its intent with the accepted plan, the feed committed by its operation.
insert into seen select 'publication', pg_temp.publication(now() + interval '1 day');
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,checkpoint,variant,state) values
 ('c5305100-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.video(),pg_temp.owner(),
  'product-catalog:c5305100-0000-4000-8000-0000000000a1','d1',
  jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',false,'videoVariationCount',1,'videoPublication',pg_temp.v('publication')),
  jsonb_build_object('initialVideoPlan',jsonb_build_object('acceptedAt',floor(extract(epoch from now())*1000),
    'preferences',jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',false,'videoVariationCount',1,'videoPublication',pg_temp.v('publication')))),
  1,'create_started');
insert into seen select 'link', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.video());
create temporary table ops(operation_id uuid, state text, reused boolean);
insert into ops select * from public.service_start_team_operation(pg_temp.team(),pg_temp.owner(),'upload','catalog:waits-1',
  'catalog:waits-1',pg_temp.video(),'c5305100-0000-4000-8000-000000000101','clip catalog 1',now()+interval '1 hour',null);
insert into seen select 'commit', public.service_commit_space_catalog_feed((select operation_id from ops),pg_temp.owner(),'clip catalog 1',2048);
create function pg_temp.record(p_extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
    'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('e',32)||'.csv',
    'videoLink',pg_temp.v('link')->>'url','settingsSnapshot','{}'::jsonb,
    'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('e',32),'feedBytes',2048) || p_extra $$;

insert into seen select 'linked', public.service_link_space_catalog_feed(pg_temp.team(), pg_temp.video(), pg_temp.catalog(), null,
  pg_temp.record(jsonb_build_object('spacePublicationKey','product-catalog:c5305100-0000-4000-8000-0000000000a1')), pg_temp.owner());
update private.catalog_video_publication_policies set due_at=now()-interval '1 minute' where catalog_material_id=pg_temp.catalog();

create function pg_temp.at() returns text language sql as $$
  select (pg_temp.job()).state||':'||coalesce((pg_temp.job()).blocked_reason,'-') $$;
create function pg_temp.set_job(p_state text, p_reason text) returns void language sql as $$
  update private.catalog_video_publication_jobs set state=p_state, blocked_reason=p_reason, worker_id=null, lease_until=null,
    next_attempt_at=now()-interval '1 minute' where id=(pg_temp.job()).id $$;
create function pg_temp.space(p_open boolean) returns void language sql as $$
  update public.storage_r2_pilots set removed_at=case when p_open then null else now() end where user_id=pg_temp.owner() $$;
-- Everything about the job is two days old.
create function pg_temp.old() returns void language sql as $$
  update private.catalog_video_publication_policies set due_at=now()-interval '2 days' where catalog_material_id=pg_temp.catalog();
  update private.catalog_video_publication_jobs set created_at=now()-interval '2 days', stale_retried_at=null where id=(pg_temp.job()).id $$;
create function pg_temp.press() returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.owner()::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.owner(),'role','authenticated')::text,true);
  return public.retry_team_catalog_publication(pg_temp.team(),pg_temp.catalog(),(pg_temp.job()).id)->>'outcome';
end $$;

-- 1. «Опублікувати ще раз» --------------------------------------------------------------------------
select ok(not private.catalog_connection_usable(pg_temp.catalog()), 'the catalog has no Drive to ask about');
select pg_temp.old();
select pg_temp.set_job('blocked','target_unavailable');
select is(pg_temp.press(), 'requeued', 'publish again works in an R2 space');
select is(pg_temp.at(), 'retry_wait:-', 'the same job is back in the queue');
select lives_ok('select private.settle_catalog_stuck_shapes(100)', 'the day-old closer runs');
select is(pg_temp.at(), 'retry_wait:-', 'and does not take back what was just pressed');
select is(jsonb_array_length(pg_temp.r2_claim()), 1, 'the feed''s claim takes it');

-- 2. A closed space ---------------------------------------------------------------------------------
select pg_temp.old();
select pg_temp.set_job('waiting',null);
select pg_temp.space(false);
select ok(not private.team_workspace_allowed(pg_temp.team()), 'the space is closed');
select is(pg_temp.r2_claim(), '[]'::jsonb, 'nothing claims its due job');
select ok(not private.space_catalog_publication_claimable(pg_temp.catalog()), 'nor does it wake the lane');
select private.settle_catalog_stuck_shapes(100);
select is(pg_temp.at(), 'waiting:-', 'after days it still waits, not blocked');
select ok(not exists (select 1 from private.vady_check_catalog_publication_overdue() v
  where v.subject_key='catalog:'||pg_temp.catalog()::text), 'and nobody is told it is overdue');
select throws_ok('select pg_temp.press()', '42501', 'SPACE_BLOCKED', 'publish again says the space is closed');
select is(private.requeue_space_catalog_publications(pg_temp.team()), 0, 'a closed space returns nothing');
select pg_temp.space(true);
select lives_ok('select private.restore_tariff_catalog_schedules(pg_temp.team())', 'the space is paid for');
select private.settle_catalog_stuck_shapes(100);
select is(pg_temp.at(), 'waiting:-', 'its day starts anew: the closer leaves it');
select is(jsonb_array_length(pg_temp.r2_claim()), 1, 'and the claim takes it');

-- A job the closed space had blocked before this migration.
select pg_temp.old();
select pg_temp.set_job('blocked','target_unavailable');
update private.catalog_video_publication_jobs set stale_retries=3 where id=(pg_temp.job()).id;
select private.restore_tariff_catalog_schedules(pg_temp.team());
select is(pg_temp.at()||':'||(pg_temp.job()).stale_retries, 'retry_wait:-:0', 'payment returns a blocked one too, with its retries');

-- 3. No room for the video's copy ------------------------------------------------------------------
update private.catalog_video_r2_copies set state='failed' where id=(pg_temp.v('link')->>'copyId')::uuid;
update public.storage_r2_pilots set max_space_bytes=5001 where user_id=pg_temp.owner();
insert into seen select 'claim', pg_temp.r2_claim();
insert into seen select 'full', public.service_space_catalog_publication_context((pg_temp.job()).id, pg_temp.worker());
select is(pg_temp.v('full'), jsonb_build_object('state','waiting','feedId',repeat('e',32),'productCount',3,
  'sources',jsonb_build_array(jsonb_build_object('materialId',pg_temp.video(),'url','','ready',false))),
  'no room is a wait the worker can read, not an error');
select ok(public.service_defer_catalog_publication((pg_temp.job()).id, pg_temp.worker(), 'waiting'), 'the worker puts the job off');
select ok((pg_temp.job()).next_attempt_at > clock_timestamp()+interval '4 minutes', 'for five minutes, not ten seconds');
select is(public.service_read_catalog_publication(pg_temp.team(), pg_temp.owner(), pg_temp.catalog())->'job'->>'waitReason', 'no_room',
  'the page is told why');
select pg_temp.old();
select private.settle_catalog_stuck_shapes(100);
select is(pg_temp.at(), 'retry_wait:-', 'days without room do not close it');
update public.storage_r2_pilots set max_space_bytes=1000000000 where user_id=pg_temp.owner();
select pg_temp.set_job('retry_wait',null);
insert into seen select 'claim', pg_temp.r2_claim();
insert into seen select 'room', public.service_space_catalog_publication_context((pg_temp.job()).id, pg_temp.worker());
select is(pg_temp.v('room')->>'state', 'waiting', 'with room the copy is planned');
select ok((pg_temp.job()).preparation_error_code is null and exists (select 1 from private.catalog_video_r2_copies
  where team_id=pg_temp.team() and state='planned'), 'and the reason is gone');
select ok(not (public.service_read_catalog_publication(pg_temp.team(), pg_temp.owner(), pg_temp.catalog())->'job' ? 'waitReason'),
  'from the page too');

-- 4. The closer and the self-retry ------------------------------------------------------------------
select pg_temp.old();
select pg_temp.set_job('retry_wait',null);
select private.settle_catalog_stuck_shapes(100);
select is(pg_temp.at(), 'blocked:stale_job', 'an R2 job nobody took for a day is stale, not unavailable');
select pg_temp.set_job('blocked','target_unavailable');
update private.catalog_video_publication_jobs set stale_retries=0 where id=(pg_temp.job()).id;
select private.retry_stale_catalog_publications(100);
select is(pg_temp.at()||':'||(pg_temp.job()).stale_retries, 'retry_wait:-:1', 'the self-retry returns an unavailable one');
select pg_temp.set_job('blocked','target_unavailable');
update private.catalog_video_publication_jobs set stale_retries=3 where id=(pg_temp.job()).id;
select private.retry_stale_catalog_publications(100);
select is(pg_temp.at(), 'blocked:target_unavailable', 'three times, no more');

-- 5. Grants ------------------------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated','private.requeue_space_catalog_publications(uuid)','execute'), 'the requeue is not the browser''s');
select ok(not has_function_privilege('authenticated','public.service_space_catalog_publication_context(uuid,uuid)','execute'), 'nor is the context');
select ok(has_function_privilege('service_role','public.service_space_catalog_publication_context(uuid,uuid)','execute'), 'which stays the worker''s');

select * from finish();
rollback;
