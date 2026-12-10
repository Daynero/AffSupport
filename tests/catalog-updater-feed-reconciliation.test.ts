import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import type { CatalogFeedStore } from '../supabase/functions/_shared/catalog-feed';
import {
  claimCatalogReconciliations,
  classifyCatalogFeedReadback,
  parseFeedReconciliation,
  reconcileCatalogFeedRound
} from '../supabase/functions/catalog-updater/feed-reconciliation';
import {
  callWithLockRetry,
  isLockContention,
  isRetryableContention,
  LOCK_RETRY_DELAYS_MS
} from '../supabase/functions/catalog-updater/rpc-error';

/**
 * 20261231910000: a round of an R2 catalog whose result was not confirmed is settled by reading
 * its feed back (production 2026-12-09/10: nine catalogs stuck at «Результат ще не
 * підтверджено», the readback knew Drive only). 20261231911000: a round whose feed was written
 * and verified does not turn «unknown» because another round held the pool's use counters.
 */

const MARKER = '6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f';
const FEED = 'c'.repeat(32);

function feedRow(overrides: Record<string, unknown> = {}) {
  return {
    catalog_material_id: 'catalog-r2',
    marker: MARKER,
    baseline_version: '4',
    drive_file_id: null,
    resource_key: null,
    credential_id: null,
    feed_id: FEED,
    feed_revision: 4,
    ...overrides
  };
}

function store(held: { marker: string | null } | null): CatalogFeedStore & {
  readFeed: ReturnType<typeof vi.fn>;
} {
  return {
    feedUrl: (key: string) => `https://catalog.test/${key}`,
    putFeed: vi.fn(),
    readFeed: vi.fn(async () =>
      held ? { bytes: new Uint8Array([1]), etag: 'etag', marker: held.marker } : null
    ),
    removeFeed: vi.fn(),
    purgeUrls: vi.fn()
  } as never;
}

describe('R2 round readback', () => {
  const expected = { marker: MARKER, baselineVersion: '4', feedRevision: 4 };

  it('the round is delivered when the feed carries its marker, whatever the revision says', () => {
    expect(classifyCatalogFeedReadback({ marker: MARKER }, expected)).toBe('delivered');
    expect(classifyCatalogFeedReadback({ marker: MARKER.toUpperCase() }, expected)).toBe(
      'delivered'
    );
    // Written and recorded (the revision moved), then the verify or the finalize failed.
    expect(classifyCatalogFeedReadback({ marker: MARKER }, { ...expected, feedRevision: 5 })).toBe(
      'delivered'
    );
  });

  it('the round runs again only when its write is neither in the feed nor on record', () => {
    expect(classifyCatalogFeedReadback({ marker: 'previous-round' }, expected)).toBe('unchanged');
    expect(classifyCatalogFeedReadback({ marker: null }, expected)).toBe('unchanged');
  });

  it('anything else is left for the next readback', () => {
    // Recorded as written, yet another marker: nothing proves either way.
    expect(
      classifyCatalogFeedReadback({ marker: 'previous-round' }, { ...expected, feedRevision: 5 })
    ).toBe('inconclusive');
    expect(classifyCatalogFeedReadback(null, expected)).toBe('inconclusive');
    expect(
      classifyCatalogFeedReadback(
        { marker: 'previous-round' },
        { ...expected, baselineVersion: null }
      )
    ).toBe('inconclusive');
    // A Drive version string is never a feed revision.
    expect(
      classifyCatalogFeedReadback(
        { marker: 'previous-round' },
        { ...expected, baselineVersion: '4a' }
      )
    ).toBe('inconclusive');
  });
});

