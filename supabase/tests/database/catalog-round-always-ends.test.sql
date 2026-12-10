begin;
select plan(102);

-- A catalog's update round always ends and the schedule opens again (20261231930000–933000):
-- the lease count of the invoker, the round nobody works on, the last try, the re-stitch job's
-- last try, and the schedule of a catalog in the trash.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0931000-0000-4000-8000-000000000001','authenticated','authenticated','round-ends@test.invalid','{}','{}'),
 ('c0931000-0000-4000-8000-000000000002','authenticated','authenticated','round-ends-stranger@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0931000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0931000-0000-4000-8000-000000000011','Round ends','c0931000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0931000-0000-4000-8000-000000000021','c0931000-0000-4000-8000-000000000001','round-ends','round-ends@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0931000-0000-4000-8000-000000000031','c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000021','ends-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0931000-0000-4000-8000-000000000011') on conflict (team_id) do nothing;

create temporary table cat(name text primary key,id uuid not null,video uuid not null,attempt uuid);
grant select on cat to authenticated;

create function pg_temp.catalog(p_name text) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,'c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,'c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,'c0931000-0000-4000-8000-000000000011',video,'https://offer.example.invalid/',4,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 insert into cat(name,id,video) values(p_name,sheet,video);
 return sheet;
end $$;
-- Opens a round the way the schedule (or a person) does and ages it: when it started, when its
-- last stage was reported (null: none), when its table was verified (null: not).
create function pg_temp.round(p_name text,p_interval text,p_kind text,p_started interval,p_stage interval,p_verified interval) returns void language plpgsql as $$
declare sheet uuid:=pg_temp.catalog(p_name);made uuid;
begin
 perform set_config('soty.catalog_manual_run',case when p_kind='manual' then 'on' else 'off' end,true);
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at)
  values(sheet,'c0931000-0000-4000-8000-000000000011',clock_timestamp(),clock_timestamp()-p_started,p_interval,
   case when p_interval is not null then clock_timestamp()-interval '5 minutes' end);
 perform set_config('soty.catalog_manual_run','off',true);
 select a.attempt_id into made from public.team_catalog_update_attempts a where a.catalog_material_id=sheet and a.result='running';
 update public.team_catalog_update_attempts set started_at=clock_timestamp()-p_started,
   stage_history=case when p_stage is null then '[]'::jsonb else jsonb_build_array(
     jsonb_build_object('stage','preparing','at',clock_timestamp()-p_started),
     jsonb_build_object('stage','finalizing','at',clock_timestamp()-p_stage)) end,
   delivery_verified_at=case when p_verified is not null then clock_timestamp()-p_verified end
  where attempt_id=made;
 if p_verified is not null then
  update public.team_catalog_updater_items set next_attempt_at='infinity' where catalog_material_id=sheet;
 end if;
 update cat set attempt=made where name=p_name;
end $$;
create function pg_temp.result(p_name text) returns text language sql as $$
 select a.result||':'||coalesce(a.failure_code,'-') from public.team_catalog_update_attempts a
  where a.attempt_id=(select attempt from cat where name=p_name);
$$;
create function pg_temp.holds_round(p_name text) returns boolean language sql as $$
 select exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name=p_name) and i.round_due_at is not null);
$$;

-- 1. The invoker and the safety net count only workers' leases.
select ok(strpos(pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure),
 $$and coalesce(lease_owner, '') not like 'catalog-variants:%') >= 12$$)>0,'the invoker leaves the leases of rounds waiting for videos out of its twelve');
select ok(strpos(pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure),'catalog_publication_work_due(false)')>0,'and keeps the seam 20261207399000 added');
select ok(strpos(pg_get_functiondef('private.recovery_safety_net()'::regprocedure),
 $$and coalesce(i.lease_owner, '') not like 'catalog-variants:%'$$)>0,'the safety net counts the same way');

