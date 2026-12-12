begin;
select plan(51);

-- 20261230900000 (production 2026-12-08, DreamTeam «VN 1_v1/v2_catalog»): a manual update of an
-- R2 catalog with re-stitching on ended «partial» («Відео попереднє») every time. The catalogs were
-- made by a Launch with re-stitched variations: a publication policy and a set of one variation.
-- Their rounds wrote the non-video lane only, and were claimed before the spare's copy was ready.
-- Now a person's round waits for the copy, swaps the spare in over every row and ends «success»;
-- Drive, scheduled rounds, several creatives, several variations and a held or pending publication
-- keep the path they had.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05309000-0000-4000-8000-000000000001','authenticated','authenticated','manual-spare-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values
 ('05309000-0000-4000-8000-000000000001',1000000);
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();

create temporary table seen(label text, value jsonb);
create function pg_temp.team() returns uuid language sql as $$ select (value->>'teamId')::uuid from seen where label='space' $$;
create function pg_temp.root() returns uuid language sql as $$ select (value->>'rootMaterialId')::uuid from seen where label='space' $$;
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05309000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.lease(p_n integer) returns bytea language sql as $$ select decode(lpad(to_hex(p_n), 64, '0'), 'hex') $$;
create function pg_temp.catalog() returns uuid language sql as $$ select (value->>'materialId')::uuid from seen where label='feed' $$;
create function pg_temp.source() returns uuid language sql as $$ select (value->>'id')::uuid from seen where label='source' $$;
create function pg_temp.variation() returns uuid language sql as $$ select (value->>'id')::uuid from seen where label='variation' $$;
create function pg_temp.spare() returns uuid language sql as $$ select (value->>'outputId')::uuid from seen where label='done' $$;
create function pg_temp.upload(p_key text, p_content text, p_bytes bigint, p_name text, p_ingress text, p_parent uuid)
returns jsonb language plpgsql as $$
declare v_session jsonb; v_upload uuid;
begin
  v_session := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.team(), 'parentMaterialId', p_parent, 'name', p_name,
    'contentType', 'video/mp4', 'bytes', p_bytes::text, 'contentId', p_content, 'sha256', null,
    'ingress', p_ingress, 'idempotencyKey', p_key,
    'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
  v_upload := (v_session->>'uploadId')::uuid;
  perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
  perform public.service_mark_space_upload_completing(v_upload, pg_temp.team(), pg_temp.owner(), p_content, repeat('e',32)||'-1');
  return public.service_complete_space_upload(v_upload, pg_temp.team(), pg_temp.owner(),
    jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
    || jsonb_build_object('uploadId', v_upload);
end $$;
create function pg_temp.claim_round() returns jsonb language sql as $$
  select coalesce((select to_jsonb(claimed) from public.service_claim_catalog_updater_items('manual-spare-worker', 50, 60) claimed
    where claimed.catalog_material_id=pg_temp.catalog()), '{"missed":true}'::jsonb) $$;
create function pg_temp.copy_of(p_material uuid) returns private.catalog_video_r2_copies language sql as $$
  select * from private.catalog_video_r2_copies where source_material_id=p_material order by created_at desc limit 1 $$;
create function pg_temp.used_copies() returns uuid[] language sql as $$
  select coalesce(array_agg(copy_id order by copy_id), '{}') from private.catalog_video_r2_uses
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.status() returns text language sql as $$
  select restitch_status from public.list_team_catalog_update_profiles(pg_temp.team())
  where catalog_material_id=pg_temp.catalog() $$;
create function pg_temp.attempt() returns public.team_catalog_update_attempts language sql as $$
  select * from public.team_catalog_update_attempts where catalog_material_id=pg_temp.catalog()
  order by started_at desc limit 1 $$;
-- The three answers the round's writer reads, together: does the round write the video, may it
-- pass the policy gate, and are the variation cells still kept.
create function pg_temp.gate() returns text language sql as $$
  select private.catalog_r2_spare_takes_video(pg_temp.catalog())::text || '/'
      || public.service_catalog_publication_allows_legacy_write(pg_temp.catalog())::text || '/'
      || (public.service_space_catalog_variant_links(pg_temp.catalog()) is not null)::text $$;

-- A catalog an R2 Launch made with one re-stitched variation: its feed links the variation's
-- public copy, its publication policy is settled. Re-stitching on, automatic update off.
insert into seen select 'space', public.service_create_r2_space(pg_temp.owner(),'Manual spare space','manual-spare-space-1');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.owner(), 'role', 'authenticated')::text, true);
insert into seen select 'source', pg_temp.upload('manual-spare-source-1', repeat('a',64), 400, 'VN 1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variation', pg_temp.upload('manual-spare-variation-1', repeat('c',64), 300, 'VN 1_v1.mp4', 'explorer', pg_temp.root());
insert into seen select 'variationlink', public.service_space_catalog_video_link(pg_temp.team(), pg_temp.owner(), pg_temp.variation());
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.variation();
insert into seen select 'feedop', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(),'upload',
 'catalog:manual-spare-1','catalog:manual-spare-1',pg_temp.source(),pg_temp.root(),'VN 1_v1_catalog',now()+interval '1 hour',null) op;
