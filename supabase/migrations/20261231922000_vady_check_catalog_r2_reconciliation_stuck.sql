-- Vady, the first class: catalog.r2_reconciliation_stuck.
--
-- Production, 2026-12-09/10: a round of an R2 catalog wrote its feed, then failed after the write
-- (a lock timeout while counting picture uses). Such a round is `unknown`: the item is parked
-- with reconciliation_required and next_attempt_at = infinity until a readback settles it. The
-- readback knew Drive alone — service_claim_catalog_reconciliations joins the Drive connection, so
-- for an R2 catalog it moved next_check_at on by five minutes and handed nothing out. Nine
-- catalogs in four spaces showed «Результат ще не підтверджено» and were not updated until they
-- were released by hand.
--
-- The check reports every catalog of an R2 space that has been parked that way for more than 20
-- minutes — four turns of the five-minute readback, so a round the readback settles (20261231910000
-- teaches it R2) is not reported. Why it is still parked is in the evidence:
-- * 'readback_never_settles' — a reconciliation row exists and nothing has resolved it;
-- * 'no_reconciliation_row'  — parked with nothing to resolve it at all (the quarantine of a claim
--   that found its round's attempt missing or unknown, 20261207198000);
-- * 'publication_job_unsettled' — the row belongs to a video-cell publication job.
-- One finding (cause 'r2_reconciliation'), a subject per catalog ('catalog:<material id>').
-- No healer: releasing a round whose write is unconfirmed is the owner's word, not a retry.
begin;

create function private.vady_check_catalog_r2_reconciliation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'r2_reconciliation'::text,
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
    select item.catalog_material_id, item.team_id, item.round_due_at,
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
    where item.reconciliation_required and team.storage_backend = 'r2'
  ) as parked
  where parked.since is null
     or parked.since < pg_catalog.clock_timestamp() - interval '20 minutes'
$$;
revoke all on function private.vady_check_catalog_r2_reconciliation_stuck()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.r2_reconciliation_stuck', 'catalogs',
   'Каталоги R2 не оновлюються: результат раунду не підтверджено',
   'vady_check_catalog_r2_reconciliation_stuck', 3);

commit;
