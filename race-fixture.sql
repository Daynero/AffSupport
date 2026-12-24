-- Synthetic, committed. Spaces: 1 R2 (goes), 2 R2 of another owner, 3 Drive (goes), 4 Drive of the same owner on the
-- same Google account, 5 archived before the week, 6 R2 of the owner of 1; 101.. small Drive spaces of owner 3.
\set ON_ERROR_STOP 1
set search_path = public, extensions;
create schema lab;
create function lab.owner(n integer) returns uuid language sql immutable as $$ select ('c0950000-0000-4000-8000-00000000000'||n)::uuid $$;
insert into auth.users(id,aud,role,email,email_confirmed_at,last_sign_in_at,raw_app_meta_data,raw_user_meta_data,created_at)
select lab.owner(n),'authenticated','authenticated','lab-'||n||'@test.invalid',now(),now(),'{}','{}',now() from generate_series(1,4) n;
insert into public.storage_r2_pilots(user_id,max_space_bytes,max_spaces) values (lab.owner(1),1000000000,10),(lab.owner(2),1000000000,10);
insert into public.admin_users(user_id) values (lab.owner(3)),(lab.owner(4));
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
create table lab.space(n integer primary key, id uuid, root uuid);
create function lab.id(p integer) returns uuid language sql stable as $$ select id from lab.space where n=p $$;
create function lab.who(n integer) returns uuid language sql immutable as $$ select lab.owner(case n when 6 then 1 else least(n,3) end) $$;
create function lab.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',p,'role','authenticated')::text, false),
         set_config('request.jwt.claim.sub', p::text, false) $$;

-- The shared picture pool.
update private.catalog_global_policy set environment='beta', media_origin='https://img.test', routing_revision='queue-r1',
  serving_revision='queue-r1', serving_verified_at=now() where singleton;
insert into private.catalog_global_images(id,environment,canonical_key,sha256,mime,size_bytes,width,height,classification,
  state,active,content_proof_revision,content_verified_at,content_expires_at)
select id,'beta','g1/'||id::text,md5(id::text)||md5(n::text),'image/jpeg',1000,800,800,
  jsonb_build_object('vocabularyVersion','catalog-clothing-v1','mode','unclassified','garment',null,'color',null,'reason','missing'),
  'ready',true,'queue-r1',now(),now()+interval '1 day' from (select gen_random_uuid() id, n from generate_series(1,60) n) g;
insert into private.catalog_global_aliases(image_id,generation,public_url,key_version,state)
select i.id,1,'https://img.test/g/'||replace(i.id::text,'-','')||'.jpg',1,'ready' from private.catalog_global_images i where i.content_proof_revision='queue-r1';

create function lab.upload(p_n integer, p_name text) returns uuid language plpgsql as $$
declare v_upload uuid; v_hash text := md5(p_name)||md5(p_n||p_name);
begin
  v_upload := (public.service_admit_space_upload(lab.who(p_n), jsonb_build_object(
    'teamId', lab.id(p_n), 'parentMaterialId', (select s.root from lab.space s where s.n=p_n), 'name', p_name||'.mp4',
    'contentType','video/mp4','bytes','400','contentId',v_hash,'sha256',null,'ingress','explorer',
    'idempotencyKey','lab-upload-'||p_n||'-'||p_name,'category','video','classificationSource','mime','fileExtension','mp4'))->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, lab.who(p_n), 'r2-upload-'||v_upload);
  perform public.service_mark_space_upload_completing(v_upload, lab.id(p_n), lab.who(p_n), v_hash, repeat('e',32)||'-1');
  return (public.service_complete_space_upload(v_upload, lab.id(p_n), lab.who(p_n),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))->>'id')::uuid;
