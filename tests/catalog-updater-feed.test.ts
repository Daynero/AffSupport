import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { catalogFeedCsv, parseCatalogFeedCsv } from '../supabase/functions/_shared/catalog-feed';
import {
  buildProductCatalogRows,
  catalogBlockOrder,
  catalogGrownRowCreatives,
  parseCatalogCreativeLayout,
  PRODUCT_CATALOG_TEMPLATE
} from '../supabase/functions/_shared/product-catalog';
import {
  CATALOG_IMAGE_COLUMN,
  catalogVideoColumnIndices
} from '../supabase/functions/_shared/catalog-updater';
import {
  CatalogVideoR2,
  type CatalogVideoR2Config
} from '../supabase/functions/_shared/r2-catalog-video';
import {
  applyFeedPublicationCells,
  createCatalogFeedUpdater,
  verifyFeedPublicationCells
} from '../supabase/functions/catalog-updater/feed-writer';
import {
  grownCount,
  parseClaimedCatalog,
  runCatalogUpdaterTick,
  type CatalogUpdaterDeps
} from '../supabase/functions/catalog-updater/worker';

/**
 * 057 T038: the updater on a catalog of an R2 space. The round rebuilds the rows exactly as for
 * a sheet and then writes the whole feed: no Sheets budget, no Drive client, no Drive file read.
 * A non-video round keeps the links the feed holds; a video publication patches the feed.
 */

const FEED = 'c'.repeat(32);
const KEY = `feeds/${FEED}.csv`;
const VIDEO_COLUMN = catalogVideoColumnIndices()[0]!;
const ID_COLUMN = PRODUCT_CATALOG_TEMPLATE.findIndex(column => column.source.kind === 'contentId');
const config: CatalogVideoR2Config = {
  accountId: 'a'.repeat(32),
  stagingBucket: 'soty-catalog-videos-dev-staging',
  publicBucket: 'soty-catalog-videos-dev-public',
  publicOrigin: 'https://catalog-videos-dev.test',
  zoneId: 'b'.repeat(32),
  purgeToken: 'not-a-real-token',
  partVerification: 'readback'
};
const signer = { sign: async (request: Request) => request };

function bucket() {
  const objects = new Map<string, { bytes: Uint8Array; marker: string | null; etag: string }>();
  let n = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    if (url.host === 'api.cloudflare.com')
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    const key = url.pathname.split('/').slice(2).join('/');
    if (request.method === 'PUT') {
      objects.set(key, {
        bytes: new Uint8Array(await request.arrayBuffer()),
        marker: request.headers.get('x-amz-meta-soty-feed-attempt'),
        etag: `"e${++n}"`
      });
      return new Response(null, { status: 200, headers: { etag: `"e${n}"` } });
    }
    const held = objects.get(key);
    if (!held) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(held.bytes), {
      status: 200,
      headers: { etag: held.etag, 'x-amz-meta-soty-feed-attempt': held.marker ?? '' }
    });
  };
  return { r2: new CatalogVideoR2(config, signer, fetcher), objects };
}

const PUBLISHED = 'https://catalog-videos-dev.test/v/' + 'd'.repeat(32) + '.mp4';

/** The feed as the catalog's creation wrote it: three products, published video links. */
function seed(store: ReturnType<typeof bucket>, marker = 'seed') {
  let id = 0;
  const rows = buildProductCatalogRows({
    settings: {
      title: 'Polo',
      description: 'Knit',
      imageLink: 'https://img.test/a.png',
      price: 10
    },
    sourceLink: 'https://offer.example.test/?sub=1',
    videoLink: PUBLISHED,
    count: 3,
    randomLinkVariation: false,
    // What a publication wrote: each product its own link, none of them the catalog's.
    videoDelivery: { kind: 'assigned', videoLinks: [1, 2, 3].map(n => `${PUBLISHED}?p=${n}`) },
    newId: () => `old-${++id}`
  });
  store.objects.set(KEY, { bytes: catalogFeedCsv(rows), marker, etag: '"seed"' });
}

function feedRow(overrides: Record<string, unknown> = {}) {
  return {
    catalog_material_id: 'feed-catalog',
    team_id: 'team',
    attempts: 1,
    update_count: 0,
    product_count: 3,
    source_link: 'https://offer.example.test/?sub=1',
    video_link: PUBLISHED,
    settings_snapshot: {
      title: 'Polo',
      description: 'Knit',
      price: 10,
      imageLink: 'https://img.test/a.png'
    },
    drive_file_id: null,
    resource_key: null,
    credential_id: null,
    feed_id: FEED,
    feed_revision: 4,
    ...overrides
  };
}