-- 2. The shapes of a round nobody works on.
select pg_temp.round('verified','1h','schedule','3 hours','170 minutes','170 minutes');
select pg_temp.round('verified-fresh','1h','schedule','40 minutes','30 minutes','30 minutes');
select pg_temp.round('verified-manual-early','1h','manual','100 minutes','90 minutes','90 minutes');
select pg_temp.round('verified-manual-late','1h','manual','3 hours','125 minutes','125 minutes');
select pg_temp.round('verified-one-off',null,'manual','5 hours','4 hours','4 hours');
select pg_temp.round('worker-live','1h','schedule','3 hours','170 minutes',null);
update public.team_catalog_updater_items set lease_owner='worker-1',lease_expires_at=clock_timestamp()+interval '60 seconds',attempts=1
 where catalog_material_id=(select id from cat where name='worker-live');
select pg_temp.round('videos-preparing','1h','schedule','3 hours','170 minutes',null);
update public.team_catalog_updater_items set lease_owner='catalog-variants:'||gen_random_uuid()::text,lease_expires_at='infinity',next_attempt_at='infinity'
 where catalog_material_id=(select id from cat where name='videos-preparing');
select pg_temp.round('under-review','1h','schedule','3 hours','170 minutes',null);
update public.team_catalog_updater_items set reconciliation_required=true,next_attempt_at='infinity'
 where catalog_material_id=(select id from cat where name='under-review');
select pg_temp.round('never-claimed','1h','schedule','3 hours',null,null);
select pg_temp.round('retry-set','1h','schedule','3 hours','170 minutes',null);
update public.team_catalog_updater_items set next_attempt_at=clock_timestamp()+interval '10 minutes',attempts=2
 where catalog_material_id=(select id from cat where name='retry-set');
select pg_temp.round('silent','1h','schedule','3 hours','170 minutes',null);
select pg_temp.round('silent-failed','1h','schedule','3 hours','170 minutes',null);
update public.team_catalog_update_attempts set result='failed',failure_code='DRIVE_UNAVAILABLE',ended_at=clock_timestamp()-interval '2 hours'
 where attempt_id=(select attempt from cat where name='silent-failed');
select pg_temp.round('write-prepared','1h','schedule','3 hours','170 minutes',null);
insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot,next_check_at)
 values((select id from cat where name='write-prepared'),gen_random_uuid(),5,4,'{}',clock_timestamp()+interval '1 day');
select pg_temp.round('crash-loop','1h','schedule','20 minutes','10 minutes',null);
update public.team_catalog_updater_items set attempts=5,lease_owner='worker-2',lease_expires_at=clock_timestamp()-interval '1 second'
 where catalog_material_id=(select id from cat where name='crash-loop');

select is(private.close_stalled_catalog_rounds(50),
 '{"videoKept":3,"delivered":0,"failed":3,"unknown":1}'::jsonb,'one pass ends every round nobody works on');
select ok(not exists(select 1 from private.settle_row_failures where scope='catalog_round_end'),'and no row of it raised');

-- The production shape (catalog e8cede75): table verified, video never delivered.
select is(pg_temp.result('verified'),'partial:-','a verified scheduled round silent for 45 minutes ends partial');
select is((select (a.actual_changes->>'videoReplaced')::boolean from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='verified')),false,'it says the video was kept');
select ok((select a.ended_at is not null from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='verified')),'it has an end');
select ok(not pg_temp.holds_round('verified'),'the item is free');
select ok((select i.next_run_at>clock_timestamp() and i.attempts=0 and i.lease_owner is null from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='verified')),'its next run is a slot in the future');
select is((select u.next_run_at from public.team_catalog_updaters u where u.team_id='c0931000-0000-4000-8000-000000000011'),
 (select min(i.next_run_at) from public.team_catalog_updater_items i where i.team_id='c0931000-0000-4000-8000-000000000011' and i.update_interval is not null),'the updater''s own next run is recomputed from its catalogs');
