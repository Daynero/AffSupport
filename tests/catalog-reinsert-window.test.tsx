// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogReinsertVideo } from '../apps/web/src/api/space-storage';
import type { CatalogRegistryRow, TeamContextSnapshot } from '../apps/web/src/api/team';

/**
 * 088 «Replace inserts» in the catalogs: the window. A ready candidate opens on «Before» and
 * «After» with one control and the three decisions; the server's refusals are said where they
 * belong; the queue goes on when the window is closed; the two players move as one.
 */

const make = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/inserts/reinsertVersion', () => ({
  makeReinsertVersion: make,
  reinsertVersionPrice: (ms: number) => Math.ceil(ms / 60_000),
  reinsertVersionFailure: () => 'No inserts in this video.'
}));
vi.mock('../apps/web/src/studio/ai/usePaidStep', () => ({ useMissingCredits: () => 0 }));
// The space's pickers are their own tests'; here a folder is chosen with one press.
vi.mock('../apps/web/src/inserts/Pickers', () => ({
  Pickers: ({
    picking,
    onFolder
  }: {
    picking: string | null;
    onFolder: (what: string, folder: { id: string; name: string }, scan: unknown) => void;
  }) =>
    picking ? (
      <button
        type="button"
        onClick={() =>
          onFolder(
            'folder',
            { id: FOLDER, name: 'Clips' },
            { groups: [{ id: FOLDER, path: ['Clips'], clips: 12 }], capped: false }
          )
        }
      >
        pick Clips
      </button>
    ) : null
}));

const { catalogReinsertApi, spaceStorageApi, rememberSpaceBackend } =
  await import('../apps/web/src/api/space-storage');
const { teamApi, TeamApiError } = await import('../apps/web/src/api/team');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogReinsertWindow } =
  await import('../apps/web/src/team/catalog-updater/reinsert/CatalogReinsertWindow');
const { ReinsertCompare, COMPARE_DRIFT_SECONDS } =
  await import('../apps/web/src/team/catalog-updater/reinsert/ReinsertCompare');
const { clearReinsertQueues, reinsertQueueOf } =
  await import('../apps/web/src/team/catalog-updater/reinsert/reinsertQueue');
const { reinsertTargetsOf, reinsertBlockerOf, reinsertStateOf } =
  await import('../apps/web/src/team/catalog-updater/reinsert/useCatalogReinsert');

const TEAM = '88100000-0000-4000-8000-000000000001';
const ACTOR = '88100000-0000-4000-8000-0000000000ac';
const FOLDER = '88100000-0000-4000-8000-0000000000f0';
const VIDEO = '88100000-0000-4000-8000-00000000000a';
const OTHER = '88100000-0000-4000-8000-00000000000b';
const CATALOG_1 = '88100000-0000-4000-8000-0000000000c1';
const CATALOG_2 = '88100000-0000-4000-8000-0000000000c2';
const CANDIDATE = '88100000-0000-4000-8000-0000000000d1';
const RESULT = '88100000-0000-4000-8000-0000000000e1';

const space: TeamContextSnapshot = {
  id: TEAM,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected',
  storageBackend: 'r2'
} as TeamContextSnapshot;

const names: Record<string, string> = { [CATALOG_1]: 'TR 7 catalog', [CATALOG_2]: 'TR 7 copy' };

