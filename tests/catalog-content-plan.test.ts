import { describe, expect, it } from 'vitest';
import {
  catalogContentLinkProblem,
  catalogContentRandom,
  parseCatalogContentAction,
  parseCatalogContentApplyRequest,
  parseCatalogContentPreview,
  parseCatalogContentPreviewRequest,
  parseCatalogContentReceipt,
  parseCatalogContentRecord,
  parseCatalogContentStatusRequest,
  parseCatalogContentUndoRequest,
  planCatalogContentChange,
  type CatalogContentAction,
  type CatalogContentRecord
} from '../packages/shared/src/team/catalog-content-change';

/** 091 wave 5: the one plan of a content change (FR-010), the link branch in full. */

const CATALOG = '09100000-0000-4000-8000-0000000c0001';
const SEED = '09100000-0000-4000-8000-0000000b0001';

const single = (sourceLink: string): CatalogContentRecord => ({
  sourceLink,
  creatives: null,
  rowCreatives: null,
  rowsUsable: true
});

function plan(record: CatalogContentRecord, action: CatalogContentAction, productCount = 4) {
  const result = planCatalogContentChange(
    { catalogId: CATALOG, productCount, record, refreshTexts: true },
    action,
    SEED
  );
  if (!result.ok) throw new Error(result.code);
  return result.plan;
}

describe('a link replaced whole', () => {
  it('changes every row of a catalog of one video', () => {
    const p = plan(single('https://old.test/?s=1'), {
      kind: 'link',
      mode: 'replace',
      value: 'https://new.test/?s=2'
    });
    expect(p.patch).toEqual({ sourceLink: 'https://new.test/?s=2' });
    expect(p.changedRows).toBe(4);
    expect(p.rows).toBe(4);
    expect(p.problems).toEqual([]);
    expect(p.examples).toEqual([
      {
        catalogId: CATALOG,
        row: 0,
        field: 'link',
        before: 'https://old.test/?s=1',
        after: 'https://new.test/?s=2'
      }
    ]);
    expect(p.disablesRefreshTexts).toBe(false);
  });

  it('is nothing when the link is the same', () => {
    const p = plan(single('https://same.test/'), {
      kind: 'link',
      mode: 'replace',
      value: 'https://same.test/'
    });
    expect(p.patch).toEqual({});
    expect(p.changedRows).toBe(0);
    expect(p.examples).toEqual([]);
  });

  it('names a link Meta would not take', () => {
    for (const [value, code] of [
      ['http://shop.test/', 'not_https'],
      ['javascript:alert(1)', 'not_https'],
      ['https://shop.test/a b', 'whitespace'],
      ['https://shop.test/a\nb', 'line_break'],
      [`https://shop.test/${'x'.repeat(1983)}`, 'too_long'],
      ['', 'empty']
    ] as const)
      expect(
        plan(single('https://old.test/'), { kind: 'link', mode: 'replace', value }).problems.map(
          problem => problem.code
        ),
        value.slice(0, 20)
      ).toEqual([code]);
  });

  it('refuses a catalog of several creatives: each block has its own link', () => {
    const p = plan(
      {
        sourceLink: 'https://base.test/',
        creatives: [
          { k: 0, sourceLink: 'https://a.test/' },
          { k: 1, sourceLink: 'https://b.test/' }
        ],
        rowCreatives: [0, 0, 1, 1],
        rowsUsable: true
      },
      { kind: 'link', mode: 'replace', value: 'https://new.test/' }
    );
    expect(p.problems.map(problem => problem.code)).toEqual(['several_links']);
  });

  it('replaces whole when the blocks keep no link of their own, or all the same one', () => {
    for (const links of [
      [null, null],
      ['https://same.test/', 'https://same.test/'],
      ['https://same.test/', null]
    ]) {
      const p = plan(
        {
          sourceLink: 'https://base.test/',
          creatives: links.map((sourceLink, k) => ({ k, sourceLink })),
          rowCreatives: [0, 0, 1, 1],
          rowsUsable: true
        },
        { kind: 'link', mode: 'replace', value: 'https://new.test/' }
      );
      expect(p.problems, JSON.stringify(links)).toEqual([]);
      expect(p.changedRows).toBe(4);
    }
  });

  it('carries a single creative that keeps its own link along', () => {
    const p = plan(
      {
        sourceLink: 'https://base.test/',
        creatives: [{ k: 0, sourceLink: 'https://own.test/' }],
        rowCreatives: [0, 0, 0, 0],
        rowsUsable: true
      },
      { kind: 'link', mode: 'replace', value: 'https://new.test/' }
    );
    expect(p.problems).toEqual([]);
    expect(p.patch).toEqual({
      sourceLink: 'https://new.test/',
      creatives: [{ k: 0, sourceLink: 'https://new.test/' }]
    });
    expect(p.changedRows).toBe(4);
  });
});

