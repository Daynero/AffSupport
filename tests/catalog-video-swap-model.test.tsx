// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogReinsertVideo, CatalogVideoSwap } from '../apps/web/src/api/space-storage';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';

/**
 * «Swap video» (specs/088-reinsert/video-swap.md) outside the window: the space's queue keeps
 * what was sent and asks the server until the table shows the new video, and the manager's model
 * says where the action is offered — with no app on the computer — and what a row shows. Right
 * after the server took a swap the row still names the old video while the server says the swap
 * under the new one: both are read, and the row says «replacing» either way.
 */

const agent = vi.hoisted(() => ({ reinsert: 0 }));
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useOptionalAgentStatus: () => ({
    connection: 'connected',
    toolContracts: { reinsert: agent.reinsert }
  })
}));
const clearPreview = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/team/preview-url-cache', async original => ({
  ...(await original<typeof import('../apps/web/src/team/preview-url-cache')>()),
  clearPreviewUrlCache: clearPreview
}));

const { catalogReinsertApi, rememberCatalogVideoSwap, rememberSpaceBackend } =
  await import('../apps/web/src/api/space-storage');
const { TeamApiError } = await import('../apps/web/src/api/team');
const { translate } = await import('../apps/web/src/i18n');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const {
  clearReinsertQueues,
  reinsertQueueOf,
  REINSERT_POLL_GROWTH,
  REINSERT_POLL_MAX_MS,
  REINSERT_POLL_MS,
  REINSERT_WATCH_MS
} = await import('../apps/web/src/team/catalog-updater/reinsert/reinsertQueue');
const { REINSERT_ROW_WORDS, useCatalogReinsert } =
  await import('../apps/web/src/team/catalog-updater/reinsert/useCatalogReinsert');

const TEAM = '88300000-0000-4000-8000-000000000001';
const ACTOR = '88300000-0000-4000-8000-0000000000ac';
const OLD = '88300000-0000-4000-8000-00000000000a';
const NEW = '88300000-0000-4000-8000-00000000000b';
const CATALOG = '88300000-0000-4000-8000-0000000000c1';
const OTHER = '88300000-0000-4000-8000-0000000000c2';

const ask = {
  catalogId: CATALOG,
  videoId: OLD,
  videoName: 'TR 7.mp4',
  replacement: { materialId: NEW, name: 'TR 9.mp4' }
};

/** Where the server stands with the swap of CATALOG from OLD to NEW. */
let server: 'before' | CatalogVideoSwap['state'];
/** The other catalog of the old video, and what holds it. */
let otherBlocker: CatalogReinsertVideo['catalogs'][number]['blocker'];
/** Whether the old video's file is still in the space. */
let oldFileThere: boolean;

function says(videoId: string): CatalogReinsertVideo {
  const catalogs: CatalogReinsertVideo['catalogs'] = [];
  const held = server === 'accepted' ? 'updating' : null;
  if (videoId === OLD) {
    // Until the table is written, the catalog is listed under both videos.
    if (server === 'before' || server === 'accepted')
      catalogs.push({ catalogId: CATALOG, lane: 'round', blocker: held, swap: null });
    catalogs.push({ catalogId: OTHER, lane: 'round', blocker: otherBlocker, swap: null });
  } else if (videoId === NEW && server !== 'before')
    catalogs.push({
      catalogId: CATALOG,
      lane: 'round',
      blocker: held,
      swap: {
        id: '88300000-0000-4000-8000-0000000000d1',
        state: server,
        fromMaterialId: oldFileThere ? OLD : null,
        fromName: oldFileThere ? 'TR 7.mp4' : null,
        toMaterialId: NEW,
        acceptedAt: '2026-12-20T10:00:00.000Z'
      }
    });
  return { videoMaterialId: videoId, blocker: null, catalogs, candidate: null };
}

const row = (catalogId: string, videoId: string, kind: 'video' | 'image' = 'video') =>
  ({
    catalogId,
    videoId,
    videoName: videoId === OLD ? 'TR 7.mp4' : 'TR 9.mp4',
    profile: { creativeKind: kind }
  }) as unknown as CatalogRegistryRow;