select is((select c.last_update_error from public.team_product_catalogs c where c.material_id=(select id from cat where name='verified')),null,'a kept video is not an error on the catalog');
update public.team_catalog_updater_items set next_run_at=clock_timestamp()-interval '1 second' where catalog_material_id=(select id from cat where name='verified');
select ok(public.service_open_catalog_updater_rounds()>=1,'the schedule opens again');
select ok(pg_temp.holds_round('verified'),'with a new round for the catalog');
select is(pg_temp.result('verified'),'partial:-','the old round keeps its result');

select is(pg_temp.result('verified-manual-late'),'partial:-','a person''s verified round ends after two hours of silence');
select is(pg_temp.result('verified-one-off'),'partial:-','a one-off verified round ends too');
select ok(not exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='verified-one-off')),'and its item, with nothing scheduled, is gone');

-- Live rounds are not touched.
select is(pg_temp.result('verified-fresh'),'running:-','a verified round still inside its 45 minutes is left');
select is(pg_temp.result('verified-manual-early'),'running:-','a person''s round inside its two hours is left');
select is(pg_temp.result('worker-live'),'running:-','a round a worker holds is left');
select ok((select i.lease_owner='worker-1' and i.attempts=1 from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='worker-live')),'with its lease');
select is(pg_temp.result('videos-preparing'),'running:-','a round whose videos are being prepared is left to its own deadline');
select ok((select i.lease_owner like 'catalog-variants:%' from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='videos-preparing')),'with its lease');
select is(pg_temp.result('under-review'),'running:-','a round under reconciliation is left');
select is(pg_temp.result('never-claimed'),'running:-','a round nobody ever claimed stays with the six-hour sweep');
select is(pg_temp.result('retry-set'),'running:-','a round whose next try is set is left');
select ok(pg_temp.holds_round('verified-fresh') and pg_temp.holds_round('worker-live') and pg_temp.holds_round('videos-preparing') and pg_temp.holds_round('under-review') and pg_temp.holds_round('never-claimed') and pg_temp.holds_round('retry-set'),'all of them keep their round');

-- Nothing written, nobody working.
select is(pg_temp.result('silent'),'failed:PROCESS_FAILED','a silent round with nothing written ends failed');
select is((select c.last_update_error from public.team_product_catalogs c where c.material_id=(select id from cat where name='silent')),'PROCESS_FAILED','the catalog shows the code');
select ok(not pg_temp.holds_round('silent'),'the item is free');
select is(pg_temp.result('silent-failed'),'failed:DRIVE_UNAVAILABLE','a failed round that kept the item is released with its own code');
select ok(not pg_temp.holds_round('silent-failed'),'the item is free');
select is(pg_temp.result('crash-loop'),'failed:PROCESS_FAILED','a round whose worker died five times ends without waiting');
select ok(not pg_temp.holds_round('crash-loop'),'the item is free');

-- A prepared write whose result nobody reported.
select is(pg_temp.result('write-prepared'),'unknown:PROCESS_RESULT_UNCERTAIN','a prepared write is unknown, not failed');
select ok((select i.reconciliation_required and i.round_due_at is not null and i.next_attempt_at='infinity' from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='write-prepared')),'the item waits for reconciliation');
select ok((select r.next_check_at<=clock_timestamp() from private.catalog_update_reconciliations r where r.catalog_material_id=(select id from cat where name='write-prepared')),'which is due now');

select is(private.close_stalled_catalog_rounds(50),'{"videoKept":0,"delivered":0,"failed":0,"unknown":0}'::jsonb,'a second pass has nothing to do');
-- What the commit of that pass does: the deferred trigger that reads a catalog's recorded error
-- (private.track_catalog_update_result) runs now, and from here on at once.
set constraints all immediate;
select is(pg_temp.result('silent')||' '||pg_temp.result('verified')||' '||pg_temp.result('write-prepared'),
 'failed:PROCESS_FAILED partial:- unknown:PROCESS_RESULT_UNCERTAIN','the results stand after the commit-time triggers');

