// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogReinsertVideo, CatalogVideoSwap } from '../apps/web/src/api/space-storage';
import type { TeamContextSnapshot } from '../apps/web/src/api/team';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/**
 * «Swap video» (specs/088-reinsert/video-swap.md): the window opened with targets that name a
 * replacement. A catalog is a line; «Before» is the video it shows and «After» the chosen file;
 * there is nothing to prepare, to pay for or to make again. «Replace» sends the two videos;
 * the server's answers and refusals are a word where the action was; «Decline» only takes the
 * line away. Closed and opened again, the window stands where it stood. And the two players go
 * on as one when the videos are of different lengths.
 */

const AUTH = vi.hoisted(() => ({ user: { id: '88400000-0000-4000-8000-0000000000ac' } }));
// The other mode's maker is the Studio's code: it has no part here.
vi.mock('../apps/web/src/inserts/reinsertVersion', () => ({
  makeReinsertVersion: vi.fn(),
  reinsertVersionPrice: (ms: number) => Math.ceil(ms / 60_000),
  reinsertVersionFailure: () => 'failed',
  ReinsertVersionError: class extends Error {}
}));
vi.mock('../apps/web/src/auth/AuthContext', async original => ({
  ...(await original<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => AUTH
}));
vi.mock('../apps/web/src/studio/ai/usePaidStep', () => ({ useMissingCredits: () => 0 }));
vi.mock('../apps/web/src/inserts/Pickers', () => ({ Pickers: () => null }));

const { catalogReinsertApi, spaceStorageApi, rememberCatalogVideoSwap, rememberSpaceBackend } =
  await import('../apps/web/src/api/space-storage');
const { teamApi, TeamApiError } = await import('../apps/web/src/api/team');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogReinsertWindow } =
  await import('../apps/web/src/team/catalog-updater/reinsert/CatalogReinsertWindow');
const { ReinsertCompare } =
  await import('../apps/web/src/team/catalog-updater/reinsert/ReinsertCompare');
const { clearReinsertQueues, reinsertQueueOf } =
  await import('../apps/web/src/team/catalog-updater/reinsert/reinsertQueue');
type Target = Parameters<typeof CatalogReinsertWindow>[0]['targets'][number];
type Changed = NonNullable<Parameters<typeof CatalogReinsertWindow>[0]['onChanged']>;

const TEAM = '88400000-0000-4000-8000-000000000001';
const ACTOR = '88400000-0000-4000-8000-0000000000ac';
const FOLDER = '88400000-0000-4000-8000-0000000000f0';
const OLD = '88400000-0000-4000-8000-00000000000a';
const NEW = '88400000-0000-4000-8000-00000000000b';
const CATALOG = '88400000-0000-4000-8000-0000000000c1';
const OTHER = '88400000-0000-4000-8000-0000000000c2';

const space: TeamContextSnapshot = {
  id: TEAM,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected',
  storageBackend: 'r2'
} as TeamContextSnapshot;

const names: Record<string, string> = { [CATALOG]: 'TR 7 catalog', [OTHER]: 'TR 7 copy' };
const target = (catalogId = CATALOG): Target => ({
  videoId: OLD,
  videoName: 'TR 7.mp4',
  catalogId,
  replacement: { materialId: NEW, name: 'TR 9.mp4' }
});

/** Where the server stands with each catalog's swap from OLD to NEW, and what holds it. */
let server: Record<string, 'before' | CatalogVideoSwap['state']>;
let held: Record<string, CatalogReinsertVideo['catalogs'][number]['blocker']>;
/** The server says the swap under way can be taken back. */
let cancelable = false;

function says(videoId: string): CatalogReinsertVideo {
  const catalogs: CatalogReinsertVideo['catalogs'] = [];
  for (const catalogId of [CATALOG, OTHER]) {
    const state = server[catalogId]!;
    const blocker = state === 'accepted' ? 'updating' : (held[catalogId] ?? null);
    if (videoId === OLD && (state === 'before' || state === 'accepted'))
      catalogs.push({ catalogId, lane: 'round', blocker, swap: null });
    if (videoId === NEW && state !== 'before')
      catalogs.push({
        catalogId,
        lane: 'round',
        blocker,
        swap: {
          id: '88400000-0000-4000-8000-0000000000d1',
          state,
          fromMaterialId: OLD,
          fromName: 'TR 7.mp4',
          toMaterialId: NEW,
          acceptedAt: '2026-12-20T10:00:00.000Z',
          ...(cancelable && state === 'accepted' ? { cancelable: true } : {})
        }
      });
  }
  return { videoMaterialId: videoId, blocker: null, catalogs, candidate: null };
}