let read: MockInstance<typeof catalogReinsertApi.read>;
let swap: MockInstance<typeof catalogReinsertApi.swap>;

beforeEach(() => {
  server = 'before';
  otherBlocker = null;
  oldFileThere = true;
  agent.reinsert = 0;
  setPrivateCacheScope(ACTOR, 'owner');
  rememberSpaceBackend(TEAM, 'r2');
  // Every reading these tests stand in for is of a server that can swap.
  rememberCatalogVideoSwap(true);
  read = vi
    .spyOn(catalogReinsertApi, 'read')
    .mockImplementation(async (_team, ids) => ids.map(says));
  swap = vi.spyOn(catalogReinsertApi, 'swap').mockImplementation(async () => {
    server = 'accepted';
    return { state: 'accepted', lane: 'round' };
  });
});
afterEach(() => {
  cleanup();
  clearReinsertQueues();
  rememberCatalogVideoSwap(false);
  rememberSpaceBackend(TEAM, 'drive');
  vi.restoreAllMocks();
  clearPreview.mockReset();
  vi.useRealTimers();
});

const phase = () => reinsertQueueOf(TEAM).snapshot().swaps.get(CATALOG)?.phase;

describe('the queue', () => {
  it('sends the old and the new video, then asks about both until the table is written', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const queue = reinsertQueueOf(TEAM);
    await queue.swap(ask);
    expect(swap).toHaveBeenCalledWith({
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: NEW,
      expectedVideoMaterialId: OLD
    });
    expect(phase()).toBe('replacing');
    expect(read).toHaveBeenLastCalledWith(TEAM, [OLD, NEW]);
    expect(clearPreview).not.toHaveBeenCalled();

    // The same steps of waiting as a replacement of inserts has.
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(TEAM, [OLD, NEW]);
    expect(phase()).toBe('replacing');

    server = 'applied';
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS * REINSERT_POLL_GROWTH);
    expect(phase()).toBe('replaced');
    // The catalog's picture is of another video now.
    expect(clearPreview).toHaveBeenCalledTimes(1);
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 3);
    expect(read.mock.calls.length).toBe(reads);
  });

  it('an ask under way is not sent twice, and is not put away', async () => {
    const queue = reinsertQueueOf(TEAM);
    await queue.swap(ask);
    await queue.swap(ask);
    expect(swap).toHaveBeenCalledTimes(1);
    queue.dropSwap(CATALOG);
    expect(phase()).toBe('replacing');
  });

  it('a swap the server never proves is left to it after a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await reinsertQueueOf(TEAM).swap(ask);
    await vi.advanceTimersByTimeAsync(REINSERT_WATCH_MS + REINSERT_POLL_MAX_MS);
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 3);
    expect(read.mock.calls.length).toBe(reads);
    // The row keeps its word; the next reading of the manager says the truth.
    expect(phase()).toBe('replacing');
  });

  it('a swap let go by the server is a failure with nothing to send again', async () => {
    const queue = reinsertQueueOf(TEAM);
    await queue.swap(ask);
    server = 'lapsed';
    await queue.refresh([OLD, NEW]);
    expect(queue.snapshot().swaps.get(CATALOG)).toMatchObject({ phase: 'failed', error: null });
  });

  it('a blocked answer keeps its word until the server speaks of the catalog again', async () => {
    swap.mockResolvedValue({ state: 'blocked', blocker: 'restitch' });
    const queue = reinsertQueueOf(TEAM);
    await queue.swap(ask);
    expect(queue.snapshot().swaps.get(CATALOG)).toMatchObject({
      phase: 'blocked',
      blocker: 'restitch'
    });
    await queue.refresh([NEW]);
    expect(phase()).toBe('blocked');
    await queue.refresh([OLD]);
    expect(phase()).toBeUndefined();
  });

  it('a file or a catalog the server will not take is «unfit»', async () => {
    const queue = reinsertQueueOf(TEAM);
    for (const code of ['WRONG_STATE', 'NOT_FOUND'] as const) {
      swap.mockRejectedValueOnce(new TeamApiError(code, false));
      await queue.swap(ask);
      expect(phase(), code).toBe('unfit');
      queue.dropSwap(CATALOG);
      expect(phase()).toBeUndefined();
    }
  });

  it('any other refusal is a failure that the same ask can be sent after', async () => {
    const quota = new TeamApiError('STORAGE_QUOTA_EXCEEDED', false);
    swap.mockRejectedValueOnce(quota);
    const queue = reinsertQueueOf(TEAM);
    await queue.swap(ask);
    expect(queue.snapshot().swaps.get(CATALOG)).toMatchObject({ phase: 'failed', error: quota });
    await queue.swap(ask);
    expect(swap).toHaveBeenCalledTimes(2);
    expect(phase()).toBe('replacing');
  });

  it('«the catalog shows another video»: read again — replaced if it is the new one already', async () => {
    const queue = reinsertQueueOf(TEAM);
    const stale = new TeamApiError('SOURCE_CHANGED', false);

    // Something else altogether.
    swap.mockRejectedValueOnce(stale);
    await queue.swap(ask);
    expect(queue.snapshot().swaps.get(CATALOG)).toMatchObject({ phase: 'failed', error: null });
    expect(read).toHaveBeenLastCalledWith(TEAM, [OLD, NEW]);

    // The new one, still on its way (an earlier ask whose answer was lost).
    server = 'accepted';
    swap.mockRejectedValueOnce(stale);
    await queue.swap(ask);
    expect(phase()).toBe('replacing');

    clearReinsertQueues();
    server = 'applied';
    swap.mockRejectedValueOnce(stale);
    await reinsertQueueOf(TEAM).swap(ask);
    expect(phase()).toBe('replaced');
  });

  it('a swap only the server knows of (the page was loaded again) is asked about until applied', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    server = 'accepted';
    // The list was read anew: the row names the new video.
    await reinsertQueueOf(TEAM).refresh([NEW]);
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(read).toHaveBeenLastCalledWith(TEAM, [NEW]);
    expect(read).toHaveBeenCalledTimes(2);
    server = 'applied';
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 3);
    expect(read.mock.calls.length).toBe(reads);
  });
});

