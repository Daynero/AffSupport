import { describe, expect, it, vi } from 'vitest';
import {
  catalogCellText,
  catalogFeedCsv,
  catalogFeedKey,
  parseCatalogFeedCsv,
  type CatalogFeedStore
} from '../supabase/functions/_shared/catalog-feed';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { CatalogVideoR2 } from '../supabase/functions/_shared/r2-catalog-video';
import {
  PRODUCT_CATALOG_TEMPLATE,
  buildProductCatalogRows
} from '../supabase/functions/_shared/product-catalog';
import {
  catalogContentCells,
  handleCatalogContent,
  recoverCatalogContentChanges,
  runCatalogContentOutput
} from '../supabase/functions/drive-ops/catalog-content';
import { writeCatalogFeedCells } from '../supabase/functions/drive-ops/catalog-sheet';
import { parseCatalogContentReceipt } from '../packages/shared/src/team/catalog-content-change';

/**
 * 091 wave 5: the content change's server. The feed's own columns are rebuilt from the records by
 * the round's builder and patched with the marker kept; IDs and video cells are not touched.
 */

const FEED = 'a'.repeat(32);
const TEAM = '11111111-1111-4111-8111-111111111111';
const CATALOG = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const CHANGE = '44444444-4444-4444-8444-444444444444';
const BATCH = '55555555-5555-4555-8555-555555555555';
const REVISION = 'f'.repeat(64);
const OLD = 'https://offer.example.test/?sub=1';
const NEW = 'https://offer.example.test/?sub=2';
const signal = new AbortController().signal;
const column = (key: string) => PRODUCT_CATALOG_TEMPLATE.findIndex(c => c.key === key);

const built = (sourceLink = OLD, count = 4) =>
  buildProductCatalogRows({
    settings: { title: 'Polo', description: 'Knit', imageLink: 'https://i.test/a.jpg', price: 12 },
    sourceLink,
    videoLink: 'https://catalog-videos.soty.pp.ua/v/' + 'b'.repeat(32) + '.mp4',
    count,
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })()
  });

function bucket(marker: string | null = 'round-1', rows = built()) {
  const objects = new Map<string, { bytes: Uint8Array; marker: string | null }>();
  objects.set(catalogFeedKey(FEED), { bytes: catalogFeedCsv(rows), marker });
  const puts: string[] = [];
  const store: CatalogFeedStore = {
    feedUrl: key => `https://feeds.test/${key}`,
    putFeed: vi.fn(async (key, bytes, written) => {
      puts.push(written);
      objects.set(key, { bytes, marker: written });
      return { etag: 'e' };
    }),
    readFeed: vi.fn(async key => {
      const held = objects.get(key);
      return held ? { bytes: held.bytes, etag: 'e', marker: held.marker } : null;
    }),
    removeFeed: vi.fn(async () => undefined),
    purgeUrls: vi.fn(async () => true)
  };
  const rowsNow = () =>
    parseCatalogFeedCsv(new TextDecoder().decode(objects.get(catalogFeedKey(FEED))!.bytes));
  return { store, puts, rowsNow, objects };
}

function service(input: Record<string, unknown>) {
  // A change not seen before, unless the test says otherwise.
  const responses: Record<string, unknown> = {
    service_catalog_content_status: { receipts: [] },
    ...input
  };
  const calls: Array<[string, Record<string, unknown>]> = [];
  return {
    calls,
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      const value = responses[name];
      if (value instanceof Error) return { data: null, error: { message: value.message } };
      return {
        data: typeof value === 'function' ? (value as (a: unknown) => unknown)(args) : value,
        error: null
      };
    })
  };
}

const record = (sourceLink: string) => ({
  sourceLink,
  creatives: null,
  rowCreatives: null,
  rowsUsable: false
});
const receipt = (state: string, extra: Record<string, unknown> = {}) => ({
  changeId: CHANGE,
  catalogId: CATALOG,
  batchId: BATCH,
  kind: 'link',
  state,
  code: null,
  rows: 4,
  undoable: state === 'applied',
  undoUntil: state === 'applied' ? '2027-01-30T00:00:00Z' : null,
  ...extra
});
const plan = (extra: Record<string, unknown> = {}) => ({
  changeId: CHANGE,
  teamId: TEAM,
  catalogId: CATALOG,
  actorId: ACTOR,
  changeKind: 'link',
  outputKind: 'link',
  state: 'accepted',
  attempts: 1,
  leaseOwner: 'owner',
  backend: 'r2',
  feedId: FEED,
  productCount: 4,
  kind: 'video',
  record: record(NEW),
  receipt: receipt('output_pending'),
  ...extra
});

