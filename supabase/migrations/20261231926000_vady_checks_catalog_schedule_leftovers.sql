-- Vady: a schedule left on a catalog in the trash (WATCHDOG.md C15), and the watchdog's quarantine
-- check (C16) joined into the class that already watches it.
--
-- Production, 2026-12-09 20:01 → 12-10: the videos of five catalogs of one space went to the trash.
-- Their schedules stayed: every two hours a round opened and failed SOURCE_CHANGED in a second —
-- forty failed rounds and forty-one video requests left `accepted` — and the user was told nothing.
--
--   catalog.trashed_but_scheduled     C15  a catalog whose sheet or video is in the trash still has
--                                          a schedule
--   catalog.r2_reconciliation_stuck   C16  (20261231922000, widened) a catalog parked for its
--                                          readback; now Drive spaces too
--
-- C16 is the same symptom as the first class, so it is not a second class: the function is
-- replaced and keeps the R2 cause 'r2_reconciliation' and its 20-minute threshold (the findings
-- already open keep their fingerprint, nothing is reported twice). A Drive space's catalog parked
-- for more than 30 minutes — WATCHDOG's threshold — is the cause 'drive_reconciliation'; Drive's
-- readback settles its own rounds, so one parked that long is a readback that failed.
-- No index is added. No healer (phase 4). Rollback: ROLLBACK.md.
begin;

-- C15 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_trashed_but_scheduled()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when sheet.id is null then 'catalog_missing'
              when sheet.lifecycle <> 'active' then 'catalog_trashed'
              when video.id is null or video.lifecycle <> 'active' then 'video_trashed'
              else 'catalog_unlinked' end,
         'catalog:' || item.catalog_material_id::text,
         item.team_id,
         jsonb_build_object(
           'interval', item.update_interval,
           'sheet_lifecycle', sheet.lifecycle,
           'video_lifecycle', video.lifecycle,
           'round_open', item.round_due_at is not null),
         (select max(j.observed_at) from private.catalog_settings_journal as j
          where j.catalog_material_id = item.catalog_material_id
            and 'isActive' = any (j.changed_fields))
  from public.team_catalog_updater_items as item
  left join public.team_materials as sheet on sheet.id = item.catalog_material_id
  left join public.team_materials as video on video.id = sheet.companion_of
  where item.update_interval is not null
    and not private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

-- C16 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_r2_reconciliation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when parked.storage_backend = 'r2' then 'r2_reconciliation' else 'drive_reconciliation' end,
         'catalog:' || parked.catalog_material_id::text,
         parked.team_id,
         jsonb_build_object(
           'reason', parked.reason,
           'never_retried', parked.never_retried,
           'round_due_at', parked.round_due_at,
           'attempt_id', parked.attempt_id,
           'attempt_result', parked.attempt_result,
           'failure_code', parked.failure_code),
         parked.since
  from (
    select item.catalog_material_id, item.team_id, item.round_due_at, team.storage_backend,
           item.next_attempt_at = 'infinity'::timestamptz as never_retried,
           case when pending.catalog_material_id is null then 'no_reconciliation_row'
                when pending.publication_job_id is not null then 'publication_job_unsettled'
                else 'readback_never_settles' end as reason,
           attempt.attempt_id, attempt.result as attempt_result, attempt.failure_code,
           coalesce(pending.created_at, attempt.ended_at, attempt.started_at,
                    catalog.last_update_error_at) as since
    from public.team_catalog_updater_items as item
    join public.teams as team on team.id = item.team_id
    left join private.catalog_update_reconciliations as pending
      on pending.catalog_material_id = item.catalog_material_id
    left join public.team_product_catalogs as catalog
      on catalog.material_id = item.catalog_material_id
    left join lateral (
      select a.attempt_id, a.result, a.failure_code, a.started_at, a.ended_at
      from public.team_catalog_update_attempts as a
      where a.catalog_material_id = item.catalog_material_id and a.team_id = item.team_id
      order by a.started_at desc
      limit 1
    ) as attempt on true
    where item.reconciliation_required
  ) as parked
  where parked.since is null
     or parked.since < pg_catalog.clock_timestamp()
          - case when parked.storage_backend = 'r2' then interval '20 minutes' else interval '30 minutes' end
$$;
revoke all on function private.vady_check_catalog_r2_reconciliation_stuck(),
  private.vady_check_catalog_trashed_but_scheduled()
  from public, anon, authenticated, service_role;

update private.vady_classes
   set title_uk = 'Каталоги не оновлюються: результат раунду не підтверджено'
 where class = 'catalog.r2_reconciliation_stuck';

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.trashed_but_scheduled', 'catalogs',
   'Каталог у кошику, а розклад оновлень лишився', 'vady_check_catalog_trashed_but_scheduled', 2);

commit;