insert into seen select 'feed', public.service_commit_space_catalog_feed((pg_temp.v('feedop')->>'operation_id')::uuid,pg_temp.owner(),'VN 1_v1_catalog',1024);
select public.service_link_space_catalog_feed(pg_temp.team(),pg_temp.source(),pg_temp.catalog(),null,
 jsonb_build_object('sourceLink','https://offer.test/?s=1','productCount',3,
  'sheetUrl','https://catalog-videos-beta.soty.pp.ua/feeds/'||repeat('8',32)||'.csv',
  'videoLink',pg_temp.v('variationlink')->>'url','settingsSnapshot','{}'::jsonb,
  'createdBy',pg_temp.owner(),'variant',1,'feedId',repeat('8',32),'feedBytes',1024),pg_temp.owner());
insert into private.catalog_video_r2_preferences(catalog_material_id,team_id,enabled)
 values (pg_temp.catalog(),pg_temp.team(),true) on conflict (catalog_material_id) do update set enabled=true;
delete from private.catalog_video_r2_uses where catalog_material_id=pg_temp.catalog();
insert into private.catalog_video_r2_uses(catalog_material_id,source_material_id,copy_id,team_id)
 values (pg_temp.catalog(),pg_temp.variation(),(pg_temp.copy_of(pg_temp.variation())).id,pg_temp.team());
insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id)
 values ('05309000-0000-4000-8000-0000000000a1',pg_temp.team(),pg_temp.owner(),pg_temp.source(),repeat('a',64),'{}'::jsonb,repeat('d',64),1,'ready',pg_temp.catalog());
insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id)
 values ('05309000-0000-4000-8000-0000000000a1',0,'05309000-0000-4000-8000-0000000000a2',pg_temp.team(),pg_temp.variation());
insert into seen select 'saved', public.service_save_catalog_publication(pg_temp.team(), pg_temp.owner(),
  '05309000-0000-4000-8000-0000000000c1', pg_temp.catalog(), 0, 'immediate', null, null,
  jsonb_build_object('kind','source','materialId',pg_temp.source(),
    'sourceVersion',private.space_catalog_publication_source_version(pg_temp.source(), pg_temp.team())));
update private.catalog_video_publication_jobs set state='published', verified_at=now() where catalog_material_id=pg_temp.catalog();
update public.team_catalog_update_profiles set restitch = true, video_variant_count = 1 where catalog_material_id = pg_temp.catalog();
insert into public.team_catalog_updaters(team_id,state,restitch,started_at)
 values (pg_temp.team(),'running',true,now())
 on conflict (team_id) do update set state='running', restitch=true;
insert into public.team_catalog_updater_items(catalog_material_id,team_id) values (pg_temp.catalog(),pg_temp.team())
 on conflict (catalog_material_id) do nothing;
