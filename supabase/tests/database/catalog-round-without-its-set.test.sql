begin;
select plan(37);

-- A round that needs its own video set ends at the video deadline with its reason; it is not
-- sent on to an ordinary write that can only answer CATALOG_PUBLICATION_PENDING (20261231934700).
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0934700-0000-4000-8000-000000000001','authenticated','authenticated','own-set@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0934700-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0934700-0000-4000-8000-000000000011','Own set','c0934700-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0934700-0000-4000-8000-000000000011','c0934700-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0934700-0000-4000-8000-000000000021','c0934700-0000-4000-8000-000000000001','own-set','own-set@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0934700-0000-4000-8000-000000000031','c0934700-0000-4000-8000-000000000011','c0934700-0000-4000-8000-000000000021','own-set-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0934700-0000-4000-8000-000000000011') on conflict (team_id) do nothing;
insert into public.team_restitch_defaults(team_id,operation,start_image_ids,configured)
 values('c0934700-0000-4000-8000-000000000011','restitch',array[gen_random_uuid()],true);

create temporary table cat(name text primary key,id uuid not null,video uuid not null,attempt uuid);

-- A catalog with re-stitch on and a publication, and a scheduled round opened p_age ago.
create function pg_temp.round(p_name text,p_age interval) returns void language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();target uuid:=gen_random_uuid();made uuid;
 team constant uuid:='c0934700-0000-4000-8000-000000000011';
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,drive_version,checksum,lifecycle) values
  (video,team,'c0934700-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4',4,'1',repeat('a',32),'active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,drive_version,checksum,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0934700-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet',4,'1',repeat('a',32),video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',3,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch,video_variant_count)
  values(sheet,team,true,true,false,false,true,2)
  on conflict(catalog_material_id) do update set restitch=true,video_variant_count=2;
 insert into private.catalog_publication_targets(id,team_id,kind,source_material_id,source_version) values(target,team,'source',video,'1');
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id,legacy_delivery_unverified)
  values(sheet,team,'c0934700-0000-4000-8000-000000000001',1,'immediate',target,false);
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at)
  values(sheet,team,clock_timestamp(),clock_timestamp()-interval '1 minute','1d',clock_timestamp()+interval '20 hours');
 select a.attempt_id into made from public.team_catalog_update_attempts a where a.catalog_material_id=sheet and a.result='running';
 update public.team_catalog_update_attempts set started_at=clock_timestamp()-p_age where attempt_id=made;
 insert into cat(name,id,video,attempt) values(p_name,sheet,video,made);
end $$;
-- The round adds products; unless p_source, on a target that is not the source video, so its new
-- rows come only with its own set.
create function pg_temp.grows(p_name text,p_source boolean default false) returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 update public.team_catalog_update_attempts set profile_snapshot=coalesce(profile_snapshot,'{}'::jsonb)||'{"growProducts":true}'::jsonb
  where attempt_id=(select attempt from cat where name=p_name);
 if not p_source then
  update private.catalog_publication_targets t set kind='creatives',source_material_id=null,source_version=null
   from private.catalog_video_publication_policies p where p.target_id=t.id and p.catalog_material_id=(select id from cat where name=p_name);
 end if;
 set local session_replication_role=origin;
end $$;
-- The computer's last sign of life.
create function pg_temp.computer_seen(p_ago interval) returns void language sql as $$
 update private.team_recovery_delegations
    set created_at=clock_timestamp()-interval '30 days',last_claim_at=clock_timestamp()-p_ago,last_probe_at=null,last_rotation_at=null
  where id='c0934700-0000-4000-8000-000000000041';
$$;
create function pg_temp.adopt(p_name text) returns jsonb language sql as $$
 select public.service_adopt_catalog_variant_round('c0934700-0000-4000-8000-000000000011','c0934700-0000-4000-8000-000000000001',
  (select id from cat where name=p_name),(select attempt from cat where name=p_name));
$$;
create function pg_temp.changes(p_name text) returns jsonb language sql as $$
 select a.actual_changes from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name=p_name);
