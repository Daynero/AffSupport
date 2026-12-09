-- Reported 2026-12-09 (owner's click test): a catalog made with «Перезашити» turned on (quick
-- catalogs, a full launch, the catalog dialog) ends up with re-stitching on UPDATES turned off in
-- its update settings. The person believes the catalog will be re-stitched on every round, and it
-- is not.
--
-- Why, from the code and from production (read only): the update profile of a new catalog is
-- seeded by the trigger `private.seed_catalog_update_profile`, which takes `restitch` from the
-- SPACE's default (`team_catalog_updaters.default_restitch`, false unless the space chose
-- otherwise) and never looks at what was asked when the catalog was made. The creation request's
-- re-stitch choice reaches the database only inside the video set it makes, not in the profile.
--
-- What changes: the creation function of the edge (same commit) writes `restitchRequested: true`
-- into the new catalog's settings snapshot when the catalog was made with re-stitching on (the
-- request's `restitchEnabled`, or a video the agent re-stitched at creation). The trigger seeds
-- `restitch` true when the space default is true OR the snapshot says so. A catalog made without
-- the key is seeded exactly as before, by the space's default; an image catalog stays off.
--
-- What stays: catalogs that already exist (their profile is not touched, the trigger runs on
-- insert only), a request without the key, the agent's 1.8.1 path (it sends no new field; the
-- key is written by the server), the person's own switch in the update settings.
--
-- The function is changed by exact replacement of one anchored fragment, so a definition that
-- moved under this migration fails loudly here. Applying it twice changes nothing.
-- Production md5 of pg_get_functiondef before the change (2026-12-09): 9876983cf704925ac7261a4de2d61044,
-- after: 43f6cba9d81adca883dc31df8921368b (see ROLLBACK.md).
--
-- Forward-only; ROLLBACK.md names the reverse step.
begin;

create function private.patch_function_1231850(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231850_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_1231850(
  'private.seed_catalog_update_profile()'::regprocedure,
  $find$coalesce(updater.default_restitch, false) and private.catalog_multi_creative_kind(new.material_id) is distinct from 'image'$find$,
  $repl$(coalesce(updater.default_restitch, false)
           or coalesce(new.settings_snapshot -> 'restitchRequested' = 'true'::jsonb, false)) -- 20261231850000
         and private.catalog_multi_creative_kind(new.material_id) is distinct from 'image'$repl$);

drop function private.patch_function_1231850(regprocedure, text, text);
notify pgrst, 'reload schema';
commit;