let swap: MockInstance<typeof catalogReinsertApi.swap>;

beforeEach(() => {
  server = { [CATALOG]: 'before', [OTHER]: 'before' };
  held = {};
  cancelable = false;
  localStorage.setItem('language', 'en');
  setPrivateCacheScope(ACTOR, 'owner');
  rememberSpaceBackend(TEAM, 'r2');
  rememberCatalogVideoSwap(true);
  vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) => ids.map(says));
  swap = vi.spyOn(catalogReinsertApi, 'swap').mockImplementation(async input => {
    server[input.catalogId] = 'accepted';
    return { state: 'accepted', lane: 'round' };
  });
  vi.spyOn(teamApi, 'previewMaterial').mockImplementation(async (_team, id) => ({
    kind: 'media',
    rangeUrl: `https://files.test/${id}.mp4`,
    mimeType: 'video/mp4',
    expiresAt: new Date(Date.now() + 600_000).toISOString()
  }));
  vi.spyOn(teamApi, 'listFolderPage').mockRejectedValue(new TeamApiError('NOT_FOUND', false));
  vi.spyOn(spaceStorageApi, 'clipFacts').mockResolvedValue([]);
  vi.spyOn(spaceStorageApi, 'readMaterials').mockImplementation(async (_team, ids) =>
    ids.map(id => ({
      id,
      teamId: TEAM,
      parentMaterialId: FOLDER,
      name: 'v.mp4',
      kind: 'file' as const,
      lifecycle: 'active' as const,
      materialRevision: '1',
      contentId: null,
      sizeBytes: null,
      mimeType: 'video/mp4'
    }))
  );
});
afterEach(() => {
  cleanup();
  clearReinsertQueues();
  rememberCatalogVideoSwap(false);
  localStorage.clear();
  vi.restoreAllMocks();
});

interface Opening {
  focus?: string;
  onClose?: () => void;
  onChanged?: Changed;
}
/** The space with the window open over it, or — `targets` null — with the window closed. */
const page = (targets: Target[] | null, props: Opening = {}) => (
  <TeamProvider realtime={false} initialTeams={[space]}>
    <ToastProvider>
      {targets && (
        <CatalogReinsertWindow
          teamId={TEAM}
          targets={targets}
          catalogName={id => names[id]}
          onClose={props.onClose ?? vi.fn()}
          {...(props.focus ? { focus: props.focus } : {})}
          {...(props.onChanged ? { onChanged: props.onChanged } : {})}
        />
      )}
    </ToastProvider>
  </TeamProvider>
);
const open = (targets: Target[] = [target()], props: Opening = {}) => render(page(targets, props));

const foot = () => document.querySelector<HTMLElement>('.catalog-reinsert-foot')!;

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true, AUTH.user.id));

