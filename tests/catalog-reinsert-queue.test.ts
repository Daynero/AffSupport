// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogReinsertVideo } from '../apps/web/src/api/space-storage';

/**
 * 088 «Replace inserts» in the catalogs: the space's queue outside the window. One video at a
 * time; a made version is registered (with the candidate it replaces on «Make again»); «Replace»
 * accepts, drops the stale preview addresses, waits for `applied` and asks a `round` catalog's
 * update exactly once; «Decline»; the server's refusals; a cancel stops the video.
 */

const make = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/inserts/reinsertVersion', () => ({
  makeReinsertVersion: make,
  reinsertVersionPrice: (ms: number) => Math.ceil(ms / 60_000),
  reinsertVersionFailure: () => 'failed'
}));
const cancelAgent = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  cancelTeamAgentProcess: cancelAgent
}));
const clearPreview = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/team/preview-url-cache', async original => ({
  ...(await original<typeof import('../apps/web/src/team/preview-url-cache')>()),
  clearPreviewUrlCache: clearPreview
}));

const { catalogReinsertApi, spaceStorageApi } = await import('../apps/web/src/api/space-storage');
const { teamApi, TeamApiError } = await import('../apps/web/src/api/team');
const { teamErrorCodeOf: teamErrorCode } = await import('../apps/web/src/team/errors');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const {
  ReinsertQueue,
  REINSERT_POLL_MS,
  REINSERT_POLL_MAX_MS,
  REINSERT_REMAKE_NOTE_MS,
  REINSERT_WATCH_MS
} = await import('../apps/web/src/team/catalog-updater/reinsert/reinsertQueue');

const TEAM = '88000000-0000-4000-8000-000000000001';
const ACTOR = '88000000-0000-4000-8000-0000000000ac';
const FOLDER = '88000000-0000-4000-8000-0000000000f0';
const VIDEO_A = '88000000-0000-4000-8000-00000000000a';
const VIDEO_B = '88000000-0000-4000-8000-00000000000b';
const CATALOG_1 = '88000000-0000-4000-8000-0000000000c1';
const CATALOG_2 = '88000000-0000-4000-8000-0000000000c2';
const CANDIDATE = '88000000-0000-4000-8000-0000000000d1';
const RESULT = '88000000-0000-4000-8000-0000000000e1';

const ask = (videoId: string, catalogId = CATALOG_1) => ({
  videoId,
  videoName: `${videoId.slice(-1)}.mp4`,
  catalogId,
  outputName: `${videoId.slice(-1)} — inserts.mp4`
});
const folders = [{ id: FOLDER, name: 'Clips', groups: [], capped: false }];