describe('the feed cells', () => {
  it('are the cells the round builds from the same record, only the columns asked for', () => {
    const cells = catalogContentCells(record(NEW), 4, ['link', 'offer_disclaimer_url']);
    const round = built(NEW);
    expect(cells).toHaveLength(8);
    for (const cell of cells)
      expect(cell.value).toBe(catalogCellText(round[cell.row + 2]![column(cell.key)]!));
  });

  it('give each block of several creatives its own link', () => {
    const cells = catalogContentCells(
      {
        sourceLink: 'https://base.test/',
        creatives: [
          { k: 0, sourceLink: 'https://a.test/' },
          { k: 1, sourceLink: null }
        ],
        rowCreatives: [0, 0, 1],
        rowsUsable: false
      },
      3,
      ['link']
    );
    expect(cells.map(c => c.value)).toEqual([
      'https://a.test/',
      'https://a.test/',
      'https://base.test/'
    ]);
  });
});

describe('writing the feed', () => {
  it('patches only its own columns and keeps the marker and the IDs', async () => {
    const { store, puts, rowsNow } = bucket();
    const before = rowsNow();
    const result = await writeCatalogFeedCells(
      store,
      { feedId: FEED, productCount: 4 },
      catalogContentCells(record(NEW), 4, ['link', 'offer_disclaimer_url']),
      signal,
      () => undefined
    );
    expect(result).toEqual({ written: true });
    expect(puts).toEqual(['round-1']);
    const after = rowsNow();
    for (let row = 2; row < 6; row += 1) {
      expect(after[row]![column('link')]).toBe(NEW);
      expect(after[row]![column('offer_disclaimer_url')]).toBe(NEW);
      expect(
        after[row]!.filter((_, i) => i !== column('link') && i !== column('offer_disclaimer_url'))
      ).toEqual(
        before[row]!.filter((_, i) => i !== column('link') && i !== column('offer_disclaimer_url'))
      );
    }
  });

  it('leaves a feed alone that already holds the cells, and refuses one without a marker', async () => {
    const same = bucket('round-1', built(NEW));
    await expect(
      writeCatalogFeedCells(
        same.store,
        { feedId: FEED, productCount: 4 },
        catalogContentCells(record(NEW), 4, ['link']),
        signal,
        () => undefined
      )
    ).resolves.toEqual({ written: false });
    expect(same.puts).toEqual([]);
    const foreign = bucket(null);
    await expect(
      writeCatalogFeedCells(
        foreign.store,
        { feedId: FEED, productCount: 4 },
        catalogContentCells(record(NEW), 4, ['link']),
        signal,
        () => undefined
      )
    ).rejects.toMatchObject({ code: 'PROCESS_RESULT_UNCERTAIN' });
  });
});

describe('settling one change', () => {
  it('applied after the read-back', async () => {
    const { store, rowsNow } = bucket();
    const rpc = service({ service_settle_catalog_content_change: receipt('applied') });
    const result = await runCatalogContentOutput(
      { service: rpc as never, feeds: store },
      planOf(),
      'owner'
    );
    expect(result.state).toBe('applied');
    expect(rpc.calls[0]).toEqual([
      'service_settle_catalog_content_change',
      { p_change: CHANGE, p_owner: 'owner', p_outcome: 'applied', p_code: null }
    ]);
    expect(rowsNow()[2]![column('link')]).toBe(NEW);
  });

  it('a failed write is retried; a feed it cannot patch, or the eleventh try, goes to a round', async () => {
    const broken = bucket();
    broken.store.putFeed = vi.fn(async () => {
      throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    });
    const retry = service({ service_settle_catalog_content_change: receipt('output_pending') });
    await runCatalogContentOutput(
      { service: retry as never, feeds: broken.store },
      planOf(),
      'owner'
    );
    expect(retry.calls[0]![1]).toMatchObject({ p_outcome: 'retry', p_code: 'STORAGE_UNAVAILABLE' });

    const foreign = bucket(null);
    const round = service({ service_settle_catalog_content_change: receipt('output_by_round') });
    await runCatalogContentOutput(
      { service: round as never, feeds: foreign.store },
      planOf(),
      'owner'
    );
    expect(round.calls[0]![1]).toMatchObject({
      p_outcome: 'round',
      p_code: 'PROCESS_RESULT_UNCERTAIN'
    });

    const tired = bucket();
    const late = service({ service_settle_catalog_content_change: receipt('output_by_round') });
    await runCatalogContentOutput(
      { service: late as never, feeds: tired.store },
      planOf({ attempts: 11 }),
      'owner'
    );
    expect(late.calls[0]![1]).toMatchObject({ p_outcome: 'round' });
    expect(tired.puts).toEqual([]);
  });
});

