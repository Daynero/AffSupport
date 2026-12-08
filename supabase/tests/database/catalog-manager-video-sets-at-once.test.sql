begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(16);

-- 20261231800000: the catalog manager finds every catalog's video set at once
-- (catalog_registry_video_set_ids) and asks what the set says once a catalog
-- (catalog_registry_video_generation_of). Every answer must stay as production gave it: its
-- bodies are kept below under other names and asked the same questions.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05318000-0000-4000-8000-000000000001','authenticated','authenticated','video-sets-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05318000-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05318000-0000-4000-8000-000000000001'::uuid $$;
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
    'catalog:video-sets-'||p_n, 'catalog:video-sets-'||p_n, (pg_temp.v('source')#>>'{}')::uuid, pg_temp.root(),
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
declare v_material uuid := pg_temp.upload('video-sets-spare-'||p_n, repeat(to_hex(p_n), 64), 'Spare '||p_n||'.mp4');
begin
  insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link)
   values (v_material, p_catalog, pg_temp.team(), 'spare', 'r2:'||v_material, 'https://videos.test/spare-'||p_n||'.mp4');
  return v_material;
end $$;
create function pg_temp.profile(p_catalog uuid) returns jsonb language sql as $$
  select to_jsonb(p) from public.list_team_catalog_update_profiles(pg_temp.team()) p where p.catalog_material_id=p_catalog $$;

