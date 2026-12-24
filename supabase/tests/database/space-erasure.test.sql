begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(61);

-- 20270309110000: seven days after its deletion a space is erased in portions. Everything of it goes
-- or is queued to go, nothing of another space moves by a byte, and a failure costs one portion.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
select ('c0930000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated','erasure-'||n||'@test.invalid','{}','{}'
  from generate_series(1,4) n;
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('c0930000-0000-4000-8000-000000000001',1000000),('c0930000-0000-4000-8000-000000000002',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create function pg_temp.owner(n integer) returns uuid language sql as $$ select ('c0930000-0000-4000-8000-00000000000'||n)::uuid $$;
create function pg_temp.as_user(n integer) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(n), 'role', 'authenticated')::text, true) $$;
create temporary table space(n integer primary key, id uuid, root uuid);
create function pg_temp.space(p integer) returns uuid language sql as $$ select id from space where n=p $$;

-- 1. Two spaces alike: files, one of them in a trashed folder, a catalog, a picture of a launch ----
create function pg_temp.upload(n integer, p_name text, p_content text) returns uuid language plpgsql as $$
declare v_upload uuid; v_key text := 'erasure-upload-'||n||'-'||p_name;
begin
  v_upload := (public.service_admit_space_upload(pg_temp.owner(n), jsonb_build_object(
    'teamId', pg_temp.space(n), 'parentMaterialId', (select s.root from space s where s.n=upload.n), 'name', p_name||'.mp4',
    'contentType','video/mp4','bytes','400','contentId',repeat(p_content,64),'sha256',null,'ingress','explorer',
    'idempotencyKey',v_key,'category','video','classificationSource','mime','fileExtension','mp4'))->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(n), 'r2-upload-'||v_upload);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.space(n), pg_temp.owner(n), repeat(p_content,64), repeat('e',32)||'-1');
  return (public.service_complete_space_upload(v_upload, pg_temp.space(n), pg_temp.owner(n),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))->>'id')::uuid;
end $$;
create function pg_temp.build(n integer) returns void language plpgsql as $$
#variable_conflict use_variable
declare v jsonb; v_video uuid; v_used uuid; v_folder uuid; v_inside uuid; v_op uuid; v_feed uuid; v_link jsonb;
begin
  v := public.service_create_r2_space(pg_temp.owner(n), 'Erasure '||n, 'erasure-space-key-'||n);
  insert into space values (n, (v->>'teamId')::uuid, (v->>'rootMaterialId')::uuid);
  v_video := pg_temp.upload(n, 'clip', 'a'); v_used := pg_temp.upload(n, 'second', 'b');
  v_inside := pg_temp.upload(n, 'inside', 'c');
  insert into public.team_materials(team_id,name,kind,parent_folder_id)
    values (pg_temp.space(n),'Old','folder',(select s.root::text from space s where s.n=n)) returning id into v_folder;
  update public.team_materials set parent_folder_id=v_folder::text where id=v_inside;
  update public.team_materials set lifecycle='trashed', trashed_at=now() where id=v_folder;
  v_link := public.service_space_catalog_video_link(pg_temp.space(n), pg_temp.owner(n), v_video);
  select operation_id into v_op from public.service_start_team_operation(pg_temp.space(n), pg_temp.owner(n),'upload',
    'catalog:erasure-'||n,'catalog:erasure-'||n,v_video,(select s.root from space s where s.n=n),'catalog '||n,now()+interval '1 hour',null);
  v_feed := (public.service_commit_space_catalog_feed(v_op,pg_temp.owner(n),'catalog '||n,1024)->>'materialId')::uuid;
  perform public.service_link_space_catalog_feed(pg_temp.space(n),v_video,v_feed,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||n,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat(n::text,32)||'.csv','videoLink',v_link->>'url',
      'settingsSnapshot','{}'::jsonb,'createdBy',pg_temp.owner(n),'variant',1,'feedId',repeat(n::text,32),'feedBytes',1024),pg_temp.owner(n));
  perform public.service_space_catalog_video_link(pg_temp.space(n), pg_temp.owner(n), v_used);
  perform private.space_catalog_use_copy(v_feed, pg_temp.space(n), v_used, true);
  update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=pg_temp.space(n);
  insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,mime,size_bytes,state,attempt_id,url)
    values (gen_random_uuid(),pg_temp.space(n),v_used,'1',repeat('d',32),'c1/c0930000-0000-4000-8000-0000000000a'||n,'image/png',50,'ready',gen_random_uuid(),
            'https://images.test/c1/c0930000-0000-4000-8000-0000000000a'||n);
  insert into public.space_share_links(team_id,material_id,token) values (pg_temp.space(n),v_video,repeat(n::text,43));
