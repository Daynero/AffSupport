-- The per-minute invoker stops waking the catalog worker when twelve leases are live. It counted
-- every lease on `team_catalog_updater_items`, and a round that waits for its re-stitched videos
-- holds one too: `lease_owner = 'catalog-variants:<request>'`, `lease_expires_at = 'infinity'`. Such
-- a lease is not a worker at work. The claim already leaves it out of its own twelve
-- (20261207175000, `coalesce(lease_owner,'') not like 'catalog-variants:%'`); the invoker did not,
-- so twelve catalogs waiting for a computer stopped every other catalog's scheduled update without
-- a word. The safety net (20261230340000) carries the same count and gets the same fix.
--
-- `private.invoke_catalog_updater_worker()` was last written whole in 20261206160000 and patched in
-- place by 20261207399000; both seams are found in the live body, so nothing is rewritten from an
-- older text. A seam that moved stops the migration instead of changing something else.

begin;

do $patch$
declare d text;
begin
 select pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) into d;
 if strpos(d,$mark$-- 20261231930000$mark$)=0 then
  if strpos(d,$find$      where lease_expires_at > clock_timestamp()) >= 12$find$)=0 then
   raise exception 'CATALOG_INVOKER_LEASE_SEAM_MOVED';
  end if;
  d:=replace(d,$find$      where lease_expires_at > clock_timestamp()) >= 12$find$,
$replace$      where lease_expires_at > clock_timestamp()
        -- 20261231930000: a round waiting for its videos is not a worker at work.
        and coalesce(lease_owner, '') not like 'catalog-variants:%') >= 12$replace$);
  execute d;
 end if;

 select pg_get_functiondef('private.recovery_safety_net()'::regprocedure) into d;
 if strpos(d,$mark$-- 20261231930000$mark$)=0 then
  if strpos(d,$find$       where i.lease_expires_at > pg_catalog.now()
    ) < 12 then$find$)=0 then
   raise exception 'CATALOG_SAFETY_NET_LEASE_SEAM_MOVED';
  end if;
  d:=replace(d,$find$       where i.lease_expires_at > pg_catalog.now()
    ) < 12 then$find$,
$replace$       where i.lease_expires_at > pg_catalog.now()
         -- 20261231930000: a round waiting for its videos is not a worker at work.
         and coalesce(i.lease_owner, '') not like 'catalog-variants:%'
    ) < 12 then$replace$);
  execute d;
 end if;
end $patch$;

commit;
