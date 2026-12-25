// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgentQueue, type AgentQueueItem } from '../apps/web/src/team/explorer/useAgentQueue';
import {
  LibraryProcessingProvider,
  useLibraryProcessing,
  type LibraryProcessingValue
} from '../apps/web/src/team/library/LibraryProcessingProvider';
import type {
  ProcessLibraryAgent,
  ProcessLibraryClient
} from '../apps/web/src/team/library/process-library-contract';
import {
  downloadOverLink,
  runOverLink,
  type AgentLook
} from '../apps/web/src/team/processing/agent-run';
import { TeamApiError, teamApi, type TeamOperationSnapshot } from '../apps/web/src/api/team';
import { spaceStorageApi } from '../apps/web/src/api/space-storage';
import { reportAgentLinked } from '../apps/web/src/api/agent-link';

/**
 * Soty restarts, or one request is lost, while a file is being processed. The job goes on in
 * Soty; the page used to cancel it, and to fail every file behind it one by one.
 */
type LocalRun = { operationId: string; state: string; errorCode: string | null };

const mocks = vi.hoisted(() => ({
  agent: null as null | {
    teamWorkspaceAvailability: string;
    toolContracts: Record<string, number>;
    capabilities: string[];
  },
  start: vi.fn(),
  request: vi.fn(),
  cancel: vi.fn(),
  read: vi.fn(),
  run: vi.fn(),
  download: vi.fn(),
  cancelAgent: vi.fn(),
  diagnostics: vi.fn(),
  push: vi.fn(),
  update: vi.fn(),
  /** What the app's event stream is read with; a test speaks through it. */
  events: null as null | ((event: unknown) => void),
  t: (key: string) => key
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn() },
  startTeamWorkflow: vi.fn(() => ({ workflowId: 'w' })),
  completeTeamWorkflow: vi.fn()
}));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    teamApi: {
      ...actual.teamApi,
      startProcess: mocks.start,
      requestDownload: mocks.request,
      cancelOperation: mocks.cancel,
      getOperation: mocks.read
    }
  };
});
vi.mock('../apps/web/src/api/client', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/client')>();
  return {
    ...actual,
    startTeamAgentProcess: mocks.run,
    downloadTeamFileWithAgent: mocks.download,
    cancelTeamAgentProcess: mocks.cancelAgent,
    pauseTeamAgentProcess: vi.fn(),
    fetchAgentDiagnostics: mocks.diagnostics
  };
});
vi.mock('../apps/web/src/api/useAgentEventStream', () => ({
  useAgentEventStream: (input: { onMessage: (event: unknown) => void }) =>
    void (mocks.events = input.onMessage)
}));
vi.mock('../apps/web/src/components/toast', () => ({
  useToasts: () => ({ push: mocks.push, update: mocks.update })
}));
vi.mock('../apps/web/src/i18n', () => ({ useI18n: () => ({ language: 'en', t: mocks.t }) }));
vi.mock('../apps/web/src/AgentContext', () => ({ useOptionalAgent: () => mocks.agent }));
vi.mock('../apps/web/src/team/processing/useTeamOperation', () => ({
  useTeamOperation: () => ({ operation: null, localProgress: null })
}));
vi.mock('../apps/web/src/team/materials/tail', () => ({
  carryTranscriptAfterProcess: vi.fn(),
  reuseTranscriptFor: vi.fn(async () => null)
}));

const broken = () => new Error('CONNECTION_FAILED');
const operation = (state: string, resultMaterialId: string | null = null) =>
  ({ state, resultMaterialId, errorCode: null }) as unknown as TeamOperationSnapshot;
const made = (operationId: string) => ({
  operationId,
  state: 'succeeded' as const,
  materialId: `made-${operationId}`,
  reused: false
});

