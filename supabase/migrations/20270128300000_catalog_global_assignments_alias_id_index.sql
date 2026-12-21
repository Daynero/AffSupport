-- The image plan read 48 MB from disk per call, 260 000 calls: the heaviest reader of the prod disk.
--
-- Vady / Cho, 2026-12-21 (the 16:50–17:40 Kyiv incident: database at 95% CPU and the disk at its
-- ceiling, agents could not reach `team-recovery`). `public.service_catalog_global_alias_plan` asks, for
-- each ready alias of an image, `exists (select 1 from private.catalog_global_assignments x where
-- x.alias_id = a.id)`. That table has 874 000 rows (335 MB) and an index on `(id)`, `(catalog_id,
-- image_id)` and `(image_id, issued_slot)` only: nothing starts with `alias_id`, so every call reads the
-- whole table (2.04 million sequential scans, 5.8e11 rows read since 05.12).
--
-- On a copy of the same shape (876 000 rows, 6 000 aliases) the check went from 2 273 ms and 30 207
-- buffers to 16 ms and 1 262: a nested loop with an index-only scan instead of a hash over the table.
-- The index is `(alias_id, image_id)` so it also serves the composite foreign key
-- `(alias_id, image_id) -> catalog_global_aliases(id, image_id)` (deleting an alias, and its checks).
--
-- A plain `create index` holds a share lock (readers go on, writers wait) while it builds: a few seconds
-- for 874 000 rows. `lock_timeout` makes it give up rather than queue behind a long writer, and block
-- the writers queued behind itself; run it again then. Applying it twice changes nothing.
-- Forward-only; ROLLBACK.md names the reverse step.
begin;
set local lock_timeout = '5s';

create index if not exists catalog_global_assignments_alias_id_ix
  on private.catalog_global_assignments (alias_id, image_id);

commit;