function video(
  videoId: string,
  candidate: Partial<NonNullable<CatalogReinsertVideo['candidate']>> | null,
  catalogs: CatalogReinsertVideo['catalogs'] = [
    { catalogId: CATALOG_1, lane: 'round', blocker: null }
  ]
): CatalogReinsertVideo {
  return {
    videoMaterialId: videoId,
    blocker: null,
    catalogs,
    candidate: candidate && {
      id: CANDIDATE,
      state: 'ready',
      resultMaterialId: RESULT,
      operationId: '88000000-0000-4000-8000-0000000000a1',
      originCatalogId: CATALOG_1,
      createdAt: '2026-12-20T10:00:00.000Z',
      copyReady: false,
      ...candidate
    }
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** The server's receipt of an update asked for: every catalog taken, or each already pending. */
const receipt = (catalogIds: string[], taken: boolean) =>
  ({
    commandId: '88000000-0000-4000-8000-0000000000ff',
    kind: 'run',
    status: 'accepted',
    sourceAttemptId: null,
    requestedCount: catalogIds.length,
    acceptedCount: taken ? catalogIds.length : 0,
    items: catalogIds.map(catalogId => ({
      catalogId,
      accepted: taken,
      attemptId: null,
      reason: taken ? 'accepted' : 'already_pending'
    }))
  }) as Awaited<ReturnType<typeof teamApi.requestCatalogUpdateCommand>>;

const made = (operationId: string) => ({
  operationId,
  materialId: RESULT,
  places: 4,
  doubtful: 0,
  price: 2,
  reused: false
});

let queue: InstanceType<typeof ReinsertQueue>;
/** Queues made by a test beside the main one: stopped with it. */
const extra: InstanceType<typeof ReinsertQueue>[] = [];
beforeEach(() => {
  localStorage.clear();
  setPrivateCacheScope(ACTOR, 'owner');
  queue = new ReinsertQueue(TEAM);
  vi.spyOn(spaceStorageApi, 'readMaterials').mockImplementation(async (_team, ids) =>
    ids.map(id => ({
      id,
      teamId: TEAM,
      parentMaterialId: FOLDER,
      name: `${id.slice(-1)}.mp4`,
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
  queue.dispose();
  for (const other of extra.splice(0)) other.dispose();
  localStorage.clear();
  cancelAgent.mockReset();
  vi.restoreAllMocks();
  make.mockReset();
  clearPreview.mockReset();
  vi.useRealTimers();
});

describe('making new versions', () => {
  it('makes the videos of a queue one at a time and registers each', async () => {
    const first = deferred<ReturnType<typeof made>>();
    const second = deferred<ReturnType<typeof made>>();
    make.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: CANDIDATE });
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);

    queue.enqueue([ask(VIDEO_A), ask(VIDEO_B, CATALOG_2)], folders);
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    expect(make.mock.calls[0]![0]).toMatchObject({
      teamId: TEAM,
      video: { id: VIDEO_A },
      destinationFolderId: FOLDER,
      outputName: 'a — inserts.mp4',
      folders
    });
    expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('making');
    expect(queue.snapshot().jobs.get(VIDEO_B)?.phase).toBe('waiting');

    first.resolve(made('88000000-0000-4000-8000-0000000000a1'));
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(2));
    expect(register).toHaveBeenCalledWith({
      teamId: TEAM,
      videoMaterialId: VIDEO_A,
      catalogId: CATALOG_1,
      operationId: '88000000-0000-4000-8000-0000000000a1'
    });
    expect(make.mock.calls[1]![0]).toMatchObject({ video: { id: VIDEO_B } });

    second.resolve(made('88000000-0000-4000-8000-0000000000a2'));
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2));
    expect(register.mock.calls[1]![0]).toMatchObject({
      videoMaterialId: VIDEO_B,
      catalogId: CATALOG_2
    });
    await vi.waitFor(() => expect(queue.snapshot().jobs.size).toBe(0));
  });

  it('«Make again» registers the new version in place of the old candidate, with another seed', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    make.mockResolvedValue(made('88000000-0000-4000-8000-0000000000a3'));
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: '88000000-0000-4000-8000-0000000000d2' });

    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    expect(register.mock.calls[0]![0]).toMatchObject({
      operationId: '88000000-0000-4000-8000-0000000000a3',
      replaces: CANDIDATE
    });
    expect(typeof make.mock.calls[0]![0].seed).toBe('string');
  });

  it('a cancel stops the video being made and puts it back at the preparation', async () => {
    make.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))
        )
    );
    const register = vi.spyOn(catalogReinsertApi, 'register');
    queue.enqueue([ask(VIDEO_A)], folders);
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    queue.cancel(VIDEO_A);
    await vi.waitFor(() => expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(register).not.toHaveBeenCalled();
  });

  it('a failed version stays in the queue as failed, with its error', async () => {
    const error = new Error('no_inserts');
    make.mockRejectedValue(error);
    queue.enqueue([ask(VIDEO_A)], folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    expect(queue.snapshot().jobs.get(VIDEO_A)?.error).toBe(error);
  });
});

