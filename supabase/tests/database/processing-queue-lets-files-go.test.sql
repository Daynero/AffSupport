begin;
select plan(23);

-- 20270411100000: what the processing queue knows about a file goes with the file, so the trash of
-- an R2 space can erase a file that was once in the batch window. Work under way is not torn.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('0411a000-0000-4000-8000-000000000001','authenticated','authenticated','queue-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('0411a000-0000-4000-8000-000000000001',1000000);

create temporary table seen(label text, value jsonb);
create function pg_temp.owner() returns uuid language sql as $$ select '0411a000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.id(p_label text) returns uuid language sql as $$ select (value->>'id')::uuid from seen where label=p_label $$;
create function pg_temp.upload(p_label text, p_content text, p_category text) returns void language plpgsql as $$
declare v_session jsonb; v_upload uuid; v_facts jsonb;
begin
  v_facts := case p_category when 'video' then '{"category":"video","classificationSource":"mime","fileExtension":"mp4"}'::jsonb
    else '{"category":"transcript","classificationSource":"mime","fileExtension":"txt"}'::jsonb end;
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_label||'.'||(v_facts->>'fileExtension'),
    'contentType', case p_category when 'video' then 'video/mp4' else 'text/plain' end, 'bytes', '100', 'contentId', p_content,
    'sha256', null, 'ingress', 'explorer', 'idempotencyKey', 'queue-lets-go-'||p_label) || v_facts);
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-'||v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  insert into seen values (p_label, public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(), v_facts));
end $$;
-- «kind ok», not «ok»: psql prints the answer, and a line that begins with «ok» is a test to pgTAP.
create function pg_temp.trash(p_label text) returns text language sql as $$
  select 'kind '||(public.service_mutate_space_materials(pg_temp.owner(), pg_temp.team(),
    jsonb_build_object('action','trash','materialIds',jsonb_build_array(pg_temp.id(p_label))))->>'kind') $$;
create function pg_temp.empty(p_label text) returns text language sql as $$
  select (answer->>'deleted')||' gone, '||(answer->>'held')||' held'
    from public.service_empty_space_trash(pg_temp.owner(), pg_temp.team(), array[pg_temp.id(p_label)]) answer $$;
create function pg_temp.there(p_label text) returns boolean language sql as $$
  select exists(select 1 from public.team_materials where id=pg_temp.id(p_label)) $$;
