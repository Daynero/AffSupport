-- Production 2026-12-08 (DreamTeam, R2 space, «VN 1_v1_catalog» and «VN 1_v2_catalog»): a manual
-- update with re-stitching on ended «partial» every time — «Відео попереднє» on the row — while
-- every run did re-stitch a new video, and the new video's public copy was ready within a minute.
--
-- Why, from production (read only):
-- 1. The catalogs were made by a Launch with re-stitched variations: each has a publication policy
--    (immediate, its job published) and a ready variation set of one video. In an R2 space a round
--    never takes the Drive video-set protocol (20261228200000); its re-stitch is the updater's
--    spare (20261227200000). But a catalog with a policy is written by the updater only through
--    the non-video lane (`service_catalog_publication_allows_legacy_write` is false,
--    `service_begin_catalog_update_write` refuses): the round kept every video cell as it was,
--    whatever spare it had. Even with the spare ready before the round (v2, 06:34:58 → round
--    closed 06:36:08) the video stayed the previous one.
-- 2. A catalog of variations without a policy would not have taken it either: the feed writer keeps
--    the variation cells (`service_space_catalog_variant_links`) and drops the spare.
-- 3. A person's round was claimed the moment the spare was recorded, before its public copy was
--    filled (v2 06:32:42 → round closed 06:32:50, copy ready 06:33:21), and the round links a spare
--    only by a ready copy. A round that runs anyway confirms the uses of the catalog as a set,
--    which took the spare's use away.
-- 4. A manual catalog wants no spare once its round is over, so the spare was retired and removed
--    minutes later (copies purged 06:35 and 06:40): the next run re-stitched again.
-- `track_catalog_update_result` judged right: no copy was swapped, current_video_link did not move.
-- A swapped R2 spare writes its public address there (as on Drive), so a round that does take the
-- new video ends «success» — it is left as it is.
--
-- What changes. All of it holds for an R2 space only, for a person's round (manual or retry) of a
-- catalog that re-stitches one video (one creative, no set of several variations, video count 1)
-- and whose publication, if it has one, is settled (no job under way, not held). Everything else —
-- Drive, scheduled rounds, several creatives, several variations, a held or pending publication —
-- takes exactly the path it took before.
-- 1. `private.catalog_has_linkable_spare`: a spare a round can link now (R2: its copy is ready). The
--    claim holds a manual or retry round with re-stitching on until then; the copy becoming ready
--    already wakes the updater (`catalog_video_r2_ready_wakes_waiters`).
-- 2. `private.catalog_r2_spare_takes_video`: the round above, with such a spare, writes its video.
--    The policy gate lets that round through the ordinary writer (allows_legacy_write,
--    begin_update_write with that very spare as the swapped copy), and the variation cells give way
--    to the spare's link (variant_links answers null). The round swaps the spare in, writes its
--    address over every row, records it as current_video_link and ends «success».
-- 3. `private.catalog_r2_spare_owns_video`: once a spare has replaced it, the old publication is not
--    repeated by the R2 reconciliation (`catalog_video_r2_reconcile`), which would otherwise write the
--    old variation back as soon as its copy is released. A person who publishes again from the
--    manager still can: that makes a new job, which the reconciliation never was.
-- 4. `service_catalog_video_r2_confirm_use` never takes away the use of the catalog's current spare,
--    so a round that runs before the spare's copy is ready leaves that copy in use.
-- 5. The catalog manager says «Готуємо відео» (preparing) while the spare's copy is being made.
--
-- Functions shared with other work in flight are changed by exact replacement of one anchored
-- fragment each, so a definition that moved under this migration fails loudly here instead of
-- being overwritten. Applying it twice changes nothing.
--
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;

create function private.patch_function_1230900(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, '20261230900000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1230900_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 1. Predicates
-- ---------------------------------------------------------------------------------------------

-- A usable spare that a round can link now: on Drive any usable spare, in an R2 space one whose
-- public copy is ready.
create or replace function private.catalog_has_linkable_spare(p_catalog uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_catalog_restitch_copies as copy
    join public.team_materials as material on material.id = copy.material_id
    where copy.catalog_material_id = p_catalog and copy.role = 'spare'
      and material.lifecycle = 'active' and nullif(copy.shared_link, '') is not null
      and (material.connection_id is not null
           or private.catalog_spare_public_state(material.id) = 'ready')
  );
$$;

revoke all on function private.catalog_has_linkable_spare(uuid) from public, anon, authenticated;

-- Is this source the catalog's current spare? (Its use is the spare's hold on its public copy.)
create or replace function private.catalog_spare_source(p_catalog uuid, p_material uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_catalog_restitch_copies as copy
    where copy.catalog_material_id = p_catalog and copy.material_id = p_material
      and copy.role = 'spare'
  );
$$;

revoke all on function private.catalog_spare_source(uuid, uuid) from public, anon, authenticated;

-- The round in progress is a person's round of an R2 catalog that re-stitches one video, its spare
-- can be linked now, and nothing else holds the catalog's video column: this round writes the video.
create or replace function private.catalog_r2_spare_takes_video(p_catalog uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.team_catalog_updater_items as item
    join public.team_catalog_update_profiles as profile
      on profile.catalog_material_id = item.catalog_material_id
    join public.team_catalog_update_attempts as attempt
      on attempt.catalog_material_id = item.catalog_material_id
     and attempt.round_due_at = item.round_due_at
    where item.catalog_material_id = p_catalog
      and private.space_is_r2(item.team_id)
      and attempt.trigger_kind in ('manual', 'retry')
      and attempt.result in ('running', 'unknown')
      and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
      and coalesce((attempt.profile_snapshot ->> 'videoVariantCount')::integer,
                   profile.video_variant_count) = 1
      and private.catalog_multi_creative_kind(p_catalog) is null
      and not exists (
        select 1 from private.space_catalog_variant_sets as variant_set
        where variant_set.catalog_material_id = p_catalog and variant_set.state = 'ready'
          and variant_set.variant_count > 1)
      and not exists (
        select 1 from private.catalog_video_publication_policies as policy
        where policy.catalog_material_id = p_catalog and policy.mode = 'held')
      and not exists (
        select 1 from private.catalog_video_publication_jobs as job
        where job.catalog_material_id = p_catalog and job.state not in ('published', 'superseded'))
      and private.catalog_has_linkable_spare(p_catalog)
  );