describe('the window in «Swap video»', () => {
  it('opens on the two videos with two actions, and has nothing to prepare or pay for', async () => {
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Swap video' });
    await within(dialog).findByRole('button', { name: 'Replace' });
    expect(within(dialog).getByRole('button', { name: 'Decline' })).toBeTruthy();
    // The catalog is the unit: its name heads the pane.
    expect(within(dialog).getByRole('heading', { name: 'TR 7 catalog' })).toBeTruthy();
    await waitFor(() => expect(dialog.querySelectorAll('video')).toHaveLength(2));
    const [before, after] = [...dialog.querySelectorAll('video')];
    expect(before!.getAttribute('src')).toBe(`https://files.test/${OLD}.mp4`);
    expect(after!.getAttribute('src')).toBe(`https://files.test/${NEW}.mp4`);
    // Two different videos: each side says which file it is.
    const captions = [...dialog.querySelectorAll('figcaption')].map(caption => caption.textContent);
    expect(captions).toEqual(['BeforeTR 7.mp4', 'AfterTR 9.mp4']);
    expect(within(dialog).getAllByRole('button', { name: 'Play' })).toHaveLength(1);

    // No folders, no price, no steps, no «Make again»; one catalog has no queue beside it.
    expect(within(dialog).queryByRole('button', { name: 'Add a folder' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Make/u })).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-folders')).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-progress')).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-queue-item')).toBeNull();
    // The server was asked about both videos of the catalog.
    expect(catalogReinsertApi.read).toHaveBeenCalledWith(TEAM, [OLD, NEW]);
    // 094: the window's title is its place in the knowledge guide.
    expect(within(dialog).getByRole('heading', { name: 'Swap video' }).dataset.knowledgePlace).toBe(
      'catalog-swap'
    );
  });

  it('«Replace» sends the old and the new video; replacing, then replaced, each told once', async () => {
    const onChanged = vi.fn<Changed>();
    open(undefined, { onChanged });
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    expect(swap).toHaveBeenCalledWith({
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: NEW,
      expectedVideoMaterialId: OLD
    });
    await waitFor(() => expect(foot().textContent).toContain('Replacing'));
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    await waitFor(() =>
      expect(onChanged.mock.calls).toEqual([[{ catalogId: CATALOG, state: 'replacing' }]])
    );

    server[CATALOG] = 'applied';
    await act(() => reinsertQueueOf(TEAM).refresh([OLD, NEW]));
    await waitFor(() => expect(foot().textContent).toBe('Replaced'));
    expect(onChanged.mock.calls).toEqual([
      [{ catalogId: CATALOG, state: 'replacing' }],
      [{ catalogId: CATALOG, state: 'replaced' }]
    ]);
  });

  it('closed right after «Replace» and opened again, it stands where it stood', async () => {
    const view = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() =>
      expect(reinsertQueueOf(TEAM).snapshot().swaps.get(CATALOG)?.phase).toBe('replacing')
    );
    // Only the window is closed: the person is still in the space.
    view.rerender(page(null));
    expect(screen.queryByRole('dialog', { name: 'Swap video' })).toBeNull();
    // The server goes on by itself; the space's queue still knows of it.
    expect(reinsertQueueOf(TEAM).snapshot().swaps.get(CATALOG)?.phase).toBe('replacing');

    const onChanged = vi.fn<Changed>();
    view.rerender(page([target()], { onChanged }));
    await screen.findByRole('dialog', { name: 'Swap video' });
    expect(foot().textContent).toContain('Replacing');
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(swap).toHaveBeenCalledTimes(1);
    // What stood so when it opened is not told again; the next step is.
    server[CATALOG] = 'applied';
    await act(() => reinsertQueueOf(TEAM).refresh([OLD, NEW]));
    await waitFor(() => expect(foot().textContent).toBe('Replaced'));
    expect(onChanged.mock.calls).toEqual([[{ catalogId: CATALOG, state: 'replaced' }]]);
  });

  it('after a reload of the page the server says where the catalog stands', async () => {
    // Nothing of this page: the swap was sent before it was loaded.
    server[CATALOG] = 'accepted';
    open();
    await waitFor(() => expect(foot().textContent).toContain('Replacing'));
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(swap).not.toHaveBeenCalled();
  });

  it('«Cancel» takes back a swap under way: the line says it is back, told once', async () => {
    cancelable = true;
    const cancel = vi.spyOn(catalogReinsertApi, 'cancelSwap').mockImplementation(async () => {
      server[CATALOG] = 'before';
      return { state: 'accepted', lane: 'round' };
    });
    const onChanged = vi.fn<Changed>();
    open(undefined, { onChanged });
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledWith(TEAM, CATALOG, '88400000-0000-4000-8000-0000000000d1');
    // It is back, and swapping again is not the thing offered at once.
    await screen.findByText('Reverted');
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(onChanged.mock.calls).toEqual([
      [{ catalogId: CATALOG, state: 'replacing' }],
      [{ catalogId: CATALOG, state: 'returned' }]
    ]);
  });

  it('a way back that is a swap of its own reads «Going back» until the table links the old video', async () => {
    cancelable = true;
    let returning = false;
    vi.mocked(catalogReinsertApi.read).mockImplementation(async (_team, ids) =>
      ids.map(id => {
        const read = says(id);
        if (!returning || id !== OLD) return read;
        return {
          ...read,
          catalogs: read.catalogs.map(catalog =>
            catalog.catalogId === CATALOG
              ? {
                  ...catalog,
                  blocker: 'updating' as const,
                  swap: {
                    id: '88400000-0000-4000-8000-0000000000d2',
                    state: 'accepted' as const,
                    fromMaterialId: NEW,
                    fromName: 'TR 9.mp4',
                    toMaterialId: OLD,
                    acceptedAt: '2026-12-20T10:05:00.000Z'
                  }
                }
              : catalog
          )
        };
      })
    );
    vi.spyOn(catalogReinsertApi, 'cancelSwap').mockImplementation(async () => {
      server[CATALOG] = 'before';
      returning = true;
      return { state: 'accepted', lane: 'round' };
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    const cancelButton = await screen.findByRole('button', { name: 'Cancel' });
    // Every foot that is drawn on the way, the leaving copies included.
    const drawn = new Set<string>();
    const watch = new MutationObserver(() => {
      for (const shown of document.querySelectorAll('.catalog-reinsert-foot'))
        drawn.add(shown.textContent ?? '');
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await userEvent.click(cancelButton);
    await waitFor(() => expect(foot().textContent).toContain('Going back'));
    watch.disconnect();
    expect([...drawn].filter(text => text.includes('Decline'))).toEqual([]);
    expect(foot().textContent).not.toContain('Reverted');
    returning = false;
    await act(() => reinsertQueueOf(TEAM).refresh([OLD, NEW]));
    await waitFor(() => expect(foot().textContent).toBe('Reverted'));
  });

  it('a swap taken back in another tab no longer reads «Replacing» here, and can be sent again', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(foot().textContent).toContain('Replacing'));
    server[CATALOG] = 'before';
    await act(() => reinsertQueueOf(TEAM).refresh([OLD, NEW]));
    await waitFor(() => expect(foot().textContent).not.toContain('Replacing'));
    expect(reinsertQueueOf(TEAM).snapshot().swaps.has(CATALOG)).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(swap).toHaveBeenCalledTimes(2));
  });

  it('a «Cancel» that is held or refused says why, and the swap goes on', async () => {
    cancelable = true;
    server[CATALOG] = 'accepted';
    const cancel = vi
      .spyOn(catalogReinsertApi, 'cancelSwap')
      .mockResolvedValueOnce({ state: 'blocked', blocker: 'publication' })
      .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(foot().textContent).toContain('Publishing'));
    expect(foot().textContent).toContain('Replacing');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('alert');
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(foot().textContent).toContain('Replacing');
  });

  it('a swap the server cannot take back has its «Cancel» off', async () => {
    server[CATALOG] = 'accepted';
    open();
    await waitFor(() => expect(foot().textContent).toContain('Replacing'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
  });

  it('a held catalog has its word where the action would be', async () => {
    held[CATALOG] = 'publication';
    open();
    await waitFor(() => expect(foot().textContent).toContain('Publishing'));
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
  });

  it('a blocked answer is the same word in the same place', async () => {
    swap.mockResolvedValue({ state: 'blocked', blocker: 'restitch' });
    const onChanged = vi.fn<Changed>();
    open(undefined, { onChanged });
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(foot().textContent).toContain('Re-stitching'));
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a file the server will not take is «Not suitable», with nothing to send again', async () => {
    for (const code of ['WRONG_STATE', 'NOT_FOUND'] as const) {
      swap.mockRejectedValueOnce(new TeamApiError(code, false));
      open();
      await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
      await waitFor(() => expect(foot().textContent).toBe('DeclineNot suitable'));
      cleanup();
      clearReinsertQueues();
    }
  });

  it('a catalog that shows another video by now: replaced if it is the new one, failed if not', async () => {
    swap.mockRejectedValue(new TeamApiError('SOURCE_CHANGED', false));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(foot().textContent).toBe('DeclineFailed'));
    cleanup();
    clearReinsertQueues();

    // Another page swapped it meanwhile; this one learns of it from the refusal.
    open();
    const replace = await screen.findByRole('button', { name: 'Replace' });
    server[CATALOG] = 'applied';
    await userEvent.click(replace);
    await waitFor(() => expect(foot().textContent).toBe('Replaced'));
  });

  it('any other failure says «Failed» and keeps «Replace» to send it again', async () => {
    swap.mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Failed');
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(foot().textContent).toContain('Replacing'));
    expect(swap).toHaveBeenCalledTimes(2);
  });

  it('two catalogs of one video are two lines; «Decline» takes a line away and asks nothing', async () => {
    const onClose = vi.fn();
    open([target(CATALOG), target(OTHER)], { focus: OTHER, onClose });
    const dialog = await screen.findByRole('dialog', { name: 'Swap video' });
    // The catalog asked for is the one shown.
    expect(within(dialog).getByRole('heading', { name: 'TR 7 copy' })).toBeTruthy();
    const lines = () =>
      [...dialog.querySelectorAll('.catalog-reinsert-queue-item')].map(line => line.textContent);
    expect(lines()).toEqual(['TR 7 catalog', 'TR 7 copy']);

    // One is replaced on its own; the other is still the person's to decide.
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(lines()).toEqual(['TR 7 catalog', 'TR 7 copyReplacing']));
    expect(swap).toHaveBeenCalledTimes(1);
    expect(swap.mock.calls[0]![0]).toMatchObject({ catalogId: OTHER });

    // The name is drawn in parts, cut in the middle: the line is found by its text.
    await userEvent.click(
      [...dialog.querySelectorAll<HTMLElement>('.catalog-reinsert-queue-item')].find(line =>
        line.textContent?.startsWith('TR 7 catalog')
      )!
    );
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Decline' }));
    // The declined line is gone, and with one catalog left there is no queue.
    await waitFor(() => expect(lines()).toEqual([]));
    expect(within(dialog).getByRole('heading', { name: 'TR 7 copy' })).toBeTruthy();
    expect(swap).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('declining the last line closes the window', async () => {
    const onClose = vi.fn();
    open(undefined, { onClose });
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(swap).not.toHaveBeenCalled();
  });

  it('one opening is one mode, the first target’s: a target of the other mode is left out', async () => {
    const inserts: Target = { videoId: OLD, videoName: 'TR 7.mp4', catalogId: CATALOG };
    open([target(OTHER), inserts]);
    const swapping = await screen.findByRole('dialog', { name: 'Swap video' });
    expect(within(swapping).getByRole('heading', { name: 'TR 7 copy' })).toBeTruthy();
    expect(swapping.querySelector('.catalog-reinsert-queue-item')).toBeNull();
    cleanup();

    open([inserts, target(OTHER)]);
    const replacing = await screen.findByRole('dialog', { name: 'Replace inserts' });
    // Only «TR 7» came in: its name is the heading, and one video is no queue beside it.
    expect(replacing.querySelector('.catalog-reinsert-head h3')?.textContent).toBe('TR 7.mp4');
    expect(replacing.querySelector('.catalog-reinsert-queue-item')).toBeNull();
    expect(within(replacing).getByRole('button', { name: 'Add a folder' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Swap video' })).toBeNull();
  });
});

describe('two videos of different lengths under one control', () => {
  const players = (lengths: { before: number; after: number }) => {
    const [before, after] = [...document.querySelectorAll('video')];
    for (const [element, length] of [
      [before!, lengths.before],
      [after!, lengths.after]
    ] as const) {
      let paused = true;
      Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
      Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(element, 'duration', { configurable: true, value: length });
      element.play = vi.fn(async () => {
        paused = false;
      });
      element.pause = vi.fn(() => {
        paused = true;
      });
      fireEvent.loadedMetadata(element);
    }
    return { before: before!, after: after! };
  };
  const compare = () =>
    render(
      <ReinsertCompare
        before={{ src: 'https://files.test/before.mp4', onFailed: vi.fn() }}
        after={{ src: 'https://files.test/after.mp4', onFailed: vi.fn() }}
      />
    );

  it('a shorter «Before» stands on its end while «After» goes on, and joins again on the way back', async () => {
    compare();
    const { before, after } = players({ before: 10, after: 30 });
    await screen.findByText(/\/ 0:30$/u);
    const slider = screen.getByRole('slider', { name: 'Playhead position' });
    fireEvent.keyDown(slider, { key: 'End' });
    await waitFor(() => expect(after.currentTime).toBe(30));
    // As a browser holds a player at its end.
    before.currentTime = 10;

    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(after.play).toHaveBeenCalled();
    // A frame of the loop has run once the time follows «After» to another second: run out,
    // «Before» is neither started from its beginning nor pulled past its end.
    after.currentTime = 20;
    await screen.findByText(/^0:20 \//u);
    expect(before.play).not.toHaveBeenCalled();
    expect(before.currentTime).toBe(10);

    fireEvent.keyDown(slider, { key: 'Home' });
    await waitFor(() => expect(before.play).toHaveBeenCalled());
    expect(before.currentTime).toBe(0);
  });

  it('a longer «Before» is the clock: the timeline covers it whole', async () => {
    compare();
    const { before, after } = players({ before: 40, after: 30 });
    await screen.findByText(/\/ 0:40$/u);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Playhead position' }), { key: 'End' });
    await waitFor(() => expect(before.currentTime).toBe(40));
    after.currentTime = 30;
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(before.play).toHaveBeenCalled();
    expect(after.play).not.toHaveBeenCalled();
  });

  it('two versions of one video, a frame apart, keep «After» as the clock', async () => {
    compare();
    const { after } = players({ before: 30.04, after: 30 });
    await screen.findByText(/\/ 0:30$/u);
    // The end of the timeline is the end of «After», not of the slightly longer «Before».
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Playhead position' }), { key: 'End' });
    await waitFor(() => expect(after.currentTime).toBe(30));
  });
});
