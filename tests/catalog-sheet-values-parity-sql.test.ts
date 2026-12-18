import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  CATALOG_SHEET_TYPED_COLUMNS,
  catalogSheetValueProblem
} from '../packages/shared/src/team/catalog-sheet';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Vady 9eff2f2c, production 2026-12-18: «Save» in the catalog sheet editor was refused three
 * times in a row with INVALID_INPUT, and no edit was ever recorded. The editor accepted a value
 * the database function refuses (a tab, which a row pasted from a sheet carries), so the person
 * pressed a button that could not work. The editor may be stricter than the database, never
 * more lenient.
 */
const SAMPLES = [
  'plain',
  'with space',
  'a\tb',
  '\tlead',
  'trail\t',
  'a\nb',
  'a\rb',
  'a\u0001b',
  'a\u0008b',
  'a\u000bb',
  'a\u001fb',
  'a\u007fb',
  '12,00 USD',
  '12.5 USD',
  '12\t USD',
  'https://shop.test/p',
  'https://shop.test/p\tq',
  'https://shop.test/p q',
  'ftp://shop.test/p',
  '',
  ' ',
  'x'.repeat(100),
  'x'.repeat(101),
  'x'.repeat(200),
  'x'.repeat(201),
  'x'.repeat(2000),
  'x'.repeat(2001)
];

let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb({
    throughMigration: '20261228800000_catalog_sheet_edits_one_off.sql'
  });
}, 300_000);
afterAll(async () => {
  await db?.close();
});

it('never lets a value through that the database refuses', async () => {
  const lenient: string[] = [];
  for (const column of CATALOG_SHEET_TYPED_COLUMNS)
    for (const value of SAMPLES) {
      if (catalogSheetValueProblem(column, value) !== null) continue;
      const ok = (
        await db.root<{ ok: boolean }>('select private.catalog_sheet_value_ok($1, $2) as ok', [
          column,
          value
        ])
      )[0]!.ok;
      if (!ok) lenient.push(`${column}: ${JSON.stringify(value.slice(0, 40))}`);
    }
  expect(lenient).toEqual([]);
});