end $$;
create function lab.catalog(p_n integer, p_i integer) returns void language plpgsql as $$
declare v_video uuid; v_used uuid; v_op uuid; v_feed uuid; v_link jsonb; v_feed_id text := md5('feed'||p_n||p_i);
begin
  v_video := lab.upload(p_n, 'clip-'||p_i); v_used := lab.upload(p_n, 'second-'||p_i);
  v_link := public.service_space_catalog_video_link(lab.id(p_n), lab.who(p_n), v_video);
  select operation_id into v_op from public.service_start_team_operation(lab.id(p_n), lab.who(p_n),'upload',
    'catalog:lab-'||p_n||'-'||p_i,'catalog:lab-'||p_n||'-'||p_i,v_video,(select s.root from lab.space s where s.n=p_n),'catalog '||p_n||' '||p_i,now()+interval '1 hour',null);
  v_feed := (public.service_commit_space_catalog_feed(v_op,lab.who(p_n),'catalog '||p_n||' '||p_i,1024)->>'materialId')::uuid;
  perform public.service_link_space_catalog_feed(lab.id(p_n),v_video,v_feed,null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n,'productCount',3,'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||v_feed_id||'.csv',
      'videoLink',v_link->>'url','settingsSnapshot','{}'::jsonb,'createdBy',lab.who(p_n),'variant',1,'feedId',v_feed_id,'feedBytes',1024),lab.who(p_n));
  perform public.service_space_catalog_video_link(lab.id(p_n), lab.who(p_n), v_used);
  perform private.space_catalog_use_copy(v_feed, lab.id(p_n), v_used, true);
  update private.catalog_video_r2_copies set state='ready', ready_at=now() where team_id=lab.id(p_n) and state<>'ready';
  insert into private.launch_creative_images(id,team_id,material_id,source_version,source_checksum,object_key,mime,size_bytes,state,attempt_id,url)
    values (gen_random_uuid(),lab.id(p_n),v_used,'1',repeat('d',32),'c1/'||v_feed_id::uuid,'image/png',50,'ready',gen_random_uuid(),'https://images.test/c1/'||v_feed_id::uuid);
  insert into public.space_share_links(team_id,material_id,token) values (lab.id(p_n),v_video,left(v_feed_id||md5(v_feed_id),43));
end $$;
create function lab.build(p_n integer, p_files integer, p_catalogs integer) returns void language plpgsql as $$
declare v jsonb; v_folder uuid;
begin
  v := public.service_create_r2_space(lab.who(p_n), 'Lab '||p_n, 'lab-space-key-000'||p_n);
  insert into lab.space values (p_n, (v->>'teamId')::uuid, (v->>'rootMaterialId')::uuid);
  for i in 1..p_files loop perform lab.upload(p_n, 'file-'||i); end loop;
  insert into public.team_materials(team_id,name,kind,parent_folder_id)
    values (lab.id(p_n),'Old','folder',(select s.root::text from lab.space s where s.n=p_n)) returning id into v_folder;
  update public.team_materials set parent_folder_id=v_folder::text where team_id=lab.id(p_n) and name like 'file-_.mp4';
  update public.team_materials set lifecycle='trashed', trashed_at=now() where id=v_folder;
  for i in 1..p_catalogs loop perform lab.catalog(p_n, i); end loop;
  insert into private.catalog_global_pilot_teams(team_id) values (lab.id(p_n)) on conflict do nothing;
  perform public.service_catalog_global_allocate(lab.who(p_n),lab.id(p_n),gen_random_uuid(),gen_random_uuid(),20,
    private.catalog_global_epoch(lab.id(p_n)),'create','[]'::jsonb);
end $$;
select lab.build(1,:files,20), lab.build(2,40,5), lab.build(6,20,3);

-- Drive.
create function lab.drive(p_n integer, p_files integer, p_status text default 'active') returns void language plpgsql as $$
declare t uuid := gen_random_uuid(); c uuid := gen_random_uuid();
begin
  insert into lab.space values (p_n,t,null);
  insert into public.teams(id,name,owner_id) values (t,'Lab drive '||p_n,lab.owner(3));
  insert into public.team_members(team_id,user_id,base_role) values (t,lab.owner(3),'admin');
  insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at)
    values (c,t,'c0950000-0000-4000-8000-000000000021','root-'||p_n,'Root','my_drive','connected',now());
  insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum,drive_version)
    select t,c,'video-'||p_n||'-'||i,'root-'||p_n,'Clip '||i||'.mp4','file','video','video/mp4',4,md5(p_n||'-'||i),'1' from generate_series(1,p_files) i;
  insert into public.team_operations(team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce,finished_at)
    select t,lab.owner(3),'download','succeeded',m.id,'lab-op-'||m.id,'lab:'||m.id,now() from public.team_materials m where m.team_id=t;
  if p_status<>'active' then update public.teams set status=p_status where id=t; end if;
