import { describe, expect, it, vi } from 'vitest';
import {
  catalogFeedCsv,
  catalogFeedKey,
  parseCatalogFeedCsv,
  type CatalogFeedStore
} from '../supabase/functions/_shared/catalog-feed';
import {
  applySheetPins,
  patchSheetRows,
  sheetCellUpdates,
  sheetCellsHold,
  sheetRowsOf,
  SHEET_COLUMN_INDEX
} from '../supabase/functions/_shared/catalog-sheet';
import { buildProductCatalogRows } from '../supabase/functions/_shared/product-catalog';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  handleCatalogSheet,
  runCatalogSheetEdit,
  writeCatalogSheetCells
} from '../supabase/functions/drive-ops/catalog-sheet';

/**
 * 081: the catalog sheet editor's cells. A pin is written over the rows a round rebuilt; a save
 * writes only its own cells, keeps the feed's marker (the video publication checks the chain),
 * and reads them back.
 */

const FEED = 'a'.repeat(32);
const TEAM = '11111111-1111-4111-8111-111111111111';
const CATALOG = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const EDIT = '44444444-4444-4444-8444-444444444444';
const signal = new AbortController().signal;

const built = (count = 4) =>
  buildProductCatalogRows({
    settings: {
      title: 'Polo',
      description: 'Knit',
      imageLink: 'https://catalog-images.soty.pp.ua/i/a.jpg',
      price: 12
    },
    sourceLink: 'https://offer.example.test/?sub=1',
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
  const text = () => new TextDecoder().decode(objects.get(catalogFeedKey(FEED))!.bytes);
  return { store, puts, text, objects };
}

describe('pins over a rebuilt catalog', () => {
  it('writes each pin into its cell and returns what the round built there', () => {
    const rows = built();
    const autos = applySheetPins(rows, [
      { row: 1, column: 'title', value: 'Mine' },
      { row: 2, column: 'price', value: '15,50 USD' },
      { row: 3, column: 'availability', value: 'out of stock' }
    ]);
    expect(rows[3]![SHEET_COLUMN_INDEX.title]).toEqual({ t: 'string', v: 'Mine' });
    expect(rows[4]![SHEET_COLUMN_INDEX.price]).toEqual({ t: 'string', v: '15,50 USD' });
    expect(rows[5]![SHEET_COLUMN_INDEX.availability]).toEqual({ t: 'string', v: 'out of stock' });
    expect(autos).toEqual([
      { row: 1, column: 'title', value: 'Polo' },
      { row: 2, column: 'price', value: '12,00 USD' },
      { row: 3, column: 'availability', value: 'in stock' }
    ]);
    // IDs and headers are the round's.
    expect(rows[3]![SHEET_COLUMN_INDEX.id]).toEqual({ t: 'string', v: 'id-2' });
    expect(rows[0]![SHEET_COLUMN_INDEX.title]!.v).not.toBe('Mine');
  });

  it('leaves a pin past the last product, and an image catalog keeps its pictures', () => {
    const rows = built(2);
    const before = JSON.stringify(rows);
    expect(
      applySheetPins(
        rows,
        [
          { row: 5, column: 'title', value: 'Later' },
          { row: 0, column: 'image_link', value: 'https://x.test/p.jpg' }
        ],
        'image'
      )
    ).toEqual([]);
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe('the save’s cells', () => {
  it('patches only the named cells and proves them', () => {
    const rows = parseCatalogFeedCsv(new TextDecoder().decode(catalogFeedCsv(built())));
    const writes = [{ row: 0, column: 'link' as const, value: 'https://shop.test/a' }];
    const patched = patchSheetRows(rows, writes);
    expect(patched[2]![SHEET_COLUMN_INDEX.link]).toBe('https://shop.test/a');
    expect(
      patched.filter((row, i) => JSON.stringify(row) !== JSON.stringify(rows[i]))
    ).toHaveLength(1);
    expect(sheetCellsHold(patched, writes)).toBe(true);
    expect(sheetCellsHold(rows, writes)).toBe(false);
    expect(() => patchSheetRows(rows, [{ row: 9, column: 'title', value: 'x' }])).toThrow(
      TeamFunctionError
    );
  });

  it('groups neighbouring rows of a column into one native update, 64 to a request', () => {
    const batches = sheetCellUpdates(
      [
        { row: 1, column: 'title', value: 'b' },
        { row: 0, column: 'title', value: 'a' },
        { row: 3, column: 'title', value: 'd' },
        { row: 0, column: 'price', value: '1 USD' }
      ],
      7
    );
    expect(batches).toEqual([
      [
        { sheetId: 7, columnIndex: SHEET_COLUMN_INDEX.title, rowIndex: 2, values: ['a', 'b'] },
        { sheetId: 7, columnIndex: SHEET_COLUMN_INDEX.title, rowIndex: 5, values: ['d'] },
        { sheetId: 7, columnIndex: SHEET_COLUMN_INDEX.price, rowIndex: 2, values: ['1 USD'] }
      ]
    ]);
    const many = sheetCellUpdates(
      Array.from({ length: 130 }, (_, row) => ({
        row: row * 2,
        column: 'title' as const,
        value: 'x'
      })),
      0
    );
    expect(many.map(batch => batch.length)).toEqual([64, 64, 2]);
  });

  it('reads the editor’s columns out of the template', () => {
    const rows = parseCatalogFeedCsv(new TextDecoder().decode(catalogFeedCsv(built(2))));
    expect(sheetRowsOf(rows, 2)[1]).toMatchObject({
      id: 'id-2',
      title: 'Polo',
      price: '12,00 USD',
      availability: 'in stock',
      imageLink: 'https://catalog-images.soty.pp.ua/i/a.jpg'
    });
  });
});

const r2 = { backend: 'r2' as const, feedId: FEED, productCount: 4, kind: 'video' as const };

describe('writing a feed', () => {
  it('keeps the marker and every other byte', async () => {
    const { store, puts, text } = bucket();
    const before = text();
    const issued = vi.fn();
    await writeCatalogSheetCells(
      { service: { rpc: vi.fn() } as never, feeds: store, driveFor: vi.fn() },
      r2,
      [{ row: 2, column: 'title', value: 'Новa, "назва"' }],
      signal,
      issued
    );
    expect(issued).toHaveBeenCalledOnce();
    expect(puts).toEqual(['round-1']);
    const after = text();
    expect(after).not.toBe(before);
    expect(after.replace('"Новa, ""назва"""', 'Polo')).toBe(before);
  });

  it('refuses a feed without a marker before writing anything', async () => {
    const { store, puts } = bucket(null);
    const issued = vi.fn();
    await expect(
      writeCatalogSheetCells(
        { service: { rpc: vi.fn() } as never, feeds: store, driveFor: vi.fn() },
        r2,
        [{ row: 0, column: 'title', value: 'x' }],
        signal,
        issued
      )
    ).rejects.toMatchObject({ code: 'PROCESS_RESULT_UNCERTAIN' });
    expect(issued).not.toHaveBeenCalled();
    expect(puts).toEqual([]);
  });
});

function service(responses: Record<string, unknown>) {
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
const receipt = (state: string, errorCode: string | null = null) => ({
  editId: EDIT,
  state,
  errorCode,
  revision: state === 'saved' ? EDIT : ''
});
const plan = (
  writes: Array<{ row: number; column: 'title' | 'price'; value: string }> = [
    { row: 1, column: 'title', value: 'Mine' }
  ]
) => ({
  editId: EDIT,
  state: 'accepted',
  leaseOwner: 'owner',
  writes,
  location: r2
});

describe('one save', () => {
  it('settles saved after the read-back', async () => {
    const { store } = bucket();
    const rpc = service({
      service_settle_catalog_sheet_edit: (args: { p_outcome: string }) =>
        receipt(args.p_outcome === 'saved' ? 'saved' : 'failed')
    });
    const result = await runCatalogSheetEdit(
      { service: rpc as never, feeds: store, driveFor: vi.fn() },
      plan(),
      'owner'
    );
    expect(result.state).toBe('saved');
    expect(rpc.calls[0]).toEqual([
      'service_settle_catalog_sheet_edit',
      { p_edit: EDIT, p_owner: 'owner', p_outcome: 'saved', p_code: null }
    ]);
  });

  it('a refusal before the write gives the pins back; a failure after it is left to the background', async () => {
    const { store } = bucket();
    const rpc = service({ service_settle_catalog_sheet_edit: receipt('failed', 'SOURCE_CHANGED') });
    await runCatalogSheetEdit(
      { service: rpc as never, feeds: store, driveFor: vi.fn() },
      plan([{ row: 9, column: 'title', value: 'x' }]),
      'owner'
    );
    expect(rpc.calls[0]![1]).toMatchObject({ p_outcome: 'failed', p_code: 'SOURCE_CHANGED' });

    const broken = bucket();
    broken.store.putFeed = vi.fn(async () => {
      throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    });
    const later = service({ service_settle_catalog_sheet_edit: receipt('accepted') });
    const result = await runCatalogSheetEdit(
      { service: later as never, feeds: broken.store, driveFor: vi.fn() },
      plan(),
      'owner'
    );
    expect(later.calls[0]![1]).toMatchObject({ p_outcome: 'retry', p_code: 'STORAGE_UNAVAILABLE' });
    expect(result.state).toBe('accepted');
  });
});

describe('a Google sheet', () => {
  const drive = (canModify = true) => {
    const sheet = {
      rows: Array.from({ length: 6 }, (_, r) =>
        Array.from({ length: 31 }, (_, c) => (r < 2 ? `h${c}` : `r${r}c${c}`))
      )
    };
    const client = {
      getFile: vi.fn(async () => ({
        id: 'file',
        trashed: false,
        mimeType: 'application/vnd.google-apps.spreadsheet',
        capabilities: { canModifyContent: canModify }
      })),
      getNativeSpreadsheetSheetsAndMarkers: vi.fn(async () => ({
        sheets: [{ title: 'catalog_products', sheetId: 3, rowCount: 1000, columnCount: 31 }],
        markers: ['m']
      })),
      readNativeCatalogColumns: vi.fn(async (input: { columns: number[]; expectedRows: number }) =>
        input.columns.map(c =>
          Array.from({ length: input.expectedRows }, (_, r) => sheet.rows[r]![c]!)
        )
      ),
      writeNativeSpreadsheetCells: vi.fn(
        async (input: {
          updates: { rowIndex: number; columnIndex: number; values: string[] }[];
        }) => {
          for (const u of input.updates)
            u.values.forEach((v, i) => (sheet.rows[u.rowIndex + i]![u.columnIndex] = v));
        }
      )
    };
    return { client, sheet };
  };
  const location = {
    backend: 'drive' as const,
    fileId: 'file',
    resourceKey: null,
    credentialId: 'cred',
    productCount: 4,
    kind: 'video' as const
  };

  it('writes the cells without touching the sheet’s markers, after taking the Sheets budget', async () => {
    const { client, sheet } = drive();
    const rpc = service({ service_take_google_sheets_reads: 0 });
    await writeCatalogSheetCells(
      { service: rpc as never, feeds: null, driveFor: async () => client as never },
      location,
      [{ row: 3, column: 'description', value: 'Новий опис' }],
      signal,
      () => undefined
    );
    expect(client.writeNativeSpreadsheetCells).toHaveBeenCalledWith({
      fileId: 'file',
      updates: [
        {
          sheetId: 3,
          rowIndex: 5,
          columnIndex: SHEET_COLUMN_INDEX.description,
          values: ['Новий опис']
        }
      ]
    });
    expect(sheet.rows[5]![SHEET_COLUMN_INDEX.description]).toBe('Новий опис');
    expect(
      rpc.calls.filter(([name]) => name === 'service_take_google_sheets_reads').length
    ).toBeGreaterThan(0);
  });

  it('a sheet Soty may not change is a refusal before any write', async () => {
    const { client } = drive(false);
    await expect(
      writeCatalogSheetCells(
        {
          service: service({ service_take_google_sheets_reads: 0 }) as never,
          feeds: null,
          driveFor: async () => client as never
        },
        location,
        [{ row: 0, column: 'title', value: 'x' }],
        signal,
        () => undefined
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(client.writeNativeSpreadsheetCells).not.toHaveBeenCalled();
  });
});

describe('the editor’s read', () => {
  it('answers the products and the pins of an R2 catalog', async () => {
    const { store } = bucket();
    const rpc = service({
      service_catalog_sheet_context: {
        ...r2,
        catalogId: CATALOG,
        busy: false,
        revision: '',
        pins: [{ row: 1, column: 'title', auto: 'Polo' }]
      }
    });
    const sheet = await handleCatalogSheet(
      'read',
      { teamId: TEAM, catalogId: CATALOG, expectedActorId: ACTOR },
      ACTOR,
      { service: rpc as never, feeds: store, driveFor: vi.fn() }
    );
    expect(sheet).toMatchObject({ catalogId: CATALOG, backend: 'r2', kind: 'video', busy: false });
    expect((sheet as { rows: unknown[] }).rows).toHaveLength(4);
  });

  it('answers another actor’s request with a refusal', async () => {
    await expect(
      handleCatalogSheet(
        'read',
        { teamId: TEAM, catalogId: CATALOG, expectedActorId: TEAM },
        ACTOR,
        { service: service({}) as never, feeds: null, driveFor: vi.fn() }
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
