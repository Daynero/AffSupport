-- Production 2026-12-09 (space «DimSok (R2) 07.12»): a person's update of a catalog made from one
-- video without re-stitching (publication target kind 'source', 280 rows) with re-stitching on and
-- «add products» +35 failed every few minutes with CATALOG_PUBLICATION_PENDING. The page showed
-- «Готуємо оновлення каталогу… · чекає черги» without end.
--
-- Why, from production (read only):
-- 1. `private.prepare_catalog_growth_video_recipe` returns at once when the round re-stitches: the
--    new rows were to come from the re-stitched video set.
-- 2. `private.catalog_nonvideo_update_context` lets a round grow only with a growth recipe, or
--    with a publication target of kind 'video_set'. A 'source' target has no set, and in an R2
--    space a round makes none. So the round of a 'source' catalog that grows and re-stitches can
--    never pass: no recipe is made, and no set ever comes.
--
-- What changes: the early return for re-stitching is kept only when the catalog's publication
-- target is not 'source'. A 'source' catalog that grows gets its growth recipe (new rows that use
-- the same source video), as it does with re-stitching off. Every other catalog, Drive and R2,
-- takes the path it had: the function is not entered further for it.
--
-- The function is changed by exact replacement of one anchored fragment, so a definition that
-- moved under this migration fails loudly here. Applying it twice changes nothing.
-- Production md5 of pg_get_functiondef before the change (2026-12-09): see ROLLBACK.md.
--
-- Forward-only; ROLLBACK.md names the reverse step.
begin;

create function private.patch_function_1231810(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, '20261231810000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231810_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_1231810(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$ if coalesce((a.profile_snapshot->>'restitch')::boolean,false)or not coalesce((a.profile_snapshot->>'growProducts')::boolean,false)then return;end if;$find$,
  $repl$ if not coalesce((a.profile_snapshot->>'growProducts')::boolean,false)then return;end if;
 -- 20261231810000: re-stitching brings the new rows only through a video set; a 'source' target has none, so it grows here.
 if coalesce((a.profile_snapshot->>'restitch')::boolean,false)and not exists(select 1 from private.catalog_video_publication_policies p0 join private.catalog_publication_targets t0 on t0.id=p0.target_id and t0.team_id=p0.team_id where p0.catalog_material_id=p_item and p0.team_id=i.team_id and t0.kind='source')then return;end if;$repl$);

drop function private.patch_function_1231810(regprocedure, text, text);

commit;