-- Production's bodies before 20261231710000 and 20261231800000 (pg_get_functiondef, 2026-12-08), under other names.
CREATE OR REPLACE FUNCTION pg_temp.vg_before_1231800(p_team uuid, p_catalog uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sid uuid;n integer;st text;k integer;child uuid;reason text;s private.catalog_video_sets%rowtype;d private.team_recovery_delegations%rowtype;stalled boolean:=false;wait_code text;
begin
 select v.set_id into sid from private.catalog_updater_variant_requests v join public.team_catalog_update_attempts a on a.attempt_id=v.attempt_id where v.team_id=p_team and v.catalog_material_id=p_catalog and a.result in('running','unknown')and v.canceled_at is null order by v.created_at desc limit 1;
 if sid is null then select n0.set_id into sid from private.catalog_variant_round_snapshots n0 join public.team_catalog_update_attempts a on a.attempt_id=n0.attempt_id where n0.team_id=p_team and n0.catalog_material_id=p_catalog and a.result in('running','unknown')order by n0.created_at desc limit 1;end if;
 if sid is null then select t.video_set_id into sid from private.catalog_video_publication_policies p join private.catalog_publication_targets t on t.id=p.target_id and t.team_id=p.team_id where p.team_id=p_team and p.catalog_material_id=p_catalog and t.kind='video_set';end if;
 if sid is null then select s0.id into sid from private.catalog_video_sets s0 join private.catalog_generation_intents g on g.id=s0.catalog_intent_id where g.team_id=p_team and g.result->'catalog'->>'materialId'=p_catalog::text order by s0.created_at desc limit 1;end if;
 if sid is null then select n0.set_id,n0.requested_count into sid,n from private.catalog_variant_round_snapshots n0 join public.team_catalog_update_attempts a on a.attempt_id=n0.attempt_id where n0.team_id=p_team and n0.catalog_material_id=p_catalog and a.result in('running','unknown')order by n0.created_at desc limit 1;end if;
 if sid is null then return null;end if;
 select s0.requested_count,s0.state into n,st from private.catalog_video_sets s0 where s0.id=sid and s0.team_id=p_team;
 if not found then select requested_count into n from private.catalog_variant_round_snapshots where set_id=sid and team_id=p_team;st:='accepted';end if;
 if exists(select 1 from private.catalog_updater_variant_segments u where u.set_id=sid) then
  select sum(u.requested_count)::integer into n from private.catalog_updater_variant_segments u
   where u.attempt_id=(select x.attempt_id from private.catalog_updater_variant_segments x where x.set_id=sid);
  st:=coalesce(private.catalog_round_state(sid),'accepted');
 end if;
 select count(*)::integer into k from private.catalog_video_variants where video_set_id in(select x.set_id from private.catalog_round_sets(sid) x) and state='registered';
 select operation_id into child from private.catalog_video_variants where video_set_id in(select x.set_id from private.catalog_round_sets(sid) x) and state in('working','unknown')order by video_variant_index limit 1;
 -- A round that is waiting rather than working says why (note_catalog_variant_round_wait).
 if st<>'ready' then
  select coalesce(n0.failure_code,a.failure_code) into reason from private.catalog_variant_round_snapshots n0 join public.team_catalog_update_attempts a on a.attempt_id=n0.attempt_id where n0.set_id=sid and n0.team_id=p_team and a.result in('running','unknown') order by n0.created_at desc limit 1;
 end if;
 -- 072: a request pausing after a failure says why.
 if st<>'ready' and reason is null then
  select v.failure_code into wait_code from private.catalog_updater_variant_requests v join public.team_catalog_update_attempts a on a.attempt_id=v.attempt_id
   where v.team_id=p_team and v.catalog_material_id=p_catalog and v.set_id=sid and v.canceled_at is null and a.result in('running','unknown') limit 1;
  if wait_code is not null then
   reason:=case when wait_code in('AGENT_REQUIRED','AGENT_ID_CONFLICT','PERMISSION_DENIED','SOURCE_CHANGED','RESTITCH_INVALID') then wait_code else 'PROCESS_RESULT_UNCERTAIN' end;
  end if;
 end if;
 -- An update round's set that nobody has claimed: is there background work to claim it?
 if st='accepted' and reason is null then
  select * into s from private.catalog_video_sets where id=sid and team_id=p_team;
  if s.id is not null and s.native_instance_id is null and (s.update_attempt_id is not null or not exists(select 1 from private.catalog_video_foreground_authorities f where f.video_set_id=s.id or f.planned_set_id=s.id)) and s.executor_id is not null and s.created_at<statement_timestamp()-interval '3 minutes' then
   select * into d from private.team_recovery_delegations where team_id=p_team and actor_id=s.actor_id and installation_id=s.executor_id and revoked_at is null and expires_at>statement_timestamp() order by created_at desc limit 1;
   if d.id is null then reason:='AGENT_REQUIRED';
   elsif d.agent_block_code is not null then
    -- 072 (20261224190000): the computer said its background work stopped, and why.
    stalled:=true;wait_code:=d.agent_block_code;
    if d.agent_block_code='AGENT_REQUIRED' then reason:='AGENT_REQUIRED';end if;
   elsif (d.last_claim_at is null or d.last_claim_at<s.created_at)
    and not exists(select 1 from private.catalog_video_sets o where o.team_id=p_team and o.executor_id=s.executor_id and o.id<>s.id and o.state='preparing') then stalled:=true;
   end if;
  end if;
 end if;
 return jsonb_strip_nulls(jsonb_build_object('setId',sid,'requestedCount',n,'registeredCount',k,'state',st,'activeChildOperationId',child,'waitReason',reason,'waitCode',wait_code,'backgroundStalled',case when stalled then true end,'cancelCode',case when st='canceled' then private.catalog_initial_video_auto_cancel_code(p_team,sid) end,'canStop',case when private.catalog_initial_video_stoppable_by(p_team,sid,auth.uid()) then true end));
end;$function$;

CREATE OR REPLACE FUNCTION pg_temp.profiles_before_1231800(p_team uuid)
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

CREATE OR REPLACE FUNCTION pg_temp.snapshot_before_1231800(p_team uuid)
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
   cross join lateral (select pg_temp.vg_before_1231800(p_team,c.catalog_id) vg) g),'[]'::jsonb),
  'profiles',coalesce((select jsonb_agg(to_jsonb(p)) from pg_temp.profiles_before_1231800(p_team)p),'[]'::jsonb));
end;$function$;

create function pg_temp.norm_1231800(p jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'catalogs', (select coalesce(jsonb_agg(x order by x->>'catalog_id'), '[]') from jsonb_array_elements(p->'catalogs') x),
    'profiles', (select coalesce(jsonb_agg(x order by x->>'catalog_material_id'), '[]') from jsonb_array_elements(p->'profiles') x)) $$;
-- Production's answers (before 20261231710000 and 20261231800000) against the new ones, for every
-- space with a member who may view it: the snapshot, and the video generation of every catalog
-- asked one at a time and through the sets found together. An error counts as an answer too.
create function pg_temp.compare_1231800() returns text language plpgsql as $$
declare t record; c record; claims text := current_setting('request.jwt.claims', true); bad text := '';
  o jsonb; n jsonb; teams integer := 0; cats integer := 0; with_set integer := 0;