$$;
-- result : code : reason : released for the ordinary write : the item still holds the round
create function pg_temp.ended(p_name text) returns text language sql as $$
 select a.result||':'||coalesce(a.failure_code,'-')||':'||coalesce(a.actual_changes->>'_videoKeptReason','-')
   ||':'||(n.regular_released or n.video_deferred_at is not null)::text
   ||':'||exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=a.catalog_material_id and i.round_due_at is not null)::text
 from public.team_catalog_update_attempts a join private.catalog_variant_round_snapshots n on n.attempt_id=a.attempt_id
 where a.attempt_id=(select attempt from cat where name=p_name);
$$;
create function pg_temp.verdict(p_name text) returns jsonb language sql as $$
 select private.catalog_round_set_verdict((select attempt from cat where name=p_name));
$$;

-- 1. The person has no background work in the space at all.
select pg_temp.round('alone',interval '11 minutes');
select is(pg_temp.adopt('alone')->>'failureCode','AGENT_REQUIRED','with no computer the round is not taken');
select pg_temp.grows('alone');
select ok(private.catalog_round_needs_its_set((select attempt from cat where name='alone')),'the round adds products on a target that is not the source: it needs its own set');
select is(private.defer_catalog_round_videos(10),1,'after ten minutes the deadline takes it');
select is(pg_temp.ended('alone'),'failed:AGENT_REQUIRED:COMPUTER_SILENT:false:false','it ends failed with «no computer» and is not released for a write that cannot be made');
select ok(not (pg_temp.changes('alone')?'_computerSeenAt'),'a computer that never was has no date');
select is((select c.last_update_error from public.team_product_catalogs c where c.material_id=(select id from cat where name='alone')),'AGENT_REQUIRED','the catalog shows the reason');

-- The person's one computer.
insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash) values
 ('c0934700-0000-4000-8000-000000000041','c0934700-0000-4000-8000-000000000011','c0934700-0000-4000-8000-000000000001',
  'c0934700-0000-4000-8000-000000000051',decode(repeat('ab',32),'hex'));

-- 2. Its background work is set up and has been silent for three hours: the round is not taken.
select pg_temp.computer_seen(interval '3 hours');
select pg_temp.round('gone',interval '11 minutes');
select is(pg_temp.adopt('gone')->>'failureCode','AGENT_REQUIRED','a computer silent for three hours does not take the round');
select pg_temp.grows('gone');
select is(private.defer_catalog_round_videos(10),1,'the deadline ends it');
select is(pg_temp.ended('gone'),'failed:AGENT_STALLED:COMPUTER_SILENT:false:false','failed: background work exists and does not answer');
select ok((pg_temp.changes('gone')->>'_computerSeenAt')::timestamptz between clock_timestamp()-interval '3 hours 1 minute' and clock_timestamp()-interval '2 hours 59 minutes','with the time the computer was last seen');
select ok(not exists(select 1 from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='gone')),'no video request was made for it');
-- What the computer itself reported is the better word.
update private.team_recovery_delegations set agent_block_code='DISK_FULL',agent_block_reason='disk_full',agent_block_at=clock_timestamp()-interval '3 hours'
 where id='c0934700-0000-4000-8000-000000000041';
select pg_temp.round('told',interval '11 minutes');
select is(pg_temp.adopt('told')->>'failureCode','AGENT_REQUIRED','the same computer, which said why it stopped');
select pg_temp.grows('told');
select is(private.defer_catalog_round_videos(10),1,'the deadline ends that round too');
select is(pg_temp.ended('told'),'failed:DISK_FULL:COMPUTER_SILENT:false:false','with the computer''s own reason');
update private.team_recovery_delegations set agent_block_code=null,agent_block_reason=null,agent_block_at=null
 where id='c0934700-0000-4000-8000-000000000041';