function video(
  candidate: Partial<NonNullable<CatalogReinsertVideo['candidate']>> | null,
  catalogs: CatalogReinsertVideo['catalogs'] = [
    { catalogId: CATALOG_1, lane: 'round', blocker: null },
    { catalogId: CATALOG_2, lane: 'round', blocker: null }
  ],
  id = VIDEO
): CatalogReinsertVideo {
  return {
    videoMaterialId: id,
    blocker: null,
    catalogs,
    candidate: candidate && {
      id: CANDIDATE,
      state: 'ready',
      resultMaterialId: RESULT,
      operationId: '88100000-0000-4000-8000-0000000000a1',
      originCatalogId: CATALOG_1,
      createdAt: '2026-12-20T10:00:00.000Z',
      copyReady: false,
      ...candidate
    }
  };
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  setPrivateCacheScope(ACTOR, 'owner');
  rememberSpaceBackend(TEAM, 'r2');
  vi.spyOn(teamApi, 'previewMaterial').mockImplementation(async (_team, id) => ({
    kind: 'media',
    rangeUrl: `https://files.test/${id}.mp4`,
    mimeType: 'video/mp4',
    expiresAt: new Date(Date.now() + 600_000).toISOString()
  }));
  vi.spyOn(teamApi, 'listFolderPage').mockRejectedValue(new TeamApiError('NOT_FOUND', false));
  vi.spyOn(spaceStorageApi, 'clipFacts').mockImplementation(async (_team, ids) =>
    ids.map(id => ({
      id,
      contentId: null,
      name: 'v.mp4',
      durationMs: 90_000,
      width: 1080,
      height: 1920,
      note: null
    }))
  );
  vi.spyOn(spaceStorageApi, 'readMaterials').mockImplementation(async (_team, ids) =>
    ids.map(id => ({
      id,
      teamId: TEAM,
      parentMaterialId: FOLDER,
      name: 'TR 7.mp4',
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
  localStorage.clear();
  vi.restoreAllMocks();
  make.mockReset();
});

const open = (targets = [{ videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 }]) =>
  render(
    <TeamProvider realtime={false} initialTeams={[space]}>
      <ToastProvider>
        <CatalogReinsertWindow
          teamId={TEAM}
          targets={targets}
          catalogName={id => names[id]}
          onClose={vi.fn()}
        />
      </ToastProvider>
    </TeamProvider>
  );

describe('the window', () => {
  it('a ready candidate from the server opens on Before and After with the three decisions', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await within(dialog).findByRole('button', { name: 'Replace' });
    expect(within(dialog).getByRole('button', { name: 'Make again' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Decline' })).toBeTruthy();
    // Two catalogs with one video: one line, with both names.
    expect(dialog.textContent).toContain('TR 7 catalog');
    expect(dialog.textContent).toContain('TR 7 copy');
    await waitFor(() => expect(dialog.querySelectorAll('video')).toHaveLength(2));
    const [before, after] = [...dialog.querySelectorAll('video')];
    expect(before!.getAttribute('src')).toBe(`https://files.test/${VIDEO}.mp4`);
    expect(after!.getAttribute('src')).toBe(`https://files.test/${RESULT}.mp4`);
    // One control for both: the browser's own are off.
    expect(before!.hasAttribute('controls')).toBe(false);
    expect(within(dialog).getAllByRole('button', { name: 'Play' })).toHaveLength(1);
  });

  it('«Replace» sends the old version’s name; a blocked answer is said beside the catalog', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    const accept = vi.spyOn(catalogReinsertApi, 'accept').mockResolvedValue({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_2, blocker: 'publication' }]
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    expect(accept).toHaveBeenCalledWith({
      teamId: TEAM,
      candidateId: CANDIDATE,
      previousName: 'TR 7 — before replacement.mp4'
    });
    const line = (await screen.findByText('TR 7 copy')).closest('li')!;
    expect(line.textContent).toContain('Publishing');
    expect((screen.getByRole('button', { name: 'Replace' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('a stale candidate offers only «Make again»', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    vi.spyOn(catalogReinsertApi, 'accept').mockRejectedValue(
      new TeamApiError('SOURCE_CHANGED', false)
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Make again' })).toBeTruthy();
  });

  it('«Decline» closes the candidate', async () => {
    vi.spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video({ state: 'ready' })])
      .mockResolvedValue([video(null)]);
    const decline = vi
      .spyOn(catalogReinsertApi, 'decline')
      .mockResolvedValue({ state: 'declined' });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull());
  });

  it('makes with the folders and its price, and closing the window does not stop the work', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    let finish!: (value: unknown) => void;
    make
      .mockReturnValueOnce(new Promise(resolve => (finish = resolve)))
      .mockReturnValue(new Promise(() => undefined));
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: CANDIDATE });
    const view = open([
      { videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 },
      { videoId: OTHER, videoName: 'TR 8.mp4', catalogId: CATALOG_2 }
    ]);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await userEvent.click(screen.getByRole('button', { name: 'pick Clips' }));
    // Two videos of a minute and a half: two чарунки each.
    const button = await screen.findByRole('button', { name: /^Make · 4/ });
    await userEvent.click(button);
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    expect(make.mock.calls[0]![0]).toMatchObject({
      video: { id: VIDEO },
      outputName: 'TR 7 — inserts.mp4',
      folders: [expect.objectContaining({ id: FOLDER })]
    });
    view.unmount();
    finish({
      operationId: '88100000-0000-4000-8000-0000000000a9',
      materialId: RESULT,
      places: 3,
      doubtful: 0,
      price: 2,
      reused: false
    });
    await waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    // The next video of the queue is made with the window closed.
    await waitFor(() => expect(make).toHaveBeenCalledTimes(2));
    expect(reinsertQueueOf(TEAM).snapshot().jobs.get(OTHER)?.phase).toBe('making');
  }, 15_000);
});

describe('the catalog side', () => {
  const row = (catalogId: string, videoId: string, patch: Partial<CatalogRegistryRow> = {}) =>
    ({ catalogId, videoId, videoName: 'TR 7.mp4', ...patch }) as CatalogRegistryRow;

  it('two catalogs of one video are one line; a catalog of pictures is not offered', () => {
    const targets = reinsertTargetsOf(
      [
        row(CATALOG_1, VIDEO),
        row(CATALOG_2, VIDEO),
        row('88100000-0000-4000-8000-0000000000c3', OTHER, {
          profile: { creativeKind: 'image' } as CatalogRegistryRow['profile']
        })
      ],
      candidate => candidate.profile?.creativeKind !== 'image'
    );
    expect(targets).toEqual([{ videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 }]);
  });

  it('a row knows its blocker and its state from the server and the queue', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      video({ state: 'ready' }, [
        { catalogId: CATALOG_1, lane: 'round', blocker: null },
        { catalogId: CATALOG_2, lane: 'round', blocker: 'updating' }
      ])
    ]);
    const queue = reinsertQueueOf(TEAM);
    await queue.refresh([VIDEO]);
    expect(reinsertBlockerOf(queue.snapshot(), row(CATALOG_2, VIDEO))).toBe('updating');
    expect(reinsertBlockerOf(queue.snapshot(), row(CATALOG_1, VIDEO))).toBeNull();
    expect(reinsertStateOf(queue.snapshot(), VIDEO)).toBe('review');
  });
});

describe('one control for two players', () => {
  const players = () => {
    const [before, after] = [...document.querySelectorAll('video')];
    for (const element of [before!, after!]) {
      let paused = true;
      Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
      Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(element, 'duration', { configurable: true, value: 30 });
      element.play = vi.fn(async () => {
        paused = false;
      });
      element.pause = vi.fn(() => {
        paused = true;
      });
    }
    fireEvent.loadedMetadata(after!);
    return { before: before!, after: after! };
  };

  const compare = () =>
    render(
      <ReinsertCompare
        before={{ src: 'https://files.test/before.mp4', onFailed: vi.fn() }}
        after={{ src: 'https://files.test/after.mp4', onFailed: vi.fn() }}
      />
    );

  it('plays and pauses both, and seeks both to the same second', async () => {
    localStorage.setItem('language', 'en');
    compare();
    const { before, after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(before.play).toHaveBeenCalled();
    expect(after.play).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(before.pause).toHaveBeenCalled();
    expect(after.pause).toHaveBeenCalled();
    const slider = screen.getByRole('slider', { name: 'Playhead position' });
    fireEvent.keyDown(slider, { key: 'End' });
    await waitFor(() => expect(after.currentTime).toBe(30));
    expect(before.currentTime).toBe(30);
  });

  it('puts «Before» back on «After» when they part by more than a frame', async () => {
    compare();
    const { before, after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    after.currentTime = 10;
    before.currentTime = 10 + COMPARE_DRIFT_SECONDS / 2;
    // A frame of the loop has read these seconds once the time says 0:10; within a frame of
    // each other, the two are left alone.
    await screen.findByText(/^0:10 \//u);
    expect(before.currentTime).toBeCloseTo(10 + COMPARE_DRIFT_SECONDS / 2);
    before.currentTime = 12;
    await waitFor(() => expect(before.currentTime).toBe(10));
  });

  it('the sound comes from one of them, switched by hand', async () => {
    compare();
    const { before, after } = players();
    expect(before.muted).toBe(true);
    expect(after.muted).toBe(false);
    await userEvent.click(screen.getByRole('radio', { name: 'Before' }));
    await waitFor(() => expect(before.muted).toBe(false));
    expect(after.muted).toBe(true);
  });
});
