-- The picture pool's draws wait their turn instead of refusing under load (owner, 2026-12-05,
-- task C).
--
-- next, 2026-12-05: eight catalogs made at once; three got GLOBAL_IMAGE_POOL_UNAVAILABLE and lost
-- minutes to retries. The pool is one set of pictures for every space (598 ready on production).
-- public.service_catalog_global_allocate locks the pictures it hands out `for update skip locked`:
-- a draw of 400 while seven others hold their 400 finds fewer than it asked for, falls to the
-- row-by-row path, skips the same locked rows there and refuses. Measured on a copy of the pool
-- (598 pictures, 8 draws of 400 at once): 6 of 8 refused; with pairs of garment and colour, 8 of
-- 8. Alone, one draw of 400 takes 80–200 ms.
--
-- Now a draw that has to issue pictures first waits for the draws before it: one transaction-level
-- advisory lock per pool environment, waited for up to six seconds (the function's own 50 ms
-- lock_timeout is put back once the turn is taken). The 750 ms bound of the row-by-row path
-- starts when the turn starts, so the wait does not eat it. A draw already made (same intent and
-- scope) still answers at once, before the queue. A wait past six seconds is
-- GLOBAL_IMAGE_ALLOCATION_UNKNOWN, as a lock timeout always was: the caller retries with the same
-- intent and gets the same recipe. The pictures are stored exactly as before.

begin;

do $migration$
declare
  d text;
  find text;
begin
  select pg_get_functiondef(
    'public.service_catalog_global_allocate(uuid,uuid,uuid,uuid,integer,bigint,text,jsonb)'::regprocedure) into d;

  find := $f$  return jsonb_build_object('recipeId',recipe.id,'catalogId',recipe.catalog_id,'policyEpoch',recipe.epoch,'images',recipe.images,'reused',true);
 end if;
$f$;
  if (length(d) - length(replace(d, find, ''))) / length(find) <> 1 then
    raise exception 'service_catalog_global_allocate: the reuse branch is not where 20261229000000 expects it';
  end if;
  d := replace(d, find, find || $r$ -- 20261229000000: one draw at a time over the shared pool; a draw waits its turn (up to 6 s)
 -- instead of skipping the pictures the draws before it hold and refusing.
 perform set_config('lock_timeout','6s',true);
 perform pg_advisory_xact_lock(hashtextextended('catalog-global-draw:'||coalesce(cfg.environment,''),520));
 perform set_config('lock_timeout','50ms',true);
 started:=clock_timestamp();
$r$);

  execute d;
end
$migration$;

commit;
