-- Deleting a material «for good» costs a second on prod, and grows with the data.
--
-- Vady / Minerva, 2026-12-21. `service_delete_space_materials_for_good` (20270101300000), «Empty the
-- trash» and the sweeper delete rows of `public.team_materials`. Each deleted row makes PostgreSQL check
-- every foreign key that points at it, and about sixty of them point at it. Most have no index on the
-- referencing column, so each check reads the whole referencing table: on prod one check of
-- `private.catalog_video_restitch_candidates` (330 000 rows, 95 MB) takes 0.5 s, `folder_trash_root`
-- and `companion_of` of `team_materials` itself 0.1 s each, and so on. Together about a second per
-- deleted file (26 calls, mean 984 ms, max 4.1 s; the trash passes up to 7.8 s). A folder of fifty
-- files, or the sweeper's 200 roots, runs into the statement timeout, and the web says «Storage does
-- not answer». The same missing indexes slow the recursive read of a folder's trashed children.
--
-- This adds an index on the referencing column of each foreign key onto `team_materials` whose table is
-- over 2 MB on prod (25 of them). Partial (`where column is not null`): most of these columns are null in
-- most rows, so an index stays small and costs the writers almost nothing. Nothing else changes: no
-- column, no constraint, no function.
--
-- A plain `create index` holds a share lock (readers go on, writers wait) while it builds: seconds on the
-- largest table. `lock_timeout` makes it give up rather than queue behind a long writer, and block the
-- writers queued behind itself; run it again then. Applying it twice changes nothing.
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;
set local lock_timeout = '5s';

create index if not exists catalog_video_restitch_candidates_material_id_ix
  on private.catalog_video_restitch_candidates (material_id) where material_id is not null;
create index if not exists restitch_selection_candidates_material_id_ix
  on private.restitch_selection_candidates (material_id) where material_id is not null;
create index if not exists team_materials_folder_trash_root_ix
  on public.team_materials (folder_trash_root) where folder_trash_root is not null;
create index if not exists team_materials_companion_of_ix
  on public.team_materials (companion_of) where companion_of is not null;
create index if not exists space_uploads_parent_material_id_ix
  on public.space_uploads (parent_material_id) where parent_material_id is not null;
create index if not exists space_uploads_result_material_id_ix
  on public.space_uploads (result_material_id) where result_material_id is not null;
create index if not exists restitch_selection_roots_source_material_id_ix
  on private.restitch_selection_roots (source_material_id) where source_material_id is not null;
create index if not exists team_operations_result_material_id_ix
  on public.team_operations (result_material_id) where result_material_id is not null;
create index if not exists team_operations_destination_folder_id_ix
  on public.team_operations (destination_folder_id) where destination_folder_id is not null;
create index if not exists team_operations_source_material_id_ix
  on public.team_operations (source_material_id) where source_material_id is not null;
create index if not exists catalog_video_restitch_contexts_source_material_id_ix
  on private.catalog_video_restitch_contexts (source_material_id) where source_material_id is not null;
create index if not exists team_operation_intents_version_of_material_id_ix
  on private.team_operation_intents (version_of_material_id) where version_of_material_id is not null;
create index if not exists team_operation_intents_replace_material_id_ix
  on private.team_operation_intents (replace_material_id) where replace_material_id is not null;
create index if not exists catalog_video_sets_source_material_id_ix
  on private.catalog_video_sets (source_material_id) where source_material_id is not null;
create index if not exists catalog_video_sets_catalog_material_id_ix
  on private.catalog_video_sets (catalog_material_id) where catalog_material_id is not null;
create index if not exists team_product_catalogs_video_material_id_ix
  on public.team_product_catalogs (video_material_id) where video_material_id is not null;
create index if not exists catalog_updater_variant_requests_source_material_id_ix
  on private.catalog_updater_variant_requests (source_material_id) where source_material_id is not null;
create index if not exists catalog_updater_variant_requests_catalog_material_id_ix
  on private.catalog_updater_variant_requests (catalog_material_id) where catalog_material_id is not null;
create index if not exists catalog_publication_link_receipts_material_id_ix
  on private.catalog_publication_link_receipts (material_id) where material_id is not null;
create index if not exists catalog_variant_round_snapshots_catalog_material_id_ix
  on private.catalog_variant_round_snapshots (catalog_material_id) where catalog_material_id is not null;
create index if not exists catalog_variant_round_snapshots_source_material_id_ix
  on private.catalog_variant_round_snapshots (source_material_id) where source_material_id is not null;
create index if not exists catalog_video_r2_copies_source_material_id_ix
  on private.catalog_video_r2_copies (source_material_id) where source_material_id is not null;
create index if not exists restitch_process_aliases_source_material_id_ix
  on private.restitch_process_aliases (source_material_id) where source_material_id is not null;
create index if not exists team_material_links_derivative_material_id_ix
  on public.team_material_links (derivative_material_id) where derivative_material_id is not null;
create index if not exists team_material_links_source_material_id_ix
  on public.team_material_links (source_material_id) where source_material_id is not null;

commit;
