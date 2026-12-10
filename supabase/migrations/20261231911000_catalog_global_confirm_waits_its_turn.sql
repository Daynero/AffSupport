-- Production, 2026-12-09/10: rounds whose catalog was written and verified ended «unknown»
-- because the confirmation of their pictures' uses failed: «canceling statement due to lock
-- timeout while locking tuple … in relation "catalog_global_images"», in
-- service_catalog_global_confirm (called by service_catalog_image_finalize_uses_v3). Three
-- catalogs of one space that started in the same second failed this way on 09.12; on 10.12
-- 11:46:04 UTC seven catalogs that finished in the same second met it again.
--
-- Why: the shared pool is small (about 600 pictures) and a catalog of a few hundred rows uses
-- most of it, so two confirmations count mostly the same picture rows. Each holds every picture
-- row it has counted until its transaction ends, and the function waits at most 50 ms
-- (lock_timeout) for a row another one holds. The second confirmation of a burst therefore
-- times out as a rule, not by bad luck.
--
-- Now a confirmation that has a new use to count first takes its turn: one transaction-scoped
-- advisory lock for the pool's counters, waited for up to 6 s, exactly as a draw waits for its
-- turn (20261229000000). Confirmations of a burst count one after another instead of failing
-- against each other; the counting itself and every other wait keep the 50 ms bound. A
-- confirmation with nothing new to count (the completion triggers' repeat, a replay) takes no
-- turn and waits for nothing it did not wait for before. The counts, receipts and journal are
-- written exactly as before; the turn is the only change.
--
-- The edge function also tries the confirmation again on a lock timeout (catalog-updater
-- rpc-error.ts): that covers a draw holding a picture row for a moment, and a database without
-- this migration.
begin;

do $confirm$
declare
  d text;
  seam constant text :=
    'update private.catalog_global_images set confirmed_uses=confirmed_uses+1,last_confirmed_at=clock_timestamp() where id=a.image_id;';
begin
  select pg_get_functiondef('public.service_catalog_global_confirm(uuid,uuid,uuid)'::regprocedure) into d;
  if strpos(d, 'catalog-global-confirm') > 0 then
    return;
  end if;
  if strpos(d, seam) = 0 or strpos(substr(d, strpos(d, seam) + 1), seam) > 0
     or strpos(d, 'lock_timeout TO ''50ms''') = 0 then
    raise exception 'CATALOG_GLOBAL_CONFIRM_SEAM_MISSING';
  end if;
  -- `delta` is still 0 before this call's first count: the turn is taken once, just before the
  -- first shared row is locked. The advisory lock is held to the end of the transaction.
  d := replace(d, seam,
    'if delta=0 then' || E'\n' ||
    '     -- 20261231911000: one confirmation at a time counts the shared pool (up to 6 s in line).' || E'\n' ||
    '     perform set_config(''lock_timeout'',''6s'',true);' || E'\n' ||
    '     perform pg_advisory_xact_lock(hashtextextended(''catalog-global-confirm'',520));' || E'\n' ||
    '     perform set_config(''lock_timeout'',''50ms'',true);' || E'\n' ||
    '    end if;' || E'\n' ||
    '    ' || seam);
  execute d;
end $confirm$;

commit;