-- 3. A computer silent for an hour takes the round (it may wake) and does not move.
select pg_temp.computer_seen(interval '1 hour');
select pg_temp.round('asleep',interval '11 minutes');
select ok(pg_temp.adopt('asleep')->>'request_id' is not null,'a computer silent for an hour takes the round');
select pg_temp.grows('asleep');
select is(private.defer_catalog_round_videos(10),1,'the deadline ends it');
select is(pg_temp.ended('asleep'),'failed:AGENT_STALLED:COMPUTER_SILENT:false:false','failed, the computer does not answer');
select ok((pg_temp.changes('asleep')->>'_computerSeenAt')::timestamptz between clock_timestamp()-interval '61 minutes' and clock_timestamp()-interval '59 minutes','silent since an hour ago');
select ok((select q.canceled_at is not null from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='asleep'))
 and not exists(select 1 from private.catalog_video_sets s where s.catalog_material_id=(select id from cat where name='asleep') and s.state not in('canceled','cancel_requested')),
 'its video request and its set are cancelled');

-- 4. The same computer, a round that adds products on a 'source' target: that one grows without a
--    set, so the deadline defers its video as before.
select pg_temp.round('source-grows',interval '11 minutes');
select ok(pg_temp.adopt('source-grows')->>'request_id' is not null,'the round is taken');
select pg_temp.grows('source-grows',true);
select ok(pg_temp.verdict('source-grows') is null,'a source target needs no set of the round''s own');
select is(private.defer_catalog_round_videos(10),1,'the deadline takes it');
select is(pg_temp.ended('source-grows'),'running:-:COMPUTER_SILENT:true:true','it goes on to the ordinary write with its video deferred');

-- 5. A computer that came back: the round nobody took is its at the next offer, not ended.
select pg_temp.computer_seen(interval '3 hours');
select pg_temp.round('back',interval '11 minutes');
select is(pg_temp.adopt('back')->>'failureCode','AGENT_REQUIRED','the round is not taken while the computer is silent');
select pg_temp.grows('back');
select pg_temp.computer_seen(interval '20 seconds');
select ok(private.catalog_round_keeps_its_time((select attempt from cat where name='back')),'the computer is back: the round keeps its place');
-- 6. A set that waits in the queue of a working computer: no beat of its variants, and the round
--    keeps its place until its time is over.
select pg_temp.round('queued',interval '11 minutes');
select ok(pg_temp.adopt('queued')->>'request_id' is not null,'a computer seen a moment ago takes the round');
select pg_temp.grows('queued');
select is(pg_temp.verdict('queued'),'{"keep":true}'::jsonb,'its computer works and its 45 minutes are not over');
select is(private.defer_catalog_round_videos(10),0,'the deadline leaves both rounds');
select is(pg_temp.ended('back')||' '||pg_temp.ended('queued'),'running:AGENT_REQUIRED:-:false:true running:-:-:false:true','both still run, with nothing released');
select ok((select q.canceled_at is null from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='queued')),'and the video request stands');
update public.team_catalog_update_attempts set started_at=clock_timestamp()-interval '46 minutes' where attempt_id=(select attempt from cat where name='queued');
select is(private.defer_catalog_round_videos(10),1,'forty-five minutes were not enough: the deadline ends the round that was taken');
select is(pg_temp.ended('queued'),'failed:PROCESS_FAILED:VIDEO_NOT_READY:false:false','failed: the video was not ready in the round''s time');
select ok(not (pg_temp.changes('queued')?'_computerSeenAt'),'no date: the computer is there');
select is(pg_temp.ended('back'),'running:AGENT_REQUIRED:-:false:true','the round that waits for its offer still runs');

-- 7. Not taken because two computers are in conflict: the code is the reason.
select pg_temp.round('conflict',interval '11 minutes');
set local session_replication_role=replica;
update private.catalog_variant_round_snapshots set failure_code='AGENT_ID_CONFLICT' where attempt_id=(select attempt from cat where name='conflict');
set local session_replication_role=origin;
select pg_temp.grows('conflict');
select is(private.defer_catalog_round_videos(10),1,'the deadline ends it');
select is(pg_temp.ended('conflict'),'failed:AGENT_ID_CONFLICT:-:false:false','with its own code and no other reason');

select ok(not exists(select 1 from private.settle_row_failures where scope='catalog_round_video_deadline'),'no row of the deadline raised');

select * from finish();
rollback;
