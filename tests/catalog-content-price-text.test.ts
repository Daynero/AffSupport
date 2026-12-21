import { describe, expect, it } from 'vitest';
import {
  catalogContentPriceText,
  catalogContentTextProblem,
  planCatalogContentChange,
  type CatalogContentAction,
  type CatalogContentRecord
} from '../packages/shared/src/team/catalog-content-change';

/** 091 wave 5b: the price and text branches of the one plan (FR-010). */

const CATALOG = '09100000-0000-4000-8000-0000000c0001';
const SEED = '09100000-0000-4000-8000-0000000b0001';
const NOW = Date.UTC(2027, 0, 10);

const rowsOf = (count: number, row: Record<string, unknown>): CatalogContentRecord => ({
  sourceLink: 'https://a.test/',
  creatives: null,
  rowCreatives: null,
  rowsUsable: true,
  flat: { title: 'Soft Polo', description: 'Knit', price: Number(row.price) },
  rows: Array.from({ length: count }, () => ({ ...row }))
});
const flatOnly = (): CatalogContentRecord => ({
  sourceLink: 'https://a.test/',
  creatives: null,
  rowCreatives: null,
  rowsUsable: false,
  flat: { title: 'Polo', description: 'Knit', price: 12 }
});

function plan(
  record: CatalogContentRecord,
  action: CatalogContentAction,
  count = 4,
  refresh = true
) {
  const result = planCatalogContentChange(
    { catalogId: CATALOG, productCount: count, record, refreshTexts: refresh },
    action,
    SEED,
    NOW
  );
  if (!result.ok) throw new Error(result.code);
  return result.plan;
}

const price = (
  from: number,
  to: number,
  discount: CatalogContentAction extends infer A
    ? A extends { kind: 'price' }
      ? A['discount']
      : never
    : never
): CatalogContentAction => ({ kind: 'price', price: { from, to }, discount });

describe('a price drawn from a range', () => {
  const record = rowsOf(50, {
    title: 'x',
    description: 'y',
    price: 5,
    salePrice: null,
    saleWindow: null
  });

  it('is the same for the same seed and different for another', () => {
    const a = plan(record, price(10, 99, 'none'), 50);
    const again = plan(record, price(10, 99, 'none'), 50);
    expect(again.patch).toEqual(a.patch);
    const other = planCatalogContentChange(
      { catalogId: CATALOG, productCount: 50, record, refreshTexts: true },
      price(10, 99, 'none'),
      'another-seed',
      NOW
    );
    expect(other.ok && other.plan.patch).not.toEqual(a.patch);
  });

  it('stays inside the range, whole dollars, and turns the refresh off', () => {
    const p = plan(record, price(10, 12, 'none'), 50);
    for (const [, fields] of p.patch.rows!) {
      expect(Number.isInteger(fields.price)).toBe(true);
      expect(fields.price as number).toBeGreaterThanOrEqual(10);
      expect(fields.price as number).toBeLessThanOrEqual(12);
    }
    expect(p.changedRows).toBe(50);
    expect(p.disablesRefreshTexts).toBe(true);
    expect(p.patch.flat).toEqual({ price: p.patch.rows![0]![1].price });
    expect(p.examples[0]).toMatchObject({ field: 'price', before: '5,00 USD' });
    expect(p.examples[0]!.after).toMatch(/^1[0-2],00 USD$/);
    expect(catalogContentPriceText(7)).toBe('7,00 USD');
  });

  it('does not touch a row already at the drawn price, and says nothing to switch off then', () => {
    const same = rowsOf(3, { title: 'x', description: 'y', price: 12 });
    const p = plan(same, price(12, 12, 'keep'), 3, true);
    expect(p.changedRows).toBe(0);
    expect(p.patch).toEqual({});
    expect(p.disablesRefreshTexts).toBe(false);
  });

  it('says nothing about the refresh when it is already off', () => {
    expect(plan(record, price(10, 12, 'none'), 50, false).disablesRefreshTexts).toBe(false);
  });

  it('refuses a range that is not one', () => {
    for (const [from, to] of [
      [20, 10],
      [0, 10],
      [-3, 10],
      [1, 1_000_000]
    ] as const) {
      const p = plan(record, price(from, to, 'none'), 50);
      expect(p.problems.map(x => x.code)).toEqual(['price_range']);
      expect(p.changedRows).toBe(0);
      expect(p.patch).toEqual({});
    }
    expect(plan(record, price(10, 20, { from: 50, to: 10 }), 50).problems[0]!.code).toBe(
      'price_range'
    );
    expect(plan(record, price(10, 20, { from: 1, to: 100 }), 50).problems[0]!.code).toBe(
      'price_range'
    );
  });
});

