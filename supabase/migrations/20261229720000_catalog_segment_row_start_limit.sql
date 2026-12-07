-- A segment of a long catalog may start past row 399.
--
-- 20261227600000 let a catalog hold 2 500 products and widened `row_count` and
-- `row_start + row_count` on the three segment tables, but left each table's own
-- `row_start between 0 and 399`. A catalog of several creatives whose rows run past 400
-- therefore could not be accepted: the third creative of a 3 x 200 launch starts at row 400
-- (production, 2026-12-07: `launch_catalog_video_segments_row_start_check`, 502 from
-- `drive-ops/launches/generate`, eleven times in an hour for one R2 space).
--
-- Additive: the bound only widens, so every stored row already satisfies it.

begin;
set local lock_timeout = '5s';

alter table private.launch_catalog_video_segments
  drop constraint launch_catalog_video_segments_row_start_check,
  add constraint launch_catalog_video_segments_row_start_check
    check (row_start between 0 and 2499);

alter table private.catalog_publication_target_segments
  drop constraint catalog_publication_target_segments_row_start_check,
  add constraint catalog_publication_target_segments_row_start_check
    check (row_start between 0 and 2499);

alter table private.catalog_updater_variant_segments
  drop constraint catalog_updater_variant_segments_row_start_check,
  add constraint catalog_updater_variant_segments_row_start_check
    check (row_start between 0 and 2499);

commit;