/** A plan as the edge parses it (the begin's answer). */
function planOf(extra: Record<string, unknown> = {}) {
  const value = plan(extra);
  return {
    changeId: value.changeId,
    catalogId: value.catalogId,
    state: value.state,
    attempts: value.attempts,
    leaseOwner: value.leaseOwner,
    outputKind: 'link' as const,
    changedFields: null,
    feedId: FEED,
    productCount: 4,
    record: record(NEW),
    receipt: receipt('output_pending') as never
  };
}

const scope = { teamId: TEAM, expectedActorId: ACTOR };
const contextOf = (entries: unknown[]) => ({ catalogs: entries });
const okEntry = (extra: Record<string, unknown> = {}) => ({
  catalogId: CATALOG,
  state: 'ok',
  revision: REVISION,
  busy: null,
  kind: 'video',
  productCount: 4,
  refreshTexts: true,
  record: record(OLD),
  ...extra
});

describe('the routes', () => {
  it('apply: the plan of the current record goes to begin, the feed is patched, the change settled', async () => {
    const { store, rowsNow } = bucket();
    let owner = '';
    const rpc = service({
      service_catalog_content_context: contextOf([okEntry()]),
      service_begin_catalog_content_change: (args: {
        p_owner: string;
        p_request: { patch: unknown };
      }) => {
        owner = args.p_owner;
        expect(args.p_request.patch).toEqual({ sourceLink: NEW });
        return plan({ leaseOwner: args.p_owner });
      },
      service_settle_catalog_content_change: receipt('applied')
    });
    const result = await handleCatalogContent(
      'apply',
      {
        ...scope,
        catalogId: CATALOG,
        changeId: CHANGE,
        batchId: BATCH,
        revision: REVISION,
        action: { kind: 'link', mode: 'replace', value: NEW }
      },
      ACTOR,
      { service: rpc as never, feeds: store }
    );
    expect(result).toMatchObject({ state: 'applied', undoable: true });
    expect(rpc.calls.map(c => c[0])).toEqual([
      'service_catalog_content_status',
      'service_catalog_content_context',
      'service_begin_catalog_content_change',
      'service_settle_catalog_content_change'
    ]);
    expect(rpc.calls[3]![1]).toMatchObject({ p_owner: owner, p_outcome: 'applied' });
    expect(rowsNow()[3]![column('link')]).toBe(NEW);
  });

  it('apply: a busy catalog is a skipped receipt with its word; a bad link is INVALID_INPUT; Drive is WRONG_STATE', async () => {
    const request = {
      ...scope,
      catalogId: CATALOG,
      changeId: CHANGE,
      batchId: BATCH,
      revision: REVISION,
      action: { kind: 'link', mode: 'replace', value: NEW }
    };
    const busy = service({
      service_catalog_content_context: contextOf([okEntry()]),
      service_begin_catalog_content_change: { state: 'busy', reason: 'queued' }
    });
    expect(
      await handleCatalogContent('apply', request, ACTOR, { service: busy as never, feeds: null })
    ).toEqual({
      changeId: CHANGE,
      catalogId: CATALOG,
      batchId: BATCH,
      kind: 'link',
      state: 'skipped',
      reason: 'queued',
      rows: 0,
      undoUntil: null,
      undoable: false
    });
    const bad = service({ service_catalog_content_context: contextOf([okEntry()]) });
    await expect(
      handleCatalogContent(
        'apply',
        { ...request, action: { kind: 'link', mode: 'replace', value: 'http://plain.test/' } },
        ACTOR,
        { service: bad as never, feeds: null }
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    // Asked twice: a first attempt that landed would be answered, not refused.
    expect(bad.calls.map(c => c[0])).toEqual([
      'service_catalog_content_status',
      'service_catalog_content_context',
      'service_catalog_content_status'
    ]);
    const drive = service({
      service_catalog_content_context: contextOf([{ catalogId: CATALOG, state: 'drive' }])
    });
    await expect(
      handleCatalogContent('apply', request, ACTOR, { service: drive as never, feeds: null })
    ).rejects.toMatchObject({ code: 'WRONG_STATE' });
    await expect(
      handleCatalogContent('apply', { ...request, expectedActorId: TEAM }, ACTOR, {
        service: drive as never,
        feeds: null
      })
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const changed = service({
      service_catalog_content_context: contextOf([okEntry()]),
      service_begin_catalog_content_change: new Error('SOURCE_CHANGED')
    });
    await expect(
      handleCatalogContent('apply', request, ACTOR, { service: changed as never, feeds: null })
    ).rejects.toMatchObject({ code: 'SOURCE_CHANGED', retryable: false });
  });

  it('preview: totals of the ready catalogs, the busy and Drive ones skipped with their word', async () => {
    const other = '66666666-6666-4666-8666-666666666666';
    const drive = '77777777-7777-4777-8777-777777777777';
    const rpc = service({
      service_catalog_content_context: contextOf([
        okEntry(),
        okEntry({ catalogId: other, busy: 'restitch' }),
        { catalogId: drive, state: 'drive' }
      ])
    });
    const preview = await handleCatalogContent(
      'preview',
      {
        ...scope,
        catalogIds: [CATALOG, other, drive],
        action: { kind: 'link', mode: 'find', find: 'sub=1', replace: 'sub=2' },
        seed: BATCH
      },
      ACTOR,
      { service: rpc as never, feeds: null }
    );
    expect(preview).toMatchObject({
      totals: { catalogs: 1, rows: 4 },
      examples: [{ catalogId: CATALOG, row: 0, field: 'link', before: OLD, after: NEW }],
      problems: [],
      problemCount: 0,
      catalogs: [
        { catalogId: CATALOG, state: 'ready', changedRows: 4 },
        { catalogId: other, state: 'skipped', reason: 'restitch' },
        { catalogId: drive, state: 'skipped', reason: 'drive' }
      ]
    });
    expect(rpc.calls[0]![1]).toMatchObject({ p_fields: 'link', p_actor: ACTOR });
  });

  it('preview: a text change counts rows and names the refresh it turns off', async () => {
    const rpc = service({
      service_catalog_content_context: contextOf([
        okEntry({
          record: {
            ...record(OLD),
            rowsUsable: true,
            flat: { title: 'Polo', description: 'Knit', price: 12 },
            rows: [
              { title: 'Polo', description: 'Knit' },
              { title: 'Tee', description: 'Soft' },
              { title: 'Tee', description: 'Knit' },
              { title: 'Cap', description: '' }
            ]
          }
        })
      ])
    });
    const preview = await handleCatalogContent(
      'preview',
      {
        ...scope,
        catalogIds: [CATALOG],
        action: { kind: 'text', field: 'title', op: 'prefix', text: 'New ' },
        seed: BATCH
      },
      ACTOR,
      { service: rpc as never, feeds: null }
    );
    expect(preview).toMatchObject({
      totals: { catalogs: 1, rows: 4 },
      catalogs: [
        { catalogId: CATALOG, state: 'ready', changedRows: 4, disablesRefreshTexts: true }
      ],
      examples: expect.arrayContaining([
        expect.objectContaining({ field: 'title', before: 'Polo', after: 'New Polo' })
      ])
    });
    expect(rpc.calls[0]![1]).toMatchObject({ p_fields: 'text' });
  });

  it('preview: «find» adds up where it stands; apply writes every column it may touch', async () => {
    const found = {
      ...record(OLD),
      rowsUsable: true,
      flat: { title: 'Polo', description: 'Knit', price: 12 },
      rows: ['Polo', 'Tee', 'Tee', 'Cap'].map(title => ({
        title,
        description: 'Knit',
        price: 12,
        salePrice: null,
        saleWindow: null
      }))
    };
    const other = '66666666-6666-4666-8666-666666666666';
    const action = {
      kind: 'find',
      find: 'Polo',
      replace: 'Shirt',
      in: ['link', 'title', 'description', 'price']
    };
    const read = service({
      service_catalog_content_context: contextOf([
        okEntry({ record: found }),
        // No link of its own: searched in what it has, not skipped.
        okEntry({ catalogId: other, record: { ...found, sourceLink: null } })
      ])
    });
    const preview = await handleCatalogContent(
      'preview',
      { ...scope, catalogIds: [CATALOG, other], action, seed: BATCH },
      ACTOR,
      { service: read as never, feeds: null }
    );
    expect(read.calls[0]![1]).toMatchObject({ p_fields: 'find' });
    expect(preview).toMatchObject({
      totals: { catalogs: 2, rows: 2 },
      found: { link: 0, title: 2, description: 0, price: 0 }
    });

    const { store, rowsNow } = bucket();
    // Typed by hand into the feed (081): no record knows it.
    const typed = rowsNow().map(line => [...line]);
    typed[5]![column('description')] = 'By hand';
    await store.putFeed(
      catalogFeedKey(FEED),
      catalogFeedCsv(typed.map(line => line.map(v => ({ t: 'string' as const, v })))),
      'round-1',
      signal
    );
    const link = rowsNow()[2]![column('link')];
    const write = (changedFields: string[] | undefined) =>
      handleCatalogContent(
        'apply',
        {
          ...scope,
          catalogId: CATALOG,
          changeId: CHANGE,
          batchId: BATCH,
          revision: REVISION,
          action
        },
        ACTOR,
        {
          service: service({
            service_catalog_content_context: contextOf([okEntry({ record: found })]),
            service_begin_catalog_content_change: (args: { p_owner: string }) =>
              plan({
                leaseOwner: args.p_owner,
                changeKind: 'find',
                outputKind: 'find',
                changedFields,
                record: {
                  ...found,
                  sourceLink: NEW,
                  rows: found.rows.map((r, i) => (i === 0 ? { ...r, title: 'Shirt' } : r))
                }
              }),
            service_settle_catalog_content_change: receipt('applied', { kind: 'find' })
          }) as never,
          feeds: store
        }
      );
    expect(await write(['title'])).toMatchObject({ state: 'applied', kind: 'find' });
    expect(rowsNow()[2]![column('title')]).toBe('Shirt');
    expect(rowsNow()[2]![column('link')]).toBe(link);
    expect(rowsNow()[5]![column('description')]).toBe('By hand');
    await write(['link']);
    expect(rowsNow()[2]![column('link')]).not.toBe(link);
    expect(rowsNow()[5]![column('description')]).toBe('By hand');
    // A database that does not name the fields yet: every column of the kind, as before.
    await write(undefined);
    expect(rowsNow()[5]![column('description')]).toBe('Knit');
  });

  it('apply: a price change goes to begin as row patches and the feed gets the price cells', async () => {
    const { store, rowsNow } = bucket();
    const rows = [0, 1, 2, 3].map(() => ({ price: 12, salePrice: null, saleWindow: null }));
    const priced = {
      ...record(OLD),
      rowsUsable: true,
      flat: { title: 'Polo', description: 'Knit', price: 12 },
      rows
    };
    let patch: { rows: [number, Record<string, unknown>][]; flat: unknown } | null = null;
    const rpc = service({
      service_catalog_content_context: contextOf([okEntry({ record: priced })]),
      service_begin_catalog_content_change: (args: {
        p_owner: string;
        p_request: { patch: typeof patch };
      }) => {
        patch = args.p_request.patch;
        return plan({
          leaseOwner: args.p_owner,
          changeKind: 'price',
          outputKind: 'price',
          record: {
            ...priced,
            flat: { ...priced.flat, price: 20 },
            rows: rows.map(() => ({
              price: 20,
              salePrice: 15,
              saleWindow: '2027-01-01T00:00+00:00/2027-02-01T23:59+00:00'
            }))
          }
        });
      },
      service_settle_catalog_content_change: receipt('applied', { kind: 'price' })
    });
    await handleCatalogContent(
      'apply',
      {
        ...scope,
        catalogId: CATALOG,
        changeId: CHANGE,
        batchId: BATCH,
        revision: REVISION,
        action: { kind: 'price', price: { from: 20, to: 20 }, discount: { from: 25, to: 25 } }
      },
      ACTOR,
      { service: rpc as never, feeds: store }
    );
    expect(patch!.rows).toHaveLength(4);
    expect(patch!.rows[0]![1]).toMatchObject({ price: 20, salePrice: 15 });
    expect(patch!.flat).toEqual({ price: 20 });
    const feed = rowsNow();
    expect(feed[2]![column('price')]).toBe('20,00 USD');
    expect(feed[2]![column('sale_price')]).toBe('15,00 USD');
    expect(feed[2]![column('sale_price_effective_date')]).toBe(
      '2027-01-01T00:00+00:00/2027-02-01T23:59+00:00'
    );
  });

  it('undo: the change named, then the same path', async () => {
    const { store } = bucket('round-1', built(NEW));
    const UNDO = '88888888-8888-4888-8888-888888888888';
    const rpc = service({
      service_catalog_content_status: { receipts: [receipt('applied')] },
      service_begin_catalog_content_undo: (args: { p_owner: string }) =>
        plan({
          changeId: UNDO,
          changeKind: 'undo',
          leaseOwner: args.p_owner,
          record: record(OLD),
          receipt: receipt('output_pending', { changeId: UNDO, kind: 'undo' })
        }),
      service_settle_catalog_content_change: receipt('applied', {
        changeId: UNDO,
        kind: 'undo',
        undoable: false,
        undoUntil: null
      })
    });
    const result = await handleCatalogContent(
      'undo',
      { ...scope, changeId: CHANGE, undoId: UNDO },
      ACTOR,
      { service: rpc as never, feeds: store }
    );
    expect(result).toMatchObject({ changeId: UNDO, kind: 'undo', state: 'applied' });
  });
});

describe('the background pass', () => {
  it('writes each due change and counts the applied', async () => {
    const { store } = bucket();
    const rpc = service({
      service_due_catalog_content_changes: [plan({ leaseOwner: 'pass' })],
      service_settle_catalog_content_change: receipt('applied')
    });
    expect(
      await recoverCatalogContentChanges({ service: rpc as never, feeds: store, owner: 'pass' })
    ).toEqual({ attempted: 1, applied: 1 });
    expect(rpc.calls[1]![1]).toMatchObject({ p_owner: 'pass', p_outcome: 'applied' });
  });

  it('a stack without the migration has nothing to recover', async () => {
    const rpc = {
      rpc: vi.fn(async () => ({ data: null, error: { code: 'PGRST202', message: 'missing' } }))
    };
    expect(
      await recoverCatalogContentChanges({ service: rpc as never, feeds: null, owner: 'pass' })
    ).toEqual({ attempted: 0, applied: 0 });
  });
});

describe('review fixes', () => {
  it('a repeated apply answers from the journal and never plans the changed records again', async () => {
    const { store } = bucket('round-1', built(NEW));
    const rpc = service({
      service_catalog_content_status: { receipts: [receipt('output_pending')] },
      service_begin_catalog_content_change: (args: { p_request: { patch: unknown } }) => {
        expect(args.p_request.patch).toEqual({});
        return plan({ leaseOwner: 'someone-else' });
      }
    });
    const result = await handleCatalogContent(
      'apply',
      {
        ...scope,
        catalogId: CATALOG,
        changeId: CHANGE,
        batchId: BATCH,
        revision: REVISION,
        // The same action: on the changed records its plan would be nothing.
        action: { kind: 'link', mode: 'replace', value: NEW }
      },
      ACTOR,
      { service: rpc as never, feeds: store }
    );
    expect(result).toMatchObject({ changeId: CHANGE, state: 'output_pending' });
    expect(rpc.calls.map(c => c[0])).toEqual([
      'service_catalog_content_status',
      'service_begin_catalog_content_change'
    ]);
  });

  it('a catalog without a link of its own is skipped, the others previewed', async () => {
    const other = '66666666-6666-4666-8666-666666666666';
    const rpc = service({
      service_catalog_content_context: contextOf([
        okEntry({ catalogId: other, record: { ...record(OLD), sourceLink: null } }),
        okEntry()
      ])
    });
    const preview = await handleCatalogContent(
      'preview',
      {
        ...scope,
        catalogIds: [CATALOG, other],
        action: { kind: 'link', mode: 'replace', value: NEW },
        seed: BATCH
      },
      ACTOR,
      { service: rpc as never, feeds: null }
    );
    expect(preview).toMatchObject({
      totals: { catalogs: 1 },
      catalogs: [
        { catalogId: CATALOG, state: 'ready' },
        { catalogId: other, state: 'skipped', reason: 'no_link' }
      ]
    });
  });

  it('a feed another writer replaced in between is 412: a retry that reads it again', async () => {
    const held = bucket();
    const conditional: Array<string | undefined> = [];
    held.store.putFeed = vi.fn(async (_key, _bytes, _marker, _signal, ifMatch?: string) => {
      conditional.push(ifMatch);
      throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
    });
    const rpc = service({ service_settle_catalog_content_change: receipt('output_pending') });
    await runCatalogContentOutput({ service: rpc as never, feeds: held.store }, planOf(), 'owner');
    expect(conditional).toEqual(['e']);
    expect(rpc.calls[0]![1]).toMatchObject({ p_outcome: 'retry', p_code: 'DELIVERY_UNAVAILABLE' });
  });

  it('the R2 adapter sends If-Match only when asked, and reads 412 as a retryable miss', async () => {
    const seen: Array<string | null> = [];
    let status = 412;
    const fetcher: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      seen.push(request.headers.get('if-match'));
      return new Response(null, { status, headers: { etag: '"new"' } });
    };
    const r2 = new CatalogVideoR2(
      {
        accountId: 'a'.repeat(32),
        stagingBucket: 'soty-catalog-videos-dev-staging',
        publicBucket: 'soty-catalog-videos-dev-public',
        publicOrigin: 'https://catalog-videos-dev.test',
        zoneId: 'b'.repeat(32),
        purgeToken: 'not-a-real-token',
        partVerification: 'readback'
      },
      { sign: async (request: Request) => request },
      fetcher
    );
    const key = catalogFeedKey(FEED);
    await expect(
      r2.putFeed(key, new Uint8Array([1]), 'round-1', signal, '"held"')
    ).rejects.toMatchObject({ code: 'DELIVERY_UNAVAILABLE', retryable: true });
    status = 200;
    await expect(r2.putFeed(key, new Uint8Array([1]), 'round-1', signal)).resolves.toEqual({
      etag: '"new"'
    });
    expect(seen).toEqual(['"held"', null]);
  });
});

describe('second review', () => {
  const request = {
    ...scope,
    catalogId: CATALOG,
    changeId: CHANGE,
    batchId: BATCH,
    revision: REVISION,
    action: { kind: 'link', mode: 'replace', value: NEW }
  };

  it('a price or text action does not skip a catalog without a link', async () => {
    const rpc = service({
      service_catalog_content_context: contextOf([
        okEntry({ record: { ...record(OLD), sourceLink: null } })
      ])
    });
    // Not «no_link»: its prices and texts are there to change.
    await expect(
      handleCatalogContent(
        'preview',
        {
          ...scope,
          catalogIds: [CATALOG],
          action: { kind: 'price', price: { from: 10, to: 20 }, discount: 'none' },
          seed: BATCH
        },
        ACTOR,
        { service: rpc as never, feeds: null }
      )
    ).resolves.toMatchObject({ catalogs: [{ catalogId: CATALOG, state: 'ready' }] });
  });

  it('a first attempt that landed between the reads is answered, not refused', async () => {
    let asked = 0;
    const rpc = service({
      service_catalog_content_status: () =>
        ++asked === 1 ? { receipts: [] } : { receipts: [receipt('applied')] },
      // The records already hold the new link: «replace» plans a problem (several links here).
      service_catalog_content_context: contextOf([
        okEntry({
          record: {
            ...record(NEW),
            creatives: [
              { k: 0, sourceLink: 'https://a.test/' },
              { k: 1, sourceLink: 'https://b.test/' }
            ],
            rowCreatives: [0, 0, 1, 1]
          }
        })
      ]),
      service_begin_catalog_content_change: plan({ state: 'applied', receipt: receipt('applied') })
    });
    const result = await handleCatalogContent('apply', request, ACTOR, {
      service: rpc as never,
      feeds: null
    });
    expect(result).toMatchObject({ changeId: CHANGE, state: 'applied' });
    expect(rpc.calls.map(c => c[0])).toEqual([
      'service_catalog_content_status',
      'service_catalog_content_context',
      'service_catalog_content_status',
      'service_begin_catalog_content_change'
    ]);
  });

  it('a known change in a paused space or a trashed catalog answers with its receipt', async () => {
    for (const code of ['SPACE_BLOCKED', 'NOT_FOUND']) {
      const rpc = service({
        service_catalog_content_status: { receipts: [receipt('output_pending')] },
        service_begin_catalog_content_change: new Error(code)
      });
      expect(
        await handleCatalogContent('apply', request, ACTOR, { service: rpc as never, feeds: null })
      ).toMatchObject({ changeId: CHANGE, state: 'output_pending' });
    }
    const other = service({
      service_catalog_content_status: { receipts: [receipt('output_pending')] },
      service_begin_catalog_content_change: new Error('PERMISSION_DENIED')
    });
    await expect(
      handleCatalogContent('apply', request, ACTOR, { service: other as never, feeds: null })
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('after the live check', () => {
  const UNDO = '88888888-8888-4888-8888-888888888888';
  const counted = () => {
    const held = bucket();
    const reads = vi.mocked(held.store.readFeed);
    return { held, io: () => reads.mock.calls.length + held.puts.length };
  };

  it('a repeated undo that was settled is one read of the journal, nothing else', async () => {
    const { held, io } = counted();
    const rpc = service({
      service_catalog_content_status: {
        receipts: [
          receipt('applied', {
            changeId: UNDO,
            kind: 'undo',
            undoOf: CHANGE,
            undoable: false,
            undoUntil: null
          }),
          receipt('undone', { undoable: false, undoUntil: null })
        ]
      }
    });
    expect(
      await handleCatalogContent('undo', { ...scope, changeId: CHANGE, undoId: UNDO }, ACTOR, {
        service: rpc as never,
        feeds: held.store
      })
    ).toMatchObject({ changeId: UNDO, state: 'applied' });
    expect(rpc.calls.map(c => c[0])).toEqual(['service_catalog_content_status']);
    expect(rpc.calls[0]![1]).toMatchObject({ p_changes: [CHANGE, UNDO] });
    expect(io()).toBe(0);
  });

  it('a new undo of a change already given back is its receipt, one read', async () => {
    const { held, io } = counted();
    const rpc = service({
      service_catalog_content_status: {
        receipts: [receipt('undone', { undoable: false, undoUntil: null })]
      }
    });
    expect(
      await handleCatalogContent('undo', { ...scope, changeId: CHANGE, undoId: UNDO }, ACTOR, {
        service: rpc as never,
        feeds: held.store
      })
    ).toMatchObject({ changeId: CHANGE, state: 'undone' });
    expect(rpc.calls).toHaveLength(1);
    expect(io()).toBe(0);
  });

  it('a repeated apply that was settled is one read of the journal, nothing else', async () => {
    const { held, io } = counted();
    const rpc = service({ service_catalog_content_status: { receipts: [receipt('applied')] } });
    expect(
      await handleCatalogContent(
        'apply',
        {
          ...scope,
          catalogId: CATALOG,
          changeId: CHANGE,
          batchId: BATCH,
          revision: REVISION,
          action: { kind: 'link', mode: 'replace', value: NEW }
        },
        ACTOR,
        { service: rpc as never, feeds: held.store }
      )
    ).toMatchObject({ changeId: CHANGE, state: 'applied' });
    expect(rpc.calls).toHaveLength(1);
    expect(io()).toBe(0);
  });

  it('the database answering «done» is the receipt, no write', async () => {
    const { held, io } = counted();
    const rpc = service({
      service_catalog_content_status: { receipts: [receipt('applied', { undoable: true })] },
      service_begin_catalog_content_undo: {
        state: 'done',
        receipt: receipt('output_by_round', { changeId: UNDO, kind: 'undo', undoOf: CHANGE })
      }
    });
    expect(
      await handleCatalogContent('undo', { ...scope, changeId: CHANGE, undoId: UNDO }, ACTOR, {
        service: rpc as never,
        feeds: held.store
      })
    ).toMatchObject({ changeId: UNDO, state: 'output_by_round' });
    expect(io()).toBe(0);
  });

  it('a catalog with a problem changes nothing in the preview: every count 0, no example', async () => {
    const rpc = service({ service_catalog_content_context: contextOf([okEntry()]) });
    const preview = await handleCatalogContent(
      'preview',
      {
        ...scope,
        catalogIds: [CATALOG],
        action: { kind: 'link', mode: 'replace', value: 'https://bad link.test/' },
        seed: BATCH
      },
      ACTOR,
      { service: rpc as never, feeds: null }
    );
    expect(preview).toMatchObject({
      totals: { catalogs: 0, rows: 0 },
      examples: [],
      problemCount: 1,
      problems: [{ code: 'whitespace' }],
      catalogs: [{ catalogId: CATALOG, state: 'nothing', changedRows: 0, problems: 1 }]
    });
  });

  it('a receipt carries why it cannot be undone', () => {
    expect(
      parseCatalogContentReceipt({
        ...receipt('applied'),
        undoable: false,
        undoUntil: null,
        undoBlocked: 'changed_later'
      })
    ).toMatchObject({ undoable: false, undoBlocked: 'changed_later' });
    expect(parseCatalogContentReceipt({ ...receipt('applied'), undoBlocked: 'nope' })).toBeNull();
  });
});
