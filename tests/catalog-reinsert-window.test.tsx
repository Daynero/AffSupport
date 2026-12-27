// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogReinsertVideo } from '../apps/web/src/api/space-storage';
import type { CatalogRegistryRow, TeamContextSnapshot } from '../apps/web/src/api/team';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/**
 * 088 «Replace inserts» in the catalogs: the window. A ready candidate opens on «Before» and
 * «After» with one control and the three decisions; the server's refusals are said where they
 * belong; the queue goes on when the window is closed; the two players move as one.
 */

const make = vi.hoisted(() => vi.fn());
const AUTH = vi.hoisted(() => ({ user: { id: '88100000-0000-4000-8000-0000000000ac' } }));
vi.mock('../apps/web/src/inserts/reinsertVersion', () => ({
  makeReinsertVersion: make,
  reinsertVersionPrice: (ms: number) => Math.ceil(ms / 60_000),
  reinsertVersionFailure: () => 'No inserts in this video.',
  ReinsertVersionError: class extends Error {
    constructor(
      readonly failure: string,
      readonly sentence: string | null = null,
      readonly price: number | null = null
    ) {
      super(failure);
    }
  }
}));
// The space's provider takes the person from the sign-in: the kept searches are this person's.
vi.mock('../apps/web/src/auth/AuthContext', async original => ({
  ...(await original<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => AUTH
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
const { foundKnown, rememberFound, rememberPaid, resetFoundMemory } =
  await import('../apps/web/src/inserts/reinsert/foundMemory');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogReinsertWindow } =
  await import('../apps/web/src/team/catalog-updater/reinsert/CatalogReinsertWindow');
const { ReinsertCompare, COMPARE_DRIFT_SECONDS, COMPARE_JUMP_SECONDS } =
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

const AT = '2026-12-20T10:00:00.000Z';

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
  resetFoundMemory();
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
      contentId: id === VIDEO ? 'c1' : null,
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
  resetFoundMemory();
  vi.restoreAllMocks();
  make.mockReset();
});

/** A line of the queue by its video's name: the name is drawn in two parts, cut in the middle. */
const queueLine = (name: string) =>
  waitFor(() => {
    const line = [...document.querySelectorAll<HTMLElement>('.catalog-reinsert-queue-item')].find(
      item => item.textContent?.startsWith(name)
    );
    if (!line) throw new Error(`no line of the queue is «${name}»`);
    return line;
  });

const open = (
  targets = [{ videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 }],
  onClose: () => void = vi.fn()
) =>
  render(
    <TeamProvider realtime={false} initialTeams={[space]}>
      <ToastProvider>
        <CatalogReinsertWindow
          teamId={TEAM}
          targets={targets}
          catalogName={id => names[id]}
          onClose={onClose}
        />
      </ToastProvider>
    </TeamProvider>
  );

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true, AUTH.user.id));