end $$;
select vault.create_secret('synthetic','lab-google') as google \gset
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope)
values ('c0950000-0000-4000-8000-000000000021',lab.owner(3),'lab','lab-3@test.invalid',:'google','https://www.googleapis.com/auth/drive.file');
select lab.drive(3,:files), lab.drive(4,60);
select lab.drive(5,3,'archived');
select lab.drive(100+i,5) from generate_series(1,:small) i;

-- Computers with their permissions, keys and receipts; the receipts turn an hour old one after another.
create function lab.machines(p_n integer, p_count integer, p_receipts integer) returns void language sql as $$
  insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash,rotation_secret_id,rotation_replay_until)
  select lab.id(p_n),lab.who(p_n),gen_random_uuid(),sha256(gen_random_uuid()::text::bytea),
    vault.create_secret('synthetic','lab-rotation-'||p_n||'-'||i),now()+random()*interval '15 minutes' from generate_series(1,p_count) i;
  insert into private.team_recovery_claim_receipts(delegation_id,request_id,state,response_secret_id,created_at)
  select d.id,gen_random_uuid(),'confirmed',vault.create_secret('synthetic','lab-receipt-'||d.id||'-'||i),now()-interval '1 hour'+random()*interval '12 minutes'
    from private.team_recovery_delegations d, generate_series(1,p_receipts) i where d.team_id=lab.id(p_n);
$$;
select lab.machines(1,60,20), lab.machines(3,60,20), lab.machines(2,20,20), lab.machines(4,20,20);

-- Money.
insert into public.referral_codes(user_id,code) values (lab.owner(2),'PAYTEST2');
insert into public.referral_attributions(referred_id,referrer_id,code) values (lab.owner(3),lab.owner(2),'PAYTEST2');
insert into public.space_tariffs(id,owner_email,owner_id,team_id,plan_code,ends_on,revoked_at) values
 ('c0950000-0000-4000-8000-0000000000b1','lab-3@test.invalid',lab.owner(3),lab.id(3),'solo',current_date+30,null),
 ('c0950000-0000-4000-8000-0000000000b2','lab-3@test.invalid',lab.owner(3),lab.id(3),'solo',current_date-30,now()-interval '30 days'),
 ('c0950000-0000-4000-8000-0000000000b3','lab-3@test.invalid',lab.owner(3),lab.id(4),'solo',current_date+30,null),
 ('c0950000-0000-4000-8000-0000000000b4','lab-1@test.invalid',lab.owner(1),lab.id(1),'solo',current_date+30,null),
 ('c0950000-0000-4000-8000-0000000000b5','lab-2@test.invalid',lab.owner(2),lab.id(2),'solo',current_date+30,null);
insert into public.space_tariff_events(tariff_id,team_id,actor_id,kind,after)
select id,team_id,owner_id,'granted','{}' from public.space_tariffs where id::text like 'c0950000%';
select lab.as_user(lab.owner(4));
select public.admin_record_tariff_payment(id,20,private.kyiv_today()-5,'lab') is not null as paid from public.space_tariffs where id::text like 'c0950000%b1' or id::text like 'c0950000%b4';
insert into public.promo_codes(id,code,plan_code,days,max_redemptions) values ('c0950000-0000-4000-8000-0000000000c1','LABCODE1','solo',30,5);
insert into public.promo_redemptions(code_id,user_id,plan_code,days,outcome,tariff_id)
values ('c0950000-0000-4000-8000-0000000000c1',lab.owner(3),'solo',30,'granted','c0950000-0000-4000-8000-0000000000b1');
insert into private.ai_credit_grants(user_id,daily_grant) values (lab.owner(1),40),(lab.owner(3),40);
insert into private.ai_credit_bonuses(user_id,amount,note) values (lab.owner(1),50,'lab'),(lab.owner(3),50,'lab');
insert into private.ai_credit_ledger(user_id,op_key,kind,kyiv_day,feature,amount,price_version)
select u,'transcript_translation:lab-'||u,'debit',private.kyiv_today(),'transcript_translation',2,'v1' from unnest(array[lab.owner(1),lab.owner(3)]) u;
insert into private.guest_spaces(user_id,team_id) values (lab.owner(3),lab.id(3)) on conflict (user_id) do update set team_id=excluded.team_id;

