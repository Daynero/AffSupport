-- Production 2026-12-09 (read only): 18 catalogs in R2 spaces are made from one video with
-- re-stitching on and «add products» on, 14 of them asking for more than one variation. One spare
-- serves none of the 14 (20261231760000), and 20261231830000 left a person's round that adds
-- products on its old lane: the rows grow (20261231810000 gives a 'source' catalog its growth
-- recipe) but every row, the added ones too, keeps the old video. The attempt ends «partial»
-- («Відео лишилось попереднє»), videoReplaced=false.
--
-- What changes: a person's round of an R2 catalog of ONE creative re-stitches when it adds
-- products too. Its one segment's set is asked for and waited for as 20261231830000 does; the
-- round's worker writes the new variations over every row, the rows it adds taking them in turn
-- (as it does for a spare with growth), and writes the grown count as an ordinary write; the swap
-- is confirmed as before. The catalog-updater edge accepts such a swap (same commit).
--
-- What stays: a catalog of several creatives never grows (the worker refuses it,
-- MULTI_CREATIVE_UNSUPPORTED), so its growing round keeps its lane. When the set is not ready
-- within the hour, the round goes as it does now (810000's growth recipe, old video).
--
-- Either part alone changes nothing: an older edge refuses a growing swap ('growth') and the
-- round keeps its cells; an older database offers no swap to a growing round.
--
-- (B)'s own function `private.catalog_r2_round_sets_wanted` is changed by exact replacement of one
-- anchored fragment, so a definition that moved under this migration fails loudly here. Applying
-- it twice changes nothing. Forward-only; ROLLBACK.md names the reverse step.
begin;

create function private.patch_function_1231840(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231840_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_1231840(
  'private.catalog_r2_round_sets_wanted(uuid)'::regprocedure,
  $find$        -- A round that adds products keeps its lane: its new rows come from the growth recipe
        -- (20261231810000), and the round's worker swaps no video into a catalog that grows.
        and not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false))$find$,
  $repl$        -- 20261231840000: a round that adds products re-stitches too when the catalog is one
        -- creative (the rows it adds take the new variations in turn). A catalog of several
        -- creatives never grows (the worker refuses it), so such a round keeps its lane.
        and (not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
             or (select count(*) from private.catalog_r2_round_segments(p_catalog)) = 1))$repl$);

drop function private.patch_function_1231840(regprocedure, text, text);

commit;
