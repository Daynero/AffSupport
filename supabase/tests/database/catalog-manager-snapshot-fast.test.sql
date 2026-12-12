begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(24);

-- 20261231710000 (production 2026-12-08, BenGAN, 461 catalogs): «Менеджер каталогів» timed out.
-- The snapshot and the profile list are made cheaper; every answer must stay exactly as it was.
-- Production's bodies before the migration are kept below under other names, and both are asked
-- the same questions.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05317000-0000-4000-8000-000000000001','authenticated','authenticated','snapshot-fast-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05317000-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05317000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.k(p_n integer) returns uuid language sql as $$ select (value#>>'{}')::uuid from seen where label='k'||p_n $$;
create function pg_temp.upload(p_key text, p_content text, p_name text)
returns uuid language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', pg_temp.root(), 'name', p_name,
    'contentType', 'video/mp4', 'bytes', '300', 'contentId', p_content, 'sha256', null,
    'ingress', 'explorer', 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return (public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))->>'id')::uuid;
end $$;
-- A feed catalog of the space's source video (as a Launch makes it).
create function pg_temp.make_catalog(p_n integer) returns uuid language plpgsql as $$
declare v_op uuid; v_feed jsonb; v_id text := lpad(to_hex(p_n), 32, '9');
begin
  select op.operation_id into v_op from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'upload',
    'catalog:snapshot-fast-'||p_n, 'catalog:snapshot-fast-'||p_n, (pg_temp.v('source')#>>'{}')::uuid, pg_temp.root(),
    'Fast '||p_n||'_catalog', now()+interval '1 hour', null) op;
  v_feed := public.service_commit_space_catalog_feed(v_op, pg_temp.owner(), 'Fast '||p_n||'_catalog', 1024);
  perform public.service_link_space_catalog_feed(pg_temp.team(), (pg_temp.v('source')#>>'{}')::uuid,
    (v_feed->>'materialId')::uuid, null,
    jsonb_build_object('sourceLink','https://offer.test/?s='||p_n,'productCount',3,
      'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||v_id||'.csv',
      'videoLink',pg_temp.v('sourcelink')->>'url','settingsSnapshot','{}'::jsonb,
      'createdBy',pg_temp.owner(),'variant',p_n,'feedId',v_id,'feedBytes',1024), pg_temp.owner());
  return (v_feed->>'materialId')::uuid;
end $$;
-- A re-stitched spare for a catalog (its own uploaded video).
create function pg_temp.spare(p_catalog uuid, p_n integer) returns uuid language plpgsql as $$
declare v_material uuid := pg_temp.upload('snapshot-fast-spare-'||p_n, repeat(to_hex(p_n), 64), 'Spare '||p_n||'.mp4');
begin
  insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
   values (v_material, p_catalog, pg_temp.team(), 'spare', 'r2:'||v_material, 'https://videos.test/spare-'||p_n||'.mp4');
  return v_material;
end $$;
create function pg_temp.profile(p_catalog uuid) returns jsonb language sql as $$
  select to_jsonb(p) from public.list_team_catalog_update_profiles(pg_temp.team()) p where p.catalog_material_id=p_catalog $$;

-- Production's bodies before 20261231710000 (pg_get_functiondef, 2026-12-08), under other names.
CREATE OR REPLACE FUNCTION pg_temp.profiles_before_1231710(p_team uuid)
 RETURNS TABLE(catalog_material_id uuid, refresh_images boolean, refresh_texts boolean, grow_products boolean, random_link_variation boolean, restitch boolean, version bigint, updated_at timestamp with time zone, last_error_at timestamp with time zone, restitch_status text, restitch_blocked_code text, reconciliation_required boolean, last_result text, latest_attempt_at timestamp with time zone, last_successful_at timestamp with time zone, schedule jsonb, video_variant_count integer, creative_kind text, creatives jsonb, grow_count integer, change_ids boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return query
    select profile.catalog_material_id, profile.refresh_images, profile.refresh_texts,
           profile.grow_products, profile.random_link_variation, profile.restitch,
           profile.version, profile.updated_at, catalog.last_update_error_at,
           case when private.catalog_has_linkable_spare(profile.catalog_material_id) then 'ready'
           -- 20261230900000: an R2 spare whose public copy is still being made.
           when private.catalog_has_usable_spare(profile.catalog_material_id) then 'preparing'
           when exists (
             select 1 from private.catalog_restitch_jobs as job
             where job.catalog_material_id = profile.catalog_material_id and job.state = 'leased' and job.lease_expires_at > clock_timestamp()
           ) then 'preparing'
           when exists (
             select 1 from private.catalog_restitch_jobs as job
             where job.catalog_material_id = profile.catalog_material_id
               and private.catalog_restitch_visible_error(profile.catalog_material_id) is not null
           ) then 'blocked'
           else 'waiting' end,
           private.catalog_restitch_visible_error(profile.catalog_material_id), (coalesce(item.reconciliation_required, false) or exists (
             select 1 from private.catalog_update_reconciliations pending
             where pending.catalog_material_id=profile.catalog_material_id)),
           latest.result, latest.started_at,
           (select max(attempt.delivery_verified_at)
              from public.team_catalog_update_attempts as attempt
             where attempt.catalog_material_id = profile.catalog_material_id
               and attempt.team_id = p_team
               and attempt.result = 'success'
               and attempt.delivery_verified_at is not null), profile.schedule,profile.video_variant_count,
           case when catalog.settings_snapshot->>'_catalogCreativeKind' in ('video','image') then catalog.settings_snapshot->>'_catalogCreativeKind' end,
           case when jsonb_typeof(catalog.settings_snapshot->'_catalogCreatives') = 'array' then
             (select coalesce(jsonb_agg(jsonb_build_object('alias', c.value->'alias', 'kind', c.value->'kind') order by c.ordinality), '[]'::jsonb)
                from jsonb_array_elements(catalog.settings_snapshot->'_catalogCreatives') with ordinality c) end,
           profile.grow_count::integer, profile.change_ids
    from public.team_catalog_update_profiles as profile
    join public.team_product_catalogs as catalog
      on catalog.material_id = profile.catalog_material_id
    join private.live_product_catalogs(p_team) as live
      on live.catalog_material_id = profile.catalog_material_id
    left join public.team_catalog_updater_items as item
      on item.catalog_material_id = profile.catalog_material_id
    left join lateral (
      select attempt.result, attempt.started_at
        from public.team_catalog_update_attempts as attempt
       where attempt.catalog_material_id = profile.catalog_material_id
         and attempt.team_id = p_team
       order by attempt.started_at desc, attempt.attempt_id desc
       limit 1
    ) as latest on true
    where profile.team_id = p_team;
end;
$function$;

CREATE OR REPLACE FUNCTION pg_temp.snapshot_before_1231710(p_team uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare identities jsonb;
begin
 if auth.uid() is null or private.can(p_team,'view',auth.uid()) is not true then raise exception 'PERMISSION_DENIED' using errcode='42501';end if;
 identities:=coalesce(public.list_team_catalog_progress_identity(p_team),'{}'::jsonb);
 return jsonb_build_object(
  'observed_at',statement_timestamp(),
  'catalogs',coalesce((select jsonb_agg(to_jsonb(c)||coalesce(identities->(c.catalog_id::text),'{}'::jsonb)
     ||jsonb_build_object('video_generation',g.vg,'video_publication',private.catalog_registry_video_publication(p_team,c.catalog_id))
     -- 072 П5: sign of life, retry time, the catalog's Drive folder.
     ||private.catalog_manager_runtime(p_team,c.catalog_id,(g.vg->>'setId')::uuid))
   from public.list_team_product_catalogs(p_team)c
   cross join lateral (select private.catalog_registry_video_generation(p_team,c.catalog_id) vg) g),'[]'::jsonb),
  'profiles',coalesce((select jsonb_agg(to_jsonb(p)) from pg_temp.profiles_before_1231710(p_team)p),'[]'::jsonb));
end;$function$;

-- The snapshot as an order-free value: catalogs by id, profiles by catalog, the clock and
-- executor_seen_at (clock_timestamp() while a copy runs, 20261230610000) left out.
create function pg_temp.norm_1231710(p jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'catalogs', (select coalesce(jsonb_agg(x - 'executor_seen_at' order by x->>'catalog_id'), '[]') from jsonb_array_elements(p->'catalogs') x),
    'profiles', (select coalesce(jsonb_agg(x - 'executor_seen_at' order by x->>'catalog_material_id'), '[]') from jsonb_array_elements(p->'profiles') x)) $$;
-- Production's snapshot (before 20261231710000) and the new one, for every space and one member who
-- may view it; an error counts as an answer too.
create function pg_temp.compare_1231710() returns text language plpgsql as $$
declare t record; claims text := current_setting('request.jwt.claims', true); bad text := '';
  o jsonb; n jsonb; teams integer := 0; cats integer := 0; profs integer := 0;
begin
  for t in select distinct on (m.team_id) m.team_id, m.user_id from public.team_members m
            where m.removed_at is null and private.can(m.team_id, 'view', m.user_id) is true
            order by m.team_id, m.user_id loop
    perform set_config('request.jwt.claims', json_build_object('sub', t.user_id, 'role', 'authenticated')::text, true);
    begin o := pg_temp.norm_1231710(pg_temp.snapshot_before_1231710(t.team_id));
    exception when others then o := jsonb_build_object('error', sqlerrm); end;
    begin n := pg_temp.norm_1231710(public.list_team_catalog_manager_snapshot(t.team_id));
    exception when others then n := jsonb_build_object('error', sqlerrm); end;
    teams := teams + 1;
    cats := cats + coalesce(jsonb_array_length(n->'catalogs'), 0);
    profs := profs + coalesce(jsonb_array_length(n->'profiles'), 0);
    if o is distinct from n then bad := bad || t.team_id::text || ' '; end if;
  end loop;
  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
  return format('teams=%s catalogs=%s profiles=%s differing=[%s]', teams, cats, profs, trim(bad));
end $$;

-- The space, its source video and six catalogs --------------------------------------------------
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Snapshot space','snapshot-fast-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', to_jsonb(pg_temp.upload('snapshot-fast-source', repeat('a',64), 'VN 7.mp4'));
insert into seen select 'sourcelink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')#>>'{}')::uuid);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=(pg_temp.v('source')#>>'{}')::uuid;
insert into seen select 'k'||n, to_jsonb(pg_temp.make_catalog(n)) from generate_series(1,6) n;

-- 1: two creatives, a settings snapshot large enough to be stored apart; a spare whose copy is made.
update public.team_product_catalogs set settings_snapshot = jsonb_build_object(
  '_catalogCreativeKind','video',
  '_catalogCreatives', jsonb_build_array(jsonb_build_object('alias','A','kind','video','extra',1), jsonb_build_object('alias','B','kind','image')),
  'rows', (select jsonb_agg(md5(i::text)) from generate_series(1,4000) i))
 where material_id=pg_temp.k(1);
insert into seen select 'spare1', to_jsonb(pg_temp.spare(pg_temp.k(1),1));
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('spare1')#>>'{}')::uuid);
-- 2: pictures; a spare whose copy is ready.
update public.team_product_catalogs set settings_snapshot = '{"_catalogCreativeKind":"image"}' where material_id=pg_temp.k(2);
insert into seen select 'spare2', to_jsonb(pg_temp.spare(pg_temp.k(2),2));
select public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('spare2')#>>'{}')::uuid);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=(pg_temp.v('spare2')#>>'{}')::uuid;
-- 3: an unknown kind, creatives that are no list; a spare without a copy, and a job being worked.
update public.team_product_catalogs set settings_snapshot = '{"_catalogCreativeKind":"gif","_catalogCreatives":{"alias":"A"}}' where material_id=pg_temp.k(3);
select pg_temp.spare(pg_temp.k(3),3);
insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state,lease_owner,lease_token_hash,lease_expires_at)
 values (pg_temp.k(3),pg_temp.team(),'leased',pg_temp.owner(),decode(repeat('ab',32),'hex'),now()+interval '1 hour');
-- 4: a job that failed visibly.
update public.team_product_catalogs set settings_snapshot = '{"_catalogCreatives":null}' where material_id=pg_temp.k(4);
insert into private.catalog_restitch_jobs(catalog_material_id,team_id,last_error_code) values (pg_temp.k(4),pg_temp.team(),'DRIVE_STORAGE_FULL');
-- 5: nothing at all. 6: a spare kept in a Drive folder (the copy row's material has a connection).
insert into seen select 'spare6', to_jsonb(pg_temp.spare(pg_temp.k(6),6));
set local session_replication_role = replica;
update public.team_materials set connection_id='05317000-0000-4000-8000-0000000000d1', drive_file_id='drive-spare-6', space_object_id=null
 where id=(pg_temp.v('spare6')#>>'{}')::uuid;
set local session_replication_role = origin;


-- 1. The contract -------------------------------------------------------------------------------
select is((select prorows from pg_proc where oid='private.catalog_round_sets(uuid)'::regprocedure), 2::real,
 'the rounds'' sets are planned for 2 rows, not 1000');
select is(pg_get_function_result('public.list_team_catalog_update_profiles(uuid)'::regprocedure),
 pg_get_function_result('pg_temp.profiles_before_1231710(uuid)'::regprocedure), 'the profile rows keep their columns');
select is(pg_get_function_result('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure), 'jsonb', 'the snapshot is still one value');
select ok(has_function_privilege('authenticated','public.list_team_catalog_manager_snapshot(uuid)','execute')
   and has_function_privilege('authenticated','public.list_team_catalog_update_profiles(uuid)','execute')
   and not has_function_privilege('anon','public.list_team_catalog_manager_snapshot(uuid)','execute')
   and not has_function_privilege('anon','public.list_team_catalog_update_profiles(uuid)','execute'),
 'who may call them is unchanged');
select ok(strpos(pg_get_functiondef('public.list_team_catalog_update_profiles(uuid)'::regprocedure), 'catalog.settings_snapshot->') = 0
   and strpos(pg_get_functiondef('public.list_team_catalog_update_profiles(uuid)'::regprocedure), 'jsonb_to_record(catalog.settings_snapshot)') > 0,
 'the profiles read the settings snapshot once');
select ok(strpos(pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure), 'offset 0 /* 20261231710000') > 0,
 'the snapshot asks for the video generation once a catalog');
select ok(to_regprocedure('private.patch_function_1231710(regprocedure,text[],text[])') is null, 'the patch helper is gone');

-- 2. The answers, catalog by catalog -------------------------------------------------------------
select is(pg_temp.profile(pg_temp.k(1))->>'restitch_status', 'preparing', 'a spare whose copy is made: preparing');
select is(pg_temp.profile(pg_temp.k(1))->>'creative_kind', 'video', 'the creative kind is read');
select is(pg_temp.profile(pg_temp.k(1))->'creatives', '[{"kind":"video","alias":"A"},{"kind":"image","alias":"B"}]'::jsonb,
 'the creatives keep alias and kind only, in order');
select is(pg_temp.profile(pg_temp.k(2))->>'restitch_status', 'ready', 'a spare whose copy is ready: ready');
select is(pg_temp.profile(pg_temp.k(2))->>'creative_kind', 'image', 'pictures');
select is(pg_temp.profile(pg_temp.k(3))->>'restitch_status', 'preparing', 'a spare without a copy is none; the job being worked prepares');
select ok(pg_temp.profile(pg_temp.k(3))->'creative_kind' = 'null' and pg_temp.profile(pg_temp.k(3))->'creatives' = 'null',
 'an unknown kind and creatives that are no list say nothing');
select is(pg_temp.profile(pg_temp.k(4))->>'restitch_status', 'blocked', 'a visible job error blocks');
select is(pg_temp.profile(pg_temp.k(4))->>'restitch_blocked_code', 'DRIVE_STORAGE_FULL', 'and says which');
select is(pg_temp.profile(pg_temp.k(5))->>'restitch_status', 'waiting', 'nothing at all: waiting');
select ok(pg_temp.profile(pg_temp.k(5))->'restitch_blocked_code' = 'null', 'with no error');
select is(pg_temp.profile(pg_temp.k(6))->>'restitch_status', 'ready', 'a Drive spare is ready as it is');

-- 3. Exactly the answers production gave -----------------------------------------------------------
select is((select jsonb_agg(to_jsonb(p) order by p.catalog_material_id) from public.list_team_catalog_update_profiles(pg_temp.team()) p),
 (select jsonb_agg(to_jsonb(p) order by p.catalog_material_id) from pg_temp.profiles_before_1231710(pg_temp.team()) p),
 'the profile list is the one production gave');
select is(pg_temp.norm_1231710(public.list_team_catalog_manager_snapshot(pg_temp.team())),
 pg_temp.norm_1231710(pg_temp.snapshot_before_1231710(pg_temp.team())), 'the snapshot is the one production gave');
select is(jsonb_array_length(public.list_team_catalog_manager_snapshot(pg_temp.team())->'catalogs'), 6, 'with all six catalogs');
select is(pg_temp.compare_1231710(), 'teams=1 catalogs=6 profiles=6 differing=[]', 'for every space in the database');
-- A member who may not view the space is refused as before.
select set_config('request.jwt.claims', json_build_object('sub', '05317000-0000-4000-8000-000000000009', 'role', 'authenticated')::text, true);
select throws_ok($$ select public.list_team_catalog_manager_snapshot(pg_temp.team()) $$, '42501', 'PERMISSION_DENIED',
 'a stranger is refused as before');

select * from finish();
rollback;