-- 3. The last try.
select pg_temp.round('tries','1h','schedule','1 minute','1 minute',null);
update public.team_catalog_updater_items set lease_owner='worker-3',lease_expires_at=clock_timestamp()+interval '60 seconds',attempts=2
 where catalog_material_id=(select id from cat where name='tries');
select is(public.service_retry_catalog_update((select id from cat where name='tries'),'worker-3','DRIVE_UNAVAILABLE',clock_timestamp()+interval '5 minutes'),true,'the second try is retried');
select is(pg_temp.result('tries'),'running:-','the round goes on');
update public.team_catalog_updater_items set lease_owner='worker-3',lease_expires_at=clock_timestamp()+interval '60 seconds',attempts=3
 where catalog_material_id=(select id from cat where name='tries');
select is(public.service_retry_catalog_update((select id from cat where name='tries'),'worker-3','DRIVE_UNAVAILABLE',clock_timestamp()+interval '15 minutes'),true,'the third try is retried');
select is(pg_temp.result('tries'),'failed:DRIVE_UNAVAILABLE','and shows its error, as before');
select ok(pg_temp.holds_round('tries'),'the item still holds the round');
update public.team_catalog_updater_items set lease_owner='worker-3',lease_expires_at=clock_timestamp()+interval '60 seconds',attempts=5
 where catalog_material_id=(select id from cat where name='tries');
select is(public.service_retry_catalog_update((select id from cat where name='tries'),'worker-4','DRIVE_UNAVAILABLE',clock_timestamp()+interval '15 minutes'),false,'another worker cannot end it');
select is(public.service_retry_catalog_update((select id from cat where name='tries'),'worker-3','RATE_LIMITED',clock_timestamp()+interval '15 minutes'),true,'the fifth try is the last');
select is(pg_temp.result('tries'),'failed:RATE_LIMITED','the round ends with the error of its last try');
select ok(not pg_temp.holds_round('tries'),'the item is free');
select ok((select i.next_run_at>clock_timestamp() and i.attempts=0 and i.lease_owner is null from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='tries')),'and the schedule goes on from the next slot');
select is((select c.last_update_error from public.team_product_catalogs c where c.material_id=(select id from cat where name='tries')),'RATE_LIMITED','the catalog shows the code');
-- Tries are counted per round.
select pg_temp.round('counter','1h','schedule','1 minute','1 minute',null);
update public.team_catalog_updater_items set attempts=4 where catalog_material_id=(select id from cat where name='counter');
update public.team_catalog_update_attempts set result='success',ended_at=clock_timestamp() where attempt_id=(select attempt from cat where name='counter');
update public.team_catalog_updater_items set round_due_at=null where catalog_material_id=(select id from cat where name='counter');
select is((select i.attempts from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='counter')),0,'a round that ends takes its tries with it');

-- 4. The re-stitch job's last try.
select pg_temp.catalog('job');
insert into private.catalog_restitch_jobs(catalog_material_id,team_id) values((select id from cat where name='job'),'c0931000-0000-4000-8000-000000000011');
create function pg_temp.job_fails(p_code text,p_deferred boolean default false) returns void language plpgsql as $$
begin
 update private.catalog_restitch_jobs set state='leased',lease_owner='c0931000-0000-4000-8000-000000000001',lease_token_hash=decode(repeat('ab',32),'hex'),
   lease_expires_at=clock_timestamp()+interval '2 minutes',attempts=attempts+1 where catalog_material_id=(select id from cat where name='job');
 update private.catalog_restitch_jobs set state='queued',lease_token_hash=null,lease_expires_at=null,
   attempts=case when p_deferred then greatest(attempts-1,0) else attempts end,
   next_attempt_at=clock_timestamp()+interval '1 minute',last_error_code=p_code where catalog_material_id=(select id from cat where name='job');