/** What Soty lists on its event stream right now; null while Soty is away. */
let localRuns: LocalRun[] | null = [];
/** When the Soty that answers was started. */
let agentStartedAt = 0;

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Time in short steps: React draws between them, as it does for a person, and not once at the end. */
const live = async (ms: number, step = 1_000) => {
  for (let passed = 0; passed < ms; passed += step) await advance(step);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localRuns = [];
  agentStartedAt = Date.now() - 60_000;
  mocks.agent = { teamWorkspaceAvailability: 'ready', toolContracts: {}, capabilities: [] };
  mocks.cancel.mockResolvedValue(undefined);
  mocks.cancelAgent.mockResolvedValue(true);
  mocks.read.mockReset().mockResolvedValue(operation('running'));
  mocks.run.mockReset();
  mocks.start.mockReset();
  mocks.download.mockReset();
  mocks.diagnostics.mockImplementation(async () => {
    if (!localRuns) throw broken();
    return { startedAt: new Date(agentStartedAt).toISOString() };
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (!localRuns) throw new TypeError('Failed to fetch');
      const frame = `data: ${JSON.stringify({ type: 'team:operations', operations: localRuns })}\n\n`;
      const value = new TextEncoder().encode(frame);
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => ({ done: false, value }) }) }
      };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('one job followed through a break', () => {
  const look = vi.fn<(operationId: string) => Promise<AgentLook>>();
  const send = vi.fn();
  beforeEach(() => {
    look.mockReset();
    send.mockReset();
  });
  const follow = (signal?: AbortSignal) => {
    const result = runOverLink({ teamId: 'team', operationId: 'op', send, look, signal });
    // Asserted after the clock has moved; until then a rejection is not unhandled.
    result.catch(() => undefined);
    return result;
  };
  const at = (run: AgentLook['run']): AgentLook => ({ startedAt: agentStartedAt, run });

  it('waits for the job Soty is still doing, and takes its result from the space', async () => {
    send.mockRejectedValueOnce(broken());
    look.mockResolvedValue(at({ state: 'running', errorCode: null }));
    const result = follow();
    // Far longer than a lost link is waited for: working is not being lost.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    look.mockResolvedValue(at({ state: 'succeeded', errorCode: null }));
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(result).resolves.toMatchObject({ state: 'succeeded', materialId: 'result' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('hands the job over again when Soty never got it', async () => {
    send.mockRejectedValueOnce(broken()).mockResolvedValueOnce(made('op'));
    look.mockResolvedValue(at(null));
    await expect(follow()).resolves.toEqual(made('op'));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('takes "already working on it" for the job going on, not for a failure', async () => {
    send.mockRejectedValueOnce(broken()).mockRejectedValueOnce(new Error('WRONG_STATE'));
    look.mockResolvedValue(at(null));
    const result = follow();
    await vi.advanceTimersByTimeAsync(5_000);
    look.mockResolvedValue(at({ state: 'succeeded', errorCode: null }));
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(result).resolves.toMatchObject({ materialId: 'result' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('is honest about a job a restart took with it', async () => {
    send.mockRejectedValueOnce(broken());
    look.mockResolvedValue(at({ state: 'running', errorCode: null }));
    const result = follow();
    await vi.advanceTimersByTimeAsync(3_000);
    // Soty restores what its shutdown cut off as canceled; nobody pressed anything.
    look.mockResolvedValue({
      startedAt: Date.now(),
      run: { state: 'canceled', errorCode: 'PROCESS_CANCELED' }
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(result).rejects.toThrow('CONNECTION_FAILED');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says a job was cut off only after the space has said it has no result', async () => {
    const cutOff = { state: 'failed', errorCode: 'PROCESS_INTERRUPTED' } as const;
    send.mockRejectedValue(broken());
    look.mockResolvedValue({ startedAt: Date.now() + 1, run: cutOff });
    const lost = expect(follow()).rejects.toThrow('PROCESS_INTERRUPTED');
    await vi.advanceTimersByTimeAsync(3_000);
    await lost;
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    const kept = follow();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(kept).resolves.toMatchObject({ state: 'succeeded', materialId: 'result' });
  });

  it('hands over again after a restart that the request never reached', async () => {
    send.mockRejectedValueOnce(broken()).mockResolvedValueOnce(made('op'));
    look.mockRejectedValue(broken());
    const result = follow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(1);
    look.mockResolvedValue({ startedAt: Date.now(), run: null });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(result).resolves.toEqual(made('op'));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('waits out the moment before an update, when Soty takes nothing new', async () => {
    send.mockRejectedValueOnce(new Error('UPDATE_PENDING')).mockResolvedValueOnce(made('op'));
    look.mockRejectedValue(broken());
    const result = follow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalledTimes(1);
    look.mockResolvedValue({ startedAt: Date.now(), run: null });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(result).resolves.toEqual(made('op'));
  });

  it('does not call a finished job failed while the space is silent', async () => {
    send.mockRejectedValueOnce(broken());
    look.mockResolvedValue(at({ state: 'succeeded', errorCode: null }));
    mocks.read.mockRejectedValue(new Error('TEAM_TRANSPORT_UNAVAILABLE'));
    const result = follow();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(result).resolves.toMatchObject({ materialId: 'result' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('still knows the job was done when Soty goes away after saying so', async () => {
    send.mockRejectedValueOnce(broken());
    look.mockResolvedValueOnce(at({ state: 'succeeded', errorCode: null }));
    look.mockResolvedValue({ startedAt: Date.now() + 60_000, run: null });
    mocks.read.mockRejectedValue(new Error('TEAM_TRANSPORT_UNAVAILABLE'));
    const result = follow();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(result).resolves.toMatchObject({ materialId: 'result' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives up on a Soty that does not come back', async () => {
    send.mockRejectedValue(broken());
    look.mockRejectedValue(broken());
    const result = follow();
    await vi.advanceTimersByTimeAsync(65_000);
    await expect(result).rejects.toThrow('CONNECTION_FAILED');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits as long as it takes for a Soty the caller waits for, and hears how it ended', async () => {
    send.mockRejectedValue(broken());
    look.mockRejectedValue(broken());
    mocks.read.mockRejectedValue(broken());
    let here = true;
    const start = () => {
      const result = runOverLink({
        teamId: 'team',
        operationId: 'op',
        send,
        look,
        whileAway: () => here
      });
      result.catch(() => undefined);
      return result;
    };
    const result = start();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    // The next Soty says the job was cut off; the space may need a moment more to answer.
    agentStartedAt = Date.now();
    look.mockResolvedValue(at({ state: 'failed', errorCode: 'PROCESS_INTERRUPTED' }));
    await vi.advanceTimersByTimeAsync(20_000);
    mocks.read.mockResolvedValue(operation('running'));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).rejects.toThrow('PROCESS_INTERRUPTED');
    expect(send).toHaveBeenCalledTimes(1);

    // Nobody is there to wait for it any more.
    look.mockRejectedValue(broken());
    const left = start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    here = false;
    await vi.advanceTimersByTimeAsync(65_000);
    await expect(left).rejects.toThrow('CONNECTION_FAILED');
  });

  it('passes a real refusal on at once, without asking anybody', async () => {
    for (const code of ['PROCESS_FAILED', 'WRONG_STATE', 'AGENT_UPDATE_REQUIRED']) {
      send.mockRejectedValueOnce(new Error(code));
      await expect(follow()).rejects.toThrow(code);
    }
    expect(look).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('stops waiting the moment the person stops it', async () => {
    send.mockRejectedValue(broken());
    look.mockRejectedValue(broken());
    const stop = new AbortController();
    const result = follow(stop.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    stop.abort(new Error('PROCESS_CANCELED'));
    await expect(result).rejects.toThrow('PROCESS_CANCELED');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not save a second copy of a download that finished unheard', async () => {
    mocks.download.mockRejectedValueOnce(broken());
    look.mockResolvedValue(at({ state: 'succeeded', errorCode: null }));
    const saved = await downloadOverLink(
      {
        operationId: 'local',
        transferUrl: 'https://x.test/t',
        transferGrant: {} as never,
        fileName: 'a.mp4',
        destination: '/tmp'
      },
      { look }
    );
    expect(saved).toMatchObject({ saved: true, destination: '/tmp' });
    expect(mocks.download).toHaveBeenCalledTimes(1);
  });
});

describe('the explorer’s queue', () => {
  const job = (id: string): AgentQueueItem => ({
    id,
    name: `${id}.mp4`,
    folderId: 'folder',
    tool: 'compressor',
    outputName: `${id}_out.mp4`
  });
  const input = {
    teamId: 'team',
    actionsClient: { renameMaterial: vi.fn() },
    onChanged: vi.fn()
  };
  const setup = () => renderHook(() => useAgentQueue(input));
  const errors = () => mocks.push.mock.calls.filter(([toast]) => toast.tone === 'error');
  const availability = (value: string) => {
    mocks.agent = { teamWorkspaceAvailability: value, toolContracts: {}, capabilities: [] };
  };

  it('does not cancel the file whose answer was lost', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(broken());
    localRuns = [{ operationId: 'op-1', state: 'running', errorCode: null }];
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(30_000);
    expect(hook.result.current.active?.id).toBe('a');
    localRuns = [{ operationId: 'op-1', state: 'succeeded', errorCode: null }];
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await advance(6_000);
    expect(hook.result.current.active).toBeNull();
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(0);
  });

  it.each([
    ['takes the place of an original no catalog uses', [], 1],
    ['leaves an original a catalog uses, and says so', [{ id: 'c1', name: 'C' }], 0]
  ])('%s', async (_, leaving, trashed) => {
    const trash = vi.spyOn(teamApi, 'trashMaterial').mockResolvedValue({} as never);
    const rename = vi.spyOn(teamApi, 'renameMaterial').mockResolvedValue({} as never);
    vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving, standing: [] });
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockResolvedValueOnce(made('op-1'));
    const hook = setup();
    act(() => hook.result.current.enqueue([{ ...job('a'), tool: 'restitch', replaces: 'a' }]));
    await advance(3_000);
    // The step's code is a chunk of its own: it loads in real time, which this clock does not move.
    await act(() => vi.dynamicImportSettled());
    await advance(3_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(trash).toHaveBeenCalledTimes(trashed);
    expect(rename).toHaveBeenCalledTimes(trashed);
    expect(mocks.push.mock.calls.map(([toast]) => toast.text)).toEqual(
      trashed
        ? expect.not.arrayContaining(['teamUnstitchKeptBesideCatalog'])
        : expect.arrayContaining(['teamUnstitchKeptBesideCatalog'])
    );
    vi.restoreAllMocks();
  });

  it('sends the same operation again when the request never arrived', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(broken()).mockResolvedValueOnce(made('op-1'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(3_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.run.mock.calls.map(([request]) => request.operationId)).toEqual(['op-1', 'op-1']);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  /** Two files; the link goes while the first is finishing. */
  async function loseLinkBetweenFiles() {
    let finish!: (value: unknown) => void;
    mocks.start
      .mockResolvedValueOnce({ operationId: 'op-1' })
      .mockResolvedValueOnce({ operationId: 'op-2' });
    mocks.run
      .mockReturnValueOnce(new Promise(resolve => (finish = resolve)))
      .mockResolvedValueOnce(made('op-2'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await advance(100);
    availability('disconnected');
    hook.rerender();
    await act(async () => finish(made('op-1')));
    await advance(5 * 60_000);
    return hook;
  }

  it('holds the next file while Soty is away, and goes on when it is back', async () => {
    const hook = await loseLinkBetweenFiles();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(hook.result.current.queued.map(item => item.id)).toEqual(['b']);
    expect(errors()).toHaveLength(0);
    availability('ready');
    hook.rerender();
    await advance(3_000);
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
    expect(errors()).toHaveLength(0);
  });

  it('says that it waits, but not for a break nobody would notice', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockReturnValue(new Promise(() => {}));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(100);
    const link = async (value: string, ms: number) => {
      availability(value);
      hook.rerender();
      await advance(ms);
      return hook.result.current.wait;
    };
    expect(await link('disconnected', 2_000)).toBeNull();
    expect(await link('ready', 100)).toBeNull();
    expect(await link('disconnected', 3_100)).toBe('away');
    expect(await link('ready', 0)).toBeNull();
  });

  it('does not start the next file by itself when it was paused while it waited', async () => {
    const hook = await loseLinkBetweenFiles();
    act(() => hook.result.current.pause(true));
    availability('ready');
    hook.rerender();
    await advance(60_000);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.pause(false));
    await advance(3_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
  });

  it('holds the queue through an update of any length instead of failing file after file', async () => {
    let runs = 0;
    mocks.start.mockImplementation(async () => ({ operationId: `op-${(runs += 1)}` }));
    mocks.run.mockRejectedValue(new Error('UPDATE_PENDING'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await live(5_000);
    expect(hook.result.current.wait).toBe('updating');
    await live(30 * 60_000);
    expect(errors()).toHaveLength(0);
    expect(hook.result.current.queued.map(item => item.id)).toEqual(['a', 'b']);
    // Nothing is left open in the space, and Soty is asked no more than once a minute.
    expect(mocks.cancel).toHaveBeenCalledTimes(runs);
    expect(runs).toBeGreaterThan(20);
    expect(runs).toBeLessThan(36);
    mocks.run.mockReset().mockImplementation(async ({ operationId }) => made(operationId));
    await live(65_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
    expect(hook.result.current.wait).toBeNull();
    expect(errors()).toHaveLength(0);
  });

  it('can be stopped while Soty updates', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValue(new Error('UPDATE_PENDING'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await advance(4_000);
    await act(async () => hook.result.current.stopNow());
    await advance(5 * 60_000);
    expect(hook.result.current).toMatchObject({ active: null, queued: [], wait: null });
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(0);
  });

  it('goes on as soon as the updated Soty is there, not a pause later', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op' });
    mocks.run.mockRejectedValue(new Error('UPDATE_PENDING'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    // Refused at 0, 5, 15, 35 and 75 seconds: the next pause is a minute.
    await live(80_000);
    expect(mocks.run).toHaveBeenCalledTimes(5);
    mocks.run.mockReset().mockImplementation(async ({ operationId }) => made(operationId));
    act(() => reportAgentLinked());
    await live(3_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(hook.result.current.wait).toBeNull();
  });

  it('counts a file stopped while the space hears of the refusal as stopped, not as made', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValue(new Error('UPDATE_PENDING'));
    mocks.cancel.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve(operation('canceled')), 2_000))
    );
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await live(1_000, 500);
    act(() => void hook.result.current.stopNow());
    await live(10_000);
    expect(hook.result.current).toMatchObject({ active: null, queued: [], wait: null });
    expect(mocks.push).not.toHaveBeenCalled();
    // The next batch does not serve the pause of the one before.
    mocks.run.mockReset().mockImplementation(async ({ operationId }) => made(operationId));
    act(() => hook.result.current.enqueue([job('b')]));
    await live(2_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
  });

  it('stops blaming the update when Soty has been away for minutes', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValue(new Error('UPDATE_PENDING'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await live(4_000);
    availability('disconnected');
    hook.rerender();
    await live(60_000);
    expect(hook.result.current.wait).toBe('updating');
    await live(3 * 60_000);
    expect(hook.result.current.wait).toBe('away');
  });

  it.each([
    { said: 'PROCESS_CANCELED', space: 'running', quits: true, runs: 2 },
    { said: 'PROCESS_CANCELED', space: 'running', quits: false, runs: 1 },
    { said: 'PROCESS_CANCELED', space: 'canceled', quits: true, runs: 1 }
  ])(
    'tells an older Soty that quit from a stop somebody asked for: $space, quits $quits',
    async ({ said, space, quits, runs }) => {
      mocks.start
        .mockResolvedValueOnce({ operationId: 'op-1' })
        .mockResolvedValueOnce({ operationId: 'op-2' });
      mocks.run.mockRejectedValueOnce(new Error(said)).mockResolvedValueOnce(made('op-2'));
      mocks.read.mockResolvedValue(operation(space));
      mocks.cancel.mockResolvedValue(operation('canceled'));
      const hook = setup();
      act(() => hook.result.current.enqueue([job('a')]));
      if (quits) nextSoty(1_000);
      await advance(15_000);
      expect(mocks.start).toHaveBeenCalledTimes(runs);
      expect(hook.result.current.active).toBeNull();
      expect(errors()).toHaveLength(0);
    }
  );

  it('repeats a run that a killed older Soty has no record of', async () => {
    mocks.start
      .mockResolvedValueOnce({ operationId: 'op-1' })
      .mockResolvedValueOnce({ operationId: 'op-2' });
    mocks.run
      .mockImplementationOnce(() => new Promise((_, no) => setTimeout(() => no(broken()), 5_000)))
      .mockResolvedValueOnce(made('op-2'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    nextSoty(4_900);
    await advance(20_000);
    expect(mocks.run.mock.calls.map(([request]) => request.retryOf)).toEqual([null, 'op-1']);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(errors()).toHaveLength(0);
  });

  it('can be stopped while it waits', async () => {
    const hook = await loseLinkBetweenFiles();
    await act(async () => void (await hook.result.current.stopNow()));
    await advance(100);
    expect(hook.result.current.active).toBeNull();
    expect(hook.result.current.queued).toHaveLength(0);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(0);
  });

  it('does not outlive the space it was waiting in', async () => {
    const hook = await loseLinkBetweenFiles();
    hook.unmount();
    await advance(5_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(0);
  });

  const interrupted = () => new Error('PROCESS_INTERRUPTED');
  /** Soty quits with the first file, and another one is there `after` ms later. */
  const nextSoty = (after: number) =>
    setTimeout(() => {
      agentStartedAt = Date.now();
      localRuns = [];
    }, after);

  it('does a file Soty ended with once more, in its place, without a word', async () => {
    mocks.start
      .mockResolvedValueOnce({ operationId: 'op-1' })
      .mockResolvedValueOnce({ operationId: 'op-2' })
      .mockResolvedValueOnce({ operationId: 'op-3' });
    mocks.run
      .mockRejectedValueOnce(interrupted())
      .mockResolvedValueOnce(made('op-2'))
      .mockResolvedValueOnce(made('op-3'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await advance(1_000);
    // The one that is quitting still answers; the file waits for another.
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(hook.result.current.active?.id).toBe('a');
    nextSoty(90_000);
    localRuns = null;
    await advance(95_000);
    expect(mocks.start.mock.calls.map(([request]) => request.materialId)).toEqual(['a', 'a', 'b']);
    expect(mocks.run.mock.calls.map(([request]) => request.retryOf)).toEqual([null, 'op-1', null]);
    expect(mocks.cancel.mock.calls).toEqual([['team', 'op-1']]);
    expect(errors()).toHaveLength(0);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
  });

  it.each([
    { added: [] as string[], done: ['a', 'a'] },
    { added: ['c'], done: ['a', 'a', 'c'] }
  ])(
    'finishes the current file after "stop after this one", then only what was added: $added',
    async ({ added, done }) => {
      let runs = 0;
      mocks.start.mockImplementation(async () => ({ operationId: `op-${(runs += 1)}` }));
      let cutOff: (cause: Error) => void = () => undefined;
      mocks.run
        .mockImplementationOnce(() => new Promise((_, reject) => (cutOff = reject)))
        .mockImplementation(async ({ operationId }) => made(operationId));
      mocks.cancel.mockResolvedValue(operation('canceled'));
      const hook = setup();
      act(() => hook.result.current.enqueue([job('a'), job('b')]));
      await advance(1_000);
      act(() => hook.result.current.clearQueued(true));
      act(() => hook.result.current.enqueue(added.map(id => job(id))));
      cutOff(interrupted());
      nextSoty(1_000);
      await advance(10_000);
      expect(mocks.start.mock.calls.map(([request]) => request.materialId)).toEqual(done);
      expect(hook.result.current.finished).toMatchObject({ id: done.at(-1), ok: true });
      expect(hook.result.current.active).toBeNull();
      expect(errors()).toHaveLength(0);
    }
  );

  it('gives up on a file that Soty ends with twice, and says so', async () => {
    mocks.start
      .mockResolvedValueOnce({ operationId: 'op-1' })
      .mockResolvedValueOnce({ operationId: 'op-2' })
      .mockResolvedValueOnce({ operationId: 'op-3' });
    mocks.run
      .mockRejectedValueOnce(interrupted())
      .mockRejectedValueOnce(interrupted())
      .mockResolvedValueOnce(made('op-3'));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    nextSoty(1_000);
    await advance(10_000);
    expect(mocks.start.mock.calls.map(([request]) => request.materialId)).toEqual(['a', 'a', 'b']);
    expect(errors().map(([toast]) => toast)).toEqual([
      expect.objectContaining({ text: 'teamQueueCutOffFile', sticky: true })
    ]);
    // "Run again" is a first run once more, not a repeat of the repeat.
    mocks.start.mockResolvedValueOnce({ operationId: 'op-4' });
    mocks.run.mockResolvedValueOnce(made('op-4'));
    act(() => errors()[0]![0].action.run());
    await advance(100);
    expect(mocks.run.mock.calls.at(-1)![0]).toMatchObject({ operationId: 'op-4', retryOf: null });
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
  });

  it('takes the result the space already has instead of making a second one', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(interrupted());
    mocks.cancel.mockResolvedValue(operation('succeeded', 'result'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(1_000);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    expect(errors()).toHaveLength(0);
  });

  it('does not repeat a file while the space has not closed the first run', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(interrupted());
    mocks.cancel.mockRejectedValue(broken());
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(3 * 60_000);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    // Nobody knows whether it was made, and the person is told just that.
    expect(errors().map(([toast]) => toast.text)).toEqual(['teamQueueLinkLostFile']);
    expect(hook.result.current.active).toBeNull();
  });

  it('does not say "not made" when the space refuses to tell', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(interrupted());
    mocks.cancel.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(5_000);
    expect(errors().map(([toast]) => toast.text)).toEqual(['teamQueueLinkLostFile']);
  });

  it('tells of a file cut off after its space was left, without a button that does nothing', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    let end!: (cause: Error) => void;
    mocks.run.mockReturnValueOnce(new Promise((_, no) => (end = no)));
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(1_000);
    hook.unmount();
    end(interrupted());
    await advance(10_000);
    expect(errors().map(([toast]) => toast.text)).toEqual(['teamQueueCutOffFile']);
    expect(errors()[0]![0].action).toBeUndefined();
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it('does not bring back a file the person stopped while it waited to be repeated', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValueOnce(interrupted());
    mocks.cancel.mockResolvedValue(operation('canceled'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(5_000);
    expect(hook.result.current.active?.id).toBe('a');
    await act(async () => hook.result.current.stopNow());
    nextSoty(0);
    await advance(60_000);
    expect(hook.result.current.active).toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(0);
  });

  it('saves a file to this computer once more after Soty ended with it', async () => {
    mocks.request.mockResolvedValue({ kind: 'agent', transferUrl: 'url', grant: {} });
    mocks.download
      .mockRejectedValueOnce(interrupted())
      .mockResolvedValueOnce({ saved: true, fileName: 'a.mp4', sizeBytes: 1, destination: '/f' });
    const hook = setup();
    const batch = { destination: '/f' };
    act(() =>
      hook.result.current.enqueue([
        { ...job('a'), tool: 'download', deliver: { batch, metadata: 'clean' } }
      ])
    );
    nextSoty(1_000);
    await advance(10_000);
    const [first, second] = mocks.download.mock.calls.map(([request]) => request);
    expect(first.retryOf).toBeNull();
    expect(second.retryOf).toBe(first.operationId);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(0);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
  });

  it.each([
    { underWay: true, quits: true, asked: ['a', 'a', 'b'] },
    // A hidden tab never sees it under way, but the folder was known: no picker was there.
    { underWay: false, quits: true, folder: '/f', asked: ['a', 'a', 'b'] },
    { underWay: true, quits: false, asked: ['a'] },
    { underWay: false, quits: false, asked: ['a'] }
  ])(
    'keeps the rest of a batch when an older Soty quits, not when the person cancels: under way $underWay, quits $quits',
    async ({ underWay, quits, asked, folder = null }) => {
      mocks.request.mockResolvedValue({ kind: 'agent', transferUrl: 'url', grant: {} });
      let end!: (cause: Error) => void;
      mocks.download
        .mockReturnValueOnce(new Promise((_, no) => (end = no)))
        .mockResolvedValue({ saved: true, fileName: 'a.mp4', sizeBytes: 1, destination: '/f' });
      const hook = setup();
      const batch = { destination: folder };
      act(() =>
        hook.result.current.enqueue(
          ['a', 'b'].map(id => ({
            ...job(id),
            tool: 'download' as const,
            deliver: { batch, metadata: 'clean' as const }
          }))
        )
      );
      await advance(1_000);
      const { operationId } = mocks.download.mock.calls[0]![0];
      if (underWay)
        act(() =>
          mocks.events!({
            type: 'team:operations',
            operations: [{ operationId, state: 'running', stage: 'downloading', progress: 5 }]
          })
        );
      end(new Error('DOWNLOAD_CANCELED'));
      if (quits) nextSoty(1_000);
      await live(20_000);
      expect(mocks.request.mock.calls.map(call => call[1])).toEqual(asked);
      expect(hook.result.current.queued).toHaveLength(0);
      expect(errors()).toHaveLength(0);
    }
  );

  it('waits for Soty when a lost file is asked for again, and offers it only in its space', async () => {
    mocks.start.mockResolvedValue({ operationId: 'op-1' });
    mocks.run.mockRejectedValue(interrupted());
    mocks.cancel.mockResolvedValue(operation('canceled'));
    mocks.push.mockReturnValue(7);
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    nextSoty(1_000);
    await live(10_000);
    expect(errors()).toHaveLength(1);
    availability('disconnected');
    hook.rerender();
    act(() => errors()[0]![0].action.run());
    await live(60_000);
    expect(hook.result.current.active?.id).toBe('a');
    expect(errors()).toHaveLength(1);
    mocks.run.mockReset().mockImplementation(async ({ operationId }) => made(operationId));
    availability('ready');
    hook.rerender();
    await live(5_000);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
    hook.unmount();
    expect(mocks.update).toHaveBeenCalledWith(7, { action: undefined });
  });

  it('does a file once more when the killed Soty was started again only much later', async () => {
    mocks.request.mockResolvedValue({ kind: 'agent', transferUrl: 'url', grant: {} });
    mocks.download
      .mockImplementationOnce(async () => {
        localRuns = null;
        throw broken();
      })
      .mockResolvedValueOnce({ saved: true, fileName: 'a.mp4', sizeBytes: 1, destination: '/f' });
    const hook = setup();
    act(() =>
      hook.result.current.enqueue([
        {
          ...job('a'),
          tool: 'download',
          deliver: { batch: { destination: '/f' }, metadata: 'clean' }
        }
      ])
    );
    // Longer than a lost link is waited for, and than a silent folder picker is.
    await advance(12 * 60_000);
    expect(hook.result.current.active?.id).toBe('a');
    expect(errors()).toHaveLength(0);
    const first = mocks.download.mock.calls[0]![0].operationId;
    agentStartedAt = Date.now();
    localRuns = [{ operationId: first, state: 'failed', errorCode: 'PROCESS_INTERRUPTED' }];
    await advance(10_000);
    expect(mocks.download.mock.calls.map(([request]) => request.retryOf)).toEqual([null, first]);
    expect(errors()).toHaveLength(0);
    expect(hook.result.current.finished).toMatchObject({ id: 'a', ok: true });
  });

  it('refuses at once when Soty was never there', async () => {
    availability('disconnected');
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a')]));
    await advance(100);
    expect(hook.result.current.active).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(1);
  });

  it('fails and closes a run Soty really refused, and takes the next one', async () => {
    mocks.start
      .mockResolvedValueOnce({ operationId: 'op-1' })
      .mockResolvedValueOnce({ operationId: 'op-2' });
    mocks.run
      .mockRejectedValueOnce(new Error('PROCESS_FAILED'))
      .mockResolvedValueOnce(made('op-2'));
    const hook = setup();
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await advance(100);
    expect(mocks.cancel).toHaveBeenCalledWith('team', 'op-1');
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(1);
    expect(hook.result.current.finished).toMatchObject({ id: 'b', ok: true });
    expect(mocks.diagnostics).not.toHaveBeenCalled();
  });
});

describe('the library batch', () => {
  const SOURCES = ['source'];
  const CONTRACTS = { teamWorkspace: 1, transcription: 6 };

  function makeClient(jobs: number) {
    let claimed = 0;
    const missing = { transcription: jobs, landingOptimization: 0 };
    return {
      scanLibraryRequirements: vi.fn(async () => ({ missing })),
      claimLibraryJob: vi.fn(async () => {
        if (claimed >= jobs) throw new Error('NO_WORK');
        claimed += 1;
        return {
          attemptId: `attempt-${claimed}`,
          requirementId: `requirement-${claimed}`,
          sourceMaterialId: 'source',
          kind: 'transcription',
          variant: 'original',
          sourceVersion: '1',
          leaseToken: 'lease'
        };
      }),
      getLibraryProcessingContext: vi.fn(async () => ({
        sourceName: 'clip.mp4',
        destinationFolderId: 'folder'
      })),
      startProcess: vi.fn(async () => ({ operationId: `op-${claimed}` })),
      heartbeatLibraryJob: vi.fn(async () => ({})),
      cancelLibraryJob: vi.fn(async () => true),
      failLibraryJob: vi.fn(async () => true),
      retryFailedLibraryJobs: vi.fn(async () => 0),
      finalizeLibraryJob: vi.fn(async () => ({ state: 'accepted' })),
      cancelOperation: vi.fn(async () => ({})),
      findMaterialByName: vi.fn(async () => null)
    };
  }

  async function startBatch(client: ReturnType<typeof makeClient>, process: unknown) {
    const batch: { current: LibraryProcessingValue | null } = { current: null };
    const cancelRun = vi.fn(async () => true);
    const agent = { process, cancel: cancelRun } as unknown as ProcessLibraryAgent;
    function Probe() {
      batch.current = useLibraryProcessing();
      return null;
    }
    const ui = (agentAvailability: 'ready' | 'disconnected') => (
      <LibraryProcessingProvider
        teamId="team"
        sourceMaterialIds={SOURCES}
        agentAvailability={agentAvailability}
        toolContracts={CONTRACTS}
        client={client as unknown as ProcessLibraryClient}
        agent={agent}
        agentInstanceId="agent"
      >
        <Probe />
      </LibraryProcessingProvider>
    );
    const view = render(ui('ready'));
    await act(async () => void (await batch.current!.rescan()));
    act(() => void batch.current!.start());
    await advance(100);
    return {
      batch,
      cancelRun,
      unmount: view.unmount,
      link: (value: 'ready' | 'disconnected') => view.rerender(ui(value))
    };
  }

  it('finishes the file whose answer was lost, keeping its lease alive', async () => {
    const client = makeClient(1);
    const process = vi.fn().mockRejectedValueOnce(broken());
    localRuns = [{ operationId: 'op-1', state: 'running', errorCode: null }];
    const { batch } = await startBatch(client, process);
    await advance(60_000);
    // The first is sent before the work; the rest are the wait's own.
    expect(client.heartbeatLibraryJob.mock.calls.length).toBeGreaterThan(1);
    localRuns = [{ operationId: 'op-1', state: 'succeeded', errorCode: null }];
    mocks.read.mockResolvedValue(operation('succeeded', 'result'));
    await advance(6_000);
    expect(client.finalizeLibraryJob).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: 'attempt-1', resultMaterialId: 'result' })
    );
    expect(process).toHaveBeenCalledTimes(1);
    expect(client.failLibraryJob).not.toHaveBeenCalled();
    expect(client.cancelOperation).not.toHaveBeenCalled();
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 1, failed: 0 });
  });

  it('claims nothing while Soty is away, then does the rest', async () => {
    const client = makeClient(2);
    let finish!: (value: unknown) => void;
    const process = vi
      .fn()
      .mockReturnValueOnce(new Promise(resolve => (finish = resolve)))
      .mockResolvedValueOnce(made('op-2'));
    const { batch, link } = await startBatch(client, process);
    link('disconnected');
    await act(async () => finish(made('op-1')));
    await advance(5 * 60_000);
    expect(client.claimLibraryJob).toHaveBeenCalledTimes(1);
    link('ready');
    await advance(3_000);
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 2, failed: 0 });
    expect(client.failLibraryJob).not.toHaveBeenCalled();
  });

  it('does not outlive the space it was waiting in', async () => {
    const client = makeClient(2);
    let finish!: (value: unknown) => void;
    const process = vi.fn().mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
    const { link, unmount } = await startBatch(client, process);
    link('disconnected');
    await act(async () => finish(made('op-1')));
    await advance(1_000);
    unmount();
    await advance(60_000);
    expect(client.claimLibraryJob).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  const silent = () => new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);

  it('goes on with the file when the space misses one heartbeat', async () => {
    const client = makeClient(1);
    let finish!: (value: unknown) => void;
    const process = vi.fn().mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
    const { batch, cancelRun } = await startBatch(client, process);
    client.heartbeatLibraryJob.mockRejectedValueOnce(silent());
    await advance(55_000);
    expect(cancelRun).not.toHaveBeenCalled();
    await act(async () => finish(made('op-1')));
    await advance(100);
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 1, failed: 0 });
  });

  it('stops the work before the lease runs out, and at once when the space took it', async () => {
    for (const [error, after] of [
      [silent(), 80_000],
      [new TeamApiError('WRONG_STATE', false), 26_000]
    ] as const) {
      const client = makeClient(1);
      const process = vi.fn(() => new Promise(() => undefined));
      const { cancelRun, unmount } = await startBatch(client, process);
      client.heartbeatLibraryJob.mockRejectedValue(error);
      await advance(after);
      expect(cancelRun).toHaveBeenCalledWith('attempt-1');
      unmount();
    }
  });

  it('asks for the next file again when the space did not answer', async () => {
    const client = makeClient(1);
    client.claimLibraryJob.mockRejectedValueOnce(silent());
    const process = vi.fn().mockResolvedValueOnce(made('op-1'));
    const { batch } = await startBatch(client, process);
    await advance(6_000);
    expect(process).toHaveBeenCalledTimes(1);
    // The unanswered claim may have taken another one: the end is not said before its lease is.
    expect(batch.current!.outcome).toBeNull();
    await advance(95_000);
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 1, failed: 0 });
  });

  it('does the file a claim took when its answer was lost', async () => {
    const client = makeClient(1);
    const claim = client.claimLibraryJob.getMockImplementation()!;
    let takenAt = 0;
    client.claimLibraryJob.mockImplementation(async () => {
      if (takenAt === 0) {
        takenAt = Date.now();
        throw silent();
      }
      if (Date.now() < takenAt + 90_000) throw new Error('NO_WORK');
      return claim();
    });
    const process = vi.fn().mockResolvedValueOnce(made('op-1'));
    const { batch } = await startBatch(client, process);
    await advance(30_000);
    expect(batch.current!.outcome).toBeNull();
    await advance(70_000);
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 1, failed: 0 });
    expect(process).toHaveBeenCalledTimes(1);
  });

  it('fails a file Soty really refused and goes on, as before', async () => {
    const client = makeClient(2);
    const process = vi
      .fn()
      .mockRejectedValueOnce(new Error('PROCESS_FAILED'))
      .mockResolvedValueOnce(made('op-2'));
    const { batch } = await startBatch(client, process);
    expect(client.failLibraryJob).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: 'attempt-1', errorCode: 'PROCESS_FAILED' })
    );
    expect(client.cancelOperation).toHaveBeenCalledWith('team', 'op-1');
    expect(batch.current!.outcome).toMatchObject({ kind: 'complete', done: 1, failed: 1 });
    expect(mocks.diagnostics).not.toHaveBeenCalled();
  });
});
