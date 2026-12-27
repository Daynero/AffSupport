import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Deleting a material for good read every table that has a foreign key onto `team_materials` in
 * full, because their referencing columns had no index: about a second per deleted file on prod
 * (330 000 rows in one of them), and the statement timeout for a folder. 20270128100000 gives the 25
 * largest an index on that column.
 */
const MIGRATION = '20270128100000_team_materials_foreign_keys_have_indexes.sql';
const OWNER = 'c8500000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string;

/** Every foreign key onto `team_materials` whose referencing table is over 2 MB on prod. */
const INDEXED: Array<[string, string, string]> = [
  ['private', 'catalog_video_restitch_candidates', 'material_id'],
  ['private', 'restitch_selection_candidates', 'material_id'],
  ['public', 'team_materials', 'folder_trash_root'],
  ['public', 'team_materials', 'companion_of'],
  ['public', 'space_uploads', 'parent_material_id'],
  ['public', 'space_uploads', 'result_material_id'],
  ['private', 'restitch_selection_roots', 'source_material_id'],
  ['public', 'team_operations', 'result_material_id'],
  ['public', 'team_operations', 'destination_folder_id'],
  ['public', 'team_operations', 'source_material_id'],
  ['private', 'catalog_video_restitch_contexts', 'source_material_id'],
  ['private', 'team_operation_intents', 'version_of_material_id'],
  ['private', 'team_operation_intents', 'replace_material_id'],
  ['private', 'catalog_video_sets', 'source_material_id'],
  ['private', 'catalog_video_sets', 'catalog_material_id'],
  ['public', 'team_product_catalogs', 'video_material_id'],
  ['private', 'catalog_updater_variant_requests', 'source_material_id'],
  ['private', 'catalog_updater_variant_requests', 'catalog_material_id'],
  ['private', 'catalog_publication_link_receipts', 'material_id'],
  ['private', 'catalog_variant_round_snapshots', 'catalog_material_id'],
  ['private', 'catalog_variant_round_snapshots', 'source_material_id'],
  ['private', 'catalog_video_r2_copies', 'source_material_id'],
  ['private', 'restitch_process_aliases', 'source_material_id'],
  ['public', 'team_material_links', 'derivative_material_id'],
  ['public', 'team_material_links', 'source_material_id']
];

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
  await createUser(db, { id: OWNER, email: 'fk-indexes@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('FK indexes')")
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('every listed foreign key onto team_materials has an index that starts with its column', async () => {
  const missing: string[] = [];
  for (const [schema, table, column] of INDEXED) {
    const found = await db.root<{ n: number }>(
      `select count(*)::int as n
         from pg_catalog.pg_constraint con
         join pg_catalog.pg_class rel on rel.oid = con.conrelid
         join pg_catalog.pg_namespace ns on ns.oid = rel.relnamespace
         join pg_catalog.pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
        where con.contype = 'f' and con.confrelid = 'public.team_materials'::regclass
          and ns.nspname = $1 and rel.relname = $2 and att.attname = $3
          and exists (select 1 from pg_catalog.pg_index ix
                       where ix.indrelid = con.conrelid and ix.indkey[0] = con.conkey[1]
                         and ix.indisvalid and ix.indisready)`,
      [schema, table, column]
    );
    if (found[0]!.n !== 1) missing.push(`${schema}.${table}.${column}`);
  }
  expect(missing).toEqual([]);
});

it('the check a deleted row makes on the folder it was trashed with reads an index, not the table', async () => {
  // 20 000 rows: enough that the planner prefers the index to reading them all.
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.team_materials(team_id, connection_id, drive_file_id, name, kind, mime_type)
       select $1, gen_random_uuid(), 'f' || g, 'file ' || g, 'file', 'image/png' from generate_series(1, 20000) g`,
      [team]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await db.root('analyze public.team_materials');
  const plan = await db.root<Record<string, string>>(
    'explain select 1 from only public.team_materials x where x.folder_trash_root = gen_random_uuid() for key share of x'
  );
  const text = plan.map(row => Object.values(row)[0]).join('\n');
  expect(text).toMatch(/Index/);
  expect(text).not.toMatch(/Seq Scan/);
});