describe('find → replace in a link', () => {
  it('changes a parameter value, keeping the query order and the fragment', () => {
    const p = plan(single('https://shop.test/p?a=1&b=2#f'), {
      kind: 'link',
      mode: 'find',
      find: 'b=2',
      replace: 'b=7'
    });
    expect(p.patch).toEqual({ sourceLink: 'https://shop.test/p?a=1&b=7#f' });
  });

  it('changes a domain', () => {
    const p = plan(single('https://old-shop.test/landing?x=1'), {
      kind: 'link',
      mode: 'find',
      find: 'old-shop.test',
      replace: 'new-shop.test'
    });
    expect(p.patch.sourceLink).toBe('https://new-shop.test/landing?x=1');
  });

  it('replaces every match', () => {
    const p = plan(single('https://a.test/?s=x&t=x'), {
      kind: 'link',
      mode: 'find',
      find: 'x',
      replace: 'y'
    });
    expect(p.patch.sourceLink).toBe('https://a.test/?s=y&t=y');
  });

  it('is nothing where there is no match', () => {
    const p = plan(single('https://a.test/'), {
      kind: 'link',
      mode: 'find',
      find: 'zzz',
      replace: 'y'
    });
    expect(p.changedRows).toBe(0);
    expect(p.problems).toEqual([]);
  });

  it('names an empty «find» and a result Meta would not take', () => {
    expect(
      plan(single('https://a.test/'), {
        kind: 'link',
        mode: 'find',
        find: '',
        replace: 'y'
      }).problems.map(p => p.code)
    ).toEqual(['empty']);
    expect(
      plan(single('https://a.test/'), {
        kind: 'link',
        mode: 'find',
        find: 'https',
        replace: 'http'
      }).problems.map(p => p.code)
    ).toEqual(['not_https']);
  });

  it('acts on every link of a catalog of several creatives, rows by block', () => {
    const p = plan(
      {
        sourceLink: 'https://base.test/?sub=x',
        creatives: [
          { k: 0, sourceLink: 'https://a.test/?sub=x1' },
          { k: 1, sourceLink: null },
          { k: 2, sourceLink: 'https://c.test/?sub=y' }
        ],
        rowCreatives: [0, 0, 1, 2, 2],
        rowsUsable: true
      },
      { kind: 'link', mode: 'find', find: 'sub=x', replace: 'sub=z' },
      5
    );
    expect(p.problems).toEqual([]);
    expect(p.patch).toEqual({
      sourceLink: 'https://base.test/?sub=z',
      creatives: [{ k: 0, sourceLink: 'https://a.test/?sub=z1' }]
    });
    // Rows 0–1 (block a) and row 2 (block b takes the catalog's link) change; c does not.
    expect(p.changedRows).toBe(3);
    expect(p.examples.map(e => [e.row, e.before, e.after])).toEqual([
      [0, 'https://a.test/?sub=x1', 'https://a.test/?sub=z1'],
      [2, 'https://base.test/?sub=x', 'https://base.test/?sub=z']
    ]);
  });
});