function setup(
  options: {
    rows?: unknown[];
    legacyVideo?: boolean;
    variantLinks?: string[] | null;
    slotSwap?: { data: unknown; error: { code?: string; message?: string } | null };
  } = {}
) {
  const store = bucket();
  seed(store);
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    // 057 T097: only a catalog of re-stitched variations has links here; every other feed null.
    // Valerii: only a catalog whose every slot has a ready spare is offered a swap.
    if (name === 'service_catalog_r2_slot_swap')
      return options.slotSwap ?? { data: null, error: null };
    if (name === 'service_space_catalog_variant_links')
      return { data: options.variantLinks ?? null, error: null };
    if (name === 'service_prepare_catalog_nonvideo_update_context')
      return {
        data: {
          contextToken: 'f'.repeat(64),
          currentProductCount: 3,
          productCount: 3,
          credentialId: null,
          rootFolderId: null,
          fileId: null
        },
        error: null
      };
    if (name === 'service_record_catalog_feed')
      return { data: { feedRevision: String(Number(args.p_expected_revision) + 1) }, error: null };
    return { data: null, error: { message: 'unexpected' } };
  });
  const batches = [options.rows ?? [feedRow()]];
  const drive = {
    getFile: vi.fn(),
    updateConvertedFile: vi.fn(),
    listAnyonePermissions: vi.fn(),
    createAnyoneReaderPermission: vi.fn()
  };
  const deps = {
    workerId: 'worker',
    feeds: createCatalogFeedUpdater({
      store: store.r2,
      service: { rpc } as never,
      workerId: 'worker',
      signal: new AbortController().signal,
      log: vi.fn()
    }),
    ...(options.legacyVideo === false
      ? { authorizeLegacyVideoWrite: vi.fn(async () => false), prepareNonVideoUpdate: vi.fn() }
      : {}),
    takeSheetsReads: vi.fn(async () => 0),
    openRounds: vi.fn(async () => 1),
    claim: vi.fn(async () => batches.shift() ?? []),
    driveFor: vi.fn(async () => drive),
    progress: vi.fn(async () => true),
    beginWrite: vi.fn(async () => true),
    finishWrite: vi.fn(async () => true),
    recordChanges: vi.fn(async () => true),
    complete: vi.fn(async () => true),
    retry: vi.fn(async () => true),
    unknown: vi.fn(async () => true),
    markNeedsReauth: vi.fn(async () => undefined),
    claimRetired: vi.fn(async () => []),
    authorizeCleanup: vi.fn(async () => true),
    forgetCopy: vi.fn(async () => true),
    now: () => 0,
    log: vi.fn()
  } as unknown as CatalogUpdaterDeps;
  const feedRows = () =>
    parseCatalogFeedCsv(new TextDecoder().decode(store.objects.get(KEY)!.bytes));
  return { deps, store, rpc, drive, feedRows };
}

describe('a feed catalog in the claim', () => {
  it('parses without Drive fields; a Drive row parses as before', () => {
    expect(parseClaimedCatalog(feedRow())).toMatchObject({
      catalogId: 'feed-catalog',
      driveFileId: '',
      credentialId: '',
      feed: { feedId: FEED, revision: 4 }
    });
    expect(parseClaimedCatalog(feedRow({ feed_id: 'not-a-feed' }))).toBeNull();
    const drive = parseClaimedCatalog(
      feedRow({
        drive_file_id: 'sheet',
        credential_id: 'cred',
        feed_id: undefined,
        feed_revision: undefined
      })
    );
    expect(drive).not.toHaveProperty('feed');
    expect(drive).toMatchObject({ driveFileId: 'sheet', credentialId: 'cred' });
    expect(parseClaimedCatalog(feedRow({ feed_id: null, feed_revision: null }))).toBeNull();
  });
});

