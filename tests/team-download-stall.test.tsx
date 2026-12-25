// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgentQueue, type AgentQueueItem } from '../apps/web/src/team/explorer/useAgentQueue';
import { DOWNLOAD_STALL_MS, watchStall } from '../apps/web/src/team/explorer/agentQueueParts';

const mocks = vi.hoisted(() => ({
  grant: vi.fn(),
  local: vi.fn(),
  cancelLocal: vi.fn(),
  look: vi.fn(),
  push: vi.fn(),
  changed: vi.fn(),
  rename: vi.fn(),
  t: (key: string) => key
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn() },
  startTeamWorkflow: vi.fn(() => ({ workflowId: 'w' })),
  completeTeamWorkflow: vi.fn()
}));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return { ...actual, teamApi: { ...actual.teamApi, requestDownload: mocks.grant } };
});
vi.mock('../apps/web/src/api/client', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/client')>();
  return {
    ...actual,
    downloadTeamFileWithAgent: mocks.local,
    cancelTeamDownload: mocks.cancelLocal
  };
});
vi.mock('../apps/web/src/team/processing/agent-run', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/team/processing/agent-run')>()),
  lookAtRun: mocks.look
}));
vi.mock('../apps/web/src/api/useAgentEventStream', () => ({
  useAgentEventStream: () => undefined
}));
vi.mock('../apps/web/src/components/toast', () => ({ useToasts: () => ({ push: mocks.push }) }));
vi.mock('../apps/web/src/i18n', () => ({ useI18n: () => ({ t: mocks.t }) }));
vi.mock('../apps/web/src/AgentContext', () => ({ useOptionalAgent: () => null }));
vi.mock('../apps/web/src/team/processing/useTeamOperation', () => ({
  useTeamOperation: () => ({ operation: null, localProgress: null })
}));
vi.mock('../apps/web/src/team/explorer/TeamCompressorDialog', () => ({
  rememberLocalFolder: vi.fn()
}));
vi.mock('../apps/web/src/team/materials/tail', () => ({
  carryTranscriptAfterProcess: vi.fn(),
  reuseTranscriptFor: vi.fn(async () => null)
}));

const batch = { destination: null as string | null };
const job = (id: string): AgentQueueItem => ({
  id,
  name: `${id}.txt`,
  folderId: null,
  tool: 'download',
  outputName: `${id}.txt`,
  deliver: { batch, metadata: 'clean' }
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.grant.mockResolvedValue({
    kind: 'agent',
    transferUrl: 'https://x.test/t',
    grant: { ticket: 'g' },
    fileName: 'a.txt'
  });
  mocks.cancelLocal.mockResolvedValue(true);
  mocks.look.mockResolvedValue({ startedAt: 1, run: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a download the app never answers', () => {
  it('ends as a failure after the silence limit, closes the app’s picker and frees the tile', async () => {
    // The app's request never settles: a folder picker nobody sees.
    mocks.local.mockReturnValue(new Promise(() => undefined));
    const hook = renderHook(() =>
      useAgentQueue({
        teamId: 'qa-team',
        actionsClient: { renameMaterial: mocks.rename },
        onChanged: mocks.changed
      })
    );
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(hook.result.current.active?.id).toBe('a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS + 2000);
    });
    expect(hook.result.current.active).toBeNull();
    expect(hook.result.current.queued).toHaveLength(0);
    expect(mocks.cancelLocal).toHaveBeenCalledTimes(1);
    // The second file of the batch would have waited for the same picker.
    expect(mocks.local).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith({
      tone: 'error',
      text: 'teamErrorDownloadStalled'
    });
  });

  it('leaves a long download alone in a hidden tab, which hears nothing of it', async () => {
    let save!: (saved: unknown) => void;
    mocks.local.mockReturnValue(new Promise(resolve => (save = resolve)));
    mocks.look.mockResolvedValue({ startedAt: 1, run: { state: 'running', errorCode: null } });
    const hook = renderHook(() =>
      useAgentQueue({
        teamId: 'qa-team',
        actionsClient: { renameMaterial: mocks.rename },
        onChanged: mocks.changed
      })
    );
    act(() => hook.result.current.enqueue([job('a'), job('b')]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * DOWNLOAD_STALL_MS);
    });
    expect(hook.result.current.active?.id).toBe('a');
    expect(mocks.cancelLocal).not.toHaveBeenCalled();
    await act(async () => {
      save({ saved: true, fileName: 'a.txt', sizeBytes: 1, destination: '/tmp' });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mocks.local).toHaveBeenCalledTimes(2);
    expect(mocks.push).not.toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' }));
  });

  it('does not touch a download that answers in time', async () => {
    mocks.local.mockResolvedValue({
      saved: true,
      fileName: 'a.txt',
      sizeBytes: 1,
      destination: '/tmp'
    });
    const hook = renderHook(() =>
      useAgentQueue({
        teamId: 'qa-team',
        actionsClient: { renameMaterial: mocks.rename },
        onChanged: mocks.changed
      })
    );
    act(() => hook.result.current.enqueue([job('a')]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS + 5000);
    });
    expect(hook.result.current.active).toBeNull();
    expect(mocks.cancelLocal).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' }));
  });
});

describe('watchStall', () => {
  it('stays quiet while the app keeps saying something', async () => {
    const signal = { current: Date.now() };
    const watch = watchStall(signal, 30_000, 1000);
    const settled = vi.fn();
    watch.stalled.then(settled, settled);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      signal.current = Date.now();
    }
    expect(settled).not.toHaveBeenCalled();
    watch.stop();
  });

  it('rejects once the silence reaches the limit', async () => {
    const signal = { current: Date.now() };
    const watch = watchStall(signal, 30_000, 1000);
    const result = watch.stalled.catch(error => (error as Error).message);
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(result).resolves.toBe('DOWNLOAD_STALLED');
  });

  it('gives an app that cannot be asked a minute more', async () => {
    const watch = watchStall({ current: Date.now() }, 30_000, 1000, () =>
      Promise.reject(new Error('CONNECTION_FAILED'))
    );
    const settled = vi.fn();
    watch.stalled.catch(settled);
    await vi.advanceTimersByTimeAsync(85_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toHaveBeenCalledOnce();
  });
});