begin
  for t in select distinct on (m.team_id) m.team_id, m.user_id from public.team_members m
            where m.removed_at is null and private.can(m.team_id, 'view', m.user_id) is true
            order by m.team_id, m.user_id loop
    perform set_config('request.jwt.claims', json_build_object('sub', t.user_id, 'role', 'authenticated')::text, true);
    teams := teams + 1;
    begin o := pg_temp.norm_1231800(pg_temp.snapshot_before_1231800(t.team_id));
    exception when others then o := jsonb_build_object('error', sqlerrm); end;
    begin n := pg_temp.norm_1231800(public.list_team_catalog_manager_snapshot(t.team_id));
    exception when others then n := jsonb_build_object('error', sqlerrm); end;
    if o is distinct from n then bad := bad || 'snapshot:' || t.team_id::text || ' '; end if;
    for c in select p.material_id, s.set_id from public.team_product_catalogs p
               left join private.catalog_registry_video_set_ids(t.team_id) s on s.catalog_id = p.material_id
              where p.team_id = t.team_id loop
      cats := cats + 1;
      o := pg_temp.vg_before_1231800(t.team_id, c.material_id);
      if o->>'setId' is not null then with_set := with_set + 1; end if;
      if o is distinct from private.catalog_registry_video_generation(t.team_id, c.material_id)
         or o is distinct from private.catalog_registry_video_generation_of(t.team_id, c.material_id, c.set_id) then
        bad := bad || 'generation:' || c.material_id::text || ' ';
      end if;
    end loop;
  end loop;
  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
  return format('teams=%s catalogs=%s with_set=%s differing=[%s]', teams, cats, with_set, trim(bad));
end $$;

-- The space, its source video and eight catalogs ---------------------------------------------------
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Video sets space','video-sets-space-0001');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', to_jsonb(pg_temp.upload('video-sets-source', repeat('a',64), 'VN 8.mp4'));
insert into seen select 'sourcelink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), (pg_temp.v('source')#>>'{}')::uuid);
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=(pg_temp.v('source')#>>'{}')::uuid;
insert into seen select 'k'||n, to_jsonb(pg_temp.make_catalog(n)) from generate_series(1,8) n;
create function pg_temp.s(p_n integer) returns uuid language sql as $$ select ('05318000-0000-4000-8000-'||lpad((100+p_n)::text,12,'0'))::uuid $$;
create function pg_temp.a(p_n integer) returns uuid language sql as $$ select ('05318000-0000-4000-8000-'||lpad((200+p_n)::text,12,'0'))::uuid $$;
create function pg_temp.src(p_n integer) returns uuid language sql as $$ select ('05318000-0000-4000-8000-'||lpad((500+p_n)::text,12,'0'))::uuid $$;
create function pg_temp.vg(p_n integer) returns jsonb language sql as $$ select private.catalog_registry_video_generation(pg_temp.team(), pg_temp.k(p_n)) $$;

-- The rows the four lookups read, written as the workers leave them (their own checks are tested
-- elsewhere, so triggers and references are off while they are written).
set local session_replication_role = replica;
-- Rounds: 1, 2, 6 and 8 run; 5 is over; 6 also has an older failed one.
insert into public.team_catalog_update_attempts(attempt_id,catalog_material_id,team_id,round_due_at,trigger_kind,result) values
 (pg_temp.a(1),pg_temp.k(1),pg_temp.team(),now()-interval '1 hour','manual','running'),
 (pg_temp.a(2),pg_temp.k(2),pg_temp.team(),now()-interval '2 hours','manual','running'),
 (pg_temp.a(5),pg_temp.k(5),pg_temp.team(),now()-interval '3 hours','manual','success'),
 (pg_temp.a(6),pg_temp.k(6),pg_temp.team(),now()-interval '4 hours','manual','running'),
 (pg_temp.a(16),pg_temp.k(6),pg_temp.team(),now()-interval '5 hours','manual','failed'),
 (pg_temp.a(8),pg_temp.k(8),pg_temp.team(),now()-interval '6 hours','schedule','unknown');
-- Update requests: 1's round (set 1); 5's and 6's are of rounds that are over (sets 9 and 13).
insert into private.catalog_updater_variant_requests(request_id,team_id,actor_id,catalog_material_id,attempt_id,source_material_id,
  requested_count,product_count,profile_version,executor_id,settings_snapshot,provider_context,recipe_row_ids,child_request_ids,assignment_seed,set_id,created_at)
 select gen_random_uuid(),pg_temp.team(),pg_temp.owner(),pg_temp.k(x.k),pg_temp.a(x.a),pg_temp.src(x.k),1,3,1,pg_temp.owner(),
        '{}','{}','[]','[]',repeat('a',64),pg_temp.s(x.s),now()-interval '10 minutes'
   from (values (1,1,1),(5,5,9),(6,16,13)) x(k,a,s);
-- Round snapshots: 1 (set 7, the request wins), 2 (set 2, waiting for an agent), 6 (set 6), 8 (set 10).
insert into private.catalog_variant_round_snapshots(attempt_id,team_id,actor_id,catalog_material_id,requested_count,product_count,
  profile_version,settings_snapshot,recipe_row_ids,child_request_ids,assignment_seed,set_id,failure_code,created_at)
 select pg_temp.a(x.a),pg_temp.team(),pg_temp.owner(),pg_temp.k(x.k),1,3,1,'{}','[]','[]',repeat('a',64),pg_temp.s(x.s),x.f,now()-interval '5 minutes'
   from (values (1,1,7,null),(2,2,2,'AGENT_REQUIRED'),(6,6,6,null),(8,8,10,null)) x(k,a,s,f);
-- Publications: 1 (set 8, the request wins), 3 (set 3), 4 (creatives: no set), 5 (set 5).
insert into private.catalog_publication_targets(id,team_id,kind,video_set_id,recipe_revision)
 select ('05318000-0000-4000-8000-'||lpad((300+x.k)::text,12,'0'))::uuid,pg_temp.team(),'video_set',pg_temp.s(x.s),1
   from (values (1,8),(3,3),(5,5)) x(k,s);
insert into private.catalog_publication_targets(id,team_id,kind) values ('05318000-0000-4000-8000-000000000304'::uuid,pg_temp.team(),'creatives');
insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id)
 select pg_temp.k(x.k),pg_temp.team(),pg_temp.owner(),1,'immediate',('05318000-0000-4000-8000-'||lpad((300+x.k)::text,12,'0'))::uuid
   from (values (1),(3),(4),(5)) x(k)
 on conflict (catalog_material_id) do update set target_id=excluded.target_id, mode='immediate', due_at=null, time_zone=null;