end $$;
select pg_temp.job_fails('STITCH_TOOL_FAILED');select pg_temp.job_fails('STITCH_TOOL_FAILED');
select pg_temp.job_fails('AGENT_BUSY',true);select pg_temp.job_fails('STALE_RESULT');
select pg_temp.job_fails('STITCH_TOOL_FAILED');select pg_temp.job_fails('STITCH_TOOL_FAILED');
select ok((select j.failed_tries=4 and j.next_attempt_at<'infinity' from private.catalog_restitch_jobs j where j.catalog_material_id=(select id from cat where name='job')),'four failures: the job is still retried (a deferral and a stale result are not failures)');
select pg_temp.job_fails('STITCH_TOOL_FAILED');
select ok((select j.state='queued' and j.next_attempt_at='infinity' and j.last_error_code='STITCH_TOOL_FAILED' from private.catalog_restitch_jobs j where j.catalog_material_id=(select id from cat where name='job')),'the fifth failure parks the job with its code');
-- What a person's own run does to a queued job (run_team_catalog_update_now).
update private.catalog_restitch_jobs set next_attempt_at=clock_timestamp(),attempts=0,last_error_code=null where catalog_material_id=(select id from cat where name='job');
select ok((select j.failed_tries=0 and j.next_attempt_at<=clock_timestamp() from private.catalog_restitch_jobs j where j.catalog_material_id=(select id from cat where name='job')),'a person''s run starts the count again');

-- 5. A catalog in the trash keeps its schedule on hold.
select pg_temp.catalog('video-gone');
insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
 values((select id from cat where name='video-gone'),'c0931000-0000-4000-8000-000000000011','1d',clock_timestamp()+interval '3 hours');
select pg_temp.round('sheet-gone','1h','schedule','20 minutes','10 minutes',null);
select pg_temp.round('gone-but-working','1h','schedule','2 minutes','1 minute',null);
update public.team_catalog_updater_items set lease_owner='worker-5',lease_expires_at=clock_timestamp()+interval '60 seconds',attempts=1
 where catalog_material_id=(select id from cat where name='gone-but-working');
select is(private.settle_catalog_schedule_holds(),'{"held":0,"resumed":0}'::jsonb,'live catalogs keep their schedule');
update public.team_materials set lifecycle='trashed',trashed_at=clock_timestamp() where id in (
 (select video from cat where name='video-gone'),(select id from cat where name='sheet-gone'),(select video from cat where name='gone-but-working'));
select is(private.settle_catalog_schedule_holds(),'{"held":2,"resumed":0}'::jsonb,'a catalog whose table or video is in the trash is put on hold');
select ok(not exists(select 1 from private.settle_row_failures where scope like 'catalog_schedule_%'),'no row raised');
select is((select h.reason||':'||h.update_interval from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='video-gone')),'video_trashed:1d','the hold keeps the interval and the reason');
select is((select h.reason from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='sheet-gone')),'sheet_trashed','a trashed table is its own reason');
select ok(not exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id in ((select id from cat where name='video-gone'),(select id from cat where name='sheet-gone'))),'the items leave the schedule');
select is(pg_temp.result('sheet-gone'),'failed:SOURCE_CHANGED','the round it held ends with the code such rounds end with');
select is(pg_temp.result('gone-but-working'),'running:-','a round a worker holds is left');
select ok(not exists(select 1 from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='gone-but-working')),'and its schedule is not taken yet');
select set_config('request.jwt.claim.sub','c0931000-0000-4000-8000-000000000001',true);
set local role authenticated;
select is((select array_agg(h.material_id order by h.reason) from public.list_team_catalog_schedule_holds('c0931000-0000-4000-8000-000000000011') h),
 array[(select id from cat where name='sheet-gone'),(select video from cat where name='video-gone')],'the trash is told which of its rows hold a schedule');