-- Rows of the tables no key leads from to a space, and of those whose rows alone name a key or a picture.
create function lab.keyless(p_n integer, p_rows integer) returns void language plpgsql as $$
declare t uuid := lab.id(p_n); a uuid := lab.who(p_n); k uuid;
begin
  set local session_replication_role = replica;
  for i in 1..p_rows loop
    k := gen_random_uuid();
    insert into private.catalog_settings_journal(team_id,catalog_material_id,actor_kind,source,baseline_kind,transaction_id,after_state)
      values (t,k,'system_unknown','baseline','first_observation',p_n*1000+i,'{}');
    insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt) values (k,t,a,'{}','{}');
    insert into private.catalog_restitch_operations(operation_id,catalog_material_id,team_id) values (k,k,t);
    insert into private.launch_video_absence_observations(operation_id,team_id) values (k,t);
    insert into private.restitch_tail_tickets(token_hash,video_id,actor_id,team_id,expires_at,uses_left,max_range_bytes)
      values (sha256(k::text::bytea),k,a,t,now()+interval '3 hours',1,1);
    insert into private.restitch_tail_copy_demand(shape_key,actor_id,hour,team_id) values ('1080x1920@30/1:8:cover:r'||p_n,a,date_trunc('hour',now())-i*interval '1 hour',t);
    insert into private.drive_oauth_transactions(state_hash,team_id,actor_id,pkce_verifier_secret_id,request_origin,expires_at)
      values (sha256(k::text::bytea),t,a,vault.create_secret('synthetic','lab-sign-in-'||p_n||'-'||i),'https://soty.test',now()+interval '3 hours');
  end loop;
  set local session_replication_role = origin;
end $$;
select lab.keyless(1,20), lab.keyless(3,20), lab.keyless(2,3), lab.keyless(4,3);
create function lab.keyless_tables() returns text[] language sql immutable as $$ select array['private.catalog_settings_journal','private.catalog_publication_commands',
  'private.catalog_restitch_operations','private.launch_video_absence_observations','private.restitch_tail_tickets','private.restitch_tail_copy_demand'] $$;
create function lab.keyless_left(p_n integer) returns text language plpgsql as $$
declare t text; n integer; said text := '';
begin
  foreach t in array lab.keyless_tables() loop
    execute format('select count(*) from %s where team_id=$1', t) into n using lab.id(p_n); said := said||' '||n;
  end loop;
  return said;
end $$;
-- Somebody holds one such row for three seconds: longer than a whole empty round takes.
create function lab.hold(p_n integer) returns text language plpgsql as $$
declare t text; n integer;
begin
  for t in select x from unnest(lab.keyless_tables()||array['private.drive_oauth_transactions','private.launch_creative_images']) x order by random() loop
    execute format('select 1 from (select 1 from %s where team_id=$1 limit 1 for update skip locked) x', t) using lab.id(p_n);
    get diagnostics n = row_count;
    if n > 0 then perform pg_sleep(3); return t; end if;
  end loop;
  return 'none';
end $$;

create table lab.secret as
  select s.n, o.pkce_verifier_secret_id as id from private.drive_oauth_transactions o join lab.space s on s.id=o.team_id union all
  select s.n, d.rotation_secret_id as id from private.team_recovery_delegations d join lab.space s on s.id=d.team_id
  union all select s.n, r.response_secret_id from private.team_recovery_claim_receipts r join private.team_recovery_delegations d on d.id=r.delegation_id join lab.space s on s.id=d.team_id;

-- What the owner, the computers, a late worker and a careless one do; each call is one transaction.
create function lab.lose(p_n integer) returns void language sql as $$
  update private.space_removals set removed_at=removed_at-interval '8 days', purge_after=purge_after-interval '8 days' where team_ref=lab.id(p_n) $$;
