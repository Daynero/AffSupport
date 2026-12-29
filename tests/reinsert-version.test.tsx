// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REINSERT_PROMPT_VERSION,
  reinsertFindPrice,
  type FoundInserts,
  type InsertsRunOptions
} from '@video-compressor/shared';
import type { ReinsertAsking, ReinsertScanHandlers } from '../apps/web/src/inserts/api';
import { translate } from '../apps/web/src/i18n';
import { INITIAL_SETUP, readJournal, type InsertsRoot } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { renderRunOf } from '../apps/web/src/inserts/render';
import {
  makeReinsertVersion,
  reinsertVersionFailure,
  reinsertVersionPrice,
  ReinsertVersionError,
  type ReinsertVersionInput,
  type ReinsertVersionStage
} from '../apps/web/src/inserts/reinsertVersion';
import { useFreeChanges } from '../apps/web/src/inserts/useFreeChanges';
import { findInserts } from '../apps/web/src/inserts/reinsert/find';
import {
  foundKnown,
  recalledFound,
  rememberFound,
  resetFoundMemory
} from '../apps/web/src/inserts/reinsert/foundMemory';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';
import { paidJobKey } from '../apps/web/src/studio/ai/paidStep';
import { privateCacheActor, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/*
 * The new version of a finished video made without the editor (088), with the Soty app, the
 * space and the paid step played by stand-ins: the whole way to the file, every named failure, a
 * stop at every step, a search that is not paid twice, and a run the same as the editor's.
 */

const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  scan: vi.fn(),
  invoke: vi.fn(),
  download: vi.fn(),
  folder: vi.fn(),
  start: vi.fn(),
  handOver: vi.fn(),
  operation: vi.fn(),
  cancelOperation: vi.fn(),
  cancelAgent: vi.fn(),
  spaceRoot: vi.fn()
}));

vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  request: (...args: unknown[]) => mocks.health(...args),
  startTeamAgentProcess: (...args: unknown[]) => mocks.handOver(...args),
  cancelTeamAgentProcess: (...args: unknown[]) => mocks.cancelAgent(...args)
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: async () => ({ url: 'https://files/x', facts: { contentId: 'c1' } })
}));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return {
    ...real,
    invokeTeamFunction: (...args: unknown[]) => mocks.invoke(...args),
    teamApi: {
      ...real.teamApi,
      requestDownload: (...args: unknown[]) => mocks.download(...args),
      startProcess: (...args: unknown[]) => mocks.start(...args),
      getOperation: (...args: unknown[]) => mocks.operation(...args),
      cancelOperation: (...args: unknown[]) => mocks.cancelOperation(...args),
      spaceRoot: (...args: unknown[]) => mocks.spaceRoot(...args)
    }
  };
});
vi.mock('../apps/web/src/inserts/api', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/api')>()),
  scanReinsert: (...args: unknown[]) => mocks.scan(...args)
}));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  loadLibraryFolder: (...args: unknown[]) => mocks.folder(...args)
}));

const SPACE = 'space';
const SCOPE = JSON.stringify([privateCacheActor(), SPACE]);
const NOW = 1_766_000_000_000;

const FOUND: FoundInserts = {
  version: 2,
  grid: { fps: 30, frames: 1800, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 420 },
    { start: 900, end: 1020 }
  ],
  captions: null,
  carry: 'none',
  doubtful: [1]
};
const ASKING: ReinsertAsking = {
  grid: FOUND.grid,
  durationMs: 60_000,
  frames: [
    { n: 0, jpeg: 'AAAA' },
    { n: 1, jpeg: 'BBBB' }
  ],
  captions: 'none'
};
const LABELS = [
  { n: 0, kind: 'main' },
  { n: 1, kind: 'insert' }
];

const fact = (key: string, durationMs = 20_000): ClipFacts => ({
  key,
  contentId: key,
  name: `${key}.mp4`,
  folder: 'Money',
  durationMs,
  width: 1080,
  height: 1920
});
const CLIPS = Array.from({ length: 8 }, (_, at) => fact(`clip${at}`, 6_000 + at * 1_500));

