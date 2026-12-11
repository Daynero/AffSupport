-- A cancelled video set says when it was cancelled.
--
-- The statements that cancel a set write `state` and `revision` and leave `updated_at` where it
-- was: `private.cancel_catalog_round_sets` (20261221180000) and the same UPDATE in the functions
-- around it (20261207172000:71,125; 20261207175000:309,355; 20261207220000:36). A set that was
-- never claimed therefore keeps `updated_at = created_at`, and every audit of production read
-- «cancelled at the moment it was created» (2026-12-10, space ec7bc82c: sets cancelled by the
-- 10-minute video deadline looked cancelled at birth).
--
-- One trigger instead of a patch in each of those bodies: it covers them all, and any that is
-- written later. It moves `updated_at` only on the step into `cancel_requested` or `canceled`,
-- and only when the statement itself did not set it. Nothing reads `updated_at` of a cancelled
-- set as a deadline: the readers that compare it (`private.settle_catalog_stuck_shapes`,
-- `private.settle_catalog_round_limits`, `public.service_claim_catalog_video_set`,
-- `private.launch_video_ready_just_now`) look only at sets that are accepted, preparing, unknown
-- or ready; the settle of cancellations only orders by it.
--
-- Additive: one function, one trigger. Past rows are not rewritten.

begin;

create or replace function private.stamp_catalog_video_set_cancel() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.updated_at is not distinct from old.updated_at then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function private.stamp_catalog_video_set_cancel()
  from public, anon, authenticated, service_role;

create or replace trigger catalog_video_set_cancel_time
  before update of state on private.catalog_video_sets
  for each row
  when (new.state in ('cancel_requested', 'canceled') and old.state is distinct from new.state)
  execute function private.stamp_catalog_video_set_cancel();

commit;
