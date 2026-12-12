-- Review of 20261231910000 (R2 reconciliation), point 2.
--
-- A round whose write began and then failed waits for a readback (reconciliation_required, a row
-- in private.catalog_update_reconciliations). The readback either proves the write landed
-- (`delivered`), proves it did not (`unchanged`), or proves nothing (`inconclusive`: the feed or
-- the sheet cannot be read, another marker with a moved revision, a trashed file). An
-- inconclusive readback, or a settlement the database keeps refusing, left the row to be read
-- again every five minutes for ever, and the catalog's schedule stood still: no next round opens
-- while one awaits reconciliation.
--
-- 1. A limit. A legacy reconciliation (not a publication's) that is a day old and has been read
--    back at least twelve times (an hour of checks; `readback_checks`, counted by the v2 claim) is
--    closed: the round ends `failed` with PROCESS_RESULT_UNCERTAIN — what it is, a result nobody
--    could confirm — and the catalog is free, its schedule goes on. The next round writes the
--    whole catalog again from what the database holds. A claim that never ran (an edge function
--    still on the first claim) counts nothing, so no round is closed unread.
--
-- Additive: one column with a default, one new function and cron job, the v2 claim (this
-- branch's own, 20261231910000) replaced with the same signature.
begin;

alter table private.catalog_update_reconciliations
  add column readback_checks integer not null default 0;

create or replace function public.service_claim_catalog_reconciliations_v2(p_limit integer default 3)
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
       set next_check_at = clock_timestamp() + interval '5 minutes',
           -- 20261231941000: how many readbacks this round has had (the limit below).
           readback_checks = pending.readback_checks + 1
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

-- 1. The limit.
create function private.close_overdue_catalog_reconciliations(p_limit integer default 10)
returns integer language plpgsql security definer set search_path = '' as $fn$
declare r record; due timestamptz; n integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    select pending.catalog_material_id, item.team_id
    from private.catalog_update_reconciliations as pending
    join public.team_catalog_updater_items as item
      on item.catalog_material_id = pending.catalog_material_id
    where pending.publication_job_id is null
      and pending.created_at < clock_timestamp() - interval '24 hours'
      and pending.readback_checks >= 12
      and item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
      and not private.settle_row_deferred('catalog_reconciliation_overdue', pending.catalog_material_id)
    order by pending.created_at
    limit p_limit
  loop
    begin
      perform 1 from public.team_materials where id = r.catalog_material_id for update;
      select item.round_due_at into due
        from public.team_catalog_updater_items as item
       where item.catalog_material_id = r.catalog_material_id and item.reconciliation_required
         and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
       for update;
      if found then
        delete from private.catalog_update_reconciliations
         where catalog_material_id = r.catalog_material_id and publication_job_id is null;
        update public.team_catalog_update_attempts
           set result = 'failed', failure_code = 'PROCESS_RESULT_UNCERTAIN',
               ended_at = coalesce(ended_at, clock_timestamp())
         where catalog_material_id = r.catalog_material_id and team_id = r.team_id
           and round_due_at is not distinct from due and result in ('unknown', 'running');
        update public.team_catalog_updater_items
           set reconciliation_required = false, round_due_at = null, attempts = 0,
               lease_owner = null, lease_expires_at = null, next_attempt_at = clock_timestamp()
         where catalog_material_id = r.catalog_material_id;
        insert into public.team_catalog_events(team_id, material_id, event_kind)
        values (r.team_id, r.catalog_material_id, 'sync_state');
        n := n + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_reconciliation_overdue', r.catalog_material_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_reconciliation_overdue', r.catalog_material_id,
        sqlstate, sqlerrm);
    end;
  end loop;
  return n;
end $fn$;
revoke all on function private.close_overdue_catalog_reconciliations(integer)
  from public, anon, authenticated, service_role;

select cron.schedule('soty-catalog-overdue-reconciliations', '*/10 * * * *',
  $cron$select private.close_overdue_catalog_reconciliations()$cron$);

commit;
