// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAgentQueue, type AgentQueueItem } from '../apps/web/src/team/explorer/useAgentQueue';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  run: vi.fn(),
  push: vi.fn(),
  t: (key: string) => key
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn() },
  startTeamWorkflow: vi.fn(() => ({ workflowId: 'stable-workflow' })),
  completeTeamWorkflow: vi.fn()
}));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    teamApi: { ...actual.teamApi, startProcess: mocks.start, cancelOperation: vi.fn() }
  };
});
vi.mock('../apps/web/src/api/client', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/client')>();
  return {
    ...actual,
    startTeamAgentProcess: mocks.run,
    pauseTeamAgentProcess: vi.fn()
  };
});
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

const job = (id: string): AgentQueueItem => ({
  id,
  name: `${id}.mp4`,
  folderId: 'qa-folder',
  tool: 'compressor',
  outputName: `${id}_out.mp4`
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.run.mockResolvedValue({ materialId: null });
});
afterEach(cleanup);

function setup() {
  return renderHook(() =>
    useAgentQueue({
      teamId: 'qa-team',
      // A fresh object on every render, as a parent that does not memoize hands it.
      actionsClient: { renameMaterial: vi.fn() },
      onChanged: vi.fn()
    })
  );
}

it('hands out the same queue object while nothing in it has changed', () => {
  const hook = setup();
  const first = hook.result.current;
  hook.rerender();
  hook.rerender();
  expect(hook.result.current).toBe(first);
});

it('keeps the enqueue functions the same across state changes, and the latest one runs', async () => {
  mocks.start.mockResolvedValue({ operationId: 'op-1' });
  // Still running when the queue is looked at below.
  mocks.run.mockReturnValue(new Promise(() => {}));
  const hook = setup();
  const { enqueue, enqueueTranscriptions } = hook.result.current;
  act(() => hook.result.current.enqueue([job('first')]));
  await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1));
  // The queue changed (a job is queued or running), the object with it — the functions stay.
  expect(hook.result.current.enqueue).toBe(enqueue);
  expect(hook.result.current.enqueueTranscriptions).toBe(enqueueTranscriptions);
  expect(hook.result.current.total).toBeGreaterThan(0);
});
