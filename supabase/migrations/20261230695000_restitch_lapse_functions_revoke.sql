-- perf-pickup (2026-12-09): the two functions of 20261230650000 are no one's to call.
--
-- pgTAP on the 1.8.2 release tree (team-restitch, «anonymous callers cannot execute any re-stitch
-- function»): 20261230650000 created private.count_catalog_restitch_lease_lapses() and
-- private.catalog_restitch_lapse_pause(smallint) without revoking the default EXECUTE of PUBLIC, so
-- anon and authenticated could call them. Neither reads or writes anything a caller could not see
-- (a trigger function and an immutable arithmetic), but no private function is callable from
-- outside, and this file closes them as every other migration of 600000–690000 does its own.
--
-- Who still runs them:
-- * count_catalog_restitch_lease_lapses() is a trigger function: a trigger runs it without asking
--   the updating role for EXECUTE (it was checked once, at create trigger);
-- * catalog_restitch_lapse_pause(smallint) is called inside public.service_claim_restitch_job and
--   private.requeue_silent_space_variant (20261230680000), both security definer, so as their owner.
-- Every other function of 20261230600000–20261230690000 already revokes its own (checked
-- 2026-12-09).
--
-- Idempotent. Rollback: ROLLBACK.md.
begin;

revoke all on function private.count_catalog_restitch_lease_lapses()
  from public, anon, authenticated, service_role;
revoke all on function private.catalog_restitch_lapse_pause(smallint)
  from public, anon, authenticated, service_role;

commit;
