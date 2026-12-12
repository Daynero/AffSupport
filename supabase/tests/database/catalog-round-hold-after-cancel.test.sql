begin;
select plan(7);

-- Production 2026-11-30: a cancelled round left the catalog's publication 'held', and every later
-- round copied it, so its videos were never published and the round never closed.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0742000-0000-4000-8000-000000000001','authenticated','authenticated','hold-after-cancel@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0742000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0742000-0000-4000-8000-000000000011','Hold after cancel','c0742000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c0742000-0000-4000-8000-000000000021','c0742000-0000-4000-8000-000000000001','hold-after-cancel','hold-after-cancel@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c0742000-0000-4000-8000-000000000031','c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000021','hold-root','Root','my_drive','connected',now());
insert into public.team_catalog_updaters(team_id) values('c0742000-0000-4000-8000-000000000011') on conflict (team_id) do nothing;
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash) values
 ('c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001','c0742000-0000-4000-8000-000000000041',decode(repeat('ab',32),'hex'));

create function pg_temp.catalog(p_name text) returns uuid language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,'c0742000-0000-4000-8000-000000000011',video,'https://offer.example.invalid/',4,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 update public.team_catalog_update_profiles set restitch=true,video_variant_count=2 where catalog_material_id=sheet;
 return sheet;
end $$;
create function pg_temp.open_round(p_catalog uuid) returns uuid language plpgsql as $$
declare attempt uuid;
begin
 insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at)
  values(p_catalog,'c0742000-0000-4000-8000-000000000011',clock_timestamp(),clock_timestamp()-interval '1 minute')
  on conflict (catalog_material_id) do update set round_due_at=excluded.round_due_at,next_attempt_at=excluded.next_attempt_at,lease_owner=null,lease_expires_at=null;
 select a.attempt_id into attempt from public.team_catalog_update_attempts a where a.catalog_material_id=p_catalog and a.result='running' order by a.started_at desc limit 1;
 return attempt;
end $$;
create function pg_temp.adopt(p_catalog uuid,p_attempt uuid) returns jsonb language sql as $$
 select public.service_resume_catalog_updater_variants('c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001',p_catalog,p_attempt);
$$;
-- The policy as a publication command left it: 'held', its job bound to p_command.
create function pg_temp.hold(p_catalog uuid,p_command uuid) returns void language plpgsql as $$
declare target uuid;video uuid;
begin
 select video_material_id into video from public.team_product_catalogs where material_id=p_catalog;
 insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version)
  values('c0742000-0000-4000-8000-000000000011','source',video,'1') returning id into target;
 insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt)
  values(p_command,'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001','{}','{}');
 insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id)
  values(p_catalog,'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001',1,'held',target);
 insert into private.catalog_video_publication_jobs(catalog_material_id,team_id,actor_id,revision,command_id,target_id,state)
  values(p_catalog,'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001',1,p_command,target,'held');
end $$;
create function pg_temp.cancel_round(p_catalog uuid,p_attempt uuid) returns void language plpgsql as $$
begin
 update private.catalog_updater_variant_requests set canceled_at=clock_timestamp() where request_id=p_attempt;
 update public.team_catalog_update_attempts set result='cancelled',ended_at=clock_timestamp() where attempt_id=p_attempt;
 update public.team_catalog_updater_items set round_due_at=null,lease_owner=null,lease_expires_at=null,next_attempt_at=clock_timestamp() where catalog_material_id=p_catalog;
end $$;
create function pg_temp.mode(p_attempt uuid) returns text language sql as $$
 select publication_mode from private.catalog_updater_variant_requests where request_id=p_attempt;
$$;

-- 1. A round after a cancelled one publishes its videos.
create temporary table c as select pg_temp.catalog('cancelled') id;
create temporary table a1 as select pg_temp.open_round((select id from c)) id;
select pg_temp.adopt((select id from c),(select id from a1));
select is(pg_temp.mode((select id from a1)),'immediate','a round with no hold publishes at once');
select pg_temp.cancel_round((select id from c),(select id from a1));
select pg_temp.hold((select id from c),(select publication_cancel_id from private.catalog_updater_variant_requests where request_id=(select id from a1)));
create temporary table a2 as select pg_temp.open_round((select id from c)) id;
select pg_temp.adopt((select id from c),(select id from a2));
select is(pg_temp.mode((select id from a2)),'immediate','the next round does not copy the hold its cancelled predecessor left');
select is((select mode from private.catalog_video_publication_policies where catalog_material_id=(select id from c)),'held','(the cancelled set itself stays held)');

-- 2. A hold the person chose stays.
create temporary table u as select pg_temp.catalog('chosen') id;
select pg_temp.hold((select id from u),gen_random_uuid());
create temporary table b1 as select pg_temp.open_round((select id from u)) id;
-- 20261231934000: such a round is not re-stitched — its videos would never be published. It keeps
-- the previous video and the person's hold stays as it is (no request copies or overwrites it).
select is(pg_temp.adopt((select id from u),(select id from b1))->>'failureCode','PUBLICATION_HELD','a round under a hold chosen in the publication dialog does not re-stitch');
select ok((select mode from private.catalog_video_publication_policies where catalog_material_id=(select id from u))='held'
 and not exists(select 1 from private.catalog_updater_variant_requests q where q.attempt_id=(select id from b1)),'a hold chosen in the publication dialog is kept');

-- 3. A hold left by cancelling the catalog's first videos (production 2026-12-04) does not hold
--    the update the person runs next.
create temporary table f as select pg_temp.catalog('firstvideos') id;
create temporary table fc as select gen_random_uuid() id;
select pg_temp.hold((select id from f),(select id from fc));
insert into private.catalog_initial_video_cancellations(request_id,team_id,actor_id,request_key,receipt)
 values((select id from fc),'c0742000-0000-4000-8000-000000000011','c0742000-0000-4000-8000-000000000001','product-catalog:first-videos','{}');
create temporary table f1 as select pg_temp.open_round((select id from f)) id;
select pg_temp.adopt((select id from f),(select id from f1));
select is(pg_temp.mode((select id from f1)),'immediate','a round after the first videos were cancelled publishes its own');

-- 4. The manual run reads the same rule.
select ok(pg_get_functiondef('public.service_accept_catalog_updater_variants(uuid,uuid,uuid,uuid,integer,bigint,uuid)'::regprocedure)
 like '%private.catalog_round_publication_mode(p_catalog,policy_snapshot.mode)%','the manual run takes its mode through the same rule');

select * from finish();
rollback;