describe('the window', () => {
  it('a ready candidate from the server opens on Before and After with the three decisions', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await within(dialog).findByRole('button', { name: 'Replace' });
    // Another version is another search paid for: its price is on the button.
    expect(within(dialog).getByRole('button', { name: /^Make again · 2/u })).toBeTruthy();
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
    // 094: the window's title is its place in the knowledge guide.
    expect(
      within(dialog).getByRole('heading', { name: 'Replace inserts' }).dataset.knowledgePlace
    ).toBe('studio-reinsert');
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

  it('a video the server says is being made stands at the render, not at the search', async () => {
    // The page was opened again mid-way: the candidate exists, so its run is already open.
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'making' })]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await waitFor(() => expect(dialog.querySelector('[aria-current="step"]')).toBeTruthy());
    const steps = [...dialog.querySelectorAll('[data-state]')].map(step =>
      step.getAttribute('data-state')
    );
    expect(steps).toEqual(['complete', 'complete', 'active', 'pending']);
    // Nothing to pay for again.
    expect(within(dialog).queryByRole('button', { name: /^Make/u })).toBeNull();
  });

  it('a video another page makes can be stopped here: the server closes the candidate', async () => {
    let making = true;
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      video(making ? { state: 'making' } : null)
    ]);
    const decline = vi.spyOn(catalogReinsertApi, 'decline').mockImplementation(async () => {
      making = false;
      return { state: 'declined' };
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
  });

  it('a version that failed can be put away without making another', async () => {
    let failed = true;
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      video(failed ? { state: 'failed', resultMaterialId: null } : null)
    ]);
    const decline = vi.spyOn(catalogReinsertApi, 'decline').mockImplementation(async () => {
      failed = false;
      return { state: 'declined' };
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull());
  });

  it('«Back as it was» sends the name the left version gets, goes back, and is «Reverted»', async () => {
    let state: 'applied' | 'going' | 'back' = 'applied';
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      state === 'applied'
        ? { ...video({ state: 'applied' }), undo: { candidateId: CANDIDATE, acceptedAt: AT } }
        : {
            ...video({
              id: '88100000-0000-4000-8000-0000000000d9',
              state: state === 'going' ? 'accepted' : 'applied',
              undone: true
            }),
            undo: null
          }
    ]);
    const undo = vi.spyOn(catalogReinsertApi, 'undo').mockImplementation(async () => {
      state = 'going';
      return { state: 'accepted', lanes: [] };
    });
    // The two files keep their ids and trade contents.
    vi.mocked(teamApi.previewMaterial).mockImplementation(async (_team, id) => ({
      kind: 'media',
      rangeUrl: `https://files.test/${(id === VIDEO) === (state === 'applied') ? 'new' : 'old'}.mp4`,
      mimeType: 'video/mp4',
      expiresAt: new Date(Date.now() + 600_000).toISOString()
    }));
    const played = () =>
      [...document.querySelectorAll('video')].map(player => player.getAttribute('src'));
    open();
    const foot = () => document.querySelector<HTMLElement>('.catalog-reinsert-foot')!;
    await waitFor(() => expect(foot().textContent).toContain('Replaced'));
    const [older, newer] = ['https://files.test/old.mp4', 'https://files.test/new.mp4'];
    await waitFor(() => expect(played()).toEqual([older, newer]));
    await userEvent.click(screen.getByRole('button', { name: 'Back as it was' }));
    expect(undo).toHaveBeenCalledWith(TEAM, CANDIDATE, 'TR 7 — inserts.mp4');
    await waitFor(() => expect(foot().textContent?.trim()).toBe('Going back'));
    // «After» is what the catalogs show from now on.
    await waitFor(() => expect(played()).toEqual([newer, older]));
    expect(screen.queryByRole('button', { name: 'Back as it was' })).toBeNull();
    state = 'back';
    await act(() => reinsertQueueOf(TEAM).refresh([VIDEO]));
    await waitFor(() => expect(foot().textContent).toBe('Reverted'));
  });

  it('«Back as it was» that is held says by what, and can be pressed again', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      { ...video({ state: 'applied' }), undo: { candidateId: CANDIDATE, acceptedAt: AT } }
    ]);
    vi.spyOn(catalogReinsertApi, 'undo').mockResolvedValue({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_2, blocker: 'publication' }]
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Back as it was' }));
    const line = (await screen.findByText('TR 7 copy')).closest('li')!;
    await waitFor(() => expect(line.textContent).toContain('Publishing'));
    expect(screen.getByRole('button', { name: 'Back as it was' })).toBeTruthy();
  });

  it('a replacement on its way that can be taken back has no word beside the button until a press is refused', async () => {
    // Its own update holds the catalogs, and the server takes that off by itself.
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      {
        ...video({ state: 'accepted' }, [
          { catalogId: CATALOG_1, lane: 'round', blocker: 'updating' }
        ]),
        undo: { candidateId: CANDIDATE, acceptedAt: AT }
      }
    ]);
    vi.spyOn(catalogReinsertApi, 'undo').mockResolvedValue({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_1, blocker: 'publication' }]
    });
    open();
    const back = await screen.findByRole('button', { name: 'Back as it was' });
    const foot = () => document.querySelector<HTMLElement>('.catalog-reinsert-foot')!;
    expect(foot().querySelector('.catalog-reinsert-word')).toBeNull();
    await userEvent.click(back);
    await waitFor(() =>
      expect(foot().querySelector('.catalog-reinsert-word')?.textContent).toBe(
        'Publishing. You can go back as soon as it ends'
      )
    );
  });

  it('«Back as it was» waits for a catalog that is updating: off, with why and until when, and on by itself', async () => {
    let busy = true;
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      {
        ...video({ state: 'applied' }, [
          { catalogId: CATALOG_1, lane: 'round', blocker: null },
          { catalogId: CATALOG_2, lane: 'round', blocker: busy ? 'updating' : null }
        ]),
        undo: { candidateId: CANDIDATE, acceptedAt: AT }
      }
    ]);
    const undo = vi.spyOn(catalogReinsertApi, 'undo');
    open();
    const back = await screen.findByRole<HTMLButtonElement>('button', { name: 'Back as it was' });
    await waitFor(() => expect(back.disabled).toBe(true));
    const why = document.getElementById(back.getAttribute('aria-describedby')!)!;
    expect(why.textContent).toBe('Updating. You can go back as soon as it ends');
    await userEvent.click(back);
    expect(undo).not.toHaveBeenCalled();
    busy = false;
    await act(() => reinsertQueueOf(TEAM).refresh([VIDEO]));
    await waitFor(() => expect(back.disabled).toBe(false));
    expect(document.querySelector('.catalog-reinsert-word')).toBeNull();
  });

  it('a catalog that starts to update just before the press: the refusal says why and until when', async () => {
    let busy = false;
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      {
        ...video({ state: 'applied' }, [
          { catalogId: CATALOG_1, lane: 'round', blocker: busy ? 'updating' : null }
        ]),
        undo: { candidateId: CANDIDATE, acceptedAt: AT }
      }
    ]);
    vi.spyOn(catalogReinsertApi, 'undo').mockImplementation(async () => {
      busy = true;
      return { state: 'blocked', blockers: [{ catalogId: CATALOG_1, blocker: 'updating' }] };
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Back as it was' }));
    expect(await screen.findByText('Updating. You can go back as soon as it ends')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Back as it was' }).disabled).toBe(
      true
    );
  });

  it('while a catalog writes its table, the way back of a replacement under way waits in its place', async () => {
    let writing = false;
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async () => [
      {
        ...video({ state: 'accepted' }, [
          { catalogId: CATALOG_1, lane: 'round', blocker: 'updating' }
        ]),
        undo: writing ? null : { candidateId: CANDIDATE, acceptedAt: AT }
      }
    ]);
    open();
    const back = await screen.findByRole<HTMLButtonElement>('button', { name: 'Back as it was' });
    expect(back.disabled).toBe(false);
    writing = true;
    await act(() => reinsertQueueOf(TEAM).refresh([VIDEO]));
    await waitFor(() => expect(back.disabled).toBe(true));
    expect(back.isConnected).toBe(true);
    expect(screen.getByText('Updating. You can go back as soon as it ends')).toBeTruthy();
    writing = false;
    await act(() => reinsertQueueOf(TEAM).refresh([VIDEO]));
    await waitFor(() => expect(back.disabled).toBe(false));
  });

  it('no way back when the server has none', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      { ...video({ state: 'applied' }), undo: null }
    ]);
    open();
    await screen.findByText('Replaced');
    expect(screen.queryByRole('button', { name: 'Back as it was' })).toBeNull();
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
    expect(screen.getByRole('button', { name: /^Make again/u })).toBeTruthy();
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

  it('«Decline» on its way turns its own button, and no button of before comes back', async () => {
    let answered!: (value: { state: 'declined' }) => void;
    let read!: (value: CatalogReinsertVideo[]) => void;
    vi.spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video({ state: 'ready' })])
      .mockReturnValueOnce(new Promise(resolve => (read = resolve)));
    vi.spyOn(catalogReinsertApi, 'decline').mockReturnValue(
      new Promise(resolve => (answered = resolve))
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    const foot = () =>
      [...document.querySelectorAll<HTMLElement>('.catalog-reinsert-foot')].at(-1)!;
    const waits = () => {
      expect(foot().textContent).not.toContain('Replacing');
      const [decline, , replace] = within(foot()).getAllByRole<HTMLButtonElement>('button');
      expect(decline!.getAttribute('aria-busy')).toBe('true');
      expect(replace!.textContent).toBe('Replace');
      expect(replace!.hasAttribute('aria-busy')).toBe(false);
      expect(replace!.disabled).toBe(true);
    };
    waits();
    // The answer alone changes nothing on the screen: the state is not read yet.
    await act(async () => answered({ state: 'declined' }));
    await waitFor(() => expect(catalogReinsertApi.read).toHaveBeenCalledTimes(2));
    waits();
    await act(async () => read([video(null)]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull());
  });

  it('a failed version that cannot be put away says why', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      video({ state: 'failed', resultMaterialId: null })
    ]);
    vi.spyOn(catalogReinsertApi, 'decline').mockRejectedValue(
      new TeamApiError('NOT_A_MEMBER', false)
    );
    open();
    await screen.findByRole('button', { name: 'Decline' });
    const before = screen.queryAllByRole('alert').length;
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(screen.queryAllByRole('alert')).toHaveLength(before + 1));
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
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
    // The window closes and the space stays: unmounting the provider too would end the person's
    // session, which drops their queue.
    view.rerender(
      <TeamProvider realtime={false} initialTeams={[space]}>
        <ToastProvider>{null}</ToastProvider>
      </TeamProvider>
    );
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