update public.team_catalog_updater_items set update_interval=null, next_run_at=null where catalog_material_id=pg_temp.catalog();
-- The member runs Soty in the background (a policy catalog's re-stitch run asks for it first).
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
 values (pg_temp.team(), pg_temp.owner(), '05309000-0000-4000-8000-0000000000e1', pg_temp.lease(99));
insert into seen select 'old-copy', to_jsonb((pg_temp.copy_of(pg_temp.variation())).id);
select is(jsonb_array_length(public.service_space_catalog_variant_links(pg_temp.catalog())), 1,
 'the feed links its one variation (fixture)');
select is((select mode from private.catalog_video_publication_policies where catalog_material_id=pg_temp.catalog()), 'immediate',
 'and has a settled publication policy (fixture)');

-- 1. «Оновити зараз»: the round waits for its new video ---------------------------------------
select is(public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()]), 1, 'a person runs the update');
select is((pg_temp.attempt()).trigger_kind, 'manual', 'a manual round');
select private.queue_restitch_jobs(pg_temp.team());
select is((select state from private.catalog_restitch_jobs where catalog_material_id=pg_temp.catalog()),'queued',
 'which asks for a new video');
select is(pg_temp.claim_round()->>'missed', 'true', 'without one the round waits (as before)');

-- The member's Soty makes it (team-recovery → space-storage), and the run finalizes.
insert into seen select 'claim', public.service_claim_space_restitch_job(pg_temp.team(), pg_temp.owner(), pg_temp.lease(1), 120);
insert into seen select 'op', to_jsonb(op) from public.service_start_team_operation(pg_temp.team(), pg_temp.owner(), 'process',
 'manual-spare-run-1', 'request:manual-spare-run-1', pg_temp.source(), pg_temp.root(), 'vn 1 restitched.mp4',
 now()+interval '30 minutes', 400) op;
select public.service_set_team_operation_intent((pg_temp.v('op')->>'operation_id')::uuid, pg_temp.owner(),
 'VN 1 restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
select public.service_transition_team_operation((pg_temp.v('op')->>'operation_id')::uuid, 'running', 'awaiting_agent', 0, null, null, false);
select ok(public.service_bind_restitch_job_operation(pg_temp.catalog(), pg_temp.lease(1), (pg_temp.v('op')->>'operation_id')::uuid),
 'the run is bound to the job');
insert into seen select 'output', pg_temp.upload('process_output_'||(pg_temp.v('op')->>'operation_id'), repeat('b',64), 150,
 'VN 1 restitched.mp4', 'agent_output', pg_temp.root());
insert into seen select 'done', public.service_finalize_space_process_output((pg_temp.v('op')->>'operation_id')::uuid, pg_temp.owner(),
 (pg_temp.v('output')->>'uploadId')::uuid) || jsonb_build_object('outputId', pg_temp.v('output')->>'id');
select is((select role from public.team_catalog_restitch_copies where material_id=pg_temp.spare()), 'spare',
 'the new video is the catalog''s spare');
select is(private.catalog_spare_public_state(pg_temp.spare()), 'pending', 'its public copy is planned, not filled yet');

-- 2. The spare's copy is being made -----------------------------------------------------------
select is(private.catalog_has_usable_spare(pg_temp.catalog()), true, 'the spare counts (no second job is asked for)');
select is(private.catalog_has_linkable_spare(pg_temp.catalog()), false, 'but no round can link it yet');
select is(pg_temp.claim_round()->>'missed', 'true',
 'so the person''s round is not taken now: it would run without the new video («partial»)');
select is(pg_temp.status(), 'preparing', 'the manager says the video is being prepared');
select is(pg_temp.gate(), 'false/false/true', 'the video column stays with the publication meanwhile');

-- A round that runs anyway (a scheduled one keeps its own admission) confirms the old video alone.
select public.service_catalog_video_r2_confirm_use(pg_temp.catalog(), 'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId', pg_temp.variation(), 'sourceVersion', repeat('c',64))), null);
select ok(exists(select 1 from private.catalog_video_r2_uses where catalog_material_id=pg_temp.catalog()
  and source_material_id=pg_temp.spare() and copy_id=(pg_temp.copy_of(pg_temp.spare())).id),
 'its confirmation leaves the spare''s copy in use');
select ok(not private.catalog_video_r2_unwanted(pg_temp.copy_of(pg_temp.spare())),
 'so the copy is still wanted: it is filled, not cancelled');
select is((pg_temp.copy_of(pg_temp.variation())).state, 'ready', 'and the variation''s copy is not released either');

