-- The Vady pass read 257 MB from the disk per call, every ten minutes: the second heaviest reader of prod.
--
-- Vady / Cho, 2026-12-21 (the 16:50–17:40 Kyiv incident: database at 95% CPU and the disk at its
-- ceiling). `private.vady_run_pass` ran 1 355 times at 6.1 s on average; two checks of it were 2 s each:
--
-- 1. `catalog.new_error_fingerprint` asks for the error events of the last 24 hours. The only index
--    that fits, `(error_fingerprint, occurred_at)`, holds every error event there ever was and cannot
--    tell the last day from the rest: the plan read that whole index and fetched the row of each from
--    the table to look at `created_at`. This adds a covering partial index on the error events by
--    `created_at`: the check reads it alone, no row of the table at all. On a copy of the shape
--    (600 000 events) 24 093 buffers and 1 433 ms became 173 buffers and 10 ms.
-- 2. `catalog.restitch_prep_mismatch` asks for the `restitch_prep_rejected` journal records of the last
--    24 hours. Nothing indexes them by that, so it read all of `agent_journal_records` (1.2 million
--    rows, 264 MB). This adds a partial index on exactly those records: 24 243 buffers and 644 ms
--    became 526 and 18 ms on a copy, and it stays as small as the number of such records.
--
-- Both are partial, so they cost the writers almost nothing. Nothing else changes: no column, no
-- constraint, no function. A plain `create index` holds a share lock while it builds, and writers wait;
-- on prod these are built with `create index concurrently` beforehand (the same names), and this file
-- then finds them and does nothing. `lock_timeout` bounds the wait for the lock everywhere else.
-- Applying it twice changes nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;
set local lock_timeout = '5s';

create index if not exists analytics_events_error_created_cover_ix
  on public.analytics_events (created_at desc)
  include (error_fingerprint, error_code, tool, error_stage, user_id)
  where error_fingerprint is not null;

create index if not exists agent_journal_records_prep_rejected_ix
  on public.agent_journal_records (recorded_at desc, installation_id)
  where category = 'stitcher' and code = 'restitch_prep_rejected';

commit;