const FOLDERS: InsertsRoot[] = [
  {
    id: 'money',
    name: 'Money',
    capped: false,
    groups: [{ id: 'money', path: ['Money'], clips: CLIPS.length, description: '', off: false }]
  }
];

const GRANT = {
  ticket: 'ticket-0123456789abcdef',
  purpose: 'download_range',
  expiresAt: '2030-01-01T00:00:00.000Z',
  maxRangeBytes: 1024,
  maxUses: 10
};

function input(over: Partial<ReinsertVersionInput> = {}): ReinsertVersionInput {
  return {
    teamId: SPACE,
    video: { id: 'video', name: 'TR 7.mp4' },
    folders: FOLDERS,
    destinationFolderId: 'folder-1',
    outputName: 'TR 7 — inserts.mp4',
    signal: new AbortController().signal,
    onStage: vi.fn(),
    ...over
  };
}

/** A program that reports, asks once, and answers with the places. */
function program(found: FoundInserts = FOUND) {
  mocks.scan.mockImplementation(
    async (_input: unknown, handlers: ReinsertScanHandlers, signal: AbortSignal) => {
      handlers.onProgress('looking', 40);
      await handlers.ask(ASKING, () => Promise.resolve());
      signal.throwIfAborted();
      return found;
    }
  );
}

/** A server that charges for the same pictures once, whatever the key, and gives what it kept. */
const paidKeys: string[] = [];
function server() {
  const kept = new Set<string>();
  mocks.invoke.mockImplementation(
    async (_fn: string, body: { jobKey: string; frames: unknown }) => {
      paidKeys.push(body.jobKey);
      const about = JSON.stringify(body.frames);
      const reused = kept.has(about);
      kept.add(about);
      return {
        labels: LABELS,
        presenter: 'a woman',
        price: reused ? 0 : reinsertFindPrice(ASKING.durationMs),
        reused
      };
    }
  );
}

/** The prices the server was asked at. */
const askedAt = () => mocks.invoke.mock.calls.map(([, body]) => body.expectedPrice);

/** What was handed to the app to render, last. */
const handedRun = (): InsertsRunOptions =>
  (mocks.handOver.mock.calls.at(-1)![0] as { options: InsertsRunOptions }).options;

/** A promise that never settles by itself, and rejects when `signal` stops. */
const untilStopped = (signal: AbortSignal) =>
  new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason ?? new Error('ABORTED')))
  );

async function failureOf(promise: Promise<unknown>): Promise<ReinsertVersionError> {
  const caught = await promise.then(
    () => null,
    (error: unknown) => error
  );
  expect(caught).toBeInstanceOf(ReinsertVersionError);
  return caught as ReinsertVersionError;
}