-- Launches: 3 (set 12; the publication wins) and 4 (sets 4, then 14, the newest wins).
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,result)
 select ('05318000-0000-4000-8000-'||lpad((400+x.k)::text,12,'0'))::uuid,pg_temp.team(),pg_temp.src(90+x.k),pg_temp.owner(),
        'video-sets-'||x.k,repeat('d',64),'{}',x.k,'registered',jsonb_build_object('catalog',jsonb_build_object('materialId',pg_temp.k(x.k)))
   from (values (3),(4)) x(k);
-- The sets, in every state the answer tells apart.
insert into private.catalog_video_sets(id,team_id,actor_id,source_material_id,source_version,settings_snapshot,settings_digest,requested_count,
  product_count,recipe_revision,assignment_seed,assignment_version,state,catalog_intent_id,update_attempt_id,executor_id,created_at)
 select pg_temp.s(x.s),pg_temp.team(),pg_temp.owner(),pg_temp.src(x.s),'1','{}',repeat('b',64),x.n,3,1,repeat('c',64),1,x.st,
        case when x.i is not null then ('05318000-0000-4000-8000-'||lpad((400+x.i)::text,12,'0'))::uuid end,
        case when x.i is null then pg_temp.a(x.a) end,pg_temp.owner(),now()-x.age
   from (values (1,1,null,1,'accepted',interval '1 hour'),(2,2,null,2,'preparing',interval '1 hour'),(3,null,3,1,'ready',interval '1 hour'),
               (4,null,4,1,'ready',interval '2 hours'),(14,null,4,1,'canceled',interval '1 hour'),(5,5,null,1,'ready',interval '1 hour'),
               (6,6,null,1,'unknown',interval '1 hour'),(7,1,null,1,'ready',interval '1 hour'),(8,16,null,1,'ready',interval '1 hour'),
               (9,16,null,1,'ready',interval '1 hour'),(10,8,null,1,'ready',interval '1 hour'),(11,8,null,1,'preparing',interval '1 hour'),
               (12,null,3,1,'ready',interval '3 hours')) x(s,a,i,n,st,age);
-- Variations: set 2 has one made and one being made; set 11 one being made.
insert into private.catalog_video_variants(video_set_id,team_id,video_variant_index,request_id,state,output_material_id,operation_id,heartbeat_at) values
 (pg_temp.s(2),pg_temp.team(),0,gen_random_uuid(),'registered','05318000-0000-4000-8000-000000000601'::uuid,null,null),
 (pg_temp.s(2),pg_temp.team(),1,gen_random_uuid(),'working',null,'05318000-0000-4000-8000-000000000602'::uuid,now()),
 (pg_temp.s(11),pg_temp.team(),0,gen_random_uuid(),'working',null,'05318000-0000-4000-8000-000000000603'::uuid,now());
