import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Every deleted row of `team_materials` makes Postgres look for it in each table that has a foreign
 * key onto it. Without an index the look reads the whole table, so deleting one file costs more as
 * the product grows. 20270128100000 gave the large tables an index; this keeps it that way.
 */
const OWNER = 'c8600000-0000-4000-8000-000000000001';
const ROWS = 20_000;
let db: TeamTestDb, team: string;

/**
 * The keys that go without an index on purpose. On prod, 2026-12-25, each of these tables was under
 * 2 MB (the largest: `space_catalog_variant_sets`, 1.7 MB) or not there yet (`space_share_links`,
 * `catalog_reinsert_candidates`). At those sizes an index on every one of them saved about 1 ms of
 * the 8 ms a file costs. A new key belongs here only if its table stays small.
 */
const SMALL = [
  'private.catalog_name_aliases.material_id',
  'private.catalog_publication_baseline_checks.source_material_id',
  'private.catalog_publication_cell_writes.catalog_material_id',
  'private.catalog_publication_target_segments.source_material_id',
  'private.catalog_publication_targets.source_material_id',
  'private.catalog_r2_slot_swaps.catalog_material_id',
  'private.catalog_reinsert_candidates.origin_catalog_id',
  'private.catalog_reinsert_candidates.result_material_id',
  'private.catalog_rename_requests.material_id',
  'private.catalog_updater_variant_segments.catalog_material_id',
  'private.catalog_updater_variant_segments.source_material_id',
  'private.catalog_video_foreground_authorities.source_material_id',
  'private.catalog_video_recipe_references.catalog_material_id',
  'private.catalog_video_replacement_absences.catalog_material_id',
  'private.catalog_video_replacements.old_video_material_id',
  'private.catalog_video_replacements.source_material_id',
  'private.launch_catalog_video_segments.material_id',
  'private.launch_creative_images.material_id',
  'private.meta_catalog_uploads.material',
  'private.space_catalog_variant_sets.round_catalog_id',
  'private.space_catalog_variant_sets.source_material_id',
  'private.task_attachment_cleanup.material_id',
  'private.team_library_attempts.result_material_id',
  'private.team_material_group_intents.source_material_id',
  'private.team_transfer_grants.destination_folder_id',
  'private.team_transfer_grants.material_id',
  'private.transcript_translations.video_id',
  'public.space_share_links.material_id',
  'public.team_library_results.material_id',
  'public.team_library_results.source_material_id',
  'public.team_restitch_sources.material_id',
  'public.team_upload_batch_items.material_id'
];

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'cheap-delete@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Cheap delete')")
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.team_materials(team_id, connection_id, drive_file_id, name, kind, mime_type)
       select $1, gen_random_uuid(), 'f' || g, 'file ' || g, 'file', 'image/png' from generate_series(1, ${ROWS}) g`,
      [team]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await db.root('analyze public.team_materials');
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** Rows this session has read by whole-table scans and not yet reported. */
async function scanned(): Promise<number> {
  const read = await db.root<{ n: number }>(
    `select coalesce(sum(seq_tup_read), 0)::int as n from pg_catalog.pg_stat_xact_all_tables
      where schemaname in ('public', 'private')`
  );
  return read[0]!.n;
}

/** Rows read by whole-table scans while one file is deleted; the deletion is rolled back. */
async function rowsScannedByOneDeletion(): Promise<number> {
  await db.root('begin');
  try {
    // The plans of the checks are kept for the session: each measurement makes its own.
    await db.root('discard plans');
    const before = await scanned();
    const gone = await db.root<{ id: string }>(
      "delete from public.team_materials where team_id = $1 and drive_file_id = 'f7' returning id",
      [team]
    );
    expect(gone).toHaveLength(1);
    return (await scanned()) - before;
  } finally {
    await db.root('rollback');
  }
}

it('a foreign key onto team_materials has an index, or its table is known to be small', async () => {
  const bare = await db.root<{ key: string }>(
    `select ns.nspname || '.' || rel.relname || '.' || att.attname as key
       from pg_catalog.pg_constraint con
       join pg_catalog.pg_class rel on rel.oid = con.conrelid
       join pg_catalog.pg_namespace ns on ns.oid = rel.relnamespace
       join pg_catalog.pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[pg_catalog.array_position(con.confkey, (
              select id.attnum from pg_catalog.pg_attribute id
               where id.attrelid = con.confrelid and id.attname = 'id'))]
      where con.contype = 'f' and con.confrelid = 'public.team_materials'::regclass
        and not exists (
          select 1 from pg_catalog.pg_index ix
           where ix.indrelid = con.conrelid and ix.indisvalid
             and (ix.indpred is null
               or pg_catalog.pg_get_expr(ix.indpred, ix.indrelid) = '(' || att.attname || ' IS NOT NULL)')
             and (ix.indkey[0] = att.attnum
               or (ix.indkey[0] = any(con.conkey) and ix.indkey[1] = att.attnum)))
      order by 1`
  );
  expect(bare.map(row => row.key).filter(key => !SMALL.includes(key))).toEqual([]);
});

it('deleting one file does not read the other files of the database', async () => {
  expect(await rowsScannedByOneDeletion()).toBeLessThan(ROWS / 10);

  // The same count sees the fault it is here for.
  await db.root('drop index public.team_materials_folder_trash_root_ix');
  expect(await rowsScannedByOneDeletion()).toBeGreaterThanOrEqual(ROWS - 1);
});
