begin;
select plan(35);

-- A round is not handed to a computer that has been silent for two hours, and its result says
-- that the video stayed because the computer does not answer (20261231934500).
-- Production 2026-12-10, space ec7bc82c: a delegation that last claimed three days earlier took
-- every round's video set, and every round ended «partial» with nothing said.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0934500-0000-4000-8000-000000000001','authenticated','authenticated','silent-computer@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0934500-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0934500-0000-4000-8000-000000000011','Silent computer','c0934500-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0934500-0000-4000-8000-000000000021','c0934500-0000-4000-8000-000000000001','silent-computer','silent-computer@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0934500-0000-4000-8000-000000000031','c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000021','silent-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0934500-0000-4000-8000-000000000011') on conflict (team_id) do nothing;
insert into public.team_restitch_defaults(team_id,operation,start_image_ids,configured)
 values('c0934500-0000-4000-8000-000000000011','restitch',array[gen_random_uuid()],true);
-- The person's one computer.
insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash) values
 ('c0934500-0000-4000-8000-000000000041','c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000001',
  'c0934500-0000-4000-8000-000000000051',decode(repeat('ab',32),'hex'));

create temporary table cat(name text primary key,id uuid not null,video uuid not null,attempt uuid);

-- A catalog with re-stitch on and a publication, and a scheduled round opened p_age ago.
create function pg_temp.round(p_name text,p_age interval) returns void language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();target uuid:=gen_random_uuid();made uuid;
 team constant uuid:='c0934500-0000-4000-8000-000000000011';
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,drive_version,checksum,lifecycle) values
  (video,team,'c0934500-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4',4,'1',repeat('a',32),'active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,drive_version,checksum,companion_of,companion_kind,lifecycle) values
  (sheet,team,'c0934500-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet',4,'1',repeat('a',32),video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,team,video,'https://offer.example.invalid/',3,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch,video_variant_count)
  values(sheet,team,true,true,false,false,true,2)
  on conflict(catalog_material_id) do update set restitch=true,video_variant_count=2;
 insert into private.catalog_publication_targets(id,team_id,kind,source_material_id,source_version) values(target,team,'source',video,'1');
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id,legacy_delivery_unverified)
  values(sheet,team,'c0934500-0000-4000-8000-000000000001',1,'immediate',target,false);
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at)
  values(sheet,team,clock_timestamp(),clock_timestamp()-interval '1 minute','1d',clock_timestamp()+interval '20 hours');
 select a.attempt_id into made from public.team_catalog_update_attempts a where a.catalog_material_id=sheet and a.result='running';
 update public.team_catalog_update_attempts set started_at=clock_timestamp()-p_age where attempt_id=made;
 insert into cat(name,id,video,attempt) values(p_name,sheet,video,made);
end $$;
-- The computer's last sign of life.
create function pg_temp.computer_seen(p_ago interval) returns void language sql as $$
 update private.team_recovery_delegations
    set created_at=clock_timestamp()-interval '30 days',last_claim_at=clock_timestamp()-p_ago,last_probe_at=null,last_rotation_at=null
  where id='c0934500-0000-4000-8000-000000000041';
$$;
create function pg_temp.adopt(p_name text) returns jsonb language sql as $$
 select public.service_adopt_catalog_variant_round('c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000001',
  (select id from cat where name=p_name),(select attempt from cat where name=p_name));
$$;
create function pg_temp.changes(p_name text) returns jsonb language sql as $$
 select a.actual_changes from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name=p_name);
$$;
create function pg_temp.note(p_name text) returns jsonb language sql as $$
 select private.catalog_video_kept_note('c0934500-0000-4000-8000-000000000011',(select id from cat where name=p_name));
$$;

select is(private.catalog_executor_silence_limit(),interval '2 hours','a computer may be silent for two hours');

-- 1. A computer silent for three hours is not there.
select pg_temp.computer_seen(interval '3 hours');
select pg_temp.round('gone',interval '11 minutes');
select is(pg_temp.adopt('gone')->>'failureCode','AGENT_REQUIRED','a round is not handed to a computer silent for three hours');
select ok(not exists(select 1 from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='gone'))
 and not exists(select 1 from private.catalog_video_sets s where s.catalog_material_id=(select id from cat where name='gone')),'no request and no video set are made for it');