describe('a discount', () => {
  const record = rowsOf(4, {
    title: 'x',
    description: 'y',
    price: 40,
    salePrice: 30,
    saleWindow: '2026-01-01T00:00+00:00/2026-02-01T23:59+00:00'
  });

  it('draws a sale under the new price and a window where there was none', () => {
    const bare = rowsOf(4, { title: 'x', description: 'y', price: 40 });
    const p = plan(bare, price(100, 100, { from: 20, to: 20 }));
    expect(p.patch.rows![0]![1]).toEqual({
      price: 100,
      salePrice: 80,
      saleWindow: '2027-01-09T00:00+00:00/2027-02-09T23:59+00:00'
    });
    expect(p.examples.map(e => e.field).slice(0, 2)).toEqual(['price', 'salePrice']);
    expect(p.examples[1]).toMatchObject({ before: '', after: '80,00 USD' });
  });

  it('draws the same window at any moment of one UTC day', () => {
    const bare = rowsOf(2, { title: 'x', description: 'y', price: 40 });
    const at = (now: number) =>
      planCatalogContentChange(
        { catalogId: CATALOG, productCount: 2, record: bare, refreshTexts: true },
        price(100, 100, { from: 20, to: 20 }),
        SEED,
        now
      );
    expect(at(NOW + 3_600_000)).toEqual(at(NOW + 80_000_000));
  });

  it('keeps an existing window', () => {
    const p = plan(record, price(100, 100, { from: 50, to: 50 }));
    expect(p.patch.rows![0]![1]).toEqual({ price: 100, salePrice: 50 });
  });

  it('«none» takes the sale and its window away', () => {
    const p = plan(record, price(40, 40, 'none'));
    expect(p.patch.rows![0]![1]).toEqual({ salePrice: null, saleWindow: null });
    expect(p.changedRows).toBe(4);
  });

  it('«keep» keeps the percentage, rows without a sale stay without one', () => {
    const mixed: CatalogContentRecord = {
      ...record,
      rows: [
        { price: 40, salePrice: 30, saleWindow: 'w' },
        { price: 40, salePrice: null, saleWindow: null },
        { price: 40, salePrice: 30, saleWindow: 'w' },
        { price: 40, salePrice: 30, saleWindow: 'w' }
      ]
    };
    const p = plan(mixed, price(80, 80, 'keep'));
    expect(p.patch.rows).toEqual([
      [0, { price: 80, salePrice: 60 }],
      [1, { price: 80 }],
      [2, { price: 80, salePrice: 60 }],
      [3, { price: 80, salePrice: 60 }]
    ]);
  });

  it('is impossible where the sale would be under a dollar', () => {
    const p = plan(
      rowsOf(2, { title: 'x', description: 'y', price: 5 }),
      price(1, 1, { from: 10, to: 10 }),
      2
    );
    expect(p.problems.map(x => [x.row, x.code])).toEqual([
      [0, 'sale_impossible'],
      [1, 'sale_impossible']
    ]);
    expect(p.patch).toEqual({});
    expect(p.changedRows).toBe(0);
  });

  it('a catalog without usable rows takes a price, and refuses a sale it cannot keep', () => {
    const ok = plan(flatOnly(), price(30, 30, 'none'));
    expect(ok.patch).toEqual({ flat: { price: 30 } });
    expect(ok.changedRows).toBe(4);
    const refused = plan(flatOnly(), price(30, 30, { from: 10, to: 10 }));
    expect(refused.problems.map(x => x.code)).toEqual(['sale_impossible']);
  });
});

const text = (
  field: 'title' | 'description' | 'both',
  rest: { op: 'find'; find: string; replace: string } | { op: 'prefix' | 'suffix'; text: string }
): CatalogContentAction => ({ kind: 'text', field, ...rest }) as CatalogContentAction;