describe('an update of a feed catalog', () => {
  it('writes the rebuilt rows as the whole feed, with no Sheets read and no Drive call', async () => {
    const f = setup();
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 1, failed: 0 });
    expect(f.deps.takeSheetsReads).not.toHaveBeenCalled();
    expect(f.deps.driveFor).not.toHaveBeenCalled();
    expect(f.drive.getFile).not.toHaveBeenCalled();
    const rows = f.feedRows();
    expect(rows).toHaveLength(5);
    expect(rows[1]).toEqual(PRODUCT_CATALOG_TEMPLATE.map(column => column.key));
    // New product ids, one update on: the round rebuilt them.
    expect(rows.slice(2).map(row => row[ID_COLUMN])).not.toContain('old-1');
    // A legacy round writes the catalog's own link again, as it does into a sheet.
    for (const row of rows.slice(2)) {
      expect(row[VIDEO_COLUMN]!.startsWith(PUBLISHED)).toBe(true);
      expect(row[VIDEO_COLUMN]).not.toContain('?p=');
    }
    const marker = vi.mocked(f.deps.beginWrite).mock.calls[0]![1].marker;
    expect(f.store.objects.get(KEY)!.marker).toBe(marker);
    expect(vi.mocked(f.deps.beginWrite).mock.calls[0]![1].baselineVersion).toBe('4');
    expect(f.rpc).toHaveBeenCalledWith('service_record_catalog_feed', {
      p_catalog: 'feed-catalog',
      p_feed_id: FEED,
      p_bytes: f.store.objects.get(KEY)!.bytes.byteLength,
      p_expected_revision: 4
    });
    expect(f.deps.complete).toHaveBeenCalledWith('feed-catalog', 1, null, expect.anything());
  });

  it('a non-video round keeps the published links the feed holds, and writes the feed', async () => {
    const f = setup({ legacyVideo: false });
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.prepareNonVideoUpdate).not.toHaveBeenCalled();
    expect(f.deps.takeSheetsReads).not.toHaveBeenCalled();
    expect(f.deps.driveFor).not.toHaveBeenCalled();
    expect(vi.mocked(f.deps.beginWrite).mock.calls[0]![1].nonVideoContextToken).toBe(
      'f'.repeat(64)
    );
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([1, 2, 3].map(n => `${PUBLISHED}?p=${n}`));
    expect(f.deps.complete).toHaveBeenCalled();
  });

  it('while the copy of its video’s new content is made, a round keeps the feed’s links and releases none', async () => {
    // 20261231500000: the video's content changed (an overwrite); its new copy is not ready.
    const f = setup();
    const resolveVideoLink = vi.fn(async () => ({ kind: 'drive' as const }));
    const confirmVideoLink = vi.fn(async () => undefined);
    Object.assign(f.deps, { resolveVideoLink, confirmVideoLink });
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 1, failed: 0 });
    expect(resolveVideoLink).toHaveBeenCalledWith('feed-catalog', null);
    // The links the feed held, exactly: the copy they name stays in use, nothing is released.
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([1, 2, 3].map(n => `${PUBLISHED}?p=${n}`));
    expect(confirmVideoLink).not.toHaveBeenCalled();
  });

  it('the round after the new copy is ready links it and hands the old one back', async () => {
    const fresh = 'https://catalog-videos-dev.test/v/' + 'e'.repeat(32) + '.mp4';
    const f = setup();
    const resolveVideoLink = vi.fn(async () => ({
      kind: 'r2' as const,
      url: fresh,
      sourceMaterialId: 'video',
      sourceVersion: 'b'.repeat(64)
    }));
    const confirmVideoLink = vi.fn(async () => undefined);
    Object.assign(f.deps, { resolveVideoLink, confirmVideoLink });
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    for (const row of f.feedRows().slice(2))
      expect(row[VIDEO_COLUMN]!.startsWith(fresh)).toBe(true);
    expect(confirmVideoLink).toHaveBeenCalledWith('feed-catalog', 'r2', [
      { sourceMaterialId: 'video', sourceVersion: 'b'.repeat(64) }
    ]);
  });

  it('a catalog of re-stitched variations keeps each row’s variation in a legacy round (T097)', async () => {
    const variations = [1, 2, 3].map(
      n => `https://catalog-videos-dev.test/v/${String(n).repeat(32)}.mp4`
    );
    const f = setup({ variantLinks: variations });
    const resolveVideoLink = vi.fn();
    (f.deps as { resolveVideoLink?: unknown }).resolveVideoLink = resolveVideoLink;
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.complete).toHaveBeenCalled();
    expect(resolveVideoLink).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledWith('service_space_catalog_variant_links', {
      p_catalog: 'feed-catalog'
    });
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([1, 2, 3].map(n => `${PUBLISHED}?p=${n}`));
  });

  it('rows a round adds take the variations in turn after the ones there (T097)', async () => {
    const variations = [1, 2].map(
      n => `https://catalog-videos-dev.test/v/${String(n).repeat(32)}.mp4`
    );
    const f = setup({ variantLinks: variations });
    const item = parseClaimedCatalog(feedRow())!;
    const cells = await f.deps.feeds!.variantCells!(item, 6);
    expect(cells).toEqual([
      ...[1, 2, 3].map(n => `${PUBLISHED}?p=${n}`),
      variations[1],
      variations[0],
      variations[1]
    ]);
    const plain = setup();
    expect(await plain.deps.feeds!.variantCells!(item, 3)).toBeNull();
    const broken = setup({ variantLinks: ['https://elsewhere.test/v.mp4'] });
    await expect(broken.deps.feeds!.variantCells!(item, 3)).rejects.toMatchObject({
      code: 'PROCESS_RESULT_UNCERTAIN'
    });
  });

  // 057 T103: a Launch's catalog of several videos or of pictures in an R2 space.
  const creatives = (kind: 'video' | 'image', count: number) => ({
    _catalogCreativeKind: kind,
    _catalogCreatives: Array.from({ length: count }, (_, ordinal) => ({
      ordinal,
      materialId: `0579103${ordinal}-0000-4000-8000-000000000001`,
      alias: `c${ordinal}`,
      kind,
      link:
        kind === 'image'
          ? `https://catalog-images.test/c1/0579103${ordinal}-0000-4000-8000-000000000001`
          : `https://catalog-videos-dev.test/v/${String(ordinal + 5).repeat(32)}.mp4`,
      linkKind: 'r2'
    })),
    _catalogRowCreatives: count === 1 ? [0, 0, 0] : [0, 0, 1]
  });
  const snapshot = (extra: Record<string, unknown>) => ({
    settings_snapshot: {
      title: 'Polo',
      description: 'Knit',
      price: 10,
      imageLink: 'https://img.test/a.png',
      ...extra
    }
  });

  // Valerii, 2026-12-08: a manual round of an R2 catalog of several creatives (or V>1) swaps
  // every segment (video creative) to its fresh re-stitches, all of them or none.
  const r2 = (n: number) => `https://catalog-videos-dev.test/v/${n.toString(16).repeat(32)}.mp4`;
  const SWAP = '0b0b0b0b-0000-4000-8000-000000000001';
  const creativeId = (k: number) => `0579103${k}-0000-4000-8000-000000000001`;
  const offer = (urls: number[][], ids = urls.map((_, k) => creativeId(k))) => ({
    data: {
      swapId: SWAP,
      segments: urls.map((list, segment) => ({
        segment,
        materialId: ids[segment],
        urls: list.map(r2)
      }))
    },
    error: null
  });
  /** A video layout of `rows[k]` rows per creative k, as a claimed row's snapshot fields. */
  const blocks = (rows: number[]) => ({
    product_count: rows.reduce((sum, n) => sum + n, 0),
    ...snapshot({
      ...creatives('video', rows.length),
      _catalogRowCreatives: rows.flatMap((n, k) => Array.from({ length: n }, () => k))
    })
  });

  it('a slot swap spreads each segment’s new copies over its own rows (Valerii)', async () => {
    const f = setup({ slotSwap: offer([[1], [2, 3], [4, 5, 6]]) });
    const item = parseClaimedCatalog(feedRow(blocks([100, 100, 100])))!;
    const slot = await f.deps.feeds!.slotCells!(item, 300);
    expect(slot).not.toBeNull();
    expect(slot!.swapId).toBe(SWAP);
    expect(slot!.creativeLinks).toEqual([r2(1), r2(2), r2(4)]);
    expect(slot!.cells).toEqual([
      ...Array.from({ length: 100 }, () => r2(1)),
      ...Array.from({ length: 100 }, (_, p) => r2(2 + (p % 2))),
      ...Array.from({ length: 100 }, (_, p) => r2(4 + (p % 3)))
    ]);
    expect(f.rpc).toHaveBeenCalledWith('service_catalog_r2_slot_swap', {
      p_catalog: 'feed-catalog',
      p_worker: 'worker'
    });
  });

  it('a catalog without a layout is one segment, its rows take the copies in turn (Valerii)', async () => {
    const f = setup({ slotSwap: offer([[1, 2, 3]]) });
    const item = parseClaimedCatalog(feedRow({ product_count: 5 }))!;
    expect(await f.deps.feeds!.slotCells!(item, 5)).toEqual({
      cells: [r2(1), r2(2), r2(3), r2(1), r2(2)],
      swapId: SWAP,
      creativeLinks: [r2(1)]
    });
  });

  // 20261231840000: a catalog of one creative that grows swaps in the same round; the rows it adds
  // take the new variations in turn.
  it('a catalog of one creative that grows: the added rows take the new copies in turn', async () => {
    const plain = setup({ slotSwap: offer([[1, 2, 3]]) });
    expect(await plain.deps.feeds!.slotCells!(parseClaimedCatalog(feedRow())!, 5)).toEqual({
      cells: [r2(1), r2(2), r2(3), r2(1), r2(2)],
      swapId: SWAP,
      creativeLinks: [r2(1)]
    });
    const one = setup({ slotSwap: offer([[1, 2]]) });
    const item = parseClaimedCatalog(feedRow(blocks([3])))!;
    expect(item.creatives?.creatives).toHaveLength(1);
    expect(await one.deps.feeds!.slotCells!(item, 6)).toEqual({
      cells: [r2(1), r2(2), r2(1), r2(2), r2(1), r2(2)],
      swapId: SWAP,
      creativeLinks: [r2(1)]
    });
  });

  it('a growing round of one creative writes the swap over every row, the added ones too', async () => {
    const f = setup({
      rows: [feedRow({ grow_products: true })],
      slotSwap: offer([[1, 2, 3]])
    });
    const readGrowCount = vi.fn(async () => 2);
    const resolveVideoLink = vi.fn();
    Object.assign(f.deps, { readGrowCount, resolveVideoLink });
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 1, failed: 0 });
    expect(readGrowCount).toHaveBeenCalledWith('feed-catalog');
    expect(resolveVideoLink).not.toHaveBeenCalled();
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([r2(1), r2(2), r2(3), r2(1), r2(2)]);
    const begin = vi.mocked(f.deps.beginWrite).mock.calls[0]![1];
    expect(begin.swappedCopy).toBe(SWAP);
    expect(begin.became.productCount).toBe(5);
    expect(f.deps.complete).toHaveBeenCalledWith(
      'feed-catalog',
      1,
      SWAP,
      expect.objectContaining({ productCount: 5 })
    );
  });

  // 20261231991000: several video creatives add products in the round that swaps in their
  // re-stitches.
  it('new rows go to the creatives in turn, from where the catalog’s count left the turn', () => {
    expect(catalogGrownRowCreatives([0, 0, 1], 2, 5)).toEqual([0, 0, 1, 1, 0]);
    expect(catalogGrownRowCreatives([0, 1, 2], 3, 5)).toEqual([0, 1, 2, 0, 1]);
    // One product a round: every creative gains in its turn, none twice running.
    let rows = [0, 1, 2];
    const gained: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      const grown = catalogGrownRowCreatives(rows, 3, rows.length + 1);
      gained.push(grown[grown.length - 1]!);
      rows = catalogBlockOrder(grown).map(row => grown[row]!);
    }
    expect(gained).toEqual([0, 1, 2, 0, 1, 2]);
    expect(rows).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    // A try made again spreads as the first did; no growth and one creative change nothing.
    expect(catalogGrownRowCreatives([0, 0, 1], 2, 5)).toEqual(
      catalogGrownRowCreatives([0, 0, 1], 2, 5)
    );
    expect(catalogGrownRowCreatives([0, 0, 1], 2, 3)).toEqual([0, 0, 1]);
    expect(catalogGrownRowCreatives([0, 0, 0], 1, 5)).toEqual([0, 0, 0, 0, 0]);
    // Back in blocks, the rows a creative had stand before the ones it gained.
    expect(catalogBlockOrder([0, 0, 1, 1, 0])).toEqual([0, 1, 4, 2, 3]);
    // Never past what an R2 catalog holds: 2 498 asked to add 50 becomes 2 500.
    const held = Array.from({ length: 2498 }, (_, row) => (row < 1000 ? 0 : row < 2000 ? 1 : 2));
    const full = catalogGrownRowCreatives(
      held,
      3,
      grownCount(2498, true, () => 0, 50, 2500)
    );
    expect(full).toHaveLength(2500);
    expect(full.slice(2498)).toEqual([2498 % 3, 2499 % 3]);
  });

  it('a swap that grows several creatives gives each new row a new video of its own creative', async () => {
    const f = setup({ slotSwap: offer([[1, 2], [3]]) });
    const item = parseClaimedCatalog(feedRow(blocks([2, 1])))!;
    const slot = await f.deps.feeds!.slotCells!(item, 5);
    // As the round makes its rows: two of creative 0, one of creative 1, then the new rows of
    // creatives 1 and 0.
    expect(slot?.cells).toEqual([r2(1), r2(2), r2(3), r2(3), r2(1)]);
    expect(await f.deps.feeds!.slotCells!(item, 5)).toEqual(slot);
  });

  it('a growing round of several creatives writes each block with its new rows and their videos', async () => {
    const f = setup({
      rows: [feedRow({ ...blocks([2, 1]), grow_products: true })],
      slotSwap: offer([[1, 2], [3]])
    });
    let drawn = 0;
    Object.assign(f.deps, {
      readGrowCount: vi.fn(async () => 2),
      resolveVideoLink: vi.fn(),
      drawTexts: vi.fn(async (_team: string, count: number) =>
        Array.from({ length: count }, () => ({ title: `Name ${++drawn}`, description: 'Text' }))
      )
    });
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 1, failed: 0 });
    const written = f.feedRows().slice(2);
    expect(written.map(row => row[VIDEO_COLUMN])).toEqual([r2(1), r2(2), r2(1), r2(3), r2(3)]);
    expect(written.map(row => row[ID_COLUMN]!.split('-')[0])).toEqual([
      'c0',
      'c0',
      'c0',
      'c1',
      'c1'
    ]);
    const begin = vi.mocked(f.deps.beginWrite).mock.calls[0]![1];
    expect(begin.swappedCopy).toBe(SWAP);
    expect(begin.became.productCount).toBe(5);
    // The layout on record reads back as blocks, and the IDs and the row values stand where
    // their rows were written.
    expect(parseCatalogCreativeLayout(begin.became.snapshot, 5)?.rowCreatives).toEqual([
      0, 0, 0, 1, 1
    ]);
    expect(begin.became.snapshot._catalogPublicIds).toEqual(written.map(row => row[ID_COLUMN]));
    const title = PRODUCT_CATALOG_TEMPLATE.findIndex(column => column.key === 'title');
    const titles = written.map(row => row[title]);
    // Every row drew a new name in the order the round made the rows (the two added rows drew
    // «Name 1» and «Name 2» first). Written in blocks, the row creative 0 gained — the fifth
    // made — stands third, with its name.
    expect(titles).toEqual(['Name 3', 'Name 4', 'Name 7', 'Name 5', 'Name 6']);
    expect((begin.became.snapshot.rows as { title: string }[]).map(row => row.title)).toEqual(
      titles
    );
    expect(f.deps.complete).toHaveBeenCalledWith(
      'feed-catalog',
      1,
      SWAP,
      expect.objectContaining({ productCount: 5 })
    );
  });

  it('without the swap a round does not grow several creatives: it fails and writes nothing', async () => {
    const row = feedRow({ ...blocks([2, 1]), grow_products: true });
    expect(parseClaimedCatalog(row)).toMatchObject({ growProducts: true });
    // Pictures and a Drive sheet of several videos keep ignoring the flag.
    expect(
      parseClaimedCatalog(feedRow({ ...snapshot(creatives('image', 2)), grow_products: true }))
    ).toMatchObject({ growProducts: false });
    expect(
      parseClaimedCatalog({
        ...row,
        drive_file_id: 'sheet',
        credential_id: 'cred',
        feed_id: undefined,
        feed_revision: undefined
      })
    ).toMatchObject({ growProducts: false });
    const f = setup({ rows: [row] });
    Object.assign(f.deps, { readGrowCount: vi.fn(async () => 2) });
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 0, failed: 1 });
    expect(f.deps.retry).toHaveBeenCalledWith(
      'feed-catalog',
      'MULTI_CREATIVE_UNSUPPORTED',
      expect.anything()
    );
    expect(f.deps.beginWrite).not.toHaveBeenCalled();
    expect(f.store.objects.get(KEY)!.marker).toBe('seed');
  });

  it('fewer rows, another segment count, another creative or a bad link means no swap (Valerii)', async () => {
    const three = parseClaimedCatalog(feedRow(blocks([1, 1, 1])))!;
    const refused = async (swap: { data: unknown; error: null }, count = 3, item = three) => {
      const log = vi.fn();
      const f = setup({ slotSwap: swap });
      const feeds = createCatalogFeedUpdater({
        store: f.store.r2,
        service: { rpc: f.rpc } as never,
        workerId: 'worker',
        signal: new AbortController().signal,
        log
      });
      expect(await feeds.slotCells!(item, count)).toBeNull();
      expect(log).toHaveBeenCalledWith('[catalog-updater] slot swap refused', expect.any(String));
    };
    await refused(offer([[1], [2], [3]]), 2);
    await refused(offer([[1, 2]]), 2, parseClaimedCatalog(feedRow())!);
    await refused(offer([[1], [2]]));
    await refused(offer([[1], [2], [3], [4]]));
    await refused(offer([[1], [2], [3]], [creativeId(1), creativeId(0), creativeId(2)]));
    const bad = offer([[1], [2], [3]]);
    bad.data.segments[1]!.urls = [`${r2(2)}?p=1`];
    await refused(bad);
    await refused({ data: { ...offer([[1], [2], [3]]).data, swapId: 'not-a-uuid' }, error: null });
    const empty = offer([[1], [2], [3]]);
    empty.data.segments[2]!.urls = [];
    await refused(empty);
    const shuffled = offer([[1], [2], [3]]);
    shuffled.data.segments.reverse();
    await refused(shuffled);
    const pictures = parseClaimedCatalog(feedRow(snapshot(creatives('image', 2))))!;
    await refused(offer([[1], [2]]), 3, pictures);
  });

  it('no offer or no database function yet means no swap; a failed call retries (Valerii)', async () => {
    const item = parseClaimedCatalog(feedRow())!;
    expect(await setup().deps.feeds!.slotCells!(item, 3)).toBeNull();
    for (const code of ['PGRST202', '42883']) {
      const missing = setup({ slotSwap: { data: null, error: { code, message: 'missing' } } });
      expect(await missing.deps.feeds!.slotCells!(item, 3)).toBeNull();
    }
    const failing = setup({ slotSwap: { data: null, error: { message: 'timeout' } } });
    await expect(failing.deps.feeds!.slotCells!(item, 3)).rejects.toMatchObject({
      code: 'DELIVERY_UNAVAILABLE'
    });
  });

  it('a round with a slot swap writes its cells and passes the swap as the swapped copy (Valerii)', async () => {
    const f = setup({
      rows: [feedRow({ ...blocks([2, 1]), spare_material_id: 'spare', spare_link: r2(9) })],
      slotSwap: offer([[1, 2], [3]])
    });
    const resolveVideoLink = vi.fn();
    const confirmVideoLink = vi.fn();
    Object.assign(f.deps, { resolveVideoLink, confirmVideoLink });
    const summary = await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 1, failed: 0 });
    expect(resolveVideoLink).not.toHaveBeenCalled();
    expect(confirmVideoLink).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalledWith(
      'service_space_catalog_variant_links',
      expect.anything()
    );
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([r2(1), r2(2), r2(3)]);
    const begin = vi.mocked(f.deps.beginWrite).mock.calls[0]![1];
    expect(begin.swappedCopy).toBe(SWAP);
    expect(begin.became.snapshot._catalogCreatives).toMatchObject([
      { materialId: creativeId(0), link: r2(1), linkKind: 'r2' },
      { materialId: creativeId(1), link: r2(3), linkKind: 'r2' }
    ]);
    expect(f.deps.complete).toHaveBeenCalledWith('feed-catalog', 1, SWAP, expect.anything());
  });

  it('a catalog of several videos keeps each block’s own video in a round (T103)', async () => {
    const f = setup({ rows: [feedRow(snapshot(creatives('video', 2)))] });
    const resolveVideoLink = vi.fn();
    (f.deps as { resolveVideoLink?: unknown }).resolveVideoLink = resolveVideoLink;
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.complete).toHaveBeenCalled();
    // One link resolved for the catalog would be written over both blocks.
    expect(resolveVideoLink).not.toHaveBeenCalled();
    expect(f.drive.getFile).not.toHaveBeenCalled();
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[VIDEO_COLUMN])
    ).toEqual([1, 2, 3].map(n => `${PUBLISHED}?p=${n}`));
    expect(
      f
        .feedRows()
        .slice(2)
        .map(row => row[ID_COLUMN]!.split('-')[0])
    ).toEqual(['c0', 'c0', 'c1']);
  });

  it('a catalog of several videos is not grown: one block would take the other’s rows (T103)', async () => {
    const f = setup({ rows: [feedRow(snapshot(creatives('video', 2)))] });
    const item = parseClaimedCatalog(feedRow(snapshot(creatives('video', 2))))!;
    expect(await f.deps.feeds!.creativeCells!(item, 4)).toBeNull();
    expect(await f.deps.feeds!.creativeCells!(item, 3)).toEqual(
      [1, 2, 3].map(n => `${PUBLISHED}?p=${n}`)
    );
    const single = parseClaimedCatalog(feedRow(snapshot(creatives('video', 1))))!;
    expect(await f.deps.feeds!.creativeCells!(single, 3)).toBeNull();
  });

  it('a picture catalog keeps its pictures and no video in a round (T103)', async () => {
    const f = setup({ rows: [feedRow(snapshot(creatives('image', 2)))] });
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.complete).toHaveBeenCalled();
    const rows = f.feedRows().slice(2);
    expect(rows.map(row => row[VIDEO_COLUMN])).toEqual(['', '', '']);
    expect(rows.map(row => row[CATALOG_IMAGE_COLUMN])).toEqual([
      'https://catalog-images.test/c1/05791030-0000-4000-8000-000000000001',
      'https://catalog-images.test/c1/05791030-0000-4000-8000-000000000001',
      'https://catalog-images.test/c1/05791031-0000-4000-8000-000000000001'
    ]);
    const item = parseClaimedCatalog(feedRow(snapshot(creatives('image', 1))))!;
    expect(await f.deps.feeds!.creativeCells!(item, 5)).toEqual(['', '', '', '', '']);
  });

  it('a feed that no longer reads as the catalog stops the round before any write', async () => {
    const f = setup({ legacyVideo: false });
    f.store.objects.set(KEY, {
      bytes: new TextEncoder().encode('a,b\r\nc,d'),
      marker: null,
      etag: '"x"'
    });
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.beginWrite).not.toHaveBeenCalled();
    expect(f.deps.complete).not.toHaveBeenCalled();
  });

  it('a readback with another marker is an unknown result, never a success', async () => {
    const f = setup();
    const original = f.store.r2.readFeed.bind(f.store.r2);
    f.store.r2.readFeed = async (key, signal) => {
      const held = await original(key, signal);
      return held && { ...held, marker: 'someone-else' };
    };
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.unknown).toHaveBeenCalledWith('feed-catalog', 'DELIVERY_UNAVAILABLE');
    expect(f.deps.complete).not.toHaveBeenCalled();
  });

  it('without a feed writer the round waits instead of reaching for Drive', async () => {
    const f = setup();
    delete (f.deps as { feeds?: unknown }).feeds;
    await runCatalogUpdaterTick(f.deps, { budgetMs: 8000 });
    expect(f.deps.driveFor).not.toHaveBeenCalled();
    expect(f.deps.retry).toHaveBeenCalledWith(
      'feed-catalog',
      'STORAGE_UNAVAILABLE',
      expect.any(Date)
    );
  });
});