end $$;
select pg_temp.build(1), pg_temp.build(2);

-- 2. Two Drive spaces of one person on one Google account, the first with a re-stitch ledger ------
insert into public.admin_users(user_id) values (pg_temp.owner(3));
insert into space values (3,'c0930000-0000-4000-8000-000000000013',null),(4,'c0930000-0000-4000-8000-000000000014',null),
 (5,'c0930000-0000-4000-8000-000000000015',null);
insert into public.teams(id,name,owner_id) select id,'Drive '||n,pg_temp.owner(3) from space where n between 3 and 5;
insert into public.team_members(team_id,user_id,base_role) select id,pg_temp.owner(3),'admin' from space where n between 3 and 5;
create function pg_temp.secret(p_name text) returns uuid language sql as $$ select id from vault.secrets where name='erasure-'||p_name $$;
select vault.create_secret('synthetic','erasure-google'), vault.create_secret('synthetic','erasure-rotation'),
       vault.create_secret('synthetic','erasure-other'), vault.create_secret('synthetic','erasure-receipt'),
       vault.create_secret('synthetic','erasure-receipt-other');
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope)
values ('c0930000-0000-4000-8000-000000000021',pg_temp.owner(3),'erasure','erasure-3@test.invalid',pg_temp.secret('google'),
 'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at)
select ('c0930000-0000-4000-8000-00000000003'||n)::uuid,id,'c0930000-0000-4000-8000-000000000021','root-'||n,'Root','my_drive','connected',now()
  from space where n in (3,4);
insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum,drive_version)
select ('c0930000-0000-4000-8000-00000000004'||n)::uuid,id,('c0930000-0000-4000-8000-00000000003'||n)::uuid,'video-'||n,'root-'||n,
 'Clip.mp4','file','video','video/mp4',4,repeat('c',32),'1' from space where n in (3,4);
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,rotation_secret_id)
select id,pg_temp.owner(3),gen_random_uuid(),decode(repeat('0'||n,32),'hex'),pg_temp.secret(case n when 3 then 'rotation' else 'other' end)
  from space where n in (3,4);
insert into private.team_recovery_claim_receipts(delegation_id,request_id,state,response_secret_id)
select d.id,gen_random_uuid(),'confirmed',pg_temp.secret(case d.team_id when pg_temp.space(3) then 'receipt' else 'receipt-other' end)
  from private.team_recovery_delegations d where d.team_id in (pg_temp.space(3),pg_temp.space(4));
insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)
values ('c0930000-0000-4000-8000-000000000051',pg_temp.space(3),pg_temp.owner(3),'download','running','c0930000-0000-4000-8000-000000000043','erasure-ledger','erasure:1');
-- A ledger of the protocol whose fence never opens: written past the admission, which is not the subject.
set local session_replication_role = replica;
insert into private.restitch_selection_roots(root_operation_id,team_id,actor_id,source_material_id,source_version,recipe_owner_id,pool_namespace_id,recipe)
values ('c0930000-0000-4000-8000-000000000051',pg_temp.space(3),pg_temp.owner(3),'c0930000-0000-4000-8000-000000000043','1',pg_temp.owner(3),gen_random_uuid(),
 '{"schemaVersion":1,"selectionProtocol":1,"seed":"c0930000-0000-4000-8000-000000000072","defaults":{"sourceMode":"drive","operation":"restitch","configured":true,"startEnabled":false,"endEnabled":true}}');
set local session_replication_role = origin;

