-- Vady 5d84c2db, 2026-12-14 (space «SOTY (R2)»): catalog.no_recent_success told «no successful
-- update» of a catalog whose 3 h schedule had been turned on five minutes earlier. The check counted
-- from the last success, or from the catalog's creation that morning, so turning a schedule on (or
-- back on) over anything older than the limit raised it at once.
--
-- The count now starts at the later of that and the last time the schedule was turned on or changed
-- (`private.catalog_settings_journal`, 20261204170000). `greatest` ignores a null, so a catalog
-- with no journalled change counts as before. The function is 20261231996970's with that one change.
-- Forward-only; see ROLLBACK.md.
create or replace function private.vady_check_catalog_no_recent_success()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when latest.result is null then 'no_attempt'
              when latest.result = 'failed' then 'latest_failed:' || private.vady_key(latest.failure_code)
              else 'latest_' || private.vady_key(latest.result) end,
         'catalog:' || item.catalog_material_id::text,
         item.team_id,
         jsonb_build_object(
           'interval', item.update_interval,
           'last_success_at', catalog.last_updated_at,
           'scheduled_since', scheduled.since,
           'latest_result', latest.result,
           'latest_failure_code', latest.failure_code,
           'last_error_code', catalog.last_update_error),
         greatest(coalesce(catalog.last_updated_at, catalog.created_at), scheduled.since)
  from public.team_catalog_updater_items as item
  join public.team_product_catalogs as catalog on catalog.material_id = item.catalog_material_id
  left join lateral (
    select a.result, a.failure_code, a.started_at, a.actual_changes
    from public.team_catalog_update_attempts as a
    where a.catalog_material_id = item.catalog_material_id
    order by a.started_at desc limit 1
  ) as latest on true
  -- When the schedule was last turned on or changed: nothing was due before that.
  left join lateral (
    select j.observed_at as since
    from private.catalog_settings_journal as j
    where j.catalog_material_id = item.catalog_material_id and j.source = 'change'
      and j.changed_fields && array['updateInterval', 'schedule', 'isActive']
    order by j.observed_at desc limit 1
  ) as scheduled on true
  where item.update_interval is not null
    and not item.reconciliation_required
    and greatest(coalesce(catalog.last_updated_at, catalog.created_at), scheduled.since)
          < pg_catalog.clock_timestamp()
          - (2 * private.catalog_updater_interval(item.update_interval) + interval '1 hour')
    -- A stuck attempt is catalog.attempt_stuck's. With the round sweep, a round still under way
    -- is either its to end or C01's to tell: never this class's.
    and not coalesce(latest.result in ('running', 'unknown')
             and (latest.started_at < pg_catalog.clock_timestamp() - interval '2 hours'
                  or private.vady_self_heals('private.close_stalled_catalog_rounds(integer)')), false)
    -- The computer was silent, or the person must act (sign in, share, fix the source): not ours.
    and not coalesce(latest.result = 'partial'
             and coalesce(latest.actual_changes ->> '_videoKeptReason', '') = 'COMPUTER_SILENT', false)
    and not (coalesce(latest.failure_code, '') = any (private.vady_user_failure_codes()))
    and private.team_workspace_allowed(item.team_id)
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;
