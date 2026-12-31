import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

const FILE = '20270428100000_empty_picture_pool_is_final.sql';
const EDITED = [
  'public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
  'private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
  'private.catalog_intent_variants_failed_park()',
  'public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
  'private.quick_catalog_receipt(uuid)',
  'public.service_retry_catalog_update(uuid, text, text, timestamptz)',
  'public.analytics_properties_are_safe_v2(jsonb)'
];
let db: TeamTestDb;
const bodies = async () =>
  Promise.all(
    EDITED.map(
      async name =>
        (await db.root<{ b: string }>('select pg_get_functiondef($1::regprocedure) b', [name]))[0]!
          .b
    )
  );
beforeAll(async () => {
  db = await createTeamTestDb();
}, 480_000);
afterAll(async () => {
  await db?.close();
});

it('names the empty pool in every function it edits, and its rollback takes all of it back', async () => {
  const after = await bodies();
  for (const body of after) expect(body).toMatch(/CATALOG_IMAGE_POOL_EMPTY|catalog_images_empty/u);
  await db.db.exec(readFileSync(`supabase/rollback/${FILE}`, 'utf8'));
  for (const body of await bodies())
    expect(body).not.toMatch(/CATALOG_IMAGE_POOL_EMPTY|catalog_images_empty/u);
  await db.db.exec(`begin; ${readFileSync(`supabase/migrations/${FILE}`, 'utf8')} commit;`);
  expect(await bodies()).toEqual(after);
});
