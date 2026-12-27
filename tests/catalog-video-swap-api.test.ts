// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * «Swap video» (specs/088-reinsert/video-swap.md) — what the page reads of the server. A server
 * from before the swap says neither `swap` at the top nor a catalog's `swap`: that is «cannot
 * swap» and «no swap», not a refusal, and the answers of «Replace inserts» read as they did.
 * A field that is there and wrong refuses the whole answer. The call sends the catalog, the new
 * video and the one the page thinks the catalog shows.
 */

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  withFreshSession: <T>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ functions: { invoke } })
}));

const {
  catalogReinsertApi,
  catalogVideoSwapKnown,
  parseCatalogReinsertAnswer,
  parseCatalogReinsertVideos,
  parseCatalogVideoSwapped,
  rememberCatalogVideoSwap
} = await import('../apps/web/src/api/space-storage');

const TEAM = '08830000-0000-4000-8000-000000000001';
const OLD = '08830000-0000-4000-8000-00000000000a';
const NEW = '08830000-0000-4000-8000-00000000000b';
const CATALOG = '08830000-0000-4000-8000-0000000000c1';
const SWAP = '08830000-0000-4000-8000-0000000000d1';

const swap = {
  id: SWAP,
  state: 'accepted',
  fromMaterialId: OLD,
  fromName: 'TR 7.mp4',
  toMaterialId: NEW,
  acceptedAt: '2026-12-20T10:00:00.000Z'
};
const catalog = { catalogId: CATALOG, lane: 'round', blocker: 'updating' };
const video = (catalogs: unknown[]) => ({
  videoMaterialId: NEW,
  blocker: null,
  catalogs,
  candidate: null,
  undo: null
});
const answered = (value: unknown) => ({ data: { ok: true, value }, error: null });

afterEach(() => {
  invoke.mockReset();
  rememberCatalogVideoSwap(false);
});

describe('the reading', () => {
  it('a server from before the swap: no swap anywhere, and nothing refused', () => {
    expect(parseCatalogReinsertAnswer({ videos: [video([catalog])] })).toEqual({
      ok: true,
      value: { videos: [video([{ ...catalog, swap: null }])], swap: false }
    });
  });

  it('a server that can swap says so, and each catalog its last swap or none', () => {
    const gone = { ...swap, state: 'applied', fromMaterialId: null, fromName: null };
    expect(
      parseCatalogReinsertAnswer({
        swap: true,
        videos: [
          video([
            { ...catalog, swap },
            { ...catalog, swap: null },
            { ...catalog, swap: gone }
          ])
        ]
      })
    ).toEqual({
      ok: true,
      value: {
        swap: true,
        videos: [
          video([
            { ...catalog, swap },
            { ...catalog, swap: null },
            { ...catalog, swap: gone }
          ])
        ]
      }
    });
    // The videos alone, for what read them before the swap was there.
    expect(parseCatalogReinsertVideos({ swap: true, videos: [] })).toEqual({ ok: true, value: [] });
  });

  it('what can be taken back is there only when the server says so', () => {
    const undo = { candidateId: swap.id, acceptedAt: '2026-12-20T10:00:00.000Z' };
    const read = (value: object) => {
      const answer = parseCatalogReinsertAnswer({ swap: true, videos: [value] });
      return answer.ok ? answer.value.videos[0]! : null;
    };
    expect(read({ ...video([]), undo })?.undo).toEqual(undo);
    expect(
      read(video([{ ...catalog, swap: { ...swap, cancelable: true } }]))?.catalogs[0]!.swap
    ).toEqual({ ...swap, cancelable: true });
    expect(
      read(video([{ ...catalog, swap: { ...swap, cancelable: false } }]))?.catalogs[0]!.swap
    ).toEqual(swap);
  });

  it('a wrong field refuses the whole answer', () => {
    for (const bad of [
      { swap: 'yes', videos: [] },
      { swap: null, videos: [] },
      { swap: true, videos: [video([{ ...catalog, swap: 'accepted' }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, id: 'x' } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, state: 'declined' } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, fromMaterialId: 7 } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, fromName: 7 } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, fromName: undefined } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, toMaterialId: null } }])] },
      { swap: true, videos: [video([{ ...catalog, swap: { ...swap, acceptedAt: 'today' } }])] }
    ])
      expect(parseCatalogReinsertAnswer(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });

  it('remembers what the last answer said of the server', async () => {
    expect(catalogVideoSwapKnown()).toBe(false);
    invoke.mockResolvedValueOnce(answered({ swap: true, videos: [video([{ ...catalog, swap }])] }));
    const videos = await catalogReinsertApi.read(TEAM, [NEW]);
    expect(videos).toEqual([video([{ ...catalog, swap }])]);
    expect(catalogVideoSwapKnown()).toBe(true);
    expect(invoke.mock.calls[0]![0]).toBe('space-storage/catalog-reinsert/read');
    expect(invoke.mock.calls[0]![1].body).toEqual({ teamId: TEAM, videoMaterialIds: [NEW] });

    // An older server behind the same address: the page stops offering the swap.
    invoke.mockResolvedValueOnce(answered({ videos: [] }));
    await catalogReinsertApi.read(TEAM, [NEW]);
    expect(catalogVideoSwapKnown()).toBe(false);
  });
});