describe('which claimed rows are R2 rounds', () => {
  it('takes a row with a feed and no Drive file', () => {
    expect(parseFeedReconciliation(feedRow())).toEqual({
      catalogId: 'catalog-r2',
      marker: MARKER,
      baselineVersion: '4',
      feedId: FEED,
      feedRevision: 4
    });
    // PostgREST may hand a bigint over as a string.
    expect(parseFeedReconciliation(feedRow({ feed_revision: '4' }))?.feedRevision).toBe(4);
  });

  it('leaves every Drive row to the Drive readback, even one that names a feed', () => {
    expect(
      parseFeedReconciliation(
        feedRow({ drive_file_id: 'sheet', credential_id: 'credential', feed_id: null })
      )
    ).toBeNull();
    expect(
      parseFeedReconciliation(feedRow({ drive_file_id: 'sheet', credential_id: 'credential' }))
    ).toBeNull();
  });

  it('refuses a row it cannot read rather than guess', () => {
    expect(parseFeedReconciliation(feedRow({ feed_id: null }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ feed_id: 'not-a-feed' }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ feed_revision: null }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ feed_revision: -1 }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ marker: 'x' }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ catalog_material_id: null }))).toBeNull();
    expect(parseFeedReconciliation(feedRow({ baseline_version: 4 }))).toBeNull();
  });
});

