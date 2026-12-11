-- Production 2026-12-10 (R2 space, agent 1.8.2): a person's update of an R2 catalog with
-- re-stitching on said «Готуємо оновлення каталогу… · чекає черги» for the whole round, while the
-- member's computer re-stitched every creative (20261231830000). The person thought nothing was
-- happening.
--
-- The catalog manager's snapshot now says how far the round's re-stitches are: each catalog row
-- carries `restitch_round` {ready, total} while the catalog has re-stitch sets in the making
-- (`space_catalog_variant_sets` with `round_catalog_id` = the catalog, not yet the catalog's,
-- 'preparing'); `ready` counts the variations whose output is an active file
-- (`private.space_catalog_variant_state` = 'registered'), `total` every variation of those sets.
-- No such set: the key is absent. The lookup takes the partial unique index
-- space_catalog_variant_sets_round_live, whose predicate is the one used here.
--
-- A Drive round already says it through `video_generation` (registeredCount of requestedCount).
--
-- The snapshot is changed by exact replacement of one anchored fragment (marker 20261231890000),
-- so a definition that moved under this migration fails loudly here. Applying it twice changes
-- nothing. Forward-only; ROLLBACK.md names the reverse step.
begin;

do $snap$
declare
  d text;
  find text := $find$     offset 0 /* 20261231710000: computed once, not once per use */) g)$find$;
  n integer;
begin
  d := pg_catalog.pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure);
  if pg_catalog.strpos(d, '20261231890000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, find, ''))) / pg_catalog.length(find);
  if n <> 1 then raise exception 'PATCH_1231890_ANCHOR list_team_catalog_manager_snapshot (found % times)', n; end if;
  d := pg_catalog.replace(d, find, $repl$     offset 0 /* 20261231710000: computed once, not once per use */) g
   -- 20261231890000: how many of the round's re-stitched videos are ready (R2 round sets).
   left join lateral (
     select pg_catalog.jsonb_build_object(
              'ready', pg_catalog.count(*) filter (where private.space_catalog_variant_state(rv) = 'registered'),
              'total', pg_catalog.count(*)) as progress
       from private.space_catalog_variant_sets rs
       join private.space_catalog_variants rv on rv.set_id = rs.id
      where rs.round_catalog_id = c.catalog_id and rs.catalog_material_id is null and rs.state = 'preparing'
     having pg_catalog.count(*) > 0) r on true)$repl$);
  find := $find$||private.catalog_manager_runtime(p_team,c.catalog_id,(g.vg->>'setId')::uuid))$find$;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, find, ''))) / pg_catalog.length(find);
  if n <> 1 then raise exception 'PATCH_1231890_ANCHOR list_team_catalog_manager_snapshot runtime (found % times)', n; end if;
  execute pg_catalog.replace(d, find,
    $repl$||private.catalog_manager_runtime(p_team,c.catalog_id,(g.vg->>'setId')::uuid)
     ||pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('restitch_round',r.progress)))$repl$);
end $snap$;

commit;
