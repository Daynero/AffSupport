import { describe, expect, it, vi } from 'vitest';
import {
  parseCatalogFeedCsv,
  writeCatalogFeed,
  type CatalogFeedStore
} from '../supabase/functions/_shared/catalog-feed';
import { CATALOG_TIMING_STAGES } from '../supabase/functions/_shared/catalog-timings';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  LEASE_FRESH_MS,
  createDurableProductCatalog,
  withFrozenSheetIds,
  type CatalogIntent,
  type CatalogIntentStore
} from '../supabase/functions/drive-ops/catalog-durable';
import {
  noDriveForSpace,
  spaceCatalogDeps
} from '../supabase/functions/drive-ops/catalog-space-source';
import type { ProductCatalogDeps } from '../supabase/functions/drive-ops/product-catalog';

/**
 * perf/catalog-big (2026-12-07): a big catalog of an R2 space freezes only its product ids, links
 * without sending its rows again, and writes its new feed without a CDN purge.
 */

const TEAM = '0b16ca7a-0000-4000-8000-000000000001';
const VIDEO = '0b16ca7a-0000-4000-8000-000000000002';
const FOLDER = '0b16ca7a-0000-4000-8000-000000000003';
const FEED_ROW = '0b16ca7a-0000-4000-8000-000000000004';
const ACTOR = '0b16ca7a-0000-4000-8000-000000000005';
const OPERATION = '0b16ca7a-0000-4000-8000-000000000006';
const INTENT = '0b16ca7a-0000-4000-8000-000000000007';
const ORIGIN = 'https://catalog-videos-beta.soty.pp.ua';
const VIDEO_URL = `${ORIGIN}/v/${'a'.repeat(32)}.mp4`;
const COUNT = 40;

const request = {
  teamId: TEAM,
  videoMaterialId: VIDEO,
  sourceLink: 'https://offer.example.test/?sub=1',
  productCount: COUNT,
  replacesMaterialId: null,
  idempotencyKey: 'product-catalog:catalog-big-durable'
};

function memoryStore() {
  const saved: Record<string, unknown> = {};
  const patches: Array<{ state: string; patch: Record<string, unknown> }> = [];
  const store: CatalogIntentStore = {
    async begin() {
      return {
        id: INTENT,
        variant: 1,
        state: 'reserved',
        fence: '9',
        attempt: 1,
        checkpoint: structuredClone(saved),
        result: null,
        operationId: null
      } satisfies CatalogIntent;
    },
    async checkpoint(_intent, _owner, state, patch) {
      patches.push({ state, patch: structuredClone(patch) });
      Object.assign(saved, structuredClone(patch));
    },
    async permission() {}
  };
  return { store, saved, patches };
}

function setup(options: { failLinkOnce?: boolean; onRpc?: () => void } = {}) {
  const feeds = new Map<string, Uint8Array>();
  const feedStore: CatalogFeedStore = {
    feedUrl: key => `${ORIGIN}/${key}`,
    putFeed: vi.fn(async (key: string, bytes: Uint8Array) => {
      feeds.set(key, bytes);
      return { etag: '"e"' };
    }),
    readFeed: vi.fn(async () => null),
    removeFeed: vi.fn(async () => undefined),
    purgeUrls: vi.fn(async () => true)
  };
  const written: string[][][] = [];
  const rpcCalls: Array<[string, Record<string, unknown>]> = [];
  let linkFailures = options.failLinkOnce ? 1 : 0;
  const rpc = vi.fn(async (name: string, parameters: Record<string, unknown>): Promise<unknown> => {
    rpcCalls.push([name, parameters]);
    options.onRpc?.();
    switch (name) {
      case 'service_space_catalog_material':
        return parameters.p_material === FOLDER
          ? {
              id: FOLDER,
              name: 'Shop',
              kind: 'folder',
              category: null,
              mimeType: null,
              parentFolderId: null,
              sizeBytes: null,
              contentId: null
            }
          : {
              id: VIDEO,
              name: 'clip.mp4',
              kind: 'file',
              category: 'video',
              mimeType: 'video/mp4',
              parentFolderId: FOLDER,
              sizeBytes: '5000',
              contentId: 'c'.repeat(64)
            };
      case 'service_space_catalog_video_link':
        return { url: VIDEO_URL, copyId: OPERATION, state: 'ready', sourceVersion: 'c'.repeat(64) };
      case 'service_space_catalog_names':
        return [];
      case 'service_commit_space_catalog_feed':
        for (const bytes of feeds.values())
          written.push(parseCatalogFeedCsv(new TextDecoder().decode(bytes)));
        return { materialId: FEED_ROW, reused: false };
      case 'service_link_space_catalog_feed_v2':
        if (linkFailures > 0) {
          linkFailures -= 1;
          throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
        }
        return { linked: true, retired: [], variant: 1 };
      default:
        throw new Error(`unexpected rpc ${name}`);
    }
  });
  const space = spaceCatalogDeps({
    rpc,
    feeds: feedStore,
    signal: new AbortController().signal,
    log: vi.fn()
  });
  const deps = {
    readSettings: vi.fn(async () => ({
      title: 'Polo',
      description: 'Knit',
      imageLink: 'https://catalog-images.soty.pp.ua/i/a.jpg',
      priceMin: 10,
      priceMax: 20
    })),
    drawTexts: vi.fn(async () => []),
    drawImages: vi.fn(async () => []),
    readLiveCatalogs: vi.fn(async () => []),
    nextVariant: vi.fn(async () => 1),
    startOperation: vi.fn(async () => ({
      operationId: OPERATION,
      state: 'pending' as const,
      reused: false
    })),
    markRunning: vi.fn(async () => undefined),
    failOperation: vi.fn(async () => undefined),
    log: vi.fn(),
    ...space
  } as ProductCatalogDeps;
  return { deps, rpcCalls, feedStore, written };
}