describe('the manager’s model', () => {
  const model = (
    rows: CatalogRegistryRow[],
    permissions = DEFAULT_ROLE_PERMISSIONS.owner,
    team = TEAM
  ) => renderHook(() => useCatalogReinsert(team, rows, permissions));

  it('offers the swap with no app on the computer, and reads the videos for it', async () => {
    const rows = [row(CATALOG, OLD), row(OTHER, OLD, 'image')];
    const { result } = model(rows);
    await waitFor(() => expect(read).toHaveBeenCalledWith(TEAM, [OLD]));
    await waitFor(() => expect(result.current.swapAvailable).toBe(true));
    // «Replace inserts» needs the app; the swap does not.
    expect(result.current.available).toBe(false);
    expect(result.current.offers(rows[0]!)).toBe(false);
    expect(result.current.swapOffers(rows[0]!)).toBe(true);
    // A catalog of pictures has no video to swap.
    expect(result.current.swapOffers(rows[1]!)).toBe(false);
  });

  it('does not offer it on a server from before the swap', async () => {
    read.mockImplementation(async (_team, ids) => {
      rememberCatalogVideoSwap(false);
      return ids.map(says);
    });
    const rows = [row(CATALOG, OLD)];
    const { result } = model(rows);
    // The server has answered about the video, and said nothing of swaps.
    await waitFor(() => expect(reinsertQueueOf(TEAM).snapshot().videos.has(OLD)).toBe(true));
    expect(result.current.swapAvailable).toBe(false);
    expect(result.current.swapOffers(rows[0]!)).toBe(false);
  });

  it('does not offer it in a Drive space or to someone who may not edit and run tools', () => {
    const rows = [row(CATALOG, OLD)];
    const viewer = model(rows, DEFAULT_ROLE_PERMISSIONS.viewer);
    expect(viewer.result.current.swapAvailable).toBe(false);
    rememberSpaceBackend(TEAM, 'drive');
    const drive = model(rows);
    expect(drive.result.current.swapAvailable).toBe(false);
    // Neither is asked about: there is nothing to offer.
    expect(read).not.toHaveBeenCalled();
  });

  it('a row says «Video: replacing» from the moment it is sent, under either video', async () => {
    const before = row(CATALOG, OLD);
    const { result } = model([before, row(OTHER, OLD)]);
    await waitFor(() => expect(result.current.swapAvailable).toBe(true));
    expect(result.current.stateOf(before)).toBeNull();

    await act(() => reinsertQueueOf(TEAM).swap(ask));
    // The list is not read again yet: the row still names the old video.
    expect(result.current.stateOf(before)).toBe('swapping');
    expect(result.current.stateOf(row(CATALOG, NEW))).toBe('swapping');
    // The other catalog of the old video is not being swapped.
    expect(result.current.stateOf(row(OTHER, OLD))).toBeNull();
    expect(translate('en', REINSERT_ROW_WORDS.swapping)).toBe('Video: replacing');
    expect(translate('uk', REINSERT_ROW_WORDS.swapping)).toBe('Відео: замінюється');
    // The window opens on it again from the row.
    expect(result.current.swapTargetOf(before)).toEqual(ask);

    server = 'applied';
    await act(() => reinsertQueueOf(TEAM).refresh([OLD, NEW]));
    expect(result.current.stateOf(before)).toBeNull();
    expect(result.current.stateOf(row(CATALOG, NEW))).toBeNull();
    expect(result.current.swapTargetOf(row(CATALOG, NEW))).toBeNull();
  });

  it('after a reload the state is the server’s, under the new video', async () => {
    server = 'accepted';
    const after = row(CATALOG, NEW);
    const { result } = model([after]);
    await waitFor(() => expect(result.current.stateOf(after)).toBe('swapping'));
    expect(result.current.blockerOf(after)).toBe('updating');
    expect(result.current.swapTargetOf(after)).toEqual(ask);
  });

  it('asks at once when the list says the catalog was written (note L, 2026-12-22)', async () => {
    server = 'accepted';
    const after = row(CATALOG, NEW);
    const { result, rerender } = renderHook(
      ({ rows }: { rows: CatalogRegistryRow[] }) =>
        useCatalogReinsert(TEAM, rows, DEFAULT_ROLE_PERMISSIONS.owner),
      { initialProps: { rows: [after] } }
    );
    await waitFor(() => expect(result.current.stateOf(after)).toBe('swapping'));
    const reads = read.mock.calls.length;
    // The same list again asks nothing.
    rerender({ rows: [{ ...after }] });
    expect(read).toHaveBeenCalledTimes(reads);
    // The round is over: the row does not wait for the poll's next turn (five seconds here).
    server = 'applied';
    rerender({ rows: [{ ...after, lastUpdatedAt: '2026-12-21T22:32:37.000Z' }] });
    await waitFor(() => expect(result.current.stateOf(after)).toBeNull());
    expect(read).toHaveBeenCalledTimes(reads + 1);
  });

  it('knows the video to go back to while its file is there', async () => {
    server = 'applied';
    const after = row(CATALOG, NEW);
    const { result } = model([after, row(OTHER, OLD)]);
    await waitFor(() =>
      expect(result.current.previousVideoOf(after)).toEqual({
        materialId: OLD,
        name: 'TR 7.mp4',
        replacedAt: '2026-12-20T10:00:00.000Z'
      })
    );
    // A catalog that was never swapped has none.
    expect(result.current.previousVideoOf(row(OTHER, OLD))).toBeNull();

    oldFileThere = false;
    await act(() => reinsertQueueOf(TEAM).refresh([NEW]));
    expect(result.current.previousVideoOf(after)).toBeNull();
  });

  it('the same blocker holds the swap as holds «Replace inserts»', async () => {
    otherBlocker = 'publication';
    const rows = [row(CATALOG, OLD), row(OTHER, OLD)];
    const { result } = model(rows);
    await waitFor(() => expect(result.current.blockerOf(rows[1]!)).toBe('publication'));
    expect(result.current.blockerOf(rows[0]!)).toBeNull();
  });
});
