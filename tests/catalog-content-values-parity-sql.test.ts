import { afterAll, beforeAll, expect, it } from 'vitest';
import { catalogContentLinkProblem } from '../packages/shared/src/team/catalog-content-change';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 091 wave 5: a link the preview lets through must be one the database writes
 * (`private.catalog_content_link_ok`: the editor's `link` rule, https only, at most 2 000). The
 * preview may be stricter than the database, never more lenient — the lesson of Vady 9eff2f2c
 * (catalog-sheet-values-parity-sql.test.ts).
 */
const SAMPLES = [
  'https://shop.test/p',
  'https://shop.test/p?a=1&b=2#f',
  'HTTPS://SHOP.TEST/P',
  'https://shop.test/p\tq',
  'https://shop.test/p q',
  'https://shop.test/p\nq',
  'https://shop.test/p\u0001q',
  'https://shop.test/p\u007fq',
  'https://shop.test/p\u001fq',
  'https://shop.test/p\u00a0q',
  'https://shop.test/p\u2028q',
  'http://shop.test/p',
  'javascript:alert(1)',
  'ftp://shop.test/p',
  'https://',
  'https:// shop.test',
  '',
  ' ',
  `https://shop.test/${'x'.repeat(1982)}`,
  `https://shop.test/${'x'.repeat(1983)}`,
  `https://shop.test/${'x'.repeat(2500)}`,
  'https://shop.test/ü?q=ї'
];

let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: '20270127100000_catalog_content_followup.sql' });
}, 300_000);
afterAll(async () => {
  await db?.close();
});

it('never lets a link through that the database refuses', async () => {
  const lenient: string[] = [];
  for (const value of SAMPLES) {
    if (catalogContentLinkProblem(value) !== null) continue;
    const ok = (
      await db.root<{ ok: boolean }>('select private.catalog_content_link_ok($1) as ok', [value])
    )[0]!.ok;
    if (!ok) lenient.push(JSON.stringify(value.slice(0, 40)));
  }
  expect(lenient).toEqual([]);
});

it('refuses what the rules name, as the database does', async () => {
  for (const [value, code] of [
    ['http://shop.test/p', 'not_https'],
    ['javascript:alert(1)', 'not_https'],
    ['https://shop.test/p q', 'whitespace'],
    ['https://shop.test/p\tq', 'whitespace'],
    ['https://shop.test/p\u0001q', 'line_break'],
    ['https://shop.test/p\u007fq', 'line_break'],
    [`https://shop.test/${'x'.repeat(1983)}`, 'too_long'],
    ['', 'empty']
  ] as const) {
    expect(catalogContentLinkProblem(value), value.slice(0, 30)).toBe(code);
    expect(
      (
        await db.root<{ ok: boolean }>('select private.catalog_content_link_ok($1) as ok', [value])
      )[0]!.ok,
      value.slice(0, 30)
    ).toBe(false);
  }
});