describe('deciding', () => {
  it('«Replace» accepts, clears the preview addresses, waits for applied and asks the round once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const catalogs: CatalogReinsertVideo['catalogs'] = [
      { catalogId: CATALOG_1, lane: 'round', blocker: null },
      { catalogId: CATALOG_2, lane: 'publication', blocker: null }
    ];
    const read = vi
      .spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'ready' }, catalogs)])
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'accepted', copyReady: false }, catalogs)])
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'accepted', copyReady: true }, catalogs)])
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'accepted', copyReady: true }, catalogs)])
      .mockResolvedValue([video(VIDEO_A, { state: 'applied', copyReady: true }, catalogs)]);
    const accept = vi.spyOn(catalogReinsertApi, 'accept').mockResolvedValue({
      state: 'accepted',
      lanes: [
        { catalogId: CATALOG_1, lane: 'round' },
        { catalogId: CATALOG_2, lane: 'publication' }
      ]
    });
    const request = vi
      .spyOn(teamApi, 'requestCatalogUpdateCommand')
      .mockImplementation(async (_team, _actor, input) => receipt(input.catalogIds, true));

    await queue.refresh([VIDEO_A]);
    await queue.accept(VIDEO_A, 'a — before replacement.mp4');
    expect(accept).toHaveBeenCalledWith({
      teamId: TEAM,
      candidateId: CANDIDATE,
      previousName: 'a — before replacement.mp4'
    });
    expect(clearPreview).toHaveBeenCalledTimes(1);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate?.state).toBe('accepted');
    expect(request).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(request).toHaveBeenCalledTimes(1);
    // Only the catalog of the `round` lane; the publication lane waits by itself. Each try is a
    // command of its own.
    expect(request).toHaveBeenCalledWith(TEAM, ACTOR, {
      commandId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      catalogIds: [CATALOG_1]
    });
    expect(request.mock.calls[0]![2].commandId).not.toBe(CANDIDATE);
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate?.state).toBe('applied');
    expect(request).toHaveBeenCalledTimes(1);
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 3);
    // Applied: nothing left to wait for, nothing more is asked.
    expect(read.mock.calls.length).toBe(reads);
  });

  it('a catalog of the publication lane alone asks for nothing', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([
      video(VIDEO_A, { state: 'accepted', copyReady: true }, [
        { catalogId: CATALOG_2, lane: 'publication', blocker: null }
      ])
    ]);
    const request = vi.spyOn(teamApi, 'requestCatalogUpdateCommand');
    await queue.refresh([VIDEO_A]);
    expect(request).not.toHaveBeenCalled();
  });

  it('a blocked «Replace» changes nothing and keeps who waits for what', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    vi.spyOn(catalogReinsertApi, 'accept').mockResolvedValue({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_1, blocker: 'updating' }]
    });
    await queue.refresh([VIDEO_A]);
    await queue.accept(VIDEO_A, 'a — before replacement.mp4');
    expect(queue.snapshot().blocked.get(VIDEO_A)).toEqual([
      { catalogId: CATALOG_1, blocker: 'updating' }
    ]);
    expect(clearPreview).not.toHaveBeenCalled();
  });

  it('a refusal of the space is kept for the window', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    const refusal = new TeamApiError('SOURCE_CHANGED', false);
    vi.spyOn(catalogReinsertApi, 'accept').mockRejectedValue(refusal);
    await queue.refresh([VIDEO_A]);
    await queue.accept(VIDEO_A, 'a — before replacement.mp4');
    expect(queue.snapshot().decisionErrors.get(VIDEO_A)).toBe(refusal);
    expect(queue.snapshot().deciding.has(VIDEO_A)).toBe(false);
  });

  it('«Decline» closes the candidate', async () => {
    vi.spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'ready' })])
      .mockResolvedValue([video(VIDEO_A, null)]);
    const decline = vi
      .spyOn(catalogReinsertApi, 'decline')
      .mockResolvedValue({ state: 'declined' });
    await queue.refresh([VIDEO_A]);
    await queue.decline(VIDEO_A);
    expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate).toBeNull();
  });
});