describe('settling an R2 round', () => {
  const pending = parseFeedReconciliation(feedRow())!;
  const signal = new AbortController().signal;

  it('reads the catalog feed and completes a delivered round', async () => {
    const feeds = store({ marker: MARKER });
    const resolve = vi.fn(async () => true);
    await expect(
      reconcileCatalogFeedRound({ store: feeds, signal, resolve }, pending)
    ).resolves.toBe('delivered');
    expect(feeds.readFeed).toHaveBeenCalledWith(`feeds/${FEED}.csv`, signal);
    expect(resolve).toHaveBeenCalledExactlyOnceWith('delivered');
  });

  it('runs a round again whose write never reached the feed', async () => {
    const resolve = vi.fn(async () => true);
    await expect(
      reconcileCatalogFeedRound({ store: store({ marker: 'previous' }), signal, resolve }, pending)
    ).resolves.toBe('unchanged');
    expect(resolve).toHaveBeenCalledExactlyOnceWith('unchanged');
  });

  it('settles nothing it cannot prove', async () => {
    const resolve = vi.fn(async () => true);
    await expect(
      reconcileCatalogFeedRound({ store: store(null), signal, resolve }, pending)
    ).resolves.toBe('inconclusive');
    await expect(
      reconcileCatalogFeedRound(
        { store: store({ marker: 'previous' }), signal, resolve },
        { ...pending, feedRevision: 5 }
      )
    ).resolves.toBe('inconclusive');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('says so, with the catalog, when the readback proves nothing or the database refuses', async () => {
    const log = vi.fn();
    await reconcileCatalogFeedRound(
      { store: store(null), signal, resolve: vi.fn(async () => true), log },
      pending
    );
    expect(log).toHaveBeenLastCalledWith(
      '[catalog-updater] feed reconciliation inconclusive',
      expect.stringContaining('catalog-r2 no-feed')
    );
    await reconcileCatalogFeedRound(
      { store: store({ marker: MARKER }), signal, resolve: vi.fn(async () => false), log },
      pending
    );
    expect(log).toHaveBeenLastCalledWith(
      '[catalog-updater] feed reconciliation not settled',
      'catalog-r2 delivered'
    );
    log.mockClear();
    await reconcileCatalogFeedRound(
      { store: store({ marker: MARKER }), signal, resolve: vi.fn(async () => true), log },
      pending
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('a stack without the feed store retries later instead of settling', async () => {
    const resolve = vi.fn(async () => true);
    await expect(
      reconcileCatalogFeedRound({ store: null, signal, resolve }, pending)
    ).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('a failed read settles nothing', async () => {
    const feeds = store({ marker: MARKER });
    feeds.readFeed.mockRejectedValueOnce(new TeamFunctionError('DELIVERY_UNAVAILABLE'));
    const resolve = vi.fn(async () => true);
    await expect(
      reconcileCatalogFeedRound({ store: feeds, signal, resolve }, pending)
    ).rejects.toMatchObject({ code: 'DELIVERY_UNAVAILABLE' });
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('claiming reconciliations across a deploy', () => {
  it('claims Drive and R2 rounds through the new function', async () => {
    const rpc = vi.fn(async () => ({ data: [feedRow()], error: null }));
    await expect(claimCatalogReconciliations({ rpc }, 3)).resolves.toEqual([feedRow()]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('service_claim_catalog_reconciliations_v2', {
      p_limit: 3
    });
  });

  it('falls back to the first claim on a database without it (Drive only, as before)', async () => {
    for (const code of ['PGRST202', '42883']) {
      const rpc = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error: { code, message: 'missing' } })
        .mockResolvedValueOnce({ data: [{ catalog_material_id: 'drive' }], error: null });
      await expect(claimCatalogReconciliations({ rpc }, 3)).resolves.toEqual([
        { catalog_material_id: 'drive' }
      ]);
      expect(rpc).toHaveBeenLastCalledWith('service_claim_catalog_reconciliations', {
        p_limit: 3
      });
    }
  });

  it('any other failure stops the claim as before', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: '57014', message: 'timeout' } }));
    await expect(claimCatalogReconciliations({ rpc }, 3)).rejects.toMatchObject({
      code: 'DRIVE_UNAVAILABLE'
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    await expect(
      claimCatalogReconciliations({ rpc: async () => ({ data: null, error: null }) }, 3)
    ).resolves.toEqual([]);
  });
});

describe('confirming picture uses under a burst', () => {
  const lockTimeout = {
    data: null,
    error: { code: '55P03', message: 'canceling statement due to lock timeout' }
  };
  const ok = { data: null, error: null };

  it('knows lock contention by its SQLSTATE', () => {
    expect(isLockContention({ code: '55P03' })).toBe(true);
    expect(isLockContention({ code: '40P01' })).toBe(true);
    expect(isLockContention({ code: '57014' })).toBe(false);
    expect(isLockContention({ code: 'P0001' })).toBe(false);
    expect(isLockContention(null)).toBe(false);
  });

  it('tries the confirmation again while another round holds the counters', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(lockTimeout)
      .mockResolvedValueOnce(lockTimeout)
      .mockResolvedValueOnce(ok);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await expect(callWithLockRetry(call, { sleep, random: () => 0.5 })).resolves.toBe(ok);
    expect(call).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(LOCK_RETRY_DELAYS_MS.slice(0, 2));
  });

  it('gives up after its tries and returns the failure for the round to record', async () => {
    const call = vi.fn(async () => lockTimeout);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await expect(callWithLockRetry(call, { sleep, random: () => 0 })).resolves.toBe(lockTimeout);
    expect(call).toHaveBeenCalledTimes(LOCK_RETRY_DELAYS_MS.length + 1);
    // Half to one and a half times each pause, so colliding rounds spread out.
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(
      LOCK_RETRY_DELAYS_MS.map(ms => Math.round(ms * 0.5))
    );
  });

  it('tries a statement timeout again too (57014), and nothing else of its kind', async () => {
    expect(isRetryableContention({ code: '57014' })).toBe(true);
    expect(isRetryableContention({ code: '55P03' })).toBe(true);
    expect(isRetryableContention({ code: '40P01' })).toBe(true);
    expect(isRetryableContention({ code: 'PGRST301' })).toBe(false);
    expect(isRetryableContention(null)).toBe(false);
    const timeout = { data: null, error: { code: '57014', message: 'statement timeout' } };
    const call = vi.fn().mockResolvedValueOnce(timeout).mockResolvedValueOnce(ok);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await expect(callWithLockRetry(call, { sleep, random: () => 0.5 })).resolves.toBe(ok);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never repeats any other failure', async () => {
    const refused = { data: null, error: { code: 'P0001', message: 'PERMISSION_DENIED' } };
    const call = vi.fn(async () => refused);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await expect(callWithLockRetry(call, { sleep })).resolves.toBe(refused);
    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