select set_config('request.jwt.claim.sub','c0931000-0000-4000-8000-000000000002',true);
select throws_ok($$select * from public.list_team_catalog_schedule_holds('c0931000-0000-4000-8000-000000000011')$$,'42501','PERMISSION_DENIED','a stranger is refused');
reset role;
select set_config('request.jwt.claim.sub','',true);
-- Back from the trash.
update public.team_materials set lifecycle='active',trashed_at=null where id=(select video from cat where name='video-gone');
select is(private.settle_catalog_schedule_holds(),'{"held":0,"resumed":1}'::jsonb,'a catalog that is back gets its schedule back');
select ok((select i.update_interval='1d' and i.next_run_at>clock_timestamp() and i.round_due_at is null from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='video-gone')),'with its interval, next run in the future');
select ok(not exists(select 1 from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='video-gone')),'the hold is gone');
select ok(exists(select 1 from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='sheet-gone')),'the other catalog stays on hold');
select ok(private.task_cleanup_coverage_verified(),'the new table is inside the task-cleanup inventory');

-- 6. A catalog whose video publication a person holds.
create function pg_temp.policy(p_name text,p_mode text) returns void language plpgsql as $$
declare target uuid:=gen_random_uuid();
begin
 set local session_replication_role=replica;
 insert into private.catalog_publication_targets(id,team_id,kind) values(target,'c0931000-0000-4000-8000-000000000011','creatives');
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id)
  values((select id from cat where name=p_name),'c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000001',1,p_mode,target);
 set local session_replication_role=origin;
end $$;
-- The table was verified a minute ago; the hold means its video will not come.
select pg_temp.round('held-verified','1h','schedule','2 minutes','1 minute','1 minute');
select pg_temp.policy('held-verified','held');
select pg_temp.round('published-verified','1h','schedule','2 minutes','1 minute','1 minute');
select pg_temp.policy('published-verified','immediate');
select ok(private.catalog_publication_held_by_person((select id from cat where name='held-verified'))
 and not private.catalog_publication_held_by_person((select id from cat where name='published-verified')),'a hold is read from the catalog''s publication');
select is(private.close_stalled_catalog_rounds(50)->>'videoKept','1','a verified round under a hold ends on the next pass');
select is(pg_temp.result('held-verified'),'partial:-','it ends partial');
select is((select a.actual_changes->>'_videoKeptReason'||':'||(a.actual_changes->>'videoReplaced') from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='held-verified')),
 'PUBLICATION_HELD:false','with the reason the video was kept');
select ok(not pg_temp.holds_round('held-verified') and (select i.next_run_at>clock_timestamp() from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='held-verified')),'the item is free and the schedule goes on');
select is(pg_temp.result('published-verified'),'running:-','a verified round whose publication is not held keeps waiting for its video');
-- A new round of a held catalog is not re-stitched at all.
select pg_temp.catalog('held-new');
update public.team_catalog_update_profiles set restitch=true,video_variant_count=2 where catalog_material_id=(select id from cat where name='held-new');
select pg_temp.policy('held-new','held');
insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at)
 values((select id from cat where name='held-new'),'c0931000-0000-4000-8000-000000000011',clock_timestamp(),clock_timestamp()-interval '1 minute','1h',clock_timestamp()-interval '5 minutes');
update cat set attempt=(select a.attempt_id from public.team_catalog_update_attempts a where a.catalog_material_id=cat.id and a.result='running') where name='held-new';
create temporary table adopted as select public.service_resume_catalog_updater_variants('c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000001',
 (select id from cat where name='held-new'),(select attempt from cat where name='held-new')) answer;