describe('the call', () => {
  it('sends the catalog, the new video and the one it is thought to show', async () => {
    invoke.mockResolvedValueOnce(answered({ state: 'accepted', lane: 'publication' }));
    await expect(
      catalogReinsertApi.swap({
        teamId: TEAM,
        catalogId: CATALOG,
        videoMaterialId: NEW,
        expectedVideoMaterialId: OLD
      })
    ).resolves.toEqual({ state: 'accepted', lane: 'publication' });
    expect(invoke.mock.calls[0]![0]).toBe('space-storage/catalog-reinsert/swap');
    expect(invoke.mock.calls[0]![1].body).toEqual({
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: NEW,
      expectedVideoMaterialId: OLD
    });
  });

  it('reads accepted with its lane and blocked with its one reason, and nothing else', async () => {
    expect(parseCatalogVideoSwapped({ state: 'blocked', blocker: 'restitch' })).toEqual({
      ok: true,
      value: { state: 'blocked', blocker: 'restitch' }
    });
    for (const bad of [
      null,
      { state: 'accepted' },
      { state: 'accepted', lane: 'later' },
      { state: 'blocked' },
      { state: 'blocked', blocker: 'busy' },
      { state: 'applied', lane: 'round' }
    ])
      expect(parseCatalogVideoSwapped(bad), JSON.stringify(bad)).toEqual({ ok: false });

    invoke.mockResolvedValueOnce(answered({ state: 'accepted', lane: 'now' }));
    await expect(
      catalogReinsertApi.swap({
        teamId: TEAM,
        catalogId: CATALOG,
        videoMaterialId: NEW,
        expectedVideoMaterialId: OLD
      })
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('takes a swap back, and a replacement, by their own numbers', async () => {
    invoke.mockResolvedValueOnce(answered({ state: 'accepted', lane: 'round' }));
    await expect(catalogReinsertApi.cancelSwap(TEAM, CATALOG, swap.id)).resolves.toEqual({
      state: 'accepted',
      lane: 'round'
    });
    expect(invoke.mock.calls[0]![0]).toBe('space-storage/catalog-reinsert/swap-cancel');
    expect(invoke.mock.calls[0]![1].body).toEqual({
      teamId: TEAM,
      catalogId: CATALOG,
      swapId: swap.id
    });

    invoke.mockResolvedValueOnce(answered({ state: 'accepted', lanes: [] }));
    await expect(catalogReinsertApi.undo(TEAM, swap.id, 'Clip.mp4')).resolves.toEqual({
      state: 'accepted',
      lanes: []
    });
    expect(invoke.mock.calls[1]![0]).toBe('space-storage/catalog-reinsert/undo');
    expect(invoke.mock.calls[1]![1].body).toEqual({
      teamId: TEAM,
      candidateId: swap.id,
      previousName: 'Clip.mp4'
    });
  });

  it('a refusal of the database reaches the page as its code', async () => {
    invoke.mockResolvedValueOnce({
      data: { ok: false, error: { code: 'SOURCE_CHANGED', retryable: false } },
      error: null
    });
    await expect(
      catalogReinsertApi.swap({
        teamId: TEAM,
        catalogId: CATALOG,
        videoMaterialId: NEW,
        expectedVideoMaterialId: OLD
      })
    ).rejects.toMatchObject({ code: 'SOURCE_CHANGED', retryable: false });
  });
});