describe('a big catalog of an R2 space (perf/catalog-big)', () => {
  it('freezes only the product ids, links without rows and purges nothing', async () => {
    const f = setup();
    const memory = memoryStore();
    const result = await createDurableProductCatalog(
      f.deps,
      memory.store,
      async () => noDriveForSpace(),
      request,
      ACTOR
    );
    expect(result).toMatchObject({ outcome: 'created', catalog: { materialId: FEED_ROW } });

    const frozen = memory.saved.sheetRows as Array<Array<{ t: string; v: string }>>;
    expect(memory.saved.sheetRowsForm).toBe('ids');
    expect(frozen).toHaveLength(COUNT + 2);
    expect(frozen.every(row => row.length === 1 && row[0]!.t === 'id')).toBe(true);
    // The ids frozen are the feed's own first column.
    expect(frozen.map(row => row[0]!.v)).toEqual(f.written[0]!.map(row => row[0]));

    const [name, linked] = f.rpcCalls.at(-1)!;
    expect(name).toBe('service_link_space_catalog_feed_v2');
    expect(linked).toMatchObject({ p_intent: INTENT, p_fence: '9' });
    expect((linked.p_record as { settingsSnapshot: object }).settingsSnapshot).not.toHaveProperty(
      'rows'
    );
    // The link checks the lease itself: no empty heartbeat right before it.
    const beforeLink = memory.patches.findIndex(p => p.patch.linkCompleted === true) - 1;
    expect(Object.keys(memory.patches[beforeLink]!.patch)).not.toEqual([]);
    expect(f.feedStore.purgeUrls).not.toHaveBeenCalled();

    const steps = (memory.saved.performance as { steps: Record<string, unknown> }).steps;
    for (const stage of ['begin', 'feed_put', 'feed_commit'] as const)
      expect(steps).toHaveProperty(stage);
  });

  it('skips a heartbeat only while its last write is fresh, so a slow step never outlives the lease', async () => {
    // The lease a write gives is 180 s (service_checkpoint_catalog_intent); a skipped heartbeat
    // may cost at most LEASE_FRESH_MS of it.
    expect(LEASE_FRESH_MS * 10).toBeLessThanOrEqual(180_000);
    let clock = 1_000_000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      const heartbeats = async (stepMs: number) => {
        const f = setup({ onRpc: () => (clock += stepMs) });
        const memory = memoryStore();
        const writes: number[] = [];
        const record = memory.store.checkpoint.bind(memory.store);
        memory.store.checkpoint = async (...args) => {
          writes.push(clock);
          await record(...args);
        };
        await createDurableProductCatalog(
          f.deps,
          memory.store,
          async () => noDriveForSpace(),
          request,
          ACTOR
        );
        return {
          empty: memory.patches.filter(p => Object.keys(p.patch).length === 0).length,
          writes
        };
      };
      const fast = await heartbeats(0);
      // Every step slower than the window: each check writes its heartbeat, as before.
      const slow = await heartbeats(LEASE_FRESH_MS + 5_000);
      expect(slow.empty).toBeGreaterThan(fast.empty);
      // Under a slow database no two writes of the pass are further apart than the steps between
      // them took: the lease never runs on a stale write.
      const gaps = slow.writes.slice(1).map((at, i) => at - slow.writes[i]!);
      expect(Math.max(...gaps)).toBeLessThan(180_000);
    } finally {
      now.mockRestore();
    }
  });

  it('rewrites a resumed feed with the same product ids', async () => {
    const f = setup({ failLinkOnce: true });
    const memory = memoryStore();
    await expect(
      createDurableProductCatalog(
        f.deps,
        memory.store,
        async () => noDriveForSpace(),
        request,
        ACTOR
      )
    ).rejects.toBeTruthy();
    expect(memory.saved.sheetRowsForm).toBe('ids');
    await createDurableProductCatalog(
      f.deps,
      memory.store,
      async () => noDriveForSpace(),
      request,
      ACTOR
    );
    expect(f.written).toHaveLength(2);
    expect(f.written[1]).toEqual(f.written[0]);
    expect((memory.saved.performance as { steps: object }).steps).toHaveProperty('finish');
  });

  it('refuses frozen ids that do not fit the rows it rebuilt', () => {
    const rows = [
      [
        { t: 'string' as const, v: 'head' },
        { t: 'string' as const, v: 'x' }
      ],
      [
        { t: 'string' as const, v: 'id' },
        { t: 'string' as const, v: 'y' }
      ],
      [
        { t: 'string' as const, v: 'fresh' },
        { t: 'string' as const, v: 'z' }
      ]
    ];
    const frozen = [[{ t: 'id', v: 'head' }], [{ t: 'id', v: 'id' }], [{ t: 'id', v: 'kept' }]];
    expect(withFrozenSheetIds(rows, frozen)[2]).toEqual([
      { t: 'string', v: 'kept' },
      { t: 'string', v: 'z' }
    ]);
    expect(() => withFrozenSheetIds(rows, frozen.slice(1))).toThrow();
    expect(() =>
      withFrozenSheetIds(rows, [[{ t: 'id', v: 'other' }], ...frozen.slice(1)])
    ).toThrow();
    // A full sheet frozen by an older function is not mistaken for ids.
    expect(() => withFrozenSheetIds(rows, rows)).toThrow();
  });

  it('keeps purging an existing feed it rewrites (catalog updates)', async () => {
    const purge = vi.fn(async () => true);
    const store: CatalogFeedStore = {
      feedUrl: key => `${ORIGIN}/${key}`,
      putFeed: async () => ({ etag: '"e"' }),
      readFeed: async () => null,
      removeFeed: async () => undefined,
      purgeUrls: purge
    };
    const rows = [[{ t: 'string' as const, v: 'a' }]];
    await writeCatalogFeed(
      store,
      { feedId: 'a'.repeat(32), rows, marker: OPERATION },
      new AbortController().signal
    );
    expect(purge).toHaveBeenCalledTimes(1);
    expect(CATALOG_TIMING_STAGES).toEqual(
      expect.arrayContaining(['begin', 'feed_put', 'feed_commit', 'finish'])
    );
  });
});