select is(private.defer_catalog_round_videos(10),1,'after ten minutes the round goes on without its video');
select is(pg_temp.changes('gone')->>'_videoKeptReason','COMPUTER_SILENT','the attempt says the computer was silent');
select ok((pg_temp.changes('gone')->>'_computerSeenAt')::timestamptz between clock_timestamp()-interval '3 hours 1 minute' and clock_timestamp()-interval '2 hours 59 minutes','and since when');
-- The worker writes the table; its summary and the completion keep the reason.
update public.team_catalog_updater_items set lease_owner='w',lease_expires_at=clock_timestamp()+interval '5 minutes' where catalog_material_id=(select id from cat where name='gone');
select ok(public.service_record_catalog_update_changes((select id from cat where name='gone'),'w','{"productIds":true,"linksVaried":false,"imagesRefreshed":true,"textsRefreshed":true,"productsAdded":false}'::jsonb),'the worker records its summary');
insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
 select c.material_id,gen_random_uuid(),c.update_count+1,3,'{"_nativeNonVideoWrite":"1"}' from public.team_product_catalogs c where c.material_id=(select id from cat where name='gone');
select ok(public.service_complete_catalog_update((select id from cat where name='gone'),'w',(select c.update_count+1 from public.team_product_catalogs c where c.material_id=(select id from cat where name='gone')),null,3,'{"_catalogPublicIds":["p1","p2","p3"]}'::jsonb),'the ordinary write completes the round');
delete from private.catalog_update_reconciliations where catalog_material_id=(select id from cat where name='gone');
select is((select a.result from public.team_catalog_update_attempts a where a.attempt_id=(select attempt from cat where name='gone'))
 ||':'||(pg_temp.changes('gone')->>'_videoKeptReason')||':'||(pg_temp.changes('gone')->>'videoReplaced')||':'||(pg_temp.changes('gone')->>'imagesRefreshed'),
 'partial:COMPUTER_SILENT:false:true','the round ends partial with the reason beside the summary');
select ok(pg_temp.changes('gone')?'_computerSeenAt','the date stays too');
-- What the manager's row is told.
select is(pg_temp.note('gone')->>'reason','COMPUTER_SILENT','the row is told why the video stayed');
select is((pg_temp.note('gone')->>'computerSeenAt')::timestamptz,(pg_temp.changes('gone')->>'_computerSeenAt')::timestamptz,'and since when the computer is silent');
select is(private.catalog_manager_runtime('c0934500-0000-4000-8000-000000000011',(select id from cat where name='gone'),null)->'video_kept'->>'reason','COMPUTER_SILENT','the snapshot row carries it');
-- Accepted native reports identify the real reason while the same round is waiting.
update private.team_recovery_delegations set agent_block_reason='retry_exhausted',agent_block_code='RATE_LIMITED',agent_block_at=clock_timestamp()
 where id='c0934500-0000-4000-8000-000000000041';
select is(pg_temp.note('gone')->>'blockCode','RATE_LIMITED','the row carries the reported block of its sole executor');
select is(private.catalog_manager_runtime('c0934500-0000-4000-8000-000000000011',(select id from cat where name='gone'),null)->'video_kept'->>'blockCode','RATE_LIMITED','the runtime projection preserves the exact code');
update private.team_recovery_delegations set agent_block_reason=null,agent_block_code=null,agent_block_at=null
 where id='c0934500-0000-4000-8000-000000000041';
select ok(not (pg_temp.note('gone')?'blockCode'),'clearing a block restores the historical silence note');
select pg_temp.computer_seen(interval '0 seconds');
select ok(pg_temp.note('gone') is null,'once the computer is back the row no longer says it is silent');
select ok(not (private.catalog_manager_runtime('c0934500-0000-4000-8000-000000000011',(select id from cat where name='gone'),null)?'video_kept'),'and the snapshot row drops the key');

-- 2. A computer silent for an hour may be asleep and wake: the round is handed to it as before.
select pg_temp.computer_seen(interval '1 hour');
select pg_temp.round('asleep',interval '11 minutes');
create temporary table asleep_answer as select pg_temp.adopt('asleep') answer;
select ok((select answer->>'failureCode' is null and answer->>'executor_id'='c0934500-0000-4000-8000-000000000051' from asleep_answer)
 and exists(select 1 from private.catalog_updater_variant_requests q where q.attempt_id=(select attempt from cat where name='asleep') and q.executor_id='c0934500-0000-4000-8000-000000000051'),'a computer silent for an hour still takes the round');
select is(private.defer_catalog_round_videos(10),1,'it does not move in ten minutes: the round goes on without its video');
select is(pg_temp.changes('asleep')->>'_videoKeptReason','COMPUTER_SILENT','and says the computer was silent');
select ok((pg_temp.changes('asleep')->>'_computerSeenAt')::timestamptz between clock_timestamp()-interval '61 minutes' and clock_timestamp()-interval '59 minutes','since an hour ago');