describe('review fixes', () => {
  const accepted = (copyReady = true) =>
    video(VIDEO_A, { state: 'accepted', copyReady }, [
      { catalogId: CATALOG_1, lane: 'round', blocker: null }
    ]);

  it('C4: a round not taken (already pending, no app) is asked again with a new command', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([accepted()]);
    const request = vi
      .spyOn(teamApi, 'requestCatalogUpdateCommand')
      .mockResolvedValueOnce(receipt([CATALOG_1], false))
      .mockRejectedValueOnce(new TeamApiError('AGENT_REQUIRED', false))
      .mockImplementation(async () => receipt([CATALOG_1], true));
    await queue.refresh([VIDEO_A]);
    expect(request).toHaveBeenCalledTimes(1);
    for (let at = 0; at < 8; at += 1) await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    expect(request).toHaveBeenCalledTimes(3);
    const commands = new Set(request.mock.calls.map(call => call[2].commandId));
    expect(commands.size).toBe(3);
    // Taken: not asked again.
    for (let at = 0; at < 4; at += 1) await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('C8: the candidate is registered as soon as the run opens, before the file is made', async () => {
    const file = deferred<ReturnType<typeof made>>();
    make.mockImplementation((input: { onStarted?: (id: string) => void }) => {
      input.onStarted?.('88000000-0000-4000-8000-0000000000a1');
      return file.promise;
    });
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: CANDIDATE });
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);
    queue.enqueue([{ ...ask(VIDEO_A), expectedPrice: 2 }], folders);
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    expect(make.mock.calls[0]![0]).toMatchObject({ expectedPrice: 2 });
    expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('making');
    file.resolve(made('88000000-0000-4000-8000-0000000000a1'));
    await vi.waitFor(() => expect(queue.snapshot().jobs.size).toBe(0));
    // Registered once: the end of the run asks nothing new.
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('C8: a lost answer of register is asked again; a refusal stops the run and fails the video', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockRejectedValueOnce(new Error('network'))
      .mockRejectedValue(new TeamApiError('WRONG_STATE', false));
    make.mockImplementation(
      (input: { onStarted?: (id: string) => void; signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal.addEventListener('abort', () =>
            reject(new DOMException('stopped', 'AbortError'))
          );
          input.onStarted?.('88000000-0000-4000-8000-0000000000a1');
        })
    );
    queue.enqueue([ask(VIDEO_A)], folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'), {
      timeout: 5_000
    });
    expect(register).toHaveBeenCalledTimes(2);
    expect(teamErrorCode(queue.snapshot().jobs.get(VIDEO_A)?.error)).toBe('WRONG_STATE');
  });

  it('C8: a made «Make again» the server refuses is not left beside the video', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    make.mockResolvedValue(made('88000000-0000-4000-8000-0000000000a3'));
    vi.spyOn(catalogReinsertApi, 'register').mockRejectedValue(
      new TeamApiError('SOURCE_CHANGED', false)
    );
    const trash = vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    // «Make again» registers at the end: the candidate it replaces stays until then.
    // The run is only written down on this device: nothing is registered before the end.
    expect(typeof make.mock.calls[0]![0].onStarted).toBe('function');
    expect(trash).toHaveBeenCalledWith(TEAM, [RESULT]);
    // Put away, the video is back at its ready candidate.
    queue.dismiss(VIDEO_A);
    expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate?.state).toBe('ready');
  });

  it('C9: a failed try is made again at the price agreed to now', async () => {
    make.mockRejectedValueOnce(new Error('render')).mockReturnValue(new Promise(() => undefined));
    queue.enqueue([{ ...ask(VIDEO_A), expectedPrice: 2 }], folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    queue.retry(VIDEO_A, 3);
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(2));
    expect(make.mock.calls[1]![0]).toMatchObject({ expectedPrice: 3 });
  });

  it('C9: a refusal of «Replace» gives way to what the server says next', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    vi.spyOn(catalogReinsertApi, 'accept').mockResolvedValue({
      state: 'blocked',
      blockers: [{ catalogId: CATALOG_1, blocker: 'updating' }]
    });
    await queue.refresh([VIDEO_A]);
    await queue.accept(VIDEO_A, 'a — before replacement.mp4');
    expect(queue.snapshot().blocked.has(VIDEO_A)).toBe(true);
    await queue.refresh([VIDEO_A]);
    expect(queue.snapshot().blocked.has(VIDEO_A)).toBe(false);
  });

  it('asks again about a video that waits, until nothing holds it (note I, 2026-12-22)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const free = { ...accepted(false), candidate: null };
    const read = vi
      .spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([{ ...free, blocker: 'creating' }])
      .mockResolvedValue([free]);
    await queue.refresh([VIDEO_A]);
    expect(queue.snapshot().videos.get(VIDEO_A)?.blocker).toBe('creating');
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(queue.snapshot().videos.get(VIDEO_A)?.blocker).toBeNull();
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 3);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('C9: the poll slows down to its most, waits while the page is hidden, and stops after a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(teamApi, 'requestCatalogUpdateCommand').mockImplementation(async (_t, _a, input) =>
      receipt(input.catalogIds, true)
    );
    const read = vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([accepted(false)]);
    await queue.refresh([VIDEO_A]);
    const at = () => read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(at()).toBe(2);
    // The next one waits longer than the first.
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(at()).toBe(2);
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(at()).toBe(3);

    // Hidden: nothing is asked; seen again: asked.
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 2);
    const hidden = at();
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 2);
    expect(at()).toBe(hidden);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS);
    expect(at()).toBeGreaterThan(hidden);

    // Past the watch, the server is left to finish by itself.
    await vi.advanceTimersByTimeAsync(REINSERT_WATCH_MS);
    const stopped = at();
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 4);
    expect(at()).toBe(stopped);
    // The window opened again reads, and watches anew.
    await queue.refresh([VIDEO_A]);
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(at()).toBe(stopped + 2);
  });

  it('C10: at rest (manager closed) nothing is asked, and the work under way goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const read = vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([accepted(false)]);
    await queue.refresh([VIDEO_A]);
    queue.rest();
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MAX_MS * 4);
    expect(read.mock.calls.length).toBe(reads);

    const running = new Promise(() => undefined);
    make.mockReturnValue(running);
    queue.enqueue([ask(VIDEO_B)], folders);
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    queue.rest();
    const signal = make.mock.calls[0]![0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(queue.snapshot().jobs.get(VIDEO_B)?.phase).toBe('making');
  });
});

const NOTES = 'soty.catalog-reinsert.remakes.v1';
const RUN = '88000000-0000-4000-8000-0000000000b1';
const NEW_CANDIDATE = '88000000-0000-4000-8000-0000000000d2';