$$;

revoke all on function private.catalog_r2_spare_takes_video(uuid) from public, anon, authenticated;

-- An R2 catalog whose video a re-stitched spare has taken over: the copy in use is the one the
-- catalog records as its current video.
create or replace function private.catalog_r2_spare_owns_video(p_catalog uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.team_product_catalogs as record
    join public.team_catalog_restitch_copies as copy
      on copy.catalog_material_id = record.material_id and copy.role = 'in_use'
     and copy.shared_link = record.current_video_link
    where record.material_id = p_catalog and record.current_video_link is not null
      and private.space_is_r2(record.team_id)
  );
$$;

revoke all on function private.catalog_r2_spare_owns_video(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. A person's round waits until the spare can be linked
-- ---------------------------------------------------------------------------------------------

select private.patch_function_1230900(
  'private.claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$or private.catalog_has_usable_spare(item.catalog_material_id)$find$,
  $repl$or private.catalog_has_linkable_spare(item.catalog_material_id) -- 20261230900000: an R2 spare once its copy is ready$repl$);

-- ---------------------------------------------------------------------------------------------
-- 3. That round writes the video
-- ---------------------------------------------------------------------------------------------

select private.patch_function_1230900(
  'public.service_catalog_publication_allows_legacy_write(uuid)'::regprocedure,
  $find$select not exists(select 1 from private.catalog_video_publication_policies where catalog_material_id=p_catalog);$find$,
  $repl$select not exists(select 1 from private.catalog_video_publication_policies where catalog_material_id=p_catalog)
  -- 20261230900000: a person's round of an R2 catalog with its re-stitched video ready.
  or private.catalog_r2_spare_takes_video(p_catalog);$repl$);

select private.patch_function_1230900(
  'public.service_begin_catalog_update_write(uuid,text,uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $find$if exists(select 1 from private.catalog_video_publication_policies where catalog_material_id=p_item) then return false;end if;$find$,
  $repl$if exists(select 1 from private.catalog_video_publication_policies where catalog_material_id=p_item)
  -- 20261230900000: the round that swaps in the R2 spare which takes the video over.
  and not (p_swapped_copy is not null and private.catalog_spare_source(p_item, p_swapped_copy)
           and private.catalog_r2_spare_takes_video(p_item)) then return false;end if;$repl$);

select private.patch_function_1230900(
  'public.service_space_catalog_variant_links(uuid)'::regprocedure,
  $find$select case when s.id is null then null else ($find$,
  $repl$select case when s.id is null
    -- 20261230900000: the re-stitched spare replaces the one variation in every row.
    or private.catalog_r2_spare_takes_video(p_catalog) then null else ($repl$);

-- ---------------------------------------------------------------------------------------------
-- 4. The old publication is not repeated over the new video
-- ---------------------------------------------------------------------------------------------

select private.patch_function_1230900(
  'private.catalog_video_r2_reconcile(uuid,boolean)'::regprocedure,
  $find$if not found or p.mode='held' or p.legacy_delivery_unverified then return 'none'; end if;$find$,
  $repl$if not found or p.mode='held' or p.legacy_delivery_unverified then return 'none'; end if;
 -- 20261230900000: a re-stitched spare has taken the video over; its use keeps its copy alive.
 if private.catalog_r2_spare_owns_video(p_catalog) then return 'none'; end if;$repl$);

-- ---------------------------------------------------------------------------------------------
-- 5. A round's confirmation keeps the spare's copy in use
-- ---------------------------------------------------------------------------------------------

select private.patch_function_1230900(
  'public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure,
  $find$ delete from private.catalog_video_r2_uses u where u.catalog_material_id=v_catalog and ($find$,
  $repl$ -- 20261230900000: the catalog's current spare keeps its copy until a round links it.
 update private.catalog_video_r2_copies set retire_reason=null
  where id=any(previous) and exists(select 1 from private.catalog_video_r2_uses s
   where s.catalog_material_id=v_catalog and s.copy_id=catalog_video_r2_copies.id
     and private.catalog_spare_source(v_catalog,s.source_material_id));
 delete from private.catalog_video_r2_uses u where u.catalog_material_id=v_catalog
  and not private.catalog_spare_source(v_catalog,u.source_material_id) and ($repl$);

-- ---------------------------------------------------------------------------------------------
-- 6. The manager says what the round waits for
-- ---------------------------------------------------------------------------------------------

select private.patch_function_1230900(
  'public.list_team_catalog_update_profiles(uuid)'::regprocedure,
  $find$case when private.catalog_has_usable_spare(profile.catalog_material_id) then 'ready'$find$,
  $repl$case when private.catalog_has_linkable_spare(profile.catalog_material_id) then 'ready'
           -- 20261230900000: an R2 spare whose public copy is still being made.
           when private.catalog_has_usable_spare(profile.catalog_material_id) then 'preparing'$repl$);

drop function private.patch_function_1230900(regprocedure, text, text);

commit;