create function lab.computer(p_n integer) returns text language plpgsql as $$
declare d private.team_recovery_delegations; r text; c text; q uuid := gen_random_uuid();
begin
  select * into d from private.team_recovery_delegations where team_id=lab.id(p_n) and revoked_at is null order by random() limit 1;
  if d.id is null then -- Its permission is taken back: it knocks with the old one.
    select * into d from private.team_recovery_delegations where team_id=lab.id(p_n) order by random() limit 1;
    if d.id is null then return 'none'; end if;
    perform public.service_team_recovery('probe',d.refresh_hash,'{"protocolVersion":2}');
    return 'let in';
  end if;
  update private.team_recovery_delegations set last_rotation_at=now()-interval '5 minutes', last_claim_at=null where id=d.id returning * into d;
  r := translate(encode(extensions.gen_random_bytes(32),'base64'),E'+/=\n','-_'); c := translate(encode(extensions.gen_random_bytes(32),'base64'),E'+/=\n','-_');
  perform public.service_team_recovery('rotate',d.refresh_hash,jsonb_build_object('protocolVersion',2,'rotationId',gen_random_uuid(),'refresh',r,'claim',c,
    'refreshHash','\x'||encode(sha256(r::bytea),'hex'),'claimHash','\x'||encode(sha256(c::bytea),'hex')));
  perform private.service_team_recovery_core('claim',sha256(c::bytea),jsonb_build_object('requestId',q));
  perform private.service_team_recovery_core('register_claim',sha256(c::bytea),jsonb_build_object('requestId',q,
    'response','{"job":null,"operationCredential":null,"lab":true}'::jsonb));
  return 'rotated';
end $$;
create function lab.late(p_n integer) returns text language plpgsql as $$
begin
  if lab.id(p_n) is null or not exists(select 1 from public.teams where id=lab.id(p_n)) then return 'gone'; end if;
  insert into public.team_operations(team_id,actor_id,kind,state,idempotency_key,request_nonce,finished_at)
    values (lab.id(p_n),lab.who(p_n),'download','succeeded','late-'||gen_random_uuid(),'late:'||gen_random_uuid(),now());
  perform pg_sleep(0.3);
  return 'late';
end $$;
-- Two rows of a space in whatever order: the worst neighbour in the queue for locks.
create function lab.tangle(p_n integer) returns text language plpgsql as $$
declare t record; said text := ''; n integer;
begin
  for t in select target, predicate from private.space_erasure_targets() order by random() limit 60 loop
    execute format('select 1 from (select ctid from %s t where %s limit 1 for update) x', t.target, t.predicate) using lab.id(p_n);
    get diagnostics n = row_count;
    if n > 0 then said := said||' '||t.target; perform pg_sleep(0.1); end if;
  end loop;
  return said;
end $$;
create function lab.drive_work(p_n integer) returns void language plpgsql as $$
declare m uuid;
begin
  update public.team_materials set name='Clip '||md5(random()::text)||'.mp4' where id=(select id from public.team_materials where team_id=lab.id(p_n) order by random() limit 1) returning id into m;
  insert into public.team_operations(team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce,finished_at)
    values (lab.id(p_n),lab.who(p_n),'download','succeeded',m,'work-'||gen_random_uuid(),'work:'||gen_random_uuid(),now());
end $$;
create function lab.r2_work(p_n integer) returns void language plpgsql as $$
declare m uuid := lab.upload(p_n,'work-'||gen_random_uuid());
begin
  insert into public.space_share_links(team_id,material_id,token) values (lab.id(p_n),m,left(md5(m::text)||md5('t'||m::text),43));
  update public.team_materials set lifecycle='trashed', trashed_at=now()-interval '9 days' where id=(select id from public.team_materials
    where team_id=lab.id(p_n) and lifecycle='active' and name like 'work-%' order by random() limit 1);
end $$;
-- The owner takes a small space back just as its week ends.
create table lab.back(at timestamptz default clock_timestamp(), n integer, answer text);
create function lab.return_one() returns text language plpgsql as $$
declare v_n integer; said text;
begin
  select s.n into v_n from private.space_removals r join lab.space s on s.id=r.team_ref where s.n>100 and r.restored_at is null and r.erased_at is null
    and r.purge_after between clock_timestamp()-interval '30 milliseconds' and clock_timestamp()+interval '120 milliseconds'
    and not exists (select 1 from lab.back b where b.n=s.n) and s.n % 4 > 0 order by r.purge_after limit 1;
  if v_n is null then perform pg_sleep(0.01); return null; end if;
  begin select 'open '||x.ok into said from public.restore_space(lab.id(v_n)) x; exception when no_data_found or sqlstate 'P0002' then said := 'late'; end;
  insert into lab.back(n,answer) values (v_n,said);
  return said;
end $$;
