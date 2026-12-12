-- A quick catalog row's lease is renewed while its invocation works on it, and lasts 90 s instead
-- of 180 s (perf/catalog-many, 2026-12-07; launch pipeline map #12).
--
-- The claim leased a row for 180 s and nothing renewed it. A row was safe only because it
-- usually finished well inside that; an invocation that died without settling (the runtime's
-- hard limit, an isolate lost) held the row — and its products in the in-flight budget, which
-- counts live leases — for three minutes before anyone could take it again.
--
-- drive-ops now renews the lease of every row it is making every 20 s
-- (`_shared/lease-keeper.ts`, as the R2 copy workers do), so the lease can be as short as theirs:
-- 90 s from the claim or the last renewal. A dead invocation's row is free again within 90 s.
--
-- `service_renew_quick_catalog_row` extends only a live lease of the same owner and leaves
-- `updated_at` alone: the settle compares copies and variations against the time of the claim
-- (20261227500000, 20261230320000), not of the last renewal.
--
-- Deploy drive-ops first: an invocation without renewal must not meet a 90 s lease with a row
-- that takes longer. drive-ops reads a missing renewal function (PGRST202) as «nothing to renew».
-- Rollback: ROLLBACK.md (put the 180 s back before drive-ops goes back).
begin;

create function public.service_renew_quick_catalog_row(
  p_owner uuid,
  p_attempt uuid,
  p_ordinal integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_owner is null or p_attempt is null or p_ordinal is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.quick_catalog_rows r
     set lease_until = pg_catalog.clock_timestamp() + interval '90 seconds'
   where r.attempt_id = p_attempt and r.ordinal = p_ordinal
     and r.lease_owner = p_owner and r.state = 'running'
     and r.lease_until > pg_catalog.clock_timestamp();
  return found;
end;
$$;
revoke all on function public.service_renew_quick_catalog_row(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.service_renew_quick_catalog_row(uuid, uuid, integer) to service_role;

-- The claim's lease: 180 s → 90 s, in place (20261230310000's body otherwise).
do $patch$
declare
  definition text;
  seam text := $seam$lease_until = clock_timestamp() + interval '180 seconds'$seam$;
begin
  definition := pg_catalog.pg_get_functiondef(
    'public.service_claim_quick_catalog_rows(uuid,integer,uuid,integer,integer)'::regprocedure
  );
  if (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, seam, '')))
       / pg_catalog.length(seam) <> 1 then
    raise exception 'QUICK_CATALOG_CLAIM_SEAM_CHANGED';
  end if;
  execute pg_catalog.replace(definition, seam,
    $new$lease_until = clock_timestamp() + interval '90 seconds'$new$);
end
$patch$;

commit;