describe('a video publication into a feed', () => {
  const signal = new AbortController().signal;
  const frozen = (overrides: Record<string, unknown> = {}) => ({
    feedId: FEED,
    idColumn: ID_COLUMN,
    videoColumn: VIDEO_COLUMN,
    idHeaders: [
      PRODUCT_CATALOG_TEMPLATE[ID_COLUMN]!.description,
      PRODUCT_CATALOG_TEMPLATE[ID_COLUMN]!.key
    ] as [string, string],
    videoHeaders: [
      PRODUCT_CATALOG_TEMPLATE[VIDEO_COLUMN]!.description,
      PRODUCT_CATALOG_TEMPLATE[VIDEO_COLUMN]!.key
    ] as [string, string],
    products: [1, 2, 3].map(n => ({
      id: `old-${n}`,
      url: `https://catalog-videos-dev.test/v/${n}.mp4`
    })),
    markerValue: 'pub-1',
    previousMarker: 'seed',
    ...overrides
  });

  it('writes each product its own link through the recipe and verifies it', async () => {
    const store = bucket();
    seed(store);
    expect(await verifyFeedPublicationCells(store.r2, frozen(), signal)).toEqual({
      outcome: 'absent'
    });
    await applyFeedPublicationCells(store.r2, frozen(), signal);
    const rows = parseCatalogFeedCsv(new TextDecoder().decode(store.objects.get(KEY)!.bytes));
    expect(rows.slice(2).map(row => row[VIDEO_COLUMN])).toEqual(
      [1, 2, 3].map(n => `https://catalog-videos-dev.test/v/${n}.mp4`)
    );
    expect(rows.slice(2).map(row => row[ID_COLUMN])).toEqual(['old-1', 'old-2', 'old-3']);
    expect(await verifyFeedPublicationCells(store.r2, frozen(), signal)).toMatchObject({
      outcome: 'verified'
    });
  });

  it('a feed carrying another receipt is never written over', async () => {
    const store = bucket();
    seed(store, 'someone-else');
    await expect(applyFeedPublicationCells(store.r2, frozen(), signal)).rejects.toMatchObject({
      code: 'PROCESS_RESULT_UNCERTAIN'
    });
    expect(await verifyFeedPublicationCells(store.r2, frozen(), signal)).toEqual({
      outcome: 'unknown'
    });
  });

  it('an edit saved between the read and the write is not written over', async () => {
    const store = bucket();
    seed(store);
    // «Змінити вміст» keeps the marker, so only the etag tells its feed from the one just read.
    const conditional: Array<string | undefined> = [];
    const put = store.r2.putFeed.bind(store.r2);
    store.r2.putFeed = async (key, bytes, marker, abort, ifMatch, disposition) => {
      conditional.push(ifMatch);
      const held = store.objects.get(KEY)!;
      store.objects.set(KEY, { ...held, etag: '"edited"' });
      if (ifMatch !== '"edited"')
        throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
      return put(key, bytes, marker, abort, ifMatch, disposition);
    };
    await expect(applyFeedPublicationCells(store.r2, frozen(), signal)).rejects.toMatchObject({
      code: 'DELIVERY_UNAVAILABLE'
    });
    // The write never landed: absent, and the job goes back in the queue.
    expect(await verifyFeedPublicationCells(store.r2, frozen(), signal)).toEqual({
      outcome: 'absent'
    });
    await applyFeedPublicationCells(store.r2, frozen(), signal);
    expect(conditional).toHaveLength(2);
    expect(conditional[0]).toBeTruthy();
    expect(conditional[1]).toBe('"edited"');
    expect(await verifyFeedPublicationCells(store.r2, frozen(), signal)).toMatchObject({
      outcome: 'verified'
    });
  });

  it('a product set that changed is SOURCE_CHANGED', async () => {
    const store = bucket();
    seed(store);
    const products = [{ id: 'other', url: 'https://x.test/v.mp4' }, ...frozen().products.slice(1)];
    await expect(
      applyFeedPublicationCells(store.r2, frozen({ products }), signal)
    ).rejects.toBeInstanceOf(TeamFunctionError);
    expect(await verifyFeedPublicationCells(store.r2, frozen({ products }), signal)).toEqual({
      outcome: 'unknown',
      reason: 'SOURCE_CHANGED'
    });
  });
});