describe('a text change', () => {
  const record = rowsOf(3, { title: 'Soft Polo', description: 'Soft knit. Soft.', price: 10 });

  it('finds and replaces literally, every occurrence, no regexp', () => {
    const p = plan(record, text('description', { op: 'find', find: 'Soft', replace: 'Warm' }), 3);
    expect(p.patch.rows![0]).toEqual([0, { description: 'Warm knit. Warm.' }]);
    expect(p.changedRows).toBe(3);
    expect(p.disablesRefreshTexts).toBe(true);
    const dot = plan(record, text('title', { op: 'find', find: '.*', replace: '!' }), 3);
    expect(dot.changedRows).toBe(0);
  });

  it('adds a prefix or a suffix to the field it names, or to both', () => {
    expect(plan(record, text('title', { op: 'prefix', text: 'New ' }), 3).patch.rows![1]).toEqual([
      1,
      { title: 'New Soft Polo' }
    ]);
    expect(plan(record, text('both', { op: 'suffix', text: '!' }), 3).patch.rows![2]).toEqual([
      2,
      { title: 'Soft Polo!', description: 'Soft knit. Soft.!' }
    ]);
    const p = plan(record, text('title', { op: 'prefix', text: 'New ' }), 3);
    expect(p.patch.flat).toEqual({ title: 'New Soft Polo' });
    expect(p.examples).toEqual([
      { catalogId: CATALOG, row: 0, field: 'title', before: 'Soft Polo', after: 'New Soft Polo' }
    ]);
  });

  it('a catalog without usable rows changes the flat fields for every row', () => {
    const p = plan(flatOnly(), text('title', { op: 'suffix', text: ' 2' }), 4);
    expect(p.patch).toEqual({ flat: { title: 'Polo 2' } });
    expect(p.changedRows).toBe(4);
  });

  it('finds nothing: nothing changes, no refresh to switch off', () => {
    const p = plan(record, text('title', { op: 'find', find: 'zzz', replace: 'x' }), 3);
    expect(p).toMatchObject({
      changedRows: 0,
      patch: {},
      problems: [],
      disablesRefreshTexts: false
    });
  });

  it('names every value the sheet would refuse', () => {
    const codes = (action: CatalogContentAction) =>
      plan(record, action, 3).problems.map(x => x.code);
    expect(codes(text('title', { op: 'find', find: 'Soft Polo', replace: '  ' }))).toContain(
      'empty'
    );
    expect(codes(text('title', { op: 'prefix', text: 'a\nb' }))).toContain('line_break');
    expect(codes(text('title', { op: 'prefix', text: 'x'.repeat(200) }))).toContain('too_long');
    expect(codes(text('description', { op: 'suffix', text: 'x'.repeat(9999) }))).toContain(
      'too_long'
    );
    expect(codes(text('title', { op: 'find', find: '', replace: 'x' }))).toEqual(['empty']);
    expect(codes(text('title', { op: 'prefix', text: '' }))).toEqual(['empty']);
    const blocked = plan(record, text('title', { op: 'prefix', text: 'a\nb' }), 3);
    expect(blocked.patch).toEqual({});
    expect(blocked.changedRows).toBe(0);
  });

  it('matches the database rules for a title and a description', () => {
    expect(catalogContentTextProblem('title', 'x'.repeat(200))).toBeNull();
    expect(catalogContentTextProblem('title', 'x'.repeat(201))).toBe('too_long');
    expect(catalogContentTextProblem('title', 'a\tb')).toBe('line_break');
    expect(catalogContentTextProblem('description', 'two\nlines')).toBeNull();
    expect(catalogContentTextProblem('description', 'bell\u0007')).toBe('line_break');
    expect(catalogContentTextProblem('description', 'x'.repeat(9999))).toBeNull();
  });

  it('refuses a change too large to keep in the journal', () => {
    const big = rowsOf(2_500, { title: 'T', description: 'd'.repeat(500), price: 10 });
    const p = plan(big, text('description', { op: 'suffix', text: 'e'.repeat(300) }), 2_500);
    expect(p.problems.map(x => x.code)).toContain('too_large');
    expect(p.patch).toEqual({});
  });
});