describe('the window after «Replace»', () => {
  const sources = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll('video')].map(element => element.getAttribute('src'));
  const two = [
    { videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 },
    { videoId: OTHER, videoName: 'TR 8.mp4', catalogId: CATALOG_2 }
  ];
  const chooseFolder = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await userEvent.click(screen.getByRole('button', { name: 'pick Clips' }));
  };

  it('one video without a version: one picture, its name once, the folder is the thing to do', async () => {
    // Notes H and K, 2026-12-22: an empty «After», the name three times, no order of steps.
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      video(null, [{ catalogId: CATALOG_1, lane: 'round', blocker: null }])
    ]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await waitFor(() => expect(sources(dialog)).toEqual([`https://files.test/${VIDEO}.mp4`]));
    expect(dialog.querySelectorAll('.catalog-reinsert-frame')).toHaveLength(1);
    expect(dialog.querySelector('figcaption')).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-queue')).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-catalogs')!.childElementCount).toBe(0);
    const add = within(dialog).getByRole('button', { name: 'Add a folder' });
    expect(add.className).toContain('ui-button--solid');
    await chooseFolder();
    await waitFor(() => expect(add.className).toContain('ui-button--ghost'));
  });

  it('has its own close, in its own title row', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(null)]);
    const onClose = vi.fn();
    open(undefined, onClose);
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(close.closest('.ui-modal-header')).toBeTruthy();
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a replaced video keeps the old version as «Before» and the catalogs’ one as «After»', async () => {
    // The server swapped the contents: the video holds the new one, the candidate's file the old.
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'applied' })]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await waitFor(() =>
      expect(sources(dialog)).toEqual([
        `https://files.test/${RESULT}.mp4`,
        `https://files.test/${VIDEO}.mp4`
      ])
    );
    const foot = dialog.querySelector('.catalog-reinsert-foot')!;
    expect(foot.textContent).toBe('Replaced');
    expect(within(dialog).queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Sound · Before' })).toBeTruthy();
  });

  it('while replacing, «Before» stays the old version', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'accepted' })]);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await waitFor(() =>
      expect(sources(dialog)).toEqual([
        `https://files.test/${RESULT}.mp4`,
        `https://files.test/${VIDEO}.mp4`
      ])
    );
  });

  it('with the old version gone from the trash, the video plays alone across the width', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'applied' })]);
    vi.mocked(teamApi.previewMaterial).mockImplementation(async (_team, id) => {
      if (id === RESULT) throw new TeamApiError('NOT_FOUND', false);
      return {
        kind: 'media',
        rangeUrl: `https://files.test/${id}.mp4`,
        mimeType: 'video/mp4',
        expiresAt: new Date(Date.now() + 600_000).toISOString()
      };
    });
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Replace inserts' });
    await waitFor(() => expect(sources(dialog)).toEqual([`https://files.test/${VIDEO}.mp4`]));
    expect(dialog.querySelector('figcaption')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Sound/u })).toBeNull();
    expect(dialog.querySelector('.catalog-reinsert-foot')!.textContent).toBe('Replaced');
  });

  it('a video replaced in this window is not offered again until it is opened anew', async () => {
    let state: 'ready' | 'accepted' | 'applied' = 'ready';
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => (id === VIDEO ? video({ state }) : video(null, undefined, id)))
    );
    vi.spyOn(catalogReinsertApi, 'accept').mockImplementation(async () => {
      state = 'applied';
      return { state: 'accepted', lanes: [] };
    });
    open(two);
    await chooseFolder();
    // The ready one waits for a decision: only the other one is offered.
    await screen.findByRole('button', { name: /^Make · 2/ });
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }));
    await waitFor(() =>
      expect(document.querySelector('.catalog-reinsert-foot')!.textContent).toBe('Replaced')
    );
    expect(screen.getByRole('button', { name: /^Make · 2/ })).toBeTruthy();
    cleanup();

    // Opened anew from the catalog's row, the replaced video can be made again.
    open(two);
    await chooseFolder();
    await screen.findByRole('button', { name: /^Make · 4/ });
  });

  const keep = () =>
    rememberFound(TEAM, VIDEO, 'c1', {
      version: 2,
      grid: { fps: 30, frames: 1800, width: 1080, height: 1920 },
      slots: [{ start: 30, end: 120 }],
      captions: null,
      carry: 'none',
      doubtful: []
    });

  it('a video whose search is kept costs nothing in the sum of the button', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    keep();
    // Both videos last a minute and a half: two чарунки each, the kept one nothing.
    open(two);
    await chooseFolder();
    await screen.findByRole('button', { name: /^Make · 2/ });
  });

  it('a kept video alone has a button with no price, and a press agrees to the price 0', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    keep();
    make.mockReturnValue(new Promise(() => undefined));
    open();
    await chooseFolder();
    const button = await screen.findByRole('button', { name: 'Make' });
    expect(screen.queryByRole('button', { name: /·/u })).toBeNull();
    await userEvent.click(button);
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    expect(make.mock.calls[0]![0]).toMatchObject({ video: { id: VIDEO }, expectedPrice: 0 });
  }, 15_000);

  it('what was paid for is free for its own content only: replaced, the video has a price again', async () => {
    let state: 'none' | 'applied' = 'none';
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(state === 'none' ? null : { state }, undefined, id))
    );
    rememberPaid(TEAM, VIDEO, 'c1');
    open();
    await chooseFolder();
    await screen.findByRole('button', { name: 'Make' });
    cleanup();
    clearReinsertQueues();

    state = 'applied';
    vi.mocked(spaceStorageApi.clipFacts).mockImplementation(async (_team, ids) =>
      ids.map(id => ({
        id,
        contentId: 'c2',
        name: 'v.mp4',
        durationMs: 90_000,
        width: 1080,
        height: 1920,
        note: null
      }))
    );
    open();
    await screen.findByRole('button', { name: /^Make · 2/ });
    expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
  }, 15_000);

  it('«Replace» that is taken makes the kept search forgotten; one that is blocked does not', async () => {
    keep();
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    const accept = vi.spyOn(catalogReinsertApi, 'accept').mockResolvedValueOnce({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_1, blocker: 'updating' }]
    });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(accept).toHaveBeenCalledTimes(1));
    await screen.findByText('TR 7 catalog');
    // The video has the same content still: what was found is still true.
    expect(foundKnown(TEAM, VIDEO)).toBe(true);
    cleanup();
    clearReinsertQueues();

    accept.mockResolvedValue({ state: 'accepted', lanes: [] });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(accept).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(foundKnown(TEAM, VIDEO)).toBe(false));
  });

  it('a declined video comes back into the sum', async () => {
    let candidate: 'ready' | null = 'ready';
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id =>
        id === VIDEO && candidate ? video({ state: candidate }) : video(null, undefined, id)
      )
    );
    vi.spyOn(catalogReinsertApi, 'decline').mockImplementation(async () => {
      candidate = null;
      return { state: 'declined' };
    });
    open(two);
    await chooseFolder();
    await screen.findByRole('button', { name: /^Make · 2/ });
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await screen.findByRole('button', { name: /^Make · 4/ });
  });

  it('a line of the queue carries no hint over the next one', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    open(two);
    await queueLine('TR 8.mp4');
    const lines = [...document.querySelectorAll<HTMLElement>('.catalog-reinsert-queue-item')];
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.hasAttribute('title')).toBe(false);
      expect(line.querySelector('[title]')).toBeNull();
    }
  });
});

