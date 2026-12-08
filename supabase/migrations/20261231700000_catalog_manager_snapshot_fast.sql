-- Production 2026-12-08 (BenGAN, Drive space, 461 catalogs): «Менеджер каталогів» did not open —
-- «Не вдалося завантажити каталоги». public.list_team_catalog_manager_snapshot took 5.4 s on a quiet
-- database and 11–18 s under load, past the 8 s statement_timeout of `authenticated`.
--
-- Measured on production (read only, as the space's member):
-- 1. `private.catalog_round_sets(uuid)` is a set-returning function the planner takes for 1000 rows
--    (it returns 1 to 5). Every `video_set_id in (select … from catalog_round_sets(…))` therefore
--    scanned all of catalog_video_variants (8 204 rows, 2.2 ms) instead of its index: three times
--    a catalog (two in catalog_registry_video_generation, one in catalog_manager_runtime). The same
--    lookup by the index: 1 124 ms → 137 ms for the 461 catalogs.
-- 2. The snapshot asked catalog_registry_video_generation twice a catalog: the planner flattened the
--    lateral subquery and wrote the call into both of its uses (EXPLAIN VERBOSE shows it twice).
-- 3. The profile list decompressed each catalog's settings snapshot (~90 KB stored, ~300 KB of
--    JSON) three times for two small keys — 0.76 s a reading — and asked the visible re-stitch
--    error twice a catalog although only a catalog with a re-stitch job can have one.
--
-- What changes, the answers left exactly as they were:
-- 1. catalog_round_sets is planned for 2 rows (ROWS 2): its callers take the index.
-- 2. The snapshot asks catalog_registry_video_generation once a catalog.
-- 3. list_team_catalog_update_profiles reads the settings snapshot once, looks the catalog's spare
--    up once (a Drive spare is ready as it is; only an R2 spare asks for its public copy), and asks
--    the visible re-stitch error of a catalog that has a re-stitch job only.
--
-- Functions are changed by exact replacement of anchored fragments, so a definition that moved
-- under this migration fails loudly here instead of being overwritten. Applying it twice changes
-- nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

create function private.patch_function_1231700(p_function regprocedure, p_find text[], p_replace text[])
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, '20261231700000') > 0 then return; end if;
  for i in 1 .. pg_catalog.array_length(p_find, 1) loop
    n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find[i], ''))) / pg_catalog.length(p_find[i]);
    if n <> 1 then
      raise exception 'PATCH_1231700_ANCHOR % #% found % times', p_function, i, n;
    end if;
    d := pg_catalog.replace(d, p_find[i], p_replace[i]);
  end loop;
  if pg_catalog.strpos(d, '20261231700000') = 0 then raise exception 'PATCH_1231700_MARKER %', p_function; end if;
  execute d;
end $$;

-- 1. The rounds' sets: 1 to 5 rows, not 1000 -----------------------------------------------------
alter function private.catalog_round_sets(uuid) rows 2;

-- 2. The snapshot: the video generation once a catalog --------------------------------------------
select private.patch_function_1231700(
  'public.list_team_catalog_manager_snapshot(uuid)'::regprocedure,
  array[$find$cross join lateral (select private.catalog_registry_video_generation(p_team,c.catalog_id) vg) g)$find$],
  array[$repl$cross join lateral (select private.catalog_registry_video_generation(p_team,c.catalog_id) vg
     offset 0 /* 20261231700000: computed once, not once per use */) g)$repl$]);

-- 3. The profiles: one reading of the settings, one look at the spare and at the job ----------------
select private.patch_function_1231700(
  'public.list_team_catalog_update_profiles(uuid)'::regprocedure,
  array[
$find$           case when private.catalog_has_linkable_spare(profile.catalog_material_id) then 'ready'
           -- 20261230900000: an R2 spare whose public copy is still being made.
           when private.catalog_has_usable_spare(profile.catalog_material_id) then 'preparing'
$find$,
$find$           when exists (
             select 1 from private.catalog_restitch_jobs as job
             where job.catalog_material_id = profile.catalog_material_id
               and private.catalog_restitch_visible_error(profile.catalog_material_id) is not null
           ) then 'blocked'
$find$,
$find$           private.catalog_restitch_visible_error(profile.catalog_material_id), (coalesce($find$,
$find$case when catalog.settings_snapshot->>'_catalogCreativeKind' in ('video','image') then catalog.settings_snapshot->>'_catalogCreativeKind' end,$find$,
$find$case when jsonb_typeof(catalog.settings_snapshot->'_catalogCreatives') = 'array' then$find$,
$find$from jsonb_array_elements(catalog.settings_snapshot->'_catalogCreatives') with ordinality c) end,$find$,
$find$    left join public.team_catalog_updater_items as item
      on item.catalog_material_id = profile.catalog_material_id
$find$],
  array[
$repl$           -- 20261231700000: the spare is looked up once (spare.status below); 'preparing' is an R2
           -- spare whose public copy is still being made (20261230900000).
           case when spare.status is not null then spare.status
$repl$,
$repl$           when visible.code is not null then 'blocked'
$repl$,
$repl$           visible.code, (coalesce($repl$,
$repl$case when creative."_catalogCreativeKind" in ('video','image') then creative."_catalogCreativeKind" end,$repl$,
$repl$case when jsonb_typeof(creative."_catalogCreatives") = 'array' then$repl$,
$repl$from jsonb_array_elements(creative."_catalogCreatives") with ordinality c) end,$repl$,
$repl$    -- The settings snapshot is read once (each reading of a key decompresses all of it).
    cross join lateral jsonb_to_record(catalog.settings_snapshot)
      as creative("_catalogCreativeKind" text, "_catalogCreatives" jsonb)
    -- The catalog's spare, by the rule of private.catalog_has_linkable_spare ('ready') and
    -- private.catalog_has_usable_spare (otherwise 'preparing'): a Drive spare is ready as it is, an
    -- R2 one by its public copy; a spare whose copy is gone is none.
    left join lateral (
      select case when material.connection_id is not null then 'ready'
                  else case private.catalog_spare_public_state(material.id)
                         when 'ready' then 'ready' when 'gone' then null else 'preparing' end end as status
        from public.team_catalog_restitch_copies as copy
        join public.team_materials as material on material.id = copy.material_id
       where copy.catalog_material_id = profile.catalog_material_id and copy.role = 'spare'
         and material.lifecycle = 'active' and nullif(copy.shared_link, '') is not null
       limit 1) as spare on true
    -- Only a catalog with a re-stitch job has a visible re-stitch error.
    left join lateral (
      select private.catalog_restitch_visible_error(profile.catalog_material_id) as code
        from private.catalog_restitch_jobs as job
       where job.catalog_material_id = profile.catalog_material_id
       limit 1) as visible on true
    left join public.team_catalog_updater_items as item
      on item.catalog_material_id = profile.catalog_material_id
$repl$]);

drop function private.patch_function_1231700(regprocedure, text[], text[]);

commit;