select is((select answer->>'outcome'||':'||(answer->>'failureCode') from adopted),'blocked:PUBLICATION_HELD','adoption answers that the publication is held');
select ok((select n.regular_released and n.video_deferred_at is not null and n.regular_verified_at is null from private.catalog_variant_round_snapshots n where n.attempt_id=(select attempt from cat where name='held-new')),'the round is released for the ordinary write, its video deferred');
select ok(not exists(select 1 from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='held-new')),'no video request is made: nothing is re-stitched');
select is((select a.result||':'||(a.actual_changes->>'_videoKeptReason') from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='held-new')),'running:PUBLICATION_HELD','the attempt carries the reason to its end');
select ok(exists(select 1 from public.service_claim_catalog_updater_items('worker-6',50,60) c where c.catalog_material_id=(select id from cat where name='held-new')),'the worker takes it for the ordinary write');
select ok(not exists(select 1 from private.settle_row_failures where scope='catalog_round_end'),'no row raised');

-- 7. Review of 2026-12-10.
-- 7.1 The reason outlives the worker's summary: adoption -> recordChanges -> complete.
select ok(public.service_record_catalog_update_changes((select id from cat where name='held-new'),'worker-6','{"productIds":true,"linksVaried":true,"imagesRefreshed":false,"textsRefreshed":false,"productsAdded":false}'::jsonb),'the worker records what it changed');
select is((select a.actual_changes->>'_videoKeptReason'||':'||(a.actual_changes->>'productIds') from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='held-new')),'PUBLICATION_HELD:true','the summary does not drop the reason');
insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
 select c.material_id,gen_random_uuid(),c.update_count+1,4,'{"_nativeNonVideoWrite":"1"}' from public.team_product_catalogs c where c.material_id=(select id from cat where name='held-new');
select ok(public.service_complete_catalog_update((select id from cat where name='held-new'),'worker-6',(select c.update_count+1 from public.team_product_catalogs c where c.material_id=(select id from cat where name='held-new')),null,4,'{"_catalogPublicIds":["p1","p2","p3","p4"]}'::jsonb),'the ordinary write completes the round');
delete from private.catalog_update_reconciliations where catalog_material_id=(select id from cat where name='held-new');
select is((select a.result||':'||(a.actual_changes->>'_videoKeptReason')||':'||(a.actual_changes->>'videoReplaced')||':'||(a.actual_changes->>'productIds') from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='held-new')),
 'partial:PUBLICATION_HELD:false:true','the round ends partial with the reason beside the worker''s summary');
select ok(not pg_temp.holds_round('held-new'),'and the item is free');

-- 7.2 A round that adds products needs its own set: under a hold it is adopted as before.
select pg_temp.catalog('held-grow');
update public.team_catalog_update_profiles set restitch=true,video_variant_count=2,grow_products=true where catalog_material_id=(select id from cat where name='held-grow');
select pg_temp.policy('held-grow','held');
insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at)
 values((select id from cat where name='held-grow'),'c0931000-0000-4000-8000-000000000011',clock_timestamp(),clock_timestamp()-interval '1 minute','1h',clock_timestamp()-interval '5 minutes');
update cat set attempt=(select a.attempt_id from public.team_catalog_update_attempts a where a.catalog_material_id=cat.id and a.result='running') where name='held-grow';
select ok(private.catalog_round_needs_its_set((select attempt from cat where name='held-grow')) and not private.catalog_round_needs_its_set((select attempt from cat where name='held-new')),'a round that adds products on a video-set target needs its set');
create temporary table adopted_grow as select public.service_resume_catalog_updater_variants('c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000001',(select id from cat where name='held-grow'),(select attempt from cat where name='held-grow')) answer;
select ok((select answer->>'failureCode' is distinct from 'PUBLICATION_HELD' from adopted_grow)
 and (select n.video_deferred_at is null from private.catalog_variant_round_snapshots n where n.attempt_id=(select attempt from cat where name='held-grow'))
 and (select a.actual_changes->>'_videoKeptReason' is null from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='held-grow')),'its video is not deferred: the hold does not take the short path');
set local session_replication_role=replica;
update private.catalog_publication_targets t set kind='source',source_material_id=(select video from cat where name='held-grow'),source_version='1'
 from private.catalog_video_publication_policies p where p.target_id=t.id and p.catalog_material_id=(select id from cat where name='held-grow');