create function pg_temp.scan(p_commit boolean) returns integer language sql as $$
  select (public.scan_library_requirements(pg_temp.team(),'uk',null,p_commit,array['transcription'])#>>'{missing,transcription}')::integer $$;
create function pg_temp.queue(p_label text) returns text language sql as $$
  select coalesce(string_agg(state, ',' order by created_at),'none') from public.team_library_requirements where source_material_id=pg_temp.id(p_label) $$;
create function pg_temp.claim(p_label text, p_as text) returns void language sql as $$
  insert into seen select p_as, public.claim_library_job(pg_temp.team(),'0411a000-0000-4000-8000-0000000000a1',array['transcription'],'uk',array[pg_temp.id(p_label)]) $$;

insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Queue space','queue-space-key-01');
select set_config('request.jwt.claim.sub', pg_temp.owner()::text, true);

-- 1. The complaint: a file the window has seen -------------------------------------------------
select pg_temp.upload('asked', repeat('a',64), 'video');
select is(pg_temp.scan(true), 1, 'the batch window puts the video in the queue');
select is(pg_temp.queue('asked'), 'pending', 'as a request that waits');
select is(pg_temp.trash('asked'), 'kind ok', 'the video is deleted');
select is(pg_temp.empty('asked'), '1 gone, 0 held', 'and emptying the trash erases it');
select is(pg_temp.queue('asked'), 'none', 'with its request');

-- 2. The seven days ----------------------------------------------------------------------------
create or replace function private.space_trash_repaired_at() returns timestamptz
  language sql stable set search_path = '' as $$ select now() - interval '30 days' $$;
select pg_temp.upload('old', repeat('b',64), 'video');
select pg_temp.scan(true);
select pg_temp.trash('old');
update public.team_materials set trashed_at=now()-interval '8 days' where id=pg_temp.id('old');
select is(public.service_expire_space_trash(200), 1, 'the sweep of the seventh day takes such a file too');
select ok(not pg_temp.there('old'), 'it is gone');

-- 3. Work under way ----------------------------------------------------------------------------
select pg_temp.upload('busy', repeat('c',64), 'video');
select pg_temp.scan(true);
select pg_temp.claim('busy','lease');
select pg_temp.trash('busy');
select is(pg_temp.empty('busy'), '0 gone, 1 held', 'a file a computer is working on stays for now');
select is(pg_temp.queue('busy'), 'leased', 'and its work is not touched');
update private.team_library_attempts set lease_expires_at=now()-interval '1 second' where id=(select (value->>'attemptId')::uuid from seen where label='lease');
select is(pg_temp.empty('busy'), '1 gone, 0 held', 'once the lease has run out it goes');
select is((select count(*) from private.team_library_attempts where team_id=pg_temp.team()), 0::bigint, 'and the attempt with it');

-- 4. A finished one: the source, the text --------------------------------------------------------
create function pg_temp.done(p_source text, p_text text, p_lease text) returns text language sql as $$
  select public.service_accept_library_result(pg_temp.team(),(value->>'attemptId')::uuid,pg_temp.owner(),
    '0411a000-0000-4000-8000-0000000000a1',value->>'leaseToken',pg_temp.id(p_text),value->>'sourceVersion')->>'state' from seen where label=p_lease $$;
select pg_temp.upload('source', repeat('d',64), 'video');
select pg_temp.upload('text', repeat('1',64), 'transcript');
select pg_temp.scan(true);
select pg_temp.claim('source','lease-source');
select is(pg_temp.done('source','text','lease-source'), 'accepted', 'a video is transcribed');
savepoint made;
select pg_temp.trash('source');
select is(pg_temp.empty('source'), '1 gone, 0 held', 'the video can be erased');
select ok(pg_temp.there('text'), 'its text stays, as before');
select is((select count(*) from public.team_library_results where team_id=pg_temp.team()), 0::bigint, 'the result row went with the video');
rollback to made;
select pg_temp.trash('text');
select is(pg_temp.empty('text'), '1 gone, 0 held', 'the text can be erased');
select ok(pg_temp.there('source'), 'its video stays');
select is(pg_temp.queue('source'), 'none', 'and the answered request is gone');
select is(pg_temp.scan(true), 1, 'so the video can be asked about again');
rollback to made;

-- 5. An older result that is no longer the current one -------------------------------------------
select pg_temp.upload('newer', repeat('2',64), 'transcript');
update public.team_library_results set state='superseded', stale_at=now() where team_id=pg_temp.team();
-- Each answer comes from an attempt of its own, as in life.
insert into private.team_library_attempts
  select (jsonb_populate_record(attempt, jsonb_build_object('id','0411a000-0000-4000-8000-0000000000b2','result_material_id',pg_temp.id('newer')))).*
    from private.team_library_attempts attempt where attempt.team_id=pg_temp.team();
insert into public.team_library_results(team_id,requirement_id,source_material_id,source_version,kind,variant,material_id,accepted_attempt_id,accepted_by)
  select team_id,requirement_id,source_material_id,source_version,kind,variant,pg_temp.id('newer'),'0411a000-0000-4000-8000-0000000000b2',accepted_by
    from public.team_library_results where team_id=pg_temp.team();
update public.team_library_requirements set current_result_id=(select id from public.team_library_results where material_id=pg_temp.id('newer'))
 where source_material_id=pg_temp.id('source');
select pg_temp.trash('text');
select is(pg_temp.empty('text'), '1 gone, 0 held', 'an older text can be erased too');
select is(pg_temp.queue('source'), 'ready', 'the request keeps its newer answer');

-- 6. A task still keeps its file -----------------------------------------------------------------
select pg_temp.upload('task', repeat('f',64), 'video');
select pg_temp.scan(true);
insert into seen select 'taskrow', to_jsonb(t) from public.create_team_task(pg_temp.team(),'Keeps a file',null,null,pg_temp.id('task')) t;
select pg_temp.trash('task');
select is(pg_temp.empty('task'), '0 gone, 1 held', 'a file a task stands on stays');
select is(pg_temp.queue('task'), 'pending', 'and nothing of its queue was lost on the way');

select * from finish();
rollback;
