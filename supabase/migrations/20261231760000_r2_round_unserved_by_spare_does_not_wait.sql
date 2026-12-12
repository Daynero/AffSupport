-- Production 2026-12-08 (space «КАТАЛОГИ», R2): a manual update with re-stitching on of a catalog of
-- three creatives (300 rows, three videos of 100 rows) with three video variations ended «partial»
-- twice — «Відео попереднє» — after waiting minutes for a re-stitched video it then threw away.
--
-- Why, from production (read only):
-- 1. In an R2 space a round never takes the Drive video-set protocol (20261228200000), so a round
--    makes no set per creative and no variations; its re-stitch is the updater's one spare
--    (20261227200000), a new copy of the catalog's companion video — one creative of the three.
-- 2. Only a round of a catalog of one video and one variation swaps that spare in
--    (`private.catalog_r2_spare_takes_video`, 20261230900000). A catalog of several creatives,
--    several variations, or a Launch set of several variations writes the non-video lane only.
-- 3. Yet a person's round with re-stitching on waits until a spare can be linked
--    (`claim_catalog_updater_items`, 20261230900000), and the spare is ordered for every catalog
--    with re-stitching on (`queue_restitch_jobs` → `catalog_wants_restitch`). Each run re-stitched
--    one video, waited for its public copy, kept the old video, then retired the spare and purged
--    its copy: minutes of work for the agent and the edge, and nothing changed.
--
-- What changes, in an R2 space only, for a catalog the spare cannot serve — several creatives
-- (`catalog_multi_creative_kind`), more than one video variation (the round's frozen profile, else
-- the profile), or a ready Launch set of several variations
-- (`private.catalog_r2_spare_unserved`):
-- 1. `private.catalog_wants_restitch` answers false: no spare is ordered, a job already queued is
--    blocked as «restitch_not_requested» and removed with any spare by the next sync, a lease in
--    flight is not renewed.
-- 2. `private.claim_catalog_updater_items` takes such a person's round at once instead of waiting
--    for a spare it would not use. The round refreshes what it refreshes and keeps the video, as it
--    did before 20261230900000.
-- A catalog of one video and one variation, Drive, and scheduled rounds keep the path they had.
-- The re-stitch of such catalogs in R2 (a video per creative) is a later change.
--
-- Each function is changed by exact replacement of one anchored fragment, so a definition that
-- moved under this migration fails loudly here instead of being overwritten. Applying it twice
-- changes nothing. Production md5 of pg_get_functiondef before the change (2026-12-08):
-- catalog_wants_restitch a711c825…, claim_catalog_updater_items 41e1e640….
--
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;

create function private.patch_function_1231760(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, '20261231760000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231760_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- An R2 catalog whose re-stitched spare no round would swap in: several creatives, several
-- variations, or a Launch set of several variations.
create or replace function private.catalog_r2_spare_unserved(p_catalog uuid)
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
    left join public.team_catalog_update_attempts as attempt
      on attempt.catalog_material_id = item.catalog_material_id
     and attempt.round_due_at = item.round_due_at
    where item.catalog_material_id = p_catalog
      and private.space_is_r2(item.team_id)
      and (coalesce((attempt.profile_snapshot ->> 'videoVariantCount')::integer,
                    profile.video_variant_count) > 1
           or private.catalog_multi_creative_kind(p_catalog) is not null
           or exists (
             select 1 from private.space_catalog_variant_sets as variant_set
             where variant_set.catalog_material_id = p_catalog and variant_set.state = 'ready'
               and variant_set.variant_count > 1))
  );
$$;
revoke all on function private.catalog_r2_spare_unserved(uuid) from public, anon, authenticated;

-- 1. No spare is ordered for it.
select private.patch_function_1231760(
  'private.catalog_wants_restitch(uuid,boolean)'::regprocedure,
  $find$and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)$find$,
  $repl$and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
      -- 20261231760000: an R2 catalog no spare can serve orders none.
      and not private.catalog_r2_spare_unserved(p_catalog)$repl$);

-- 2. A person's round of it does not wait for one.
select private.patch_function_1231760(
  'private.claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$or private.catalog_has_linkable_spare(item.catalog_material_id) -- 20261230900000: an R2 spare once its copy is ready$find$,
  $repl$or private.catalog_has_linkable_spare(item.catalog_material_id) -- 20261230900000: an R2 spare once its copy is ready
        or private.catalog_r2_spare_unserved(item.catalog_material_id) -- 20261231760000: no spare would serve it$repl$);

drop function private.patch_function_1231760(regprocedure, text, text);

commit;
