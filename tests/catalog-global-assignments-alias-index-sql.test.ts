import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * `service_catalog_global_alias_plan` asks, per ready alias, whether any assignment uses it. With no
 * index starting at `alias_id` every call read the whole assignments table: 48 MB from disk per call,
 * 260 000 calls on prod (the 2026-12-21 disk incident). 20270128300000 adds the index.
 */
const MIGRATION = '20270128300000_catalog_global_assignments_alias_id_index.sql';
let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('has a valid index on private.catalog_global_assignments that starts with alias_id', async () => {
  const found = await db.root<{ n: number }>(
    `select count(*)::int as n
       from pg_catalog.pg_index ix
      where ix.indrelid = 'private.catalog_global_assignments'::regclass
        and ix.indkey[0] = (select attnum from pg_catalog.pg_attribute
                             where attrelid = ix.indrelid and attname = 'alias_id')
        and ix.indisvalid and ix.indisready`
  );
  expect(found[0]!.n).toBeGreaterThanOrEqual(1);
});

it('the existence check the plan makes reads that index, not the table', async () => {
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into private.catalog_global_assignments(catalog_id, image_id, alias_id, issued_slot, generation)
       select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), g, ((g - 1) / 200) + 1
         from generate_series(1, 20000) g`
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await db.root('analyze private.catalog_global_assignments');
  const plan = await db.root<Record<string, string>>(
    "explain select 1 from private.catalog_global_assignments x where x.alias_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'"
  );
  const text = plan.map(row => Object.values(row)[0]).join('\n');
  expect(text).toMatch(/Index/);
  expect(text).not.toMatch(/Seq Scan/);
});