-- 3. The copy is ready: the round takes the new video ------------------------------------------
update private.catalog_video_r2_copies set state='ready', ready_at=now() where source_material_id=pg_temp.spare();
select is(private.catalog_has_linkable_spare(pg_temp.catalog()), true, 'the spare can be linked now');
select is(pg_temp.status(), 'ready', 'the manager says the video is ready');
insert into seen select 'round', pg_temp.claim_round();
select is(pg_temp.v('round')->>'spare_material_id', pg_temp.spare()::text, 'the person''s round is taken, with the spare');
select is(pg_temp.v('round')->>'spare_link',
 (select shared_link from public.team_catalog_restitch_copies where material_id=pg_temp.spare()),
 'and the address the feed will carry');
select is(pg_temp.gate(), 'true/true/false',
 'this round writes the video: past the policy gate, the variation cells give way to the spare');
insert into seen select 'resolved', public.service_catalog_video_r2_resolve_current(pg_temp.catalog(), pg_temp.spare());
select is(pg_temp.v('resolved')->>'state', 'ready', 'the worker resolves the spare''s copy as ready');
select is(pg_temp.v('resolved')->>'url', pg_temp.v('round')->>'spare_link', 'at that same address');

-- 4. Everything else keeps its path (each case changed alone, then put back) --------------------
update public.team_catalog_update_attempts set trigger_kind='schedule' where attempt_id=(pg_temp.attempt()).attempt_id;
-- 20261231990000: a scheduled round takes the ready spare as a person's round does.
select is(pg_temp.gate(), 'true/true/false', 'a scheduled round writes the ready spare too');
update public.team_catalog_update_attempts set trigger_kind='manual' where attempt_id=(pg_temp.attempt()).attempt_id;
update private.catalog_video_publication_policies set mode='held' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.gate(), 'false/false/true', 'a held publication: as before');
update private.catalog_video_publication_policies set mode='immediate' where catalog_material_id=pg_temp.catalog();
update private.catalog_video_publication_jobs set state='waiting' where catalog_material_id=pg_temp.catalog();
select is(pg_temp.gate(), 'false/false/true', 'a publication under way: as before');
update private.catalog_video_publication_jobs set state='published' where catalog_material_id=pg_temp.catalog();
update private.space_catalog_variant_sets set variant_count=3 where id='05309000-0000-4000-8000-0000000000a1';
select is(private.catalog_r2_spare_takes_video(pg_temp.catalog())::text || '/'
  || public.service_catalog_publication_allows_legacy_write(pg_temp.catalog())::text, 'false/false',
 'a set of several variations: as before (one spare never stands for all of them)');
update private.space_catalog_variant_sets set variant_count=1 where id='05309000-0000-4000-8000-0000000000a1';
update public.team_catalog_update_attempts set profile_snapshot=profile_snapshot||'{"videoVariantCount":3}'
 where attempt_id=(pg_temp.attempt()).attempt_id;
select is(pg_temp.gate(), 'false/false/true', 'a profile asking for several videos: as before');
update public.team_catalog_update_attempts set profile_snapshot=profile_snapshot||'{"videoVariantCount":1}'
 where attempt_id=(pg_temp.attempt()).attempt_id;
update public.team_product_catalogs set settings_snapshot=settings_snapshot||'{"_catalogCreatives":[{},{}]}'
 where material_id=pg_temp.catalog();
select is(pg_temp.gate(), 'false/false/true', 'several creatives: as before');
update public.team_product_catalogs set settings_snapshot=settings_snapshot-'_catalogCreatives' where material_id=pg_temp.catalog();
update public.team_catalog_update_attempts set profile_snapshot=profile_snapshot||'{"restitch":false}'
 where attempt_id=(pg_temp.attempt()).attempt_id;
select is(pg_temp.gate(), 'false/false/true', 're-stitching off for the round: as before');
update public.team_catalog_update_attempts set profile_snapshot=profile_snapshot||'{"restitch":true}'
 where attempt_id=(pg_temp.attempt()).attempt_id;