beforeEach(() => {
  localStorage.clear();
  resetFoundMemory();
  paidKeys.length = 0;
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  mocks.health.mockResolvedValue({
    toolContracts: { inserts: 99, reinsert: 99, teamWorkspace: 99, transcription: 9 }
  });
  program();
  server();
  mocks.download.mockImplementation(async (_team: string, key: string) => ({
    kind: 'agent',
    transferUrl: `http://t/${key}`,
    grant: GRANT
  }));
  mocks.folder.mockResolvedValue({ clips: CLIPS, truncated: false, unreadable: 0 });
  mocks.start.mockResolvedValue({
    operationId: 'op-1',
    state: 'pending',
    sourceGrant: GRANT,
    finalizeGrant: GRANT,
    agentContractVersion: 1
  });
  mocks.handOver.mockResolvedValue({
    operationId: 'op-1',
    state: 'succeeded',
    materialId: 'new-file',
    reused: false
  });
  mocks.operation.mockResolvedValue({ state: 'running', stage: 'processing', progress: 50 });
  mocks.cancelOperation.mockResolvedValue({});
  mocks.cancelAgent.mockResolvedValue(true);
  mocks.spaceRoot.mockResolvedValue('root-id');
});
afterEach(() => {
  setPrivateCacheScope(null, 'owner');
  resetFoundMemory();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('a new version of a finished video, made without the editor', () => {
  it('finds the inserts, fills the places, renders the file and answers it', async () => {
    const stages: ReinsertVersionStage[] = [];
    const made = await makeReinsertVersion(input({ onStage: stage => stages.push(stage) }));

    expect(made).toEqual({
      operationId: 'op-1',
      materialId: 'new-file',
      places: 3,
      doubtful: 1,
      price: reinsertFindPrice(ASKING.durationMs),
      reused: false
    });
    // The search: the paid step about this video, with this prompt.
    const [fn, body] = mocks.invoke.mock.calls[0]!;
    expect(fn).toBe('reinsert-find');
    expect(body).toMatchObject({ durationMs: 60_000, frames: ASKING.frames });
    // The run: from the video, into the folder, under the name asked for.
    expect(mocks.start.mock.calls[0]![0]).toMatchObject({
      teamId: SPACE,
      materialId: 'video',
      toolId: 'inserts',
      destinationFolderId: 'folder-1',
      outputName: 'TR 7 — inserts.mp4',
      conflictMode: 'keep_both',
      optionsSummary: { variation: 1 },
      toolContractVersion: 99
    });
    expect(mocks.handOver.mock.calls[0]![0]).toMatchObject({
      operationId: 'op-1',
      toolId: 'inserts'
    });
    const run = handedRun();
    expect(run.reinsert).toEqual({ fps: 30, captions: null });
    expect(run.crf).toBe(18);
    expect(run.captionsId).toBeNull();
    expect(run.hook).toBeNull();
    expect(run.music).toBeNull();
    // Every place has clips, each as long as its place.
    expect(run.placements.length).toBeGreaterThanOrEqual(FOUND.slots.length);
    // The steps in order, for the bar.
    const steps = stages.map(stage => stage.step);
    expect(steps[0]).toBe('finding');
    expect(steps.indexOf('clips')).toBeGreaterThan(steps.lastIndexOf('finding'));
    expect(steps.indexOf('rendering')).toBeGreaterThan(steps.lastIndexOf('clips'));
    expect(steps.at(-1)).toBe('saving');
    expect(stages).toContainEqual({ step: 'finding', stage: 'looking', progress: 0.4 });
    expect(stages).toContainEqual({ step: 'clips', done: 0, total: 0 });
    // The clips used are in the journal, as after the editor's export.
    expect(readJournal(SCOPE).map(use => use.key)).toEqual(
      run.placements.map(placement => placement.clipKey)
    );
  });

  it('names the file the editor’s way when no name is given, and saves into the space root', async () => {
    await makeReinsertVersion(input({ outputName: undefined, destinationFolderId: 'root' }));
    expect(mocks.start.mock.calls[0]![0]).toMatchObject({
      destinationFolderId: 'root-id',
      outputName: `TR 7 — ${translate('en', 'insertsOutputLabel')}.mp4`
    });
  });

  it('costs what the editor’s button says', () => {
    expect(reinsertVersionPrice(60_000)).toBe(reinsertFindPrice(60_000));
    expect(reinsertVersionPrice(61_000)).toBe(reinsertFindPrice(61_000));
  });
});

describe('the search is paid for once', () => {
  it('asks the same video again under the same key, whatever the seed, and is not charged', async () => {
    const first = await makeReinsertVersion(input());
    const firstRun = handedRun();
    const second = await makeReinsertVersion(input({ seed: 'another' }));
    const secondRun = handedRun();

    expect(paidKeys).toHaveLength(2);
    expect(paidKeys[1]).toBe(paidKeys[0]);
    expect(first).toMatchObject({ reused: false, price: reinsertFindPrice(60_000) });
    expect(second).toMatchObject({ reused: true, price: 0 });
    // Another seed is another choice of clips on the same places.
    const choice = (run: InsertsRunOptions) =>
      run.placements.map(placement => [placement.clipKey, placement.clipOffsetMs]);
    expect(choice(secondRun)).not.toEqual(choice(firstRun));
    expect(secondRun.placements.map(placement => [placement.startMs, placement.endMs])).toEqual(
      firstRun.placements.map(placement => [placement.startMs, placement.endMs])
    );
  });

  it('keeps the same choice for the same seed, and another for another', async () => {
    await makeReinsertVersion(input({ seed: 'one', avoid: 'none' }));
    const firstRun = handedRun();
    await makeReinsertVersion(input({ seed: 'one', avoid: 'none' }));
    expect(handedRun().placements).toEqual(firstRun.placements);
    await makeReinsertVersion(input({ seed: 'two', avoid: 'none' }));
    expect(handedRun().placements).not.toEqual(firstRun.placements);
    expect(new Set(paidKeys).size).toBe(1);
  });

  it('is not the key of an answer kept for an older prompt', async () => {
    const { reinsertFindJob } = await import('../apps/web/src/inserts/reinsert/find');
    expect(reinsertFindJob(SPACE, 'video', ASKING).about).toEqual([
      SPACE,
      privateCacheActor(),
      'video',
      REINSERT_PROMPT_VERSION
    ]);
    expect(REINSERT_PROMPT_VERSION).toBe(2);
  });

  it('is a key of each person: a colleague asking about the same video is another job', async () => {
    const { reinsertFindJob } = await import('../apps/web/src/inserts/reinsert/find');
    const before = privateCacheActor();
    try {
      setPrivateCacheScope('88000000-0000-4000-8000-0000000000a1', 'owner');
      const mine = await paidJobKey(reinsertFindJob(SPACE, 'video', ASKING));
      // «Make again» by the same person asks the same job: the server answers it for nothing.
      expect(await paidJobKey(reinsertFindJob(SPACE, 'video', ASKING))).toBe(mine);
      setPrivateCacheScope('88000000-0000-4000-8000-0000000000b2', 'editor');
      const theirs = await paidJobKey(reinsertFindJob(SPACE, 'video', ASKING));
      expect(theirs).not.toBe(mine);
    } finally {
      setPrivateCacheScope(before, 'owner');
    }
  });

  it('«Make again» by the same person is not charged again', async () => {
    setPrivateCacheScope('88000000-0000-4000-8000-0000000000a1', 'owner');
    try {
      const first = await makeReinsertVersion(input({ expectedPrice: reinsertFindPrice(60_000) }));
      const again = await makeReinsertVersion(input({ seed: crypto.randomUUID() }));
      expect(first).toMatchObject({ reused: false });
      expect(again).toMatchObject({ reused: true, price: 0 });
    } finally {
      setPrivateCacheScope(null, 'owner');
    }
  });

  it('is not asked at all when the app has the places of this video already', async () => {
    mocks.scan.mockResolvedValue(FOUND);
    const made = await makeReinsertVersion(input());
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(made).toMatchObject({ price: 0, reused: true });
  });
});

describe('the search kept on this device', () => {
  const ME = '88000000-0000-4000-8000-0000000000a1';
  const TRUE_PRICE = reinsertFindPrice(ASKING.durationMs);
  beforeEach(() => setPrivateCacheScope(ME, 'owner'));

  it('answers the same content again without reading, asking or paying', async () => {
    const ask = vi.fn();
    const signal = new AbortController().signal;
    program();
    const first = await findInserts({
      teamId: SPACE,
      videoId: 'video',
      onProgress: vi.fn(),
      ask,
      signal
    });
    expect(first).toEqual({ contentId: 'c1', found: FOUND });
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    const again = await findInserts({
      teamId: SPACE,
      videoId: 'video',
      onProgress: vi.fn(),
      ask,
      signal
    });
    expect(again).toEqual({ contentId: 'c1', found: FOUND });
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(mocks.download).toHaveBeenCalledTimes(1);
  });

  it('reads again for another content, and forgets what was kept of the old one', async () => {
    rememberFound(SPACE, 'video', 'c0', { ...FOUND, doubtful: [] });
    expect(foundKnown(SPACE, 'video')).toBe(true);
    await findInserts({
      teamId: SPACE,
      videoId: 'video',
      onProgress: vi.fn(),
      ask: async () => LABELS as never,
      signal: new AbortController().signal
    });
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    expect(recalledFound(SPACE, 'video', 'c0')).toBeNull();
    expect(recalledFound(SPACE, 'video', 'c1')).toEqual(FOUND);
  });

  it('does not keep a search that found no places, only that it was paid for', async () => {
    program({ ...FOUND, slots: [], doubtful: [] });
    await findInserts({
      teamId: SPACE,
      videoId: 'video',
      onProgress: vi.fn(),
      ask: async () => LABELS as never,
      signal: new AbortController().signal
    });
    expect(recalledFound(SPACE, 'video', 'c1')).toBeNull();
    expect(foundKnown(SPACE, 'video')).toBe(true);
  });

  it('a search that was paid for and did not end is made again at price 0', async () => {
    // The answer came, and then the disk was full.
    mocks.scan.mockImplementationOnce(async (_input: unknown, handlers: ReinsertScanHandlers) => {
      await handlers.ask(ASKING, () => Promise.resolve());
      throw new Error('INSERTS_DISK_FULL');
    });
    await failureOf(makeReinsertVersion(input({ expectedPrice: TRUE_PRICE })));
    expect(foundKnown(SPACE, 'video')).toBe(true);
    const made = await makeReinsertVersion(input({ expectedPrice: 0 }));
    expect(made).toMatchObject({ places: 3, price: 0, reused: true });
    expect(askedAt()).toEqual([TRUE_PRICE, 0]);
  });

  it('an answer that comes after a stop was paid for all the same: the next press is free', async () => {
    let answer!: (labels: never) => void;
    mocks.scan.mockImplementationOnce((_input: unknown, handlers: ReinsertScanHandlers) => {
      void handlers.ask(ASKING, () => Promise.resolve());
      return Promise.reject(new DOMException('stopped', 'AbortError'));
    });
    const search = findInserts({
      teamId: SPACE,
      videoId: 'video',
      onProgress: vi.fn(),
      ask: () => new Promise(resolve => (answer = resolve as typeof answer)),
      signal: new AbortController().signal
    });
    await expect(search).rejects.toMatchObject({ name: 'AbortError' });
    expect(foundKnown(SPACE, 'video', 'c1')).toBe(false);
    answer(LABELS as never);
    await vi.waitFor(() => expect(foundKnown(SPACE, 'video', 'c1')).toBe(true));
  });

  it('makes a version at price 0 from the kept search: no scan, no paid step', async () => {
    rememberFound(SPACE, 'video', 'c1', FOUND);
    const made = await makeReinsertVersion(input({ expectedPrice: 0 }));
    expect(made).toMatchObject({ places: 3, price: 0, reused: true, operationId: 'op-1' });
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it('keeps what a paid version found for the next one', async () => {
    await makeReinsertVersion(input({ expectedPrice: TRUE_PRICE }));
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    const again = await makeReinsertVersion(input({ expectedPrice: 0, seed: 'another' }));
    expect(again).toMatchObject({ price: 0, reused: true });
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('charges nothing when the button showed no price but nothing is kept', async () => {
    const error = await failureOf(makeReinsertVersion(input({ expectedPrice: 0 })));
    expect(error.failure).toBe('price_changed');
    // Said before anything is read; the button has the price of the length again.
    expect(error.price).toBeNull();
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(askedAt()).toEqual([]);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('charges nothing when what is kept is of another content (the video was replaced)', async () => {
    rememberFound(SPACE, 'video', 'c0', FOUND);
    const error = await failureOf(makeReinsertVersion(input({ expectedPrice: 0 })));
    expect(error.failure).toBe('price_changed');
    // Said before anything is read; the button has the price of the length again.
    expect(error.price).toBeNull();
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(askedAt()).toEqual([]);
    expect(mocks.start).not.toHaveBeenCalled();
    // The stale memory is gone: the next button shows the price.
    expect(foundKnown(SPACE, 'video')).toBe(false);
  });
});

describe('a version that cannot be made says why', () => {
  const t = (key: string) => `«${key}»`;

  it('price_changed: the app measured another length; nothing is paid', async () => {
    const agreed = reinsertFindPrice(ASKING.durationMs) + 1;
    const error = await failureOf(makeReinsertVersion(input({ expectedPrice: agreed })));
    expect(error.failure).toBe('price_changed');
    // The price for the length the app measured, for the button to show.
    expect(error.price).toBe(reinsertFindPrice(ASKING.durationMs));
    expect(reinsertVersionFailure(error, t)).toBe('«aiPriceChanged»');
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('captions_unsure: the captions would not carry over; nothing is paid or rendered', async () => {
    mocks.scan.mockImplementation(async (_input: unknown, handlers: ReinsertScanHandlers) => {
      await handlers.ask({ ...ASKING, captions: 'unsure' }, () => Promise.resolve());
      return FOUND;
    });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('captions_unsure');
    expect(reinsertVersionFailure(error, t)).toBe('«reinsertCaptionsUnsureStudio»');
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('captions_unsure: a search kept from the Studio is not made into a file either', async () => {
    mocks.scan.mockResolvedValue({ ...FOUND, carry: 'unsure' });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('captions_unsure');
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('the price agreed to is the price charged: the version is made', async () => {
    const made = await makeReinsertVersion(
      input({ expectedPrice: reinsertFindPrice(ASKING.durationMs) })
    );
    expect(made.operationId).toBe('op-1');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('says the run as soon as it is opened, before the file is made', async () => {
    const started: string[] = [];
    let handOverSeen = false;
    mocks.handOver.mockImplementation(async () => {
      handOverSeen = true;
      expect(started).toEqual(['op-1']);
      return { operationId: 'op-1', state: 'succeeded', materialId: 'new-file', reused: false };
    });
    await makeReinsertVersion(input({ onStarted: id => started.push(id) }));
    expect(handOverSeen).toBe(true);
    expect(started).toEqual(['op-1']);
  });

  it('app_offline: the app does not answer', async () => {
    mocks.health.mockRejectedValue(new Error('CONNECTION_FAILED'));
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('app_offline');
    expect(reinsertVersionFailure(error, t)).toBe('«insertsAgentNeeded»');
    expect(mocks.scan).not.toHaveBeenCalled();
  });

  it('app_old: the app cannot look for inserts', async () => {
    mocks.health.mockResolvedValue({ toolContracts: { inserts: 99, reinsert: 0 } });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('app_old');
    expect(reinsertVersionFailure(error, t)).toBe('«insertsAgentUpdate»');
  });

  it('app_old: the space hands the app no permit it can use', async () => {
    mocks.download.mockResolvedValue({ kind: 'browser' });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('app_old');
  });

  it('no_clips: no folder, or folders with nothing that plays, and nothing is paid', async () => {
    const none = await failureOf(makeReinsertVersion(input({ folders: [] })));
    expect(none.failure).toBe('no_clips');
    expect(mocks.invoke).not.toHaveBeenCalled();
    mocks.folder.mockResolvedValue({ clips: [], truncated: false, unreadable: 3 });
    const empty = await failureOf(makeReinsertVersion(input()));
    expect(empty.failure).toBe('no_clips');
    expect(reinsertVersionFailure(empty, t)).toBe('«insertsNoClips»');
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('no_inserts: the video has none', async () => {
    program({ ...FOUND, slots: [], doubtful: [] });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('no_inserts');
    expect(reinsertVersionFailure(error, t)).toBe('«reinsertNoInserts»');
    expect(mocks.folder).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('no_inserts: every place is too short to hold a clip', async () => {
    program({ ...FOUND, slots: [{ start: 30, end: 33 }], doubtful: [] });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('no_inserts');
  });

  it('no_credits: the space has not enough чарунки', async () => {
    mocks.invoke.mockRejectedValue(
      Object.assign(new Error('INSUFFICIENT_CREDITS'), { code: 'INSUFFICIENT_CREDITS' })
    );
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('no_credits');
    expect(reinsertVersionFailure(error, t)).toBe('«aiInsufficientCredits»');
  });

  it('find_failed: in the editor’s words for the app’s failure', async () => {
    mocks.scan.mockRejectedValue(new Error('REINSERT_READ_FAILED'));
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('find_failed');
    expect(error.sentence).toBe(translate('en', 'reinsertErrorFind'));
    expect(reinsertVersionFailure(error, t)).toBe(error.sentence);
  });

  it('find_failed: in the paid step’s words when the model could not answer', async () => {
    mocks.invoke.mockRejectedValue(
      Object.assign(new Error('MODEL_UNAVAILABLE'), {
        code: 'MODEL_UNAVAILABLE',
        details: { refunded: true }
      })
    );
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('find_failed');
    expect(error.sentence).toBe(translate('en', 'aiUnavailable'));
  });

  it('render_failed: the app says the render failed, in the space’s words for its code', async () => {
    mocks.handOver.mockResolvedValue({
      operationId: 'op-1',
      state: 'failed',
      materialId: null,
      reused: false
    });
    mocks.operation.mockResolvedValue({
      state: 'failed',
      stage: 'processing',
      progress: 40,
      errorCode: 'INSERTS_CLIP_UNAVAILABLE'
    });
    const error = await failureOf(makeReinsertVersion(input()));
    expect(error.failure).toBe('render_failed');
    expect(error.sentence).toBe(translate('en', 'insertsErrorClip'));
  });

  it('a stranger’s error is said in the space’s words', () => {
    expect(reinsertVersionFailure(new Error('SOMETHING_ODD'), t)).toBe(t('teamErrorUnknown'));
  });
});

describe('a stop', () => {
  async function stopWhen(arm: (stop: () => void) => void) {
    const controller = new AbortController();
    arm(() => controller.abort());
    const error = await failureOf(makeReinsertVersion(input({ signal: controller.signal })));
    expect(error.failure).toBe('canceled');
    return error;
  }

  it('before anything: nothing is asked', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await failureOf(makeReinsertVersion(input({ signal: controller.signal })));
    expect(error.failure).toBe('canceled');
    expect(mocks.health).not.toHaveBeenCalled();
  });

  it('while the app is asked whether it is there', async () => {
    await stopWhen(stop =>
      mocks.health.mockImplementation((_url: string, _method: string, signal: AbortSignal) => {
        queueMicrotask(stop);
        return untilStopped(signal);
      })
    );
    expect(mocks.scan).not.toHaveBeenCalled();
  });

  it('while the app looks: its search is stopped', async () => {
    let seen: AbortSignal | null = null;
    await stopWhen(stop =>
      mocks.scan.mockImplementation((_input: unknown, _handlers: unknown, signal: AbortSignal) => {
        seen = signal;
        queueMicrotask(stop);
        return untilStopped(signal);
      })
    );
    expect((seen as AbortSignal | null)?.aborted).toBe(true);
    expect(mocks.folder).not.toHaveBeenCalled();
  });

  it('while the paid step answers: the answer stays with the server, nothing is rendered', async () => {
    await stopWhen(stop =>
      mocks.invoke.mockImplementation(async () => {
        stop();
        return { labels: LABELS, presenter: 'x', price: 3, reused: false };
      })
    );
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('while the clips are read', async () => {
    await stopWhen(stop =>
      mocks.folder.mockImplementation((options: { signal: AbortSignal }) => {
        queueMicrotask(stop);
        return untilStopped(options.signal);
      })
    );
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('while the clips’ permits are asked for: no run is opened', async () => {
    await stopWhen(stop =>
      mocks.download.mockImplementation(async (_team: string, key: string) => {
        if (key !== 'video') stop();
        return { kind: 'agent', transferUrl: 'http://t', grant: GRANT };
      })
    );
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('while the run is opened: it is closed in the space and in the app', async () => {
    await stopWhen(stop =>
      mocks.start.mockImplementation(async () => {
        stop();
        return { operationId: 'op-2', state: 'pending', sourceGrant: GRANT, finalizeGrant: GRANT };
      })
    );
    expect(mocks.handOver).not.toHaveBeenCalled();
    expect(mocks.cancelOperation).toHaveBeenCalledWith(SPACE, 'op-2');
    expect(mocks.cancelAgent).toHaveBeenCalledWith('op-2');
  });

  it('while the app renders: the run is stopped in the space and in the app', async () => {
    await stopWhen(stop =>
      mocks.handOver.mockImplementation(() => {
        queueMicrotask(stop);
        return new Promise(() => undefined);
      })
    );
    expect(mocks.cancelOperation).toHaveBeenCalledWith(SPACE, 'op-1');
    expect(mocks.cancelAgent).toHaveBeenCalledWith('op-1');
    expect(readJournal(SCOPE)).toEqual([]);
  });
});

describe('the run in the space', () => {
  it('hands the run over again under the same id while the link is broken, and tells its end from the space', async () => {
    // The maker is loaded on demand; loading it is not something the clock below should hold.
    await import('../apps/web/src/inserts/reinsert/version');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mocks.handOver.mockRejectedValue(new Error('CONNECTION_FAILED'));
    // The run goes on in the app, and the space sees its end after the first two looks at it.
    let ended = false;
    mocks.operation.mockImplementation(async () =>
      ended
        ? {
            state: 'succeeded',
            stage: 'completed',
            progress: 100,
            resultMaterialId: 'from-space'
          }
        : { state: 'running', stage: 'processing', progress: 70 }
    );
    const stages: ReinsertVersionStage[] = [];
    let settled = false;
    const making = makeReinsertVersion(input({ onStage: stage => stages.push(stage) })).finally(
      () => (settled = true)
    );
    // Up to the first handing over the maker works in real time, longer on a busy machine: the clock
    // below must not run out before it.
    const deadline = performance.now() + 10_000;
    while (!mocks.handOver.mock.calls.length && performance.now() < deadline)
      await new Promise(resolve => setImmediate(resolve));
    // The space is asked every six seconds until it says the run ended.
    for (let polls = 0; polls < 5 && !settled; polls += 1) {
      await vi.advanceTimersByTimeAsync(6_000);
      ended = polls >= 1;
    }
    const made = await making;
    expect(made.materialId).toBe('from-space');
    const handed = mocks.handOver.mock.calls.map(([run]) => run.operationId);
    expect(handed.length).toBeGreaterThan(1);
    expect(new Set(handed)).toEqual(new Set(['op-1']));
    // Once the space says it ended, nobody hands it over again.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.handOver).toHaveBeenCalledTimes(handed.length);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(stages).toContainEqual({ step: 'rendering', progress: expect.any(Number) });
  });
});

describe('the same run as the editor’s', () => {
  it('renders, for the same video, folders and moment, what the editor’s export renders', async () => {
    // The editor's fill: the montage of a replaced video, the places found, the clips read.
    const replaced: MontageDoc[][] = [];
    const base = blankDoc('none');
    const montage = {
      editAll: vi.fn(),
      settleAll: vi.fn(),
      snapshot: () => replaced.at(-1) ?? [base],
      replace: (docs: MontageDoc[]) => void replaced.push(docs)
    };
    const setup = {
      ...INITIAL_SETUP,
      voice: { id: 'video', name: 'TR 7.mp4' },
      folders: FOLDERS,
      hook: { ...INITIAL_SETUP.hook, source: 'none' as const },
      music: null
    };
    const { result } = renderHook(() =>
      useFreeChanges({
        montage,
        scope: SCOPE,
        composition: null,
        untouched: null,
        replacing: { found: FOUND, fillable: true, setup, onFilled: vi.fn() }
      })
    );
    result.current.known({
      totalMs: 60_000,
      words: null,
      facts: () => null,
      clips: CLIPS,
      read: CLIPS,
      folders: FOLDERS,
      hooks: { folderId: null, clips: [] },
      music: { folderId: null, clips: [] }
    });
    const editorDoc = replaced.at(-1)![0]!;
    // The editor's export of that variation.
    const editor = await renderRunOf({
      teamId: SPACE,
      doc: editorDoc,
      analysis: null,
      reinsert: { fps: FOUND.grid.fps, captions: FOUND.captions },
      facts: () => null,
      signal: new AbortController().signal
    });

    await makeReinsertVersion(input());
    expect(handedRun()).toEqual(editor.run);
  });
});