-- 3. A computer that is there: the round is handed to it, and a video that is only late has no reason.
select pg_temp.computer_seen(interval '20 seconds');
select pg_temp.round('working',interval '46 minutes');
select ok(pg_temp.adopt('working')->>'request_id' is not null,'a computer seen a moment ago takes the round');
select is(private.defer_catalog_round_videos(10),1,'forty-five minutes were not enough: the round goes on without its video');
select ok(pg_temp.changes('working') is null or not (pg_temp.changes('working')?'_videoKeptReason'),'no reason: the computer is there, its video is only not ready');

-- 4. Another person's computer does not count, and a busy one is not silent.
select pg_temp.computer_seen(interval '3 hours');
select ok(private.catalog_executor_last_seen('c0934500-0000-4000-8000-000000000011',gen_random_uuid(),null) is null,'a person without a computer has none');
select ok(private.catalog_executor_last_seen('c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000001','c0934500-0000-4000-8000-000000000051')
 < clock_timestamp()-interval '2 hours','the last sign is the delegation''s when nothing is being made');

-- 5. The same computer at work in another space of the person is not silent in this one (20270303100000).
insert into public.teams(id,name,owner_id) values
 ('c0934500-0000-4000-8000-000000000012','The busy space','c0934500-0000-4000-8000-000000000001');
insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash,last_claim_at) values
 ('c0934500-0000-4000-8000-000000000042','c0934500-0000-4000-8000-000000000012','c0934500-0000-4000-8000-000000000001',
  'c0934500-0000-4000-8000-000000000051',decode(repeat('cd',32),'hex'),clock_timestamp()-interval '10 seconds');
create function pg_temp.seen() returns interval language sql as $$
 select clock_timestamp()-private.catalog_executor_last_seen('c0934500-0000-4000-8000-000000000011','c0934500-0000-4000-8000-000000000001',null);
$$;
select ok(pg_temp.seen()<interval '1 minute','a claim for another space shows the computer is there');
update private.team_recovery_delegations set agent_block_reason='retry_exhausted',agent_block_code='RATE_LIMITED',agent_block_at=clock_timestamp()
 where id='c0934500-0000-4000-8000-000000000041';
select ok(pg_temp.seen()>interval '2 hours','a space with an obstacle of its own borrows nothing');
update private.team_recovery_delegations set agent_block_reason=null,agent_block_code=null,agent_block_at=null
 where id='c0934500-0000-4000-8000-000000000041';
select pg_temp.computer_seen(interval '25 hours');
select ok(pg_temp.seen()>interval '24 hours','nor does a permission unused for a day');
select pg_temp.computer_seen(interval '3 hours');
update private.team_recovery_delegations set installation_id='c0934500-0000-4000-8000-000000000052' where id='c0934500-0000-4000-8000-000000000042';
select ok(pg_temp.seen()>interval '2 hours','another computer of the person says nothing about this one');
update private.team_recovery_delegations set installation_id='c0934500-0000-4000-8000-000000000051',last_claim_at=clock_timestamp()-interval '3 hours'
 where id='c0934500-0000-4000-8000-000000000042';
-- A long R2 re-stitch: it beats on its variation and claims nothing.
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_content_id,settings,settings_digest,variant_count) values
 ('c0934500-0000-4000-8000-000000000061','c0934500-0000-4000-8000-000000000012','c0934500-0000-4000-8000-000000000001',repeat('a',64),'{}',repeat('b',64),1);
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,job_id,lease_hash,lease_expires_at) values
 ('c0934500-0000-4000-8000-000000000061',0,gen_random_uuid(),'c0934500-0000-4000-8000-000000000012',gen_random_uuid(),decode(repeat('ef',32),'hex'),clock_timestamp()+interval '2 minutes');
select ok(pg_temp.seen()<interval '1 minute','a beat of its long work there counts too');
insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash,created_at) values
 ('c0934500-0000-4000-8000-000000000043','c0934500-0000-4000-8000-000000000012','c0934500-0000-4000-8000-000000000001',
  'c0934500-0000-4000-8000-000000000053',decode(repeat('12',32),'hex'),clock_timestamp()-interval '3 hours');
select ok(pg_temp.seen()>interval '2 hours','but not when it may be the beat of a second computer');
update private.team_recovery_delegations set created_at=clock_timestamp()-interval '25 hours' where id='c0934500-0000-4000-8000-000000000043';
select ok(pg_temp.seen()<interval '1 minute','a second computer unused for a day beats on nothing');
select ok(private.catalog_executor_last_seen('c0934500-0000-4000-8000-000000000011',gen_random_uuid(),null) is null,'and never for another person');

select * from finish();
rollback;