-- The backend is fixed once chosen; the fixture flips it with triggers off (no ALTER: rows are pending).
insert into seen select 'r2-root', to_jsonb(storage_root_material_id) from public.teams where id=pg_temp.team();
set local session_replication_role = replica;
update public.teams set storage_backend='drive', storage_root_material_id=null where id=pg_temp.team();
set local session_replication_role = origin;
select is(pg_temp.gate(), 'false/false/true', 'the same catalog in a Drive space: as before');
select is(public.service_begin_catalog_update_write(pg_temp.catalog(), 'manual-spare-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), pg_temp.spare(), 3, '{}'::jsonb),
 false, 'and its ordinary write is refused, as before');
set local session_replication_role = replica;
update public.teams set storage_backend='r2', storage_root_material_id=(pg_temp.v('r2-root')#>>'{}')::uuid where id=pg_temp.team();
set local session_replication_role = origin;
select is(pg_temp.gate(), 'true/true/false', 'every case put back');
select is(public.service_begin_catalog_update_write(pg_temp.catalog(), 'manual-spare-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), null, 3, '{}'::jsonb),
 false, 'a write that swaps in no spare stays refused');
select is(public.service_begin_catalog_update_write(pg_temp.catalog(), 'manual-spare-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), pg_temp.variation(), 3, '{}'::jsonb),
 false, 'as does one that swaps in anything but the spare');

-- 5. The round writes the new video and ends «success» -----------------------------------------
select ok(public.service_begin_catalog_update_write(pg_temp.catalog(), 'manual-spare-worker', gen_random_uuid(), '1',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), pg_temp.spare(), 3,
  '{}'::jsonb), 'the write that swaps in the spare begins');
select ok(public.service_complete_catalog_update(pg_temp.catalog(), 'manual-spare-worker',
  (select update_count + 1 from public.team_product_catalogs where material_id=pg_temp.catalog()), pg_temp.spare(), 3,
  '{}'::jsonb), 'and completes');
set constraints all immediate;
select is((pg_temp.attempt()).result, 'success', 'the attempt ends «success», not «partial»');
select is((pg_temp.attempt()).actual_changes->>'videoReplaced', 'true', 'with the video replaced');
select is((select role from public.team_catalog_restitch_copies where material_id=pg_temp.spare()), 'in_use', 'the spare is in use');
select is((select current_video_link from public.team_product_catalogs where material_id=pg_temp.catalog()),
 pg_temp.v('round')->>'spare_link', 'and is the catalog''s current video');
select public.service_catalog_video_r2_confirm_use(pg_temp.catalog(), 'r2',
 jsonb_build_array(jsonb_build_object('sourceMaterialId', pg_temp.spare(), 'sourceVersion', repeat('b',64))), null);
select is(pg_temp.used_copies(), array[(pg_temp.copy_of(pg_temp.spare())).id], 'the catalog uses the new copy alone');
select ok((select state='retiring' and retire_after > now() + interval '5 hours' from private.catalog_video_r2_copies
  where id=(pg_temp.v('old-copy')#>>'{}')::uuid), 'the variation''s copy goes after the usual grace');
select ok(private.catalog_r2_spare_owns_video(pg_temp.catalog()), 'the spare owns the catalog''s video now');
insert into seen select 'jobs-before', to_jsonb((select count(*) from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.catalog()));
select is(private.catalog_video_r2_reconcile(pg_temp.catalog(), true), 'none',
 'the reconciliation does not write the old variation back over it');
select is((select count(*) from private.catalog_video_publication_jobs where catalog_material_id=pg_temp.catalog())::text,
 pg_temp.v('jobs-before')#>>'{}', 'no publication job is repeated');
select is(public.service_space_catalog_variant_links(pg_temp.catalog()), null,
 'later rounds no longer keep variation cells: the feed has one video');

-- 6. The patched bodies keep what they had -----------------------------------------------------
select ok(strpos(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure),
  'catalog_has_linkable_spare(item.catalog_material_id)') > 0
  and strpos(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure),
  'not private.catalog_has_usable_spare(copy.catalog_material_id)') > 0,
 'the claim admits by a linkable spare and still retires spares that are no longer usable');
select ok(strpos(pg_get_functiondef('public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure),
  'retire the freed copies here') > 0, 'confirm_use keeps the rest of its body');
select ok(strpos(pg_get_functiondef('private.catalog_has_linkable_spare(uuid)'::regprocedure),
  'material.connection_id is not null') > 0, 'a Drive spare is linkable exactly when it is usable');

select * from finish();
rollback;
