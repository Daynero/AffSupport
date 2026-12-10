-- Review of 20261231910000 (R2 reconciliation), point 5.
--
-- `unchanged` (the readback proves a round's write never landed) ran the round again at once and
-- reset its tries to 0. A write that keeps failing after it began, while reading works, so went
-- round on every tick without a pause: claim, write, fail, «unknown», read back, unchanged, again.
--
-- `unchanged` still runs the round again at once the first time, but keeps the round's tries, and
-- the replays after it wait as an ordinary failed round waits (catalog-updater retryDelaySeconds):
-- 0 s, 1 min, 5 min, then every 15 min.
--
-- Additive: one fragment of the legacy resolve (private.catalog_image_resolve_reconciliation_v1,
-- the body of 20261203110000), signature and grants unchanged.
begin;

create function private.patch_function_0295(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0295_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;
select private.patch_function_0295(
  'private.catalog_image_resolve_reconciliation_v1(uuid,uuid,text,text)'::regprocedure,
  $f$       set reconciliation_required = false, next_attempt_at = clock_timestamp(),
           attempts = 0
$f$,
  $r$       set reconciliation_required = false,
           -- 20261231941500: replayed after the pauses of a failed round, tries kept.
           next_attempt_at = clock_timestamp() + case
             when item.attempts <= 1 then interval '0 seconds'
             when item.attempts = 2 then interval '1 minute'
             when item.attempts = 3 then interval '5 minutes'
             else interval '15 minutes' end
$r$);
drop function private.patch_function_0295(regprocedure, text, text);

commit;
