-- Segments of a catalog of several creatives may start past row 399.
--
-- 20261227600000 raised a catalog to 2 500 products: row_count and row_start + row_count of the
-- segment tables went to 2 500, but row_start kept «between 0 and 399». Production 2026-12-08: a
-- Launch of three videos × 300 products in an R2 space wrote its third segment at row 600 and
-- every generate failed (launch_catalog_video_segments_row_start_check → INVALID_RESPONSE); the
-- same on 07.12 with 3 × 200. The start of a segment now follows the catalog's own limit.

begin;

alter table private.launch_catalog_video_segments
  drop constraint launch_catalog_video_segments_row_start_check,
  add constraint launch_catalog_video_segments_row_start_check check (row_start between 0 and 2499);

alter table private.catalog_publication_target_segments
  drop constraint catalog_publication_target_segments_row_start_check,
  add constraint catalog_publication_target_segments_row_start_check check (row_start between 0 and 2499);

alter table private.catalog_updater_variant_segments
  drop constraint catalog_updater_variant_segments_row_start_check,
  add constraint catalog_updater_variant_segments_row_start_check check (row_start between 0 and 2499);

commit;