-- Every row of a space, wherever a table names one, as one line per table.
create function pg_temp.rows_of(p_team uuid) returns table(name text, digest text) language plpgsql as $$
declare c record;
begin
  for c in select a.attrelid::regclass as rel, a.attname from pg_attribute a join pg_class t on t.oid=a.attrelid
     where t.relkind='r' and t.relnamespace in ('public'::regnamespace,'private'::regnamespace) and a.atttypid='uuid'::regtype
       and a.attname in ('team_id','team_ref','team_scope','scope_id') and not a.attisdropped loop
    return query execute format('select %L::text, count(*)||'' ''||md5(string_agg(md5(t::text), '''' order by md5(t::text)))
      from %s t where t.%I = $1 having count(*) > 0', c.rel||'.'||c.attname, c.rel, c.attname) using p_team;
  end loop;
end $$;
create function pg_temp.lose(p_team uuid) returns void language sql as $$
  update private.space_removals set removed_at=removed_at-interval '8 days', purge_after=purge_after-interval '8 days' where team_ref=p_team $$;
-- One portion, as the job's procedure asks for it, and a whole turn of them. The commits between are
-- the procedure's own: this file keeps everything in one transaction.
create function pg_temp.portion(p_team uuid, p_seconds numeric) returns text language sql as $$
  select private.erase_removed_space(p_team, clock_timestamp()+make_interval(secs=>p_seconds)) $$;
create function pg_temp.turn() returns integer language plpgsql as $$
declare answer text; done integer := 0;
begin
  for i in 1..5000 loop
    answer := private.erase_next_portion(clock_timestamp()+interval '500 milliseconds');
    if answer is null then return done; end if;
    done := done + (answer='erased')::integer;
  end loop;
  raise exception 'the turn never ends';
end $$;

-- One row in every table no key leads from, and one of each that names a key in the vault.
create function pg_temp.keyless(p integer) returns table(name text, n bigint) language plpgsql as $$
declare t regclass;
begin
  foreach t in array private.space_keyless_tables() loop
    return query execute format('select %L::text, count(*) from %s where team_id=$1', t, t) using pg_temp.space(p);
  end loop;
end $$;
create function pg_temp.passed_by(p integer) returns void language plpgsql as $$
#variable_conflict use_variable
declare t uuid := pg_temp.space(p); a uuid := pg_temp.owner(p); d uuid := gen_random_uuid(); k uuid := gen_random_uuid();
  keys uuid[] := array[vault.create_secret('synthetic','erasure-late-permission-'||p),
    vault.create_secret('synthetic','erasure-late-receipt-'||p), vault.create_secret('synthetic','erasure-late-sign-in-'||p)];
begin
  -- Past every admission: who writes them is not the subject.
  set local session_replication_role = replica;
  insert into private.catalog_settings_journal(team_id,catalog_material_id,actor_kind,source,baseline_kind,transaction_id,after_state)
    values (t,k,'system_unknown','baseline','first_observation',p,'{}');
  insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt) values (k,t,a,'{}','{}');
  insert into private.catalog_restitch_operations(operation_id,catalog_material_id,team_id) values (k,k,t);
  insert into private.launch_video_absence_observations(operation_id,team_id) values (k,t);
  insert into private.restitch_tail_tickets(token_hash,video_id,actor_id,team_id,expires_at,uses_left,max_range_bytes)
    values (sha256(k::text::bytea),k,a,t,now()+interval '1 hour',1,1);
  insert into private.restitch_tail_copy_demand(shape_key,actor_id,hour,team_id) values ('1080x1920@30/1:8:cover:r1',a,date_trunc('hour',now()),t);
  insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash,rotation_secret_id)
    values (d,t,a,k,sha256(d::text::bytea),keys[1]);
  insert into private.team_recovery_claim_receipts(delegation_id,request_id,state,response_secret_id) values (d,k,'confirmed',keys[2]);
  insert into private.drive_oauth_transactions(state_hash,team_id,actor_id,pkce_verifier_secret_id,request_origin,expires_at)
    values (sha256(k::text::bytea),t,a,keys[3],'https://soty.test',now()+interval '1 hour');
  insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,mime,size_bytes,state,attempt_id,url)
    values (k,t,k,'1',repeat('f',32),'c1/c0930000-0000-4000-8000-0000000000b'||p,'image/png',50,'ready',k,
            'https://images.test/c1/c0930000-0000-4000-8000-0000000000b'||p);
  set local session_replication_role = origin;
end $$;

-- What the fixture left for its commit happens now, or the first erasure would seem to do it.
set constraints all immediate;
set constraints all deferred;
create temporary table before as select s.n, r.* from space s, pg_temp.rows_of(s.id) r;
select cmp_ok((select count(*) from before where n=1), '>', 15::bigint, 'the space holds rows in many tables');
select is((select count(*) from before where n=1), (select count(*) from before where n=2), 'and its neighbour in the same ones');
-- A file in R2 is two rows, and the file's row holds its object's (`on delete restrict`): neither the
-- space nor its objects go in one stroke. The erasing has to come round to the objects a second time.
create function pg_temp.refused(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql; return false;
exception when foreign_key_violation or restrict_violation then return true;
end $$;
select is((select count(*) from public.team_materials m join public.space_objects o on o.id=m.space_object_id where m.team_id=pg_temp.space(1)),
  3::bigint, 'three of its files lie in R2');
select ok(pg_temp.refused(format('delete from public.space_objects where team_id=%L', pg_temp.space(1)))
  and pg_temp.refused(format('delete from public.teams where id=%L', pg_temp.space(1))), 'a plain delete of such a space is refused');
select ok(private.task_cleanup_coverage_verified(), 'the new table leaves the task cleanup inventory whole');
select ok(not has_function_privilege('authenticated','private.erase_next_portion(timestamptz)','execute')
  and not has_function_privilege('service_role','private.erase_removed_space(uuid,timestamptz)','execute')
  and not has_function_privilege('service_role','private.run_space_erasure()','execute')
  and not has_function_privilege('anon','public.restore_space(uuid)','execute'), 'nobody outside the database can erase');
select ok(not has_table_privilege('authenticated','public.analytics_space_removals','select')
  and not has_table_privilege('anon','public.analytics_space_removals','select'), 'nor read who deleted what');

-- 3. The week --------------------------------------------------------------------------------------
select pg_temp.as_user(1);
select ok((select ok from public.delete_space(pg_temp.space(1))), 'the owner deletes the space');
select is(pg_temp.turn(), 0, 'nothing is erased while the week lasts');
select is(pg_temp.portion(pg_temp.space(1), 5), 'held', 'nor when asked for by name');
-- A space open as a folder has a mark of the running transaction, gone at its commit (20270320100000); this test
-- never comes to one.
select results_eq($$select name from pg_temp.rows_of(pg_temp.space(1)) where name not in
   ('private.space_removals.team_ref','private.space_folder_commits.team_id') order by 1$$,
  $$select name from before where n=1 order by 1$$, 'every table still holds what it held');
select is((select count(*) from private.catalog_video_r2_purges where team_ref=pg_temp.space(1))
  + (select count(*) from private.catalog_feed_removals where team_ref=pg_temp.space(1))
  + (select count(*) from private.catalog_image_purges where scope_id=pg_temp.space(1)), 0::bigint, 'and Facebook loses nothing');
select is((select count(*) from public.service_space_share_resolve(repeat('1',43)))::text||' '||
  (select count(*) from public.service_space_share_resolve(repeat('2',43))), '0 1', 'a link to its file closes at once, the neighbour''s stays open');
savepoint week;
update public.team_materials set trashed_at=now()-interval '30 days' where team_id=pg_temp.space(1) and lifecycle='trashed';
select count(public.service_expire_space_trash(100)) as asked \gset
select is((select count(*) from public.team_materials where team_id=pg_temp.space(1) and lifecycle='trashed'), 2::bigint, 'its own trash waits too');
rollback to week;

-- Coming back: too many spaces, too late, already going, somebody else's.
insert into space select 6, (v->>'teamId')::uuid, null from public.service_create_r2_space(pg_temp.owner(1),'Instead','erasure-instead-1') v;
select throws_ok(format('select * from public.restore_space(%L)', pg_temp.space(1)), 'P0001', 'SPACE_LIMIT_REACHED',
  'a space created instead of it takes its place');
update public.teams set status='archived' where id=pg_temp.space(6);
select pg_temp.as_user(2);
select throws_ok(format('select * from public.restore_space(%L)', pg_temp.space(1)), 'P0002', 'NOT_FOUND', 'a stranger cannot return it');
select pg_temp.as_user(1);
savepoint waiting;
update private.space_removals set erasing_at=clock_timestamp() where team_ref=pg_temp.space(1);
select throws_ok(format('select * from public.restore_space(%L)', pg_temp.space(1)), 'P0002', 'NOT_FOUND', 'nor its owner once the erasing began');
rollback to waiting;
select ok((select ok from public.restore_space(pg_temp.space(1))), 'within the week it returns');
-- A space that comes back with a tariff opens, and 20270321100000 notes when: a new row, not a lost one.
select results_eq($$select name from pg_temp.rows_of(pg_temp.space(1)) where name not in
    ('private.space_removals.team_ref','private.space_openings.team_id','private.space_folder_commits.team_id') order by 1$$,
  $$select name from before where n=1 order by 1$$, 'with everything it had');
select is((select count(*) from public.service_space_share_resolve(repeat('1',43))), 1::bigint, 'and the link opens again');
select pg_temp.lose(pg_temp.space(1));
select is(pg_temp.turn(), 0, 'a returned space is never erased');
select ok((select ok from public.delete_space(pg_temp.space(1))), 'and can be deleted again, for a new week');
select is((select restored_at is null and purge_after > clock_timestamp()+interval '6 days' from private.space_removals where team_ref=pg_temp.space(1)),
  true, 'counted from the second deletion');
select pg_temp.lose(pg_temp.space(1));
select throws_ok(format('select * from public.restore_space(%L)', pg_temp.space(1)), 'P0002', 'NOT_FOUND', 'after the week it cannot return');

-- 4. Portions, a failure in the middle, and the next try ------------------------------------------
select is(pg_temp.portion(pg_temp.space(1), -1), 'more', 'out of time, the space waits for its next turn');
select is((select erasing_at is not null and erased_at is null and erased_rows=0 from private.space_removals where team_ref=pg_temp.space(1)), true,
  'which has begun and taken nothing yet');
savepoint slow;
-- A slow table: the portion after it takes fewer rows, so nothing is held for long.
create function pg_temp.slow() returns trigger language plpgsql as $$ begin perform pg_sleep(0.4); return old; end $$;
create trigger a_erasure_slow before delete on private.catalog_video_r2_copies for each row
  when (old.team_id is not null) execute function pg_temp.slow();
do $$ begin
  for i in 1..500 loop
    update private.space_removals set portion=2 where team_ref=pg_temp.space(1);
    perform pg_temp.portion(pg_temp.space(1), 0.5);
    exit when (select portion=1 from private.space_removals where team_ref=pg_temp.space(1));
  end loop;
end $$;
select is((select portion=1 and next_target > 1 and erased_rows > 0 and quiet_targets=0 from private.space_removals where team_ref=pg_temp.space(1)), true,
  'after a slow portion the next one is smaller, and where it stopped is written down');
drop trigger a_erasure_slow on private.catalog_video_r2_copies;
-- As if everything but the last table had been met and found empty.
update private.space_removals set next_target = (select count(*) from private.space_erasure_targets()),
  quiet_targets = (select count(*) from private.space_erasure_targets()) - 1, erased_rows = 0 where team_ref=pg_temp.space(1);
select pg_temp.portion(pg_temp.space(1), -1) as answer \gset
select ok(:'answer'='more' and (select quiet_targets > 0 and next_target > 1 from private.space_removals
  where team_ref=pg_temp.space(1)), 'a turn with no time loses nothing of it');
-- A table that took a hundred at once says nothing of the next one. And the failure before is over.
update private.space_removals set next_target = 1, quiet_targets = 1, portion = 100 where team_ref=pg_temp.space(1);
select private.note_settle_row_failure('space_erase', pg_temp.space(1), 'P0001', 'SYNTHETIC_EARLIER');
select pg_temp.portion(pg_temp.space(1), 5) as answer \gset
select ok(:'answer'='more' and (select portion <= 20 and erased_rows > 0 from private.space_removals where team_ref=pg_temp.space(1))
  and not exists (select 1 from private.settle_row_failures where scope='space_erase'), 'every table begins with a few rows, and a portion that went ends the count of failures');
-- As if a whole round had met nothing: the last step begins a new round if it fails.
update private.space_removals set next_target = 1, last_refusal = null, quiet_targets = (select count(*) from private.space_erasure_targets())
 where team_ref=pg_temp.space(1);
savepoint last_step;
create function pg_temp.keep() returns trigger language plpgsql as $$ begin raise exception 'SYNTHETIC_KEPT'; end $$;
create trigger a_erasure_keeps before delete on public.teams for each row execute function pg_temp.keep();
select pg_temp.portion(pg_temp.space(1), 0.5) as answer \gset
select ok(:'answer'='failed' and (select quiet_targets = 0 and next_target = 1 and last_refusal like 'public.teams %'
  from private.space_removals where team_ref=pg_temp.space(1)), 'after a failure of the last step the round begins anew');
rollback to last_step;
-- Somebody works with what is left: not a failure, the next turn looks again.
create function pg_temp.busy() returns trigger language plpgsql as $$ begin raise exception 'busy' using errcode='55P03'; end $$;
create trigger a_erasure_waits before delete on public.teams for each row execute function pg_temp.busy();
select pg_temp.portion(pg_temp.space(1), 0.5) as answer \gset
select ok(:'answer'='held' and not exists (select 1 from private.settle_row_failures where scope='space_erase')
  and exists (select 1 from public.teams where id=pg_temp.space(1)), 'a space somebody still holds waits without a mark against it');
select is((select held_at is not null from public.analytics_space_removals where team_id=pg_temp.space(1))::text||' '||
  coalesce(private.erase_next_portion(clock_timestamp()+interval '1 second'), 'nothing'), 'true nothing',
  'but it can be seen, and it stands aside for the others');
rollback to slow;
-- As if the last round had passed by rows somebody held and let go since: with the space they would
-- lose their keys and pictures, or stay for good where no key leads to a space.
do $$ begin
  for i in 1..5000 loop
    exit when (select quiet_targets = (select count(*) from private.space_erasure_targets()) from private.space_removals where team_ref=pg_temp.space(1));
    perform pg_temp.portion(pg_temp.space(1), 0.5);
  end loop;
end $$;
select pg_temp.passed_by(1), pg_temp.passed_by(2);
select ok((select min(n) from pg_temp.keyless(1)) > 0 and (select count(*) from pg_temp.keyless(1)) = cardinality(private.space_keyless_tables()),
  'every table without a key to the space holds a row of it');
select is(pg_temp.portion(pg_temp.space(1), 0.5), 'erased', 'the last step takes what the rounds passed by');
select is((select sum(n) from pg_temp.keyless(1))::text||' '||(select min(n) > 0 from pg_temp.keyless(2)), '0 true',
  'nothing stays behind without a key, and the neighbour keeps its own');
select is((select array_agg(name order by name) from vault.secrets where name like 'erasure-late-%'),
  array['erasure-late-permission-2','erasure-late-receipt-2','erasure-late-sign-in-2'], 'their keys leave the vault with them');
select is((select count(*) from private.catalog_image_purges where object_key='c1/c0930000-0000-4000-8000-0000000000b1'), 1::bigint,
  'and the picture of the launch is queued');
rollback to slow;
create function pg_temp.refuse() returns trigger language plpgsql as $$ begin raise exception 'SYNTHETIC_FAILURE'; end $$;
create trigger a_erasure_refuses before delete on public.team_product_catalogs for each row
  when (old.team_id is not null) execute function pg_temp.refuse();
select is(pg_temp.turn(), 0, 'a table that refuses keeps the space');
select ok((select erased_rows > 0 and erased_at is null and last_refusal like '%team_product_catalogs P0001%' from private.space_removals
  where team_ref=pg_temp.space(1)), 'what went before it stays gone, and the journal names the table');
select is((select state||' '||last_error from public.analytics_space_removals where team_id=pg_temp.space(1)), 'erasing SYNTHETIC_FAILURE',
  'an agent can read where it stands');
select is((select last_code from private.settle_row_failures where scope='space_erase' and row_id=pg_temp.space(1)), 'SYNTHETIC_FAILURE',
  'the failure is noted');
select is(private.erase_next_portion(clock_timestamp()+interval '1 second'), null, 'and the next minute leaves it alone');
drop trigger a_erasure_refuses on public.team_product_catalogs;
update private.settle_row_failures set retry_after=clock_timestamp()-interval '1 second' where scope='space_erase';
select is(pg_temp.turn(), 1, 'the retry finishes');

select is((select command from cron.job where jobname='soty-space-erasure'), 'call private.run_space_erasure()',
  'the job is one statement: only so may the procedure commit after each portion');

-- 5. What is left ---------------------------------------------------------------------------------
select is((select count(*) from public.teams where id=pg_temp.space(1)), 0::bigint, 'the space is gone');
select is((select array_agg(name order by name) from pg_temp.rows_of(pg_temp.space(1))
  where name !~ '(journal|purges|removals|removed_spaces|staging_cleanup|catalog_global_identities)\.'), null, 'with every row of it');
select is((select count(*) from public.space_objects where team_id=pg_temp.space(1))||' '||
  (select count(*) from public.space_object_purges where team_id=pg_temp.space(1))||' '||
  (select count(*) from public.space_objects where team_id=pg_temp.space(2)), '0 0 3', 'the objects of its files too, and the neighbour keeps its three');
select ok((select erased_at is not null and last_refusal is null from private.space_removals where team_ref=pg_temp.space(1)), 'the journal says when');
select is((select count(*) from private.settle_row_failures where scope='space_erase'), 0::bigint, 'and the failure is forgotten');
select is((select finished_at from private.space_storage_removed_spaces where team_ref=pg_temp.space(1)), null, 'its files are queued by their prefix');
select is((select count(*) from private.space_storage_removed_spaces where team_ref=pg_temp.space(1)), 1::bigint, 'once');
select is((select count(*) from private.catalog_video_r2_purges where team_ref=pg_temp.space(1)), 2::bigint, 'both public videos too');
select is((select count(*) from private.catalog_feed_removals where team_ref=pg_temp.space(1)), 1::bigint, 'the table Facebook read');
select is((select array_agg(object_key) from private.catalog_image_purges where scope_id=pg_temp.space(1) and reason='team_deleted'),
  array['c1/c0930000-0000-4000-8000-0000000000a1'], 'and the picture of the launch');
select is(pg_temp.turn(), 0, 'a second run finds nothing to do');
select set_eq($$select name, digest from pg_temp.rows_of(pg_temp.space(2))$$, $$select name, digest from before where n=2$$,
  'its neighbour is the same to the byte');

-- 6. Drive: keys go, a shared account stays while somebody needs it -------------------------------
update public.teams set status='archived' where id=pg_temp.space(5);
select pg_temp.as_user(3);
select ok from public.delete_space(pg_temp.space(3)) \gset
select pg_temp.lose(pg_temp.space(3));
select is(pg_temp.turn(), 1, 'a Drive space goes with its re-stitch ledger');
select is((select array_agg(name order by name) from vault.secrets where name like 'erasure-%'),
  array['erasure-google','erasure-other','erasure-receipt-other'], 'its keys leave the vault, the account of the other space stays');
select ok((with t as (select target::text as name, ordinality as n from private.space_erasure_targets() with ordinality)
  select (select n from t where name='private.team_recovery_claim_receipts') < (select n from t where name='private.team_recovery_delegations')),
  'a receipt goes with its key before the permission it came from, the way the minute''s sweep takes them');
-- One counter tells every space of an account that the account holds less now.
select set_eq($$select name, digest from pg_temp.rows_of(pg_temp.space(4)) where name !~ 'image_storage_signals'$$, $$select name, digest from before where n=4$$,
  'and that space is the same to the byte');
select is((select status from public.teams where id=pg_temp.space(5)), 'archived', 'a space archived before the week existed is left as it is');

select * from finish();
rollback;