-- Round 8 has two segments (sets 10 and 11).
insert into private.catalog_updater_variant_segments(attempt_id,ordinal,team_id,request_id,catalog_material_id,source_material_id,set_id,
  row_start,row_count,recipe_row_ids,child_request_ids,assignment_seed,requested_count,provider_context) values
 (pg_temp.a(8),0,pg_temp.team(),gen_random_uuid(),pg_temp.k(8),pg_temp.src(80),pg_temp.s(10),0,1,'["r0"]','["c0"]',repeat('a',64),1,'{}'),
 (pg_temp.a(8),1,pg_temp.team(),gen_random_uuid(),pg_temp.k(8),pg_temp.src(81),pg_temp.s(11),1,1,'["r1"]','["c1"]',repeat('a',64),1,'{}');
set local session_replication_role = origin;


-- 1. The contract ---------------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated','private.catalog_registry_video_set_ids(uuid)','execute')
   and not has_function_privilege('anon','private.catalog_registry_video_set_ids(uuid)','execute')
   and not has_function_privilege('authenticated','private.catalog_registry_video_generation_of(uuid,uuid,uuid)','execute')
   and not has_function_privilege('anon','private.catalog_registry_video_generation_of(uuid,uuid,uuid)','execute'),
 'the new functions are the server''s own');
select ok(strpos(pg_get_functiondef('private.catalog_registry_video_generation(uuid,uuid)'::regprocedure),
   'return private.catalog_registry_video_generation_of(p_team,p_catalog,sid);') > 0,
 'one catalog keeps its lookup and answers through the set''s answer');
select ok(strpos(pg_get_functiondef('private.catalog_registry_video_generation_of(uuid,uuid,uuid)'::regprocedure), 'sid:=p_sid;') > 0
   and strpos(pg_get_functiondef('private.catalog_registry_video_generation_of(uuid,uuid,uuid)'::regprocedure), 'v.canceled_at is null order by v.created_at desc limit 1') = 0
   and strpos(pg_get_functiondef('private.catalog_registry_video_generation_of(uuid,uuid,uuid)'::regprocedure), 'g.result->''catalog''->>''materialId''=p_catalog::text') = 0,
 'the set''s answer does no lookup of its own');
select ok(strpos(pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure),
   'left join private.catalog_registry_video_set_ids(p_team) s on s.catalog_id=c.catalog_id') > 0,
 'the snapshot finds the sets together');

-- 2. Which set each catalog has -------------------------------------------------------------------
select is((select jsonb_object_agg(x.n, s.set_id) from generate_series(1,8) x(n)
            join private.catalog_registry_video_set_ids(pg_temp.team()) s on s.catalog_id=pg_temp.k(x.n)),
 jsonb_build_object('1',pg_temp.s(1),'2',pg_temp.s(2),'3',pg_temp.s(3),'4',pg_temp.s(14),'5',pg_temp.s(5),'6',pg_temp.s(6),'8',pg_temp.s(10)),
 'every catalog''s set at once: a running round''s request, then its snapshot, then the publication, then the newest Launch set');
select is(pg_temp.vg(1)->>'setId', pg_temp.s(1)::text, 'a running round''s request comes first');
select is(pg_temp.vg(2)->>'setId', pg_temp.s(2)::text, 'then its snapshot');
select is(pg_temp.vg(3)->>'setId', pg_temp.s(3)::text, 'then the publication''s set (before a Launch''s)');
select is(pg_temp.vg(4)->>'setId', pg_temp.s(14)::text, 'then the newest set of the Launch (a publication of creatives has none)');
select is(pg_temp.vg(5)->>'setId', pg_temp.s(5)::text, 'a request of a round that is over does not count');
select is(pg_temp.vg(6)->>'setId', pg_temp.s(6)::text, 'nor one of a failed round');
select ok(pg_temp.vg(7) is null, 'no set, no answer');
select is(pg_temp.vg(2)->>'waitReason', 'AGENT_REQUIRED', 'a waiting round says why');
select is(pg_temp.vg(8) - 'canStop', jsonb_build_object('setId',pg_temp.s(10),'requestedCount',2,'registeredCount',0,'state','preparing',
  'activeChildOperationId','05318000-0000-4000-8000-000000000603'), 'a round of two segments counts both');

-- 3. Exactly the answers production gave ---------------------------------------------------------
select is(pg_temp.compare_1231800(), 'teams=1 catalogs=8 with_set=7 differing=[]',
 'every catalog''s answer and the snapshot are the ones production gave');
select is(pg_temp.norm_1231800(public.list_team_catalog_manager_snapshot(pg_temp.team())),
 pg_temp.norm_1231800(pg_temp.snapshot_before_1231800(pg_temp.team())), 'the snapshot, once more, whole');

select * from finish();
rollback;