describe('the window and money (review)', () => {
  const two = [
    { videoId: VIDEO, videoName: 'TR 7.mp4', catalogId: CATALOG_1 },
    { videoId: OTHER, videoName: 'TR 8.mp4', catalogId: CATALOG_2 }
  ];
  const chooseFolder = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await userEvent.click(screen.getByRole('button', { name: 'pick Clips' }));
  };

  it('C6: no button while the lengths are not known, or when the space cannot tell them', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    vi.mocked(spaceStorageApi.clipFacts).mockRejectedValue(new Error('offline'));
    open(two);
    await chooseFolder();
    await queueLine('TR 8.mp4');
    await waitFor(() => expect(spaceStorageApi.clipFacts).toHaveBeenCalled());
    // The space has answered about the videos, and could not tell their lengths.
    await waitFor(() => expect(catalogReinsertApi.read).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /^Make/ })).toBeNull();
  });

  it('C6: a video without a length is not offered; the others are, at their price', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id => video(null, undefined, id))
    );
    vi.mocked(spaceStorageApi.clipFacts).mockImplementation(async (_team, ids) =>
      ids.map(id => ({
        id,
        contentId: null,
        name: 'v.mp4',
        durationMs: id === VIDEO ? null : 90_000,
        width: 1080,
        height: 1920,
        note: null
      }))
    );
    make.mockReturnValue(new Promise(() => undefined));
    open(two);
    await chooseFolder();
    await userEvent.click(await screen.findByRole('button', { name: /^Make · 2/ }));
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    // The price agreed to goes with the video, and only the priced one is made.
    expect(make.mock.calls[0]![0]).toMatchObject({ video: { id: OTHER }, expectedPrice: 2 });
    expect(reinsertQueueOf(TEAM).snapshot().jobs.has(VIDEO)).toBe(false);
  });

  it('C5: a video a catalog holds is not in the sum, and says what holds it', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids.map(id =>
        id === VIDEO
          ? video(null, [
              { catalogId: CATALOG_1, lane: 'round', blocker: null },
              { catalogId: CATALOG_2, lane: 'round', blocker: 'updating' }
            ])
          : video(null, undefined, id)
      )
    );
    open(two);
    await chooseFolder();
    await screen.findByRole('button', { name: /^Make · 2/ });
    const line = await queueLine('TR 7.mp4');
    expect(line.textContent).toContain('Updating');
  });

  it('C9: a failed «Make again» can go back to the ready candidate', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video({ state: 'ready' })]);
    make.mockRejectedValue(new Error('render'));
    open();
    await chooseFolder();
    await userEvent.click(await screen.findByRole('button', { name: /^Make again · 2/u }));
    await screen.findByRole('button', { name: /^Try again · 2/u });
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    const foot = document.querySelector<HTMLElement>('.catalog-reinsert-foot')!;
    await userEvent.click(within(foot).getByRole('button', { name: 'Close' }));
    await screen.findByRole('button', { name: 'Replace' });
  });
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

  it('new addresses of both go on from the second the timeline shows', async () => {
    localStorage.setItem('language', 'en');
    const view = compare();
    const { before, after } = players();
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Playhead position' }), { key: 'End' });
    await waitFor(() => expect(after.currentTime).toBe(30));
    // After a replace both sides play other files: the players start from zero.
    view.rerender(
      <ReinsertCompare
        before={{ src: 'https://files.test/old.mp4', onFailed: vi.fn() }}
        after={{ src: 'https://files.test/new.mp4', onFailed: vi.fn() }}
      />
    );
    before.currentTime = 0;
    after.currentTime = 0;
    fireEvent.loadedMetadata(before);
    fireEvent.loadedMetadata(after);
    expect(before.currentTime).toBe(30);
    expect(after.currentTime).toBe(30);
  });

  it('makes up a small distance by the muted player’s speed and jumps only over a large one', async () => {
    compare();
    const { before, after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    after.currentTime = 10;
    before.currentTime = 10 + COMPARE_DRIFT_SECONDS / 2;
    // A frame of the loop has read these seconds once the time says 0:10; within a frame of
    // each other, the two are left alone.
    await screen.findByText(/^0:10 \//u);
    expect(before.currentTime).toBeCloseTo(10 + COMPARE_DRIFT_SECONDS / 2);
    expect(before.playbackRate).toBe(1);
    // Ahead by a little: slower, with no jump — a jump empties the player's buffer (note K).
    before.currentTime = 10.3;
    await waitFor(() => expect(before.playbackRate).toBeLessThan(1));
    expect(before.currentTime).toBe(10.3);
    before.currentTime = 9.7;
    await waitFor(() => expect(before.playbackRate).toBeGreaterThan(1));
    expect(after.playbackRate).toBe(1);
    before.currentTime = 10 + COMPARE_JUMP_SECONDS * 2;
    await waitFor(() => expect(before.currentTime).toBe(10));
    await waitFor(() => expect(before.playbackRate).toBe(1));
  });

  it('waits for a player that says it plays and stands, instead of throwing the other one back', async () => {
    compare();
    const { before, after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    after.currentTime = 10;
    before.currentTime = 10;
    // «Before» runs, «After» has not begun: a real player did this for three seconds.
    const running = setInterval(() => {
      if (!before.paused) before.currentTime += 0.02;
    }, 10);
    try {
      await waitFor(() => expect(before.paused).toBe(true));
      const stoodAt = before.currentTime;
      expect(stoodAt).toBeGreaterThan(10);
      expect(stoodAt - 10).toBeLessThan(COMPARE_JUMP_SECONDS);
      expect(after.paused).toBe(false);
      // Held and far from the standing one, it still comes to its second, once.
      before.currentTime = 12;
      await waitFor(() => expect(before.currentTime).toBe(10));
      expect(before.paused).toBe(true);
      // «After» begins: the two go on together.
      after.currentTime = stoodAt;
      await waitFor(() => expect(before.paused).toBe(false));
    } finally {
      clearInterval(running);
    }
  });

  it('the one left alone goes on at its own speed', async () => {
    const view = compare();
    const { before, after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    after.currentTime = 10;
    before.currentTime = 10.3;
    await waitFor(() => expect(before.playbackRate).toBeLessThan(1));
    view.rerender(
      <ReinsertCompare
        before={{ src: 'https://files.test/before.mp4', onFailed: vi.fn() }}
        after={null}
      />
    );
    await waitFor(() => expect(before.playbackRate).toBe(1));
  });

  it('a wait stands over the pictures, never beside the time', async () => {
    compare();
    const { after } = players();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    Object.defineProperty(after, 'readyState', { configurable: true, value: 2 });
    await waitFor(() =>
      expect(document.querySelectorAll('.catalog-reinsert-loading')).toHaveLength(2)
    );
    expect(document.querySelector('.catalog-reinsert-time')!.childElementCount).toBe(0);
    Object.defineProperty(after, 'readyState', { configurable: true, value: 4 });
    await waitFor(() => expect(document.querySelector('.catalog-reinsert-loading')).toBeNull());
  });

  it('waits for the address and for the size under one spinner', async () => {
    // One stood there at once for the address, went, and came again for the size.
    const pair = (src: string | null) => (
      <ReinsertCompare before={{ src, onFailed: vi.fn() }} after={{ src, onFailed: vi.fn() }} />
    );
    const spinners = () => document.querySelectorAll('.catalog-reinsert-loading').length;
    const view = render(pair(null));
    expect(document.querySelector('.catalog-reinsert-frame')!.childElementCount).toBe(1);
    await waitFor(() => expect(spinners()).toBe(2));
    view.rerender(pair('https://files.test/one.mp4'));
    expect(spinners()).toBe(2);
    for (const video of document.querySelectorAll('video')) sized(video, 900, 900);
    await waitFor(() => expect(spinners()).toBe(0));
  });

  it('paints the frame once its shape is known, and the picture with its first frame', () => {
    // A wide frame was drawn first and turned narrow; then the picture stood in it at once.
    compare();
    const fresh = document.querySelectorAll('video')[1];
    const place = fresh!.closest<HTMLElement>('.catalog-reinsert-frame')!;
    const shape = () =>
      document
        .querySelector<HTMLElement>('.catalog-reinsert-compare')!
        .style.getPropertyValue('--reinsert-aspect');
    expect(place.dataset.shaped).toBeUndefined();
    Object.defineProperty(fresh!, 'videoWidth', { configurable: true, value: 1080 });
    Object.defineProperty(fresh!, 'videoHeight', { configurable: true, value: 1080 });
    fireEvent.loadedMetadata(fresh!);
    expect(place.dataset.shaped).toBe('true');
    expect(shape()).toBe('1');
    expect(fresh!.dataset.shown).toBeUndefined();
    fireEvent.loadedData(fresh!);
    expect(fresh!.dataset.shown).toBe('true');
    // The same player, where it stood: nothing was mounted again or wound back.
    expect(document.querySelectorAll('video')[1]).toBe(fresh);
    expect(fresh!.currentTime).toBe(0);
  });

  const sized = (video: Element, width: number, height: number) => {
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
    fireEvent.loadedMetadata(video);
  };
  const aspect = () =>
    document
      .querySelector<HTMLElement>('.catalog-reinsert-compare')!
      .style.getPropertyValue('--reinsert-aspect');
  const frames = () => [...document.querySelectorAll<HTMLElement>('.catalog-reinsert-frame')];

  it('takes the shape of «After», whichever of the two says its size first', () => {
    for (const first of [0, 1]) {
      const view = compare();
      const videos = document.querySelectorAll('video');
      const say = [() => sized(videos[0]!, 1600, 800), () => sized(videos[1]!, 900, 900)];
      say[first]!();
      // «Before» alone paints nothing: its shape would be changed under the reader's eyes.
      expect(frames()[0]!.dataset.shaped).toBe(first === 1 ? 'true' : undefined);
      say[1 - first]!();
      expect(frames()[0]!.dataset.shaped).toBe('true');
      expect(aspect()).toBe('1');
      view.unmount();
    }
  });

  it('takes the shape of «Before» when «After» cannot be played, and says so in its place', () => {
    localStorage.setItem('language', 'en');
    const onFailed = vi.fn();
    const pair = (src: string) => (
      <ReinsertCompare
        before={{ src: 'https://files.test/before.mp4', onFailed: vi.fn() }}
        after={{ src, onFailed }}
      />
    );
    const view = render(pair('https://files.test/after.mp4'));
    const [before, after] = document.querySelectorAll('video');
    sized(before!, 1600, 800);
    fireEvent.error(after!);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(aspect()).toBe('2');
    expect(frames()[1]!.textContent).toContain('Preview unavailable');
    expect(frames()[0]!.textContent).not.toContain('Preview unavailable');
    // Another address is another try, in the frame that is already there.
    view.rerender(pair('https://files.test/after-again.mp4'));
    expect(frames()[1]!.textContent).not.toContain('Preview unavailable');
    expect(frames()[1]!.dataset.shaped).toBe('true');
    sized(after!, 900, 900);
    expect(aspect()).toBe('1');
  });

  it('shows the picture of a player that never reports its first frame', () => {
    // Safari on iOS may send no `loadeddata` before «Play».
    compare();
    const [before, after] = document.querySelectorAll('video');
    fireEvent.canPlay(before!);
    fireEvent.playing(after!);
    expect(before!.dataset.shown).toBe('true');
    expect(after!.dataset.shown).toBe('true');
  });

  it('the sound comes from one of them, switched by hand', async () => {
    compare();
    const { before, after } = players();
    expect(before.muted).toBe(true);
    expect(after.muted).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Sound · Before' }));
    await waitFor(() => expect(before.muted).toBe(false));
    expect(after.muted).toBe(true);
  });
});