set local session_replication_role=origin;
select ok(not private.catalog_round_needs_its_set((select attempt from cat where name='held-grow')),'a source target grows without a set and keeps the short path');

-- 7.3 Tries carried over from earlier rounds are forgotten once, when the per-round count begins.
select pg_temp.round('carried','1h','schedule','5 minutes','1 minute',null);
update public.team_catalog_updater_items set attempts=7,next_attempt_at=clock_timestamp()+interval '5 minutes' where catalog_material_id=(select id from cat where name='carried');
select cmp_ok(private.forget_carried_catalog_round_tries(),'>=',1,'the carried counters are set to zero');
select private.close_stalled_catalog_rounds(50);
select ok(pg_temp.result('carried')='running:-' and pg_temp.holds_round('carried'),'a live round that carried seven tries is not ended');
select is((select i.attempts from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='carried')),0,'and has its whole ladder ahead');

-- 7.4 The claim deletes the item of a catalog that is not live; its schedule goes to the hold.
select pg_temp.round('claim-gone','2h','schedule','2 minutes','1 minute',null);
update public.team_catalog_updater_items set lease_owner='catalog-variants:'||gen_random_uuid()::text,lease_expires_at='infinity' where catalog_material_id=(select id from cat where name='claim-gone');
update public.team_materials set lifecycle='trashed',trashed_at=clock_timestamp() where id=(select video from cat where name='claim-gone');
select private.settle_catalog_schedule_holds(50);
select ok(exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='claim-gone'))
 and not exists(select 1 from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='claim-gone')),'the pass leaves a leased item alone');
select count(*) from private.claim_catalog_updater_items('worker-7',10,60);
select ok(not exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='claim-gone')),'the claim deletes the item, leased or not');
select is((select h.update_interval||':'||h.reason from private.catalog_schedule_holds h where h.catalog_material_id=(select id from cat where name='claim-gone')),'2h:video_trashed','and hands its schedule to the hold first');
update public.team_materials set lifecycle='active',trashed_at=null where id=(select video from cat where name='claim-gone');
select private.settle_catalog_schedule_holds(50);
select ok((select i.update_interval='2h' and i.next_run_at>clock_timestamp() and i.round_due_at is null from public.team_catalog_updater_items i where i.catalog_material_id=(select id from cat where name='claim-gone')),'the schedule is back when the video returns');

-- 7.5 The catch-up of a deferred round leaves a held catalog alone.
update public.team_catalog_updater_items set next_run_at=clock_timestamp()+interval '3 hours' where catalog_material_id=(select id from cat where name='held-new');
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,last_claim_at)
 values('c0931000-0000-4000-8000-000000000011','c0931000-0000-4000-8000-000000000001',gen_random_uuid(),decode(repeat('aa',32),'hex'),clock_timestamp());
select is(private.open_catalog_video_catchups(5),0,'under a hold the catch-up opens nothing');
set local session_replication_role=replica;
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=(select id from cat where name='held-new');
set local session_replication_role=origin;
select is(private.open_catalog_video_catchups(5),1,'once the hold is lifted the catch-up takes the catalog');

-- 7.6 A round whose table was verified ends partial, not failed, when its catalog goes to the trash.
select pg_temp.round('gone-verified','1h','schedule','5 minutes','4 minutes','4 minutes');
update public.team_materials set lifecycle='trashed',trashed_at=clock_timestamp() where id=(select video from cat where name='gone-verified');
select private.settle_catalog_schedule_holds(50);
select is(pg_temp.result('gone-verified')||':'||(select a.actual_changes->>'videoReplaced' from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='gone-verified')),'partial:-:false','the written table stays a result; only the video did not come');
select ok(not exists(select 1 from private.settle_row_failures where scope like 'catalog_%' and scope in ('catalog_round_end','catalog_schedule_hold','catalog_schedule_resume','catalog_round_video_catchup')),'no row raised in the review cases');

select * from finish();
rollback;
