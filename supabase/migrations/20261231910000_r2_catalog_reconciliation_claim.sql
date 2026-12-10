-- Production, 2026-12-09/10: nine catalogs of R2 spaces stayed «Результат ще не підтверджено»
-- for good (reconciliation_required, next_attempt_at = infinity, a row in
-- private.catalog_update_reconciliations). Their rounds had begun the write, so a failure after
-- it is settled only by reading back what the catalog holds. That readback knew Drive alone:
-- service_claim_catalog_reconciliations joins the catalog's Drive connection, and a feed (057)
-- has none. Every five minutes the function moved such a row's next_check_at on and handed
-- nothing out, so an R2 round could never be settled; Drive's were.
--
-- service_claim_catalog_reconciliations_v2 claims exactly as the first one (the same due rows,
-- the same order, limit, skip-locked and five-minute step) and hands out the R2 rows too, with
-- the catalog's feed id and its recorded revision (team_product_catalogs). The edge function
-- reads the feed back (catalog-updater/feed-reconciliation.ts) and settles through the unchanged
-- service_resolve_catalog_reconciliation. A Drive row comes out as before, with two null columns
-- more.
--
-- Additive: one new function. service_claim_catalog_reconciliations is not touched, so an edge
-- function deployed before this one keeps claiming Drive's rows as before, and the new edge
-- function falls back to it on a database without this one.
begin;

create function public.service_claim_catalog_reconciliations_v2(p_limit integer default 3)
returns table(
  catalog_material_id uuid, marker uuid, baseline_version text,
  drive_file_id text, resource_key text, credential_id uuid,
  feed_id text, feed_revision bigint
)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with due as (
    select pending.catalog_material_id
    from private.catalog_update_reconciliations as pending
    join public.team_catalog_updater_items as item
      on item.catalog_material_id = pending.catalog_material_id
    where pending.publication_job_id is null
      and pending.next_check_at <= clock_timestamp()
      and item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
    order by pending.next_check_at
    for update of pending skip locked
    limit least(greatest(p_limit, 1), 10)
  ), claimed as (
    update private.catalog_update_reconciliations as pending
       set next_check_at = clock_timestamp() + interval '5 minutes'
      from due where pending.catalog_material_id = due.catalog_material_id
    returning pending.catalog_material_id, pending.marker, pending.baseline_version
  )
  select claimed.catalog_material_id, claimed.marker, claimed.baseline_version,
         material.drive_file_id, material.resource_key, connection.credential_id,
         catalog.feed_id, catalog.feed_revision
  from claimed
  join public.team_materials as material on material.id = claimed.catalog_material_id
  left join public.team_drive_connections as connection on connection.id = material.connection_id
  left join public.team_product_catalogs as catalog on catalog.material_id = claimed.catalog_material_id
  -- A Drive catalog as before; an R2 catalog by its feed. A row with neither is claimed and
  -- left, as the first function left it.
  where connection.id is not null or catalog.feed_id is not null;
end;
$$;
revoke all on function public.service_claim_catalog_reconciliations_v2(integer)
  from public, anon, authenticated;
grant execute on function public.service_claim_catalog_reconciliations_v2(integer) to service_role;

commit;
