import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  catalogContentLinkProblem,
  catalogContentPriceText,
  catalogContentTextProblem
} from '../packages/shared/src/team/catalog-content-change';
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
  'Https://shop.test/p',
  'https://shop.test/p\tq',
  'https://shop.test/p q',
  'https://shop.test/p\nq',
  'https://shop.test/p\u0001q',
  'https://shop.test/p\u007fq',
  'https://shop.test/p\u001fq',
  'https://shop.test/p\u0080q',
  'https://shop.test/p\u009fq',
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
  db = await createTeamTestDb({
    throughMigration: '20270217100000_catalog_content_find_everywhere.sql'
  });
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
    ['Https://shop.test/p', 'not_https'],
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

/**
 * Wave 5b: a title or a description the plan lets through must be one the database writes
 * (`private.catalog_sheet_value_ok`), and the price format is the one the sheet's `price` rule
 * accepts (`catalogContentPriceText`).
 */
const TEXT_SAMPLES = [
  'Soft Polo',
  'Ü ї 日本',
  'a\tb',
  'a\nb',
  'a\rb',
  'a\u0001b',
  'a\u0007b',
  'a\u000bb',
  'a\u001fb',
  'a\u007fb',
  'a\u0085b',
  'a\u0080b',
  'a\u0090b',
  'a\u009fb',
  '🔥'.repeat(200),
  '🔥'.repeat(201),
  'a\u2028b',
  '',
  ' ',
  '   \t',
  'x'.repeat(200),
  'x'.repeat(201),
  'x'.repeat(9999),
  'x'.repeat(10_000),
  'line one\nline two'
];

it('never lets a title or a description through that the database refuses', async () => {
  const lenient: string[] = [];
  for (const field of ['title', 'description'] as const)
    for (const value of TEXT_SAMPLES) {
      if (catalogContentTextProblem(field, value) !== null) continue;
      const ok = (
        await db.root<{ ok: boolean }>('select private.catalog_sheet_value_ok($1, $2) as ok', [
          field,
          value
        ])
      )[0]!.ok;
      if (!ok) lenient.push(`${field}:${JSON.stringify(value.slice(0, 20))}`);
    }
  expect(lenient).toEqual([]);
});

it('writes a price as the sheet reads it', async () => {
  for (const price of [1, 12, 999_999]) {
    const text = catalogContentPriceText(price);
    expect(text).toBe(`${price},00 USD`);
    expect(
      (
        await db.root<{ ok: boolean }>('select private.catalog_sheet_value_ok($1, $2) as ok', [
          'price',
          text
        ])
      )[0]!.ok
    ).toBe(true);
  }
});