describe('the rest of the contract', () => {
  it('answers INVALID_INPUT for price and text until 5b', () => {
    for (const action of [
      { kind: 'price', price: { from: 10, to: 20 }, discount: 'none' },
      { kind: 'text', field: 'title', op: 'prefix', text: 'New ' }
    ] as CatalogContentAction[])
      expect(
        planCatalogContentChange(
          {
            catalogId: CATALOG,
            productCount: 1,
            record: single('https://a.test/'),
            refreshTexts: true
          },
          action,
          SEED
        )
      ).toEqual({ ok: false, code: 'INVALID_INPUT' });
  });

  it('draws the same number for the same seed, catalog and row', () => {
    const a = catalogContentRandom(SEED, CATALOG, 7);
    expect(catalogContentRandom(SEED, CATALOG, 7)).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(catalogContentRandom(SEED, CATALOG, 8)).not.toBe(a);
    expect(catalogContentRandom(SEED, CATALOG, 7, 'sale')).not.toBe(a);
  });

  it('keeps the link rule as strict as the database', () => {
    expect(catalogContentLinkProblem('https://shop.test/p')).toBeNull();
    expect(catalogContentLinkProblem('https://shop.test/p\u00a0q')).toBe('whitespace');
  });

  it('parses the wire', () => {
    const scope = { teamId: CATALOG, expectedActorId: SEED };
    expect(
      parseCatalogContentAction({ kind: 'link', mode: 'replace', value: 'https://a.test/' })
    ).toEqual({
      kind: 'link',
      mode: 'replace',
      value: 'https://a.test/'
    });
    expect(
      parseCatalogContentAction({ kind: 'link', mode: 'replace', value: 'x'.repeat(2001) })
    ).toBeNull();
    expect(
      parseCatalogContentAction({ kind: 'price', price: { from: 20, to: 10 }, discount: 'none' })
    ).toBeNull();
    expect(
      parseCatalogContentAction({ kind: 'text', field: 'both', op: 'suffix', text: '!' })
    ).toEqual({ kind: 'text', field: 'both', op: 'suffix', text: '!' });
    const action = { kind: 'link', mode: 'find', find: 'a', replace: 'b' };
    expect(
      parseCatalogContentPreviewRequest({ ...scope, catalogIds: [CATALOG], action, seed: SEED })
    ).not.toBeNull();
    expect(
      parseCatalogContentPreviewRequest({
        ...scope,
        catalogIds: [CATALOG, CATALOG],
        action,
        seed: SEED
      })
    ).toBeNull();
    expect(
      parseCatalogContentPreviewRequest({
        ...scope,
        catalogIds: Array.from({ length: 6 }, (_, i) => CATALOG.slice(0, -1) + i),
        action: { kind: 'text', field: 'title', op: 'prefix', text: 'x' },
        seed: SEED
      })
    ).toBeNull();
    expect(
      parseCatalogContentApplyRequest({
        ...scope,
        catalogId: CATALOG,
        changeId: SEED,
        batchId: SEED,
        revision: 'a'.repeat(64),
        action
      })
    ).not.toBeNull();
    expect(
      parseCatalogContentApplyRequest({
        ...scope,
        catalogId: CATALOG,
        changeId: SEED,
        batchId: SEED,
        revision: 'x',
        action
      })
    ).toBeNull();
    expect(parseCatalogContentUndoRequest({ ...scope, changeId: SEED, undoId: SEED })).toBeNull();
    expect(parseCatalogContentStatusRequest({ ...scope, catalogId: CATALOG })).toEqual({
      ...scope,
      catalogId: CATALOG
    });
    expect(parseCatalogContentStatusRequest({ ...scope })).toBeNull();
    expect(
      parseCatalogContentReceipt({
        changeId: SEED,
        catalogId: CATALOG,
        batchId: SEED,
        kind: 'link',
        state: 'skipped',
        reason: 'queued',
        rows: 0,
        undoUntil: null,
        undoable: false
      })
    ).toMatchObject({ state: 'skipped', reason: 'queued' });
    expect(
      parseCatalogContentRecord({
        sourceLink: 'https://a.test/',
        creatives: [{ k: 1, sourceLink: null }]
      })
    ).toBeNull();
    expect(
      parseCatalogContentPreview({
        catalogs: [
          {
            catalogId: CATALOG,
            revision: '',
            state: 'skipped',
            reason: 'drive',
            rows: 0,
            changedRows: 0,
            problems: 0,
            disablesRefreshTexts: false
          }
        ],
        totals: { catalogs: 0, rows: 0 },
        examples: [],
        problems: [],
        problemCount: 0
      })
    ).not.toBeNull();
  });
});