describe('the timings receipt of a creation run in passes (perf/catalog-big)', () => {
  it('adds an earlier pass of the same attempt and the wait between them', async () => {
    const f = setup();
    const memory = memoryStore();
    memory.saved.performance = {
      attempt: 1,
      steps: { checkpoint: { calls: 4, total_ms: 9000 }, pass: { calls: 1, total_ms: 0 } }
    };
    memory.saved.performanceAt = Date.now() - 120_000;
    await createDurableProductCatalog(
      f.deps,
      memory.store,
      async () => noDriveForSpace(),
      request,
      ACTOR
    );
    const steps = (
      memory.saved.performance as { steps: Record<string, { calls: number; total_ms: number }> }
    ).steps;
    expect(steps.pass!.calls).toBe(2);
    expect(steps.checkpoint!.calls).toBeGreaterThan(4);
    expect(steps.checkpoint!.total_ms).toBeGreaterThanOrEqual(9000);
    expect(steps.idle!.total_ms).toBeGreaterThanOrEqual(119_000);
    expect(typeof memory.saved.performanceAt).toBe('number');
  });

  it('starts a new attempt from an empty receipt', async () => {
    const f = setup();
    const memory = memoryStore();
    memory.saved.performance = {
      attempt: 7,
      steps: { checkpoint: { calls: 40, total_ms: 90000 } }
    };
    await createDurableProductCatalog(
      f.deps,
      memory.store,
      async () => noDriveForSpace(),
      request,
      ACTOR
    );
    const steps = (memory.saved.performance as { steps: Record<string, { calls: number }> }).steps;
    expect(steps.checkpoint!.calls).toBeLessThan(40);
    expect(steps.pass!.calls).toBe(1);
  });
});

describe('a failed pass whose interruption cannot be written (perf/catalog-big)', () => {
  it('gives its lease back with the yield instead of holding it for 180 s', async () => {
    const f = setup({ failLinkOnce: true });
    const memory = memoryStore();
    const yieldLease = vi.fn(async () => undefined);
    const checkpoint = memory.store.checkpoint.bind(memory.store);
    const store: CatalogIntentStore = {
      ...memory.store,
      yieldLease,
      async checkpoint(intent, owner, state, patch, operationId, result) {
        if (state === 'interrupted') throw new Error('statement timeout');
        return checkpoint(intent, owner, state, patch, operationId, result);
      }
    };
    await expect(
      createDurableProductCatalog(f.deps, store, async () => noDriveForSpace(), request, ACTOR)
    ).rejects.toBeTruthy();
    expect(yieldLease).toHaveBeenCalledTimes(1);
  });

  it('does not yield when the interruption is recorded (it gave the lease back itself)', async () => {
    const f = setup({ failLinkOnce: true });
    const memory = memoryStore();
    const yieldLease = vi.fn(async () => undefined);
    await expect(
      createDurableProductCatalog(
        f.deps,
        { ...memory.store, yieldLease },
        async () => noDriveForSpace(),
        request,
        ACTOR
      )
    ).rejects.toBeTruthy();
    expect(memory.patches.some(p => p.state === 'interrupted')).toBe(true);
    expect(yieldLease).not.toHaveBeenCalled();
  });
});
