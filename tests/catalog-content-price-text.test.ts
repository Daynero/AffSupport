import { describe, expect, it } from 'vitest';
import {
  CATALOG_CONTENT_PLACES,
  catalogContentPriceOf,
  catalogContentPriceText,
  catalogContentTextProblem,
  planCatalogContentChange,
  type CatalogContentAction,
  type CatalogContentPlace,
  type CatalogContentRecord
} from '../packages/shared/src/team/catalog-content-change';

/** 091 wave 5b: the price and text branches of the one plan (FR-010). */

const CATALOG = '09100000-0000-4000-8000-0000000c0001';
const SEED = '09100000-0000-4000-8000-0000000b0001';
const NOW = Date.UTC(2027, 0, 10);
/** The sale window a change made at `NOW` writes. */
const FRESH = '2027-01-09T00:00+00:00/2027-02-09T23:59+00:00';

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
  discount: 'none' | 'keep' | { from: number; to: number }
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

  it('leaves the flat price alone where it is not the first row’s', () => {
    const p = plan({ ...record, flat: { ...record.flat, price: 77 } }, price(10, 12, 'none'), 50);
    expect(p.changedRows).toBe(50);
    expect(p.patch.flat).toBeUndefined();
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

  it('a new discount takes a new window: the old one may be over, and Meta would not show it', () => {
    const p = plan(record, price(100, 100, { from: 50, to: 50 }));
    expect(p.patch.rows![0]![1]).toEqual({ price: 100, salePrice: 50, saleWindow: FRESH });
  });

  it('«keep» leaves a window that still runs, and replaces one that is over', () => {
    const running = '2027-01-01T00:00+00:00/2027-01-31T23:59+00:00';
    const live = rowsOf(1, { price: 40, salePrice: 30, saleWindow: running });
    expect(plan(live, price(80, 80, 'keep'), 1).patch.rows![0]![1]).toEqual({
      price: 80,
      salePrice: 60
    });
    expect(plan(record, price(80, 80, 'keep')).patch.rows![0]![1]).toEqual({
      price: 80,
      salePrice: 60,
      saleWindow: FRESH
    });
  });

  it('rounds a sale as the generator does, and keeps it under the price', () => {
    const third = rowsOf(1, { price: 3, salePrice: 2, saleWindow: null });
    expect(plan(third, price(10, 10, 'keep'), 1).patch.rows![0]![1].salePrice).toBe(7);
    const near = rowsOf(1, { price: 100, salePrice: 99, saleWindow: null });
    expect(plan(near, price(10, 10, 'keep'), 1).patch.rows![0]![1].salePrice).toBe(9);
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
        { price: 40, salePrice: 30, saleWindow: FRESH },
        { price: 40, salePrice: null, saleWindow: null },
        { price: 40, salePrice: 30, saleWindow: FRESH },
        { price: 40, salePrice: 30, saleWindow: FRESH }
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

  it('a price of 1 $ has no room for a sale: that row is sold without one, the catalog goes on', () => {
    const bare = rowsOf(2, { title: 'x', description: 'y', price: 5 });
    const drawn = plan(bare, price(1, 1, { from: 10, to: 10 }), 2);
    expect(drawn.problems).toEqual([]);
    expect(drawn.patch.rows).toEqual([
      [0, { price: 1 }],
      [1, { price: 1 }]
    ]);
    const kept = plan(record, price(1, 1, 'keep'));
    expect(kept.problems).toEqual([]);
    expect(kept.patch.rows![0]![1]).toEqual({ price: 1, salePrice: null, saleWindow: null });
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
    expect(catalogContentTextProblem('title', 'a\u0090b')).toBe('line_break');
    // The database counts characters: an emoji is one of them, not two.
    expect(catalogContentTextProblem('title', '🔥'.repeat(200))).toBeNull();
    expect(catalogContentTextProblem('title', '🔥'.repeat(201))).toBe('too_long');
    expect(catalogContentTextProblem('description', 'two\nlines')).toBeNull();
    expect(catalogContentTextProblem('description', 'bell\u0007')).toBe('line_break');
    expect(catalogContentTextProblem('description', 'x'.repeat(9999))).toBeNull();
  });

  it('refuses a change too large to keep in the journal', () => {
    const big = rowsOf(2_500, { title: 'T', description: 'd'.repeat(1_200), price: 10 });
    const p = plan(big, text('description', { op: 'suffix', text: 'e'.repeat(300) }), 2_500);
    expect(p.problems.map(x => x.code)).toContain('too_large');
    expect(p.patch).toEqual({});
  });
});

describe('a price as it is typed', () => {
  it('reads whole dollars in the ways people write them, and nothing else', () => {
    for (const value of ['25', '$25', ' 25 ', '25,00', '25.00', '25.00 USD', '25 $'])
      expect(catalogContentPriceOf(value), value).toBe(25);
    for (const value of ['', '12,5', '12.99', '25-30', 'x25', '2 5', '-5'])
      expect(catalogContentPriceOf(value), value).toBeNull();
  });
});

describe('find → replace over the whole catalog', () => {
  const find = (
    what: string,
    replace: string,
    places: readonly CatalogContentPlace[] = CATALOG_CONTENT_PLACES
  ): CatalogContentAction => ({ kind: 'find', find: what, replace, in: [...places] });
  const record: CatalogContentRecord = {
    sourceLink: 'https://a.test/?utm=polo25',
    creatives: null,
    rowCreatives: null,
    rowsUsable: true,
    flat: { title: 'Soft polo', description: 'A polo', price: 25 },
    rows: [
      { title: 'Soft polo', description: 'A polo', price: 25, salePrice: 20, saleWindow: FRESH },
      { title: 'Warm tee', description: 'Not a polo', price: 40, salePrice: 25, saleWindow: FRESH },
      { title: 'Cap', description: 'Wool', price: 125, salePrice: null, saleWindow: null }
    ]
  };

  it('looks everywhere, says where it stands, and changes it in one go', () => {
    const p = plan(record, find('polo', 'shirt'), 3);
    expect(p.found).toEqual({ link: 3, title: 1, description: 2, price: 0 });
    expect(p.patch).toEqual({
      sourceLink: 'https://a.test/?utm=shirt25',
      flat: { title: 'Soft shirt', description: 'A shirt' },
      rows: [
        [0, { title: 'Soft shirt', description: 'A shirt' }],
        [1, { description: 'Not a shirt' }]
      ]
    });
    // The link reaches every row: a row that changes in two places counts once.
    expect(p.changedRows).toBe(3);
    expect(p.examples.map(e => e.field)).toEqual(['link', 'title', 'description']);
    expect(p.disablesRefreshTexts).toBe(true);
  });

  it('a place switched off keeps its count and stays as it is', () => {
    const p = plan(record, find('polo', 'shirt', ['title']), 3);
    expect(p.found).toEqual({ link: 3, title: 1, description: 2, price: 0 });
    expect(p.patch).toEqual({
      flat: { title: 'Soft shirt' },
      rows: [[0, { title: 'Soft shirt' }]]
    });
    expect(plan(record, find('polo', 'shirt', []), 3)).toMatchObject({ patch: {}, changedRows: 0 });
  });

  it('a link alone does not turn the refresh off', () => {
    const p = plan(record, find('utm=', 'src=', ['link']), 3);
    expect(p.changedRows).toBe(3);
    expect(p.disablesRefreshTexts).toBe(false);
  });

  it('matches a price whole, however it is typed: 25 is not in 125', () => {
    for (const typed of ['25', '$25', '25.00', '25,00 USD']) {
      const p = plan(record, find(typed, '30', ['price']), 3);
      expect(p.found!.price, typed).toBe(2);
      expect(p.patch.rows, typed).toEqual([
        [0, { price: 30 }],
        [1, { salePrice: 30 }]
      ]);
      expect(p.patch.flat, typed).toEqual({ price: 30 });
    }
  });

  it('a price that falls under its sale keeps the share of it', () => {
    const p = plan(record, find('25', '10', ['price']), 3);
    expect(p.problems).toEqual([]);
    expect(p.patch.rows![0]).toEqual([0, { price: 10, salePrice: 8 }]);
  });

  it('the same price written another way is found and changes nothing', () => {
    const p = plan(record, find('$25', '25,00'), 3);
    expect(p.found!.price).toBe(2);
    expect(p).toMatchObject({ patch: {}, changedRows: 0, disablesRefreshTexts: false });
  });

  it('names and descriptions share the journal’s limit, counted in bytes', () => {
    const long = 'ї'.repeat(600);
    const big = rowsOf(2500, { title: 'polo', description: `polo ${long}`, price: 25 });
    expect(plan(big, find('polo', 'tee', ['description']), 2500).problems[0]?.code).toBe(
      'too_large'
    );
    expect(plan(big, find('polo', 'tee', ['title']), 2500).problems).toEqual([]);
  });

  it('refuses a replacement that is not a price, and a sale over its price', () => {
    const word = plan(record, find('25', 'free', ['price']), 3);
    expect(word.problems.map(x => [x.field, x.code])).toEqual([['price', 'price_range']]);
    expect(word.patch).toEqual({});
    expect(word.found!.price).toBe(2);
    const over = plan(record, find('25', '50', ['price']), 3);
    expect(over.problems.map(x => [x.row, x.field, x.code])).toEqual([
      [1, 'salePrice', 'sale_impossible']
    ]);
    // Not asked to change prices: what it would do there is no problem.
    expect(plan(record, find('25', 'free', ['link']), 3).problems).toEqual([]);
  });

  it('a catalog without a link, or without rows, is searched in what it has', () => {
    const p = plan({ ...flatOnly(), sourceLink: '' }, find('Polo', 'Tee'));
    expect(p.found).toEqual({ link: 0, title: 4, description: 0, price: 0 });
    expect(p.patch).toEqual({ flat: { title: 'Tee' } });
    expect(plan(flatOnly(), find('12', '15')).patch).toEqual({ flat: { price: 15 } });
  });

  it('finds nothing, or puts back the same: nothing changes', () => {
    const none = plan(record, find('zzz', 'x'), 3);
    expect(none.found).toEqual({ link: 0, title: 0, description: 0, price: 0 });
    expect(none).toMatchObject({ patch: {}, changedRows: 0, problems: [] });
    const same = plan(record, find('polo', 'polo'), 3);
    expect(same.found!.title).toBe(1);
    expect(same).toMatchObject({ patch: {}, changedRows: 0, disablesRefreshTexts: false });
  });
});