const note = (over: Record<string, unknown> = {}) => ({
  actor: ACTOR,
  team: TEAM,
  videoId: VIDEO_A,
  videoName: 'a.mp4',
  catalogId: CATALOG_1,
  operationId: RUN,
  replaces: CANDIDATE,
  at: Date.now(),
  ...over
});
const writeNotes = (...notes: Record<string, unknown>[]) =>
  localStorage.setItem(NOTES, JSON.stringify(notes));
const notesLeft = () =>
  JSON.parse(localStorage.getItem(NOTES) ?? '[]') as { operationId: string }[];
const operation = (state: string, over: Record<string, unknown> = {}) =>
  ({
    id: RUN,
    state,
    stage: 'processing',
    progress: 50,
    resultMaterialId: state === 'succeeded' ? RESULT : null,
    ...over
  }) as Awaited<ReturnType<typeof teamApi.getOperation>>;
const reopen = () => {
  const reopened = new ReinsertQueue(TEAM);
  extra.push(reopened);
  return reopened;
};

describe('«Make again» across a reload of the page', () => {
  /** A «Make again» whose run opens and then ends as `end` says. */
  async function remakeWith(end: (input: { signal: AbortSignal }) => Promise<unknown>) {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    const seen: (string | null)[] = [];
    make.mockImplementation((input: { onStarted?: (id: string) => void; signal: AbortSignal }) => {
      input.onStarted?.(RUN);
      seen.push(localStorage.getItem(NOTES));
      return end(input);
    });
    queue.remake(ask(VIDEO_A), folders);
    return seen;
  }

  it('writes the run down when it opens, and no longer when the file is registered', async () => {
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: NEW_CANDIDATE });
    const seen = await remakeWith(async () => made(RUN));
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(JSON.parse(seen[0]!)).toEqual([
      expect.objectContaining({
        actor: ACTOR,
        team: TEAM,
        videoId: VIDEO_A,
        catalogId: CATALOG_1,
        operationId: RUN,
        replaces: CANDIDATE
      })
    ]);
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('does not write a first making down: its candidate is registered at once', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);
    vi.spyOn(catalogReinsertApi, 'register').mockResolvedValue({ candidateId: CANDIDATE });
    make.mockImplementation((input: { onStarted?: (id: string) => void }) => {
      input.onStarted?.(RUN);
      expect(localStorage.getItem(NOTES)).toBeNull();
      return Promise.resolve(made(RUN));
    });
    queue.enqueue([ask(VIDEO_A)], folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.size).toBe(0));
  });

  it('takes the note away when the server refuses the file', async () => {
    vi.spyOn(catalogReinsertApi, 'register').mockRejectedValue(
      new TeamApiError('SOURCE_CHANGED', false)
    );
    vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    const seen = await remakeWith(async () => made(RUN));
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    expect(seen[0]).not.toBeNull();
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('takes the note away when the person stops it', async () => {
    const seen = await remakeWith(
      ({ signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))
        )
    );
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    expect(notesLeft()).toHaveLength(1);
    queue.cancel(VIDEO_A);
    await vi.waitFor(() => expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false));
    await vi.waitFor(() => expect(localStorage.getItem(NOTES)).toBeNull());
    expect(seen[0]).not.toBeNull();
  });

  it('takes the note away when the render fails', async () => {
    const seen = await remakeWith(async () => {
      throw new Error('render');
    });
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    expect(seen[0]).not.toBeNull();
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('the next page takes the run up, waits for it and registers it in place of the old candidate', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    writeNotes(note());
    vi.spyOn(teamApi, 'getOperation')
      .mockResolvedValueOnce(operation('running'))
      .mockResolvedValue(operation('succeeded'));
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: NEW_CANDIDATE });
    const read = vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);

    const next = reopen();
    expect(next.snapshot().jobs.get(VIDEO_A)).toMatchObject({
      phase: 'making',
      resumed: RUN,
      replaces: CANDIDATE,
      catalogId: CATALOG_1,
      videoName: 'a.mp4'
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(teamApi.getOperation).toHaveBeenCalledWith(TEAM, RUN);
    expect(register).not.toHaveBeenCalled();
    expect(next.snapshot().jobs.has(VIDEO_A)).toBe(true);

    await vi.advanceTimersByTimeAsync(REINSERT_POLL_MS);
    expect(register).toHaveBeenCalledWith({
      teamId: TEAM,
      videoMaterialId: VIDEO_A,
      catalogId: CATALOG_1,
      operationId: RUN,
      replaces: CANDIDATE
    });
    expect(next.snapshot().jobs.has(VIDEO_A)).toBe(false);
    expect(localStorage.getItem(NOTES)).toBeNull();
    expect(read).toHaveBeenCalledWith(TEAM, [VIDEO_A]);
  });

  it('puts the file in the trash when it ended but the space will not take it', async () => {
    writeNotes(note());
    vi.spyOn(teamApi, 'getOperation').mockResolvedValue(operation('succeeded'));
    vi.spyOn(catalogReinsertApi, 'register').mockRejectedValue(
      new TeamApiError('SOURCE_CHANGED', false)
    );
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);
    const trash = vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    const next = reopen();
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith(TEAM, [RESULT]));
    await vi.waitFor(() => expect(next.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('lets a failed or stopped run go: nothing is registered, the old candidate stands', async () => {
    for (const state of ['failed', 'canceled']) {
      writeNotes(note());
      vi.spyOn(teamApi, 'getOperation').mockResolvedValue(operation(state));
      const register = vi.spyOn(catalogReinsertApi, 'register');
      const next = reopen();
      await vi.waitFor(() => expect(next.snapshot().jobs.has(VIDEO_A)).toBe(false));
      expect(register).not.toHaveBeenCalled();
      expect(localStorage.getItem(NOTES)).toBeNull();
      vi.restoreAllMocks();
    }
  });

  it('lets a run go that the space no longer knows', async () => {
    writeNotes(note());
    vi.spyOn(teamApi, 'getOperation').mockRejectedValue(new TeamApiError('NOT_FOUND', false));
    const register = vi.spyOn(catalogReinsertApi, 'register');
    const next = reopen();
    await vi.waitFor(() => expect(next.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(register).not.toHaveBeenCalled();
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('a stop of the resumed video ends the run in the app and in the space', async () => {
    writeNotes(note());
    vi.spyOn(teamApi, 'getOperation').mockResolvedValue(operation('running'));
    const cancelOperation = vi
      .spyOn(teamApi, 'cancelOperation')
      .mockResolvedValue(undefined as never);
    cancelAgent.mockResolvedValue(true);
    const register = vi.spyOn(catalogReinsertApi, 'register');
    const next = reopen();
    await vi.waitFor(() => expect(teamApi.getOperation).toHaveBeenCalled());
    next.cancel(VIDEO_A);
    expect(cancelAgent).toHaveBeenCalledWith(RUN);
    expect(cancelOperation).toHaveBeenCalledWith(TEAM, RUN);
    expect(next.snapshot().jobs.has(VIDEO_A)).toBe(false);
    expect(localStorage.getItem(NOTES)).toBeNull();
    expect(register).not.toHaveBeenCalled();
  });

  it('takes up nothing of another person, another space or an old note', async () => {
    const getOperation = vi.spyOn(teamApi, 'getOperation').mockResolvedValue(operation('running'));
    writeNotes(
      note({ actor: 'someone-else' }),
      note({ team: 'another-space', operationId: 'run-2' }),
      note({ at: Date.now() - REINSERT_REMAKE_NOTE_MS - 1_000, operationId: 'run-3' })
    );
    const next = reopen();
    expect(next.snapshot().jobs.size).toBe(0);
    expect(getOperation).not.toHaveBeenCalled();
  });

  it('takes up nothing when nobody is signed in, and nothing from a storage that is not ours', () => {
    localStorage.setItem(NOTES, '{not json');
    expect(reopen().snapshot().jobs.size).toBe(0);
    writeNotes(note());
    setPrivateCacheScope(null, 'owner');
    expect(reopen().snapshot().jobs.size).toBe(0);
  });

  it('the queue ending (another person, a test) lets go of the runs it waits for, and keeps the note', async () => {
    writeNotes(note());
    vi.spyOn(teamApi, 'getOperation').mockResolvedValue(operation('running'));
    const next = reopen();
    expect(next.snapshot().jobs.has(VIDEO_A)).toBe(true);
    next.dispose();
    next.rest();
    expect(notesLeft()).toHaveLength(1);
  });
});

describe('«Replace» tells whether it was taken', () => {
  it('answers true for a taken one, and false for a blocked, a refused or an unknown one', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    const accept = vi
      .spyOn(catalogReinsertApi, 'accept')
      .mockResolvedValueOnce({
        state: 'blocked',
        blockers: [{ catalogId: CATALOG_1, blocker: 'updating' }]
      })
      .mockRejectedValueOnce(new TeamApiError('SOURCE_CHANGED', false))
      .mockResolvedValue({ state: 'accepted', lanes: [] });
    expect(await queue.accept(VIDEO_A, 'a — before.mp4')).toBe(false);
    expect(await queue.accept(VIDEO_A, 'a — before.mp4')).toBe(false);
    expect(await queue.accept(VIDEO_A, 'a — before.mp4')).toBe(true);
    expect(accept).toHaveBeenCalledTimes(3);
    expect(await queue.accept(VIDEO_B, 'b — before.mp4')).toBe(false);
  });
});

describe('the ways back', () => {
  const RUN = '88000000-0000-4000-8000-0000000000a1';
  const NAME = 'a — inserts.mp4';
  const applied = (): CatalogReinsertVideo => ({
    ...video(VIDEO_A, { state: 'applied' }),
    undo: { candidateId: CANDIDATE, acceptedAt: '2026-12-20T10:00:00.000Z' }
  });

  it('a video no work of this page makes: «Cancel» stops the app and closes the candidate', async () => {
    vi.spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'making', resultMaterialId: null })])
      .mockResolvedValue([video(VIDEO_A, null)]);
    const decline = vi
      .spyOn(catalogReinsertApi, 'decline')
      .mockResolvedValue({ state: 'declined' });
    cancelAgent.mockRejectedValue(new Error('no app here'));
    await queue.refresh([VIDEO_A]);
    queue.cancel(VIDEO_A);
    await vi.waitFor(() => expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE));
    expect(cancelAgent).toHaveBeenCalledWith(RUN);
    await vi.waitFor(() =>
      expect(queue.snapshot().videos.get(VIDEO_A)?.candidate ?? null).toBeNull()
    );
  });

  it('a video that waits for a decision is not stopped by «Cancel»', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    const decline = vi.spyOn(catalogReinsertApi, 'decline');
    await queue.refresh([VIDEO_A]);
    queue.cancel(VIDEO_A);
    await Promise.resolve();
    expect(decline).not.toHaveBeenCalled();
  });

  it('a stop after the run was registered closes its candidate, even when registering ends later', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([]);
    const registered = deferred<{ candidateId: string }>();
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockImplementation(() => registered.promise);
    const decline = vi
      .spyOn(catalogReinsertApi, 'decline')
      .mockResolvedValue({ state: 'declined' });
    make.mockImplementation(
      (input: { onStarted?: (id: string) => void; signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal.addEventListener('abort', () =>
            reject(new DOMException('stopped', 'AbortError'))
          );
          input.onStarted?.(RUN);
        })
    );
    queue.enqueue([ask(VIDEO_A)], folders);
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    queue.cancel(VIDEO_A);
    await vi.waitFor(() => expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(decline).not.toHaveBeenCalled();
    registered.resolve({ candidateId: CANDIDATE });
    await vi.waitFor(() => expect(decline).toHaveBeenCalledWith(TEAM, CANDIDATE));
    expect(decline).toHaveBeenCalledTimes(1);
  });

  it('a «Make again» stopped at its last step: the new file goes to the trash, the old version stays', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    const last = deferred<ReturnType<typeof made>>();
    make.mockReturnValue(last.promise);
    const register = vi.spyOn(catalogReinsertApi, 'register');
    const decline = vi.spyOn(catalogReinsertApi, 'decline');
    const trash = vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    queue.cancel(VIDEO_A);
    // Seen at once, before the work has ended.
    expect(queue.snapshot().jobs.get(VIDEO_A)).toMatchObject({ phase: 'making', stopping: true });
    // The file was made all the same.
    last.resolve(made(RUN));
    await vi.waitFor(() => expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false));
    expect(trash).toHaveBeenCalledWith(TEAM, [RESULT]);
    expect(register).not.toHaveBeenCalled();
    expect(decline).not.toHaveBeenCalled();
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate?.state).toBe('ready');
  });

  it('a «Make again» tried once more replaces its version only while that version still stands', async () => {
    const read = vi
      .spyOn(catalogReinsertApi, 'read')
      .mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    make.mockRejectedValueOnce(new Error('offline'));
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockResolvedValue({ candidateId: CANDIDATE });
    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(queue.snapshot().jobs.get(VIDEO_A)?.phase).toBe('failed'));
    // Declined meanwhile in another tab.
    read.mockResolvedValue([video(VIDEO_A, null)]);
    make.mockResolvedValue(made(RUN));
    queue.retry(VIDEO_A);
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    expect(register.mock.calls[0]![0].replaces ?? null).toBeNull();
  });

  it('a stop between two tries of registering is the last of them: the old version stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    make.mockResolvedValue(made(RUN));
    const register = vi
      .spyOn(catalogReinsertApi, 'register')
      .mockRejectedValue(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
    const trash = vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    queue.cancel(VIDEO_A);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(register).toHaveBeenCalledTimes(1);
    // The person's own stop is not a failure, and the file nobody took is put away.
    expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false);
    expect(trash).toHaveBeenCalledWith(TEAM, [RESULT]);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate?.state).toBe('ready');
  });

  it('a «Make again» stopped as its file was being saved: the run is asked for the file', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([video(VIDEO_A, { state: 'ready' })]);
    await queue.refresh([VIDEO_A]);
    make.mockImplementation(
      (input: { onStarted?: (id: string) => void; signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal.addEventListener('abort', () =>
            reject(new DOMException('stopped', 'AbortError'))
          );
          input.onStarted?.(RUN);
        })
    );
    const register = vi.spyOn(catalogReinsertApi, 'register');
    const getOperation = vi
      .spyOn(teamApi, 'getOperation')
      .mockResolvedValue({ id: RUN, resultMaterialId: RESULT } as never);
    const trash = vi.spyOn(teamApi, 'trashMaterials').mockResolvedValue(undefined);
    queue.remake(ask(VIDEO_A), folders);
    await vi.waitFor(() => expect(localStorage.length).toBeGreaterThan(0));
    queue.cancel(VIDEO_A);
    await vi.waitFor(() => expect(trash).toHaveBeenCalledWith(TEAM, [RESULT]));
    expect(getOperation).toHaveBeenCalledWith(TEAM, RUN);
    expect(register).not.toHaveBeenCalled();
    expect(queue.snapshot().jobs.has(VIDEO_A)).toBe(false);
  });

  it('a decision is under way until the server’s state is read, not until its answer', async () => {
    const after = deferred<CatalogReinsertVideo[]>();
    const read = vi
      .spyOn(catalogReinsertApi, 'read')
      .mockResolvedValueOnce([video(VIDEO_A, { state: 'ready' })])
      .mockReturnValueOnce(after.promise);
    vi.spyOn(catalogReinsertApi, 'decline').mockResolvedValue({ state: 'declined' });
    await queue.refresh([VIDEO_A]);
    const done = queue.decline(VIDEO_A);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(queue.snapshot().deciding.get(VIDEO_A)).toBe('decline');
    after.resolve([video(VIDEO_A, null)]);
    await done;
    expect(queue.snapshot().deciding.has(VIDEO_A)).toBe(false);
    expect(queue.snapshot().videos.get(VIDEO_A)?.candidate).toBeNull();
  });

  it('«Back as it was» goes back once, and drops the stale preview addresses', async () => {
    vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([applied()]);
    await queue.refresh([VIDEO_A]);
    const answer = deferred<{ state: 'accepted'; lanes: [] }>();
    const undo = vi.spyOn(catalogReinsertApi, 'undo').mockImplementation(() => answer.promise);
    clearPreview.mockClear();
    const first = queue.undo(VIDEO_A, NAME);
    expect(queue.snapshot().deciding.has(VIDEO_A)).toBe(true);
    // A second press while the first is on its way asks nothing.
    await expect(queue.undo(VIDEO_A, NAME)).resolves.toEqual({ state: 'failed' });
    answer.resolve({ state: 'accepted', lanes: [] });
    await expect(first).resolves.toEqual({ state: 'done' });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith(TEAM, CANDIDATE, NAME);
    expect(clearPreview).toHaveBeenCalled();
    expect(queue.snapshot().deciding.has(VIDEO_A)).toBe(false);
  });

  it('«Back as it was» blocked keeps who holds what; refused keeps the error; without one, nothing', async () => {
    const read = vi.spyOn(catalogReinsertApi, 'read').mockResolvedValue([applied()]);
    await queue.refresh([VIDEO_A]);
    const blockers = [{ catalogId: CATALOG_1, blocker: 'updating' as const }];
    const undo = vi
      .spyOn(catalogReinsertApi, 'undo')
      .mockResolvedValueOnce({ state: 'blocked', blockers })
      .mockRejectedValueOnce(new TeamApiError('NOT_FOUND', false));
    clearPreview.mockClear();
    await expect(queue.undo(VIDEO_A, NAME)).resolves.toEqual({
      state: 'blocked',
      blocker: 'updating'
    });
    expect(queue.snapshot().blocked.get(VIDEO_A)).toEqual(blockers);
    await expect(queue.undo(VIDEO_A, NAME)).resolves.toEqual({ state: 'failed' });
    expect(teamErrorCode(queue.snapshot().decisionErrors.get(VIDEO_A))).toBe('NOT_FOUND');
    expect(clearPreview).not.toHaveBeenCalled();

    read.mockResolvedValue([{ ...applied(), undo: null }]);
    await queue.refresh([VIDEO_A]);
    await expect(queue.undo(VIDEO_A, NAME)).resolves.toEqual({ state: 'failed' });
    expect(undo).toHaveBeenCalledTimes(2);
  });
});
