// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

/**
 * Preparing a space on Soty storage (R2) (owner, 2026-12-04): no Drive folder is made, and every
 * video is keyed to its content id — an R2 file has no Drive version — so a video already read for
 * its current bytes is skipped and the agent stamps what it finds with that content id.
 */

const CONTENT = 'c'.repeat(64);
const stubs = vi.hoisted(() => ({
  ensureFolder: vi.fn(async () => ({})),
  list: vi.fn(async (_team: string, input: { parentFolderId: string | null }) => ({
    rows:
      input.parentFolderId === null
        ? [
            { id: 'fresh', kind: 'video', name: 'fresh.mp4', driveVersion: null },
            { id: 'known', kind: 'video', name: 'known.mp4', driveVersion: null }
          ]
        : [],
    next: null
  })),
  download: vi.fn(async () => ({
    kind: 'agent',
    transferUrl: 'http://localhost/space-storage/agent/source',
    grant: 'local-test-grant'
  })),
  prepare: vi.fn(async () => undefined),
  known: new Map<string, unknown>(),
  lease: vi.fn(),
  report: vi.fn()
}));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    ensureWorkspaceFolder: stubs.ensureFolder,
    listFolderTree: vi.fn(async () => []),
    listFolderPage: stubs.list,
    getMaterialRestitchPrep: vi.fn(async () => stubs.known),
    requestDownload: stubs.download,
    setMaterialRestitchPrep: vi.fn(),
    r2RestitchPreparationLease: stubs.lease
  }
}));
vi.mock('../apps/web/src/api/space-storage', () => ({
  isR2Space: () => true,
  spaceMaterialOf: (_team: string, id: string) => ({
    contentId: id === 'known' ? 'k'.repeat(64) : CONTENT
  })
}));
vi.mock('../apps/web/src/api/client', () => ({
  agentCanRestitch: vi.fn(async () => 'yes'),
  cancelTeamRestitchPreparation: vi.fn(async () => true),
  prepareTeamRestitchMaterials: stubs.prepare,
  readTeamRestitchPreparation: stubs.report
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  startTeamWorkflow: vi.fn(() => ({})),
  completeTeamWorkflow: vi.fn()
}));
const { RESTITCH_DETECTOR_VERSION } = await import('@video-compressor/shared');
const { useRestitchPreparation } =
  await import('../apps/web/src/team/restitch/useRestitchPreparation');

afterEach(() => {
  stubs.known.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('makes no Drive folder and keys every video to its content id', async () => {
  stubs.known.set('known', {
    materialId: 'known',
    driveVersion: 'k'.repeat(64),
    detectorVersion: RESTITCH_DETECTOR_VERSION,
    detectedStartSeconds: 0,
    detectedEndSeconds: 0,
    profile: null,
    unsupportedReason: 'hevc',
    preparedAt: '2026-12-04T00:00:00.000Z'
  });
  stubs.lease.mockImplementation(async () => 'claimed');
  stubs.report.mockResolvedValue({ state: 'finished', findings: [] });
  const { result } = renderHook(() => useRestitchPreparation('team'));
  await act(async () => {
    await result.current.prepare();
  });
  expect(stubs.ensureFolder).not.toHaveBeenCalled();
  // The video already read for its current bytes is skipped; the other one is read.
  expect(stubs.download).toHaveBeenCalledTimes(1);
  expect(stubs.download).toHaveBeenCalledWith('team', 'fresh', 'agent');
  expect(stubs.prepare).toHaveBeenCalledWith(
    expect.objectContaining({
      materials: [expect.objectContaining({ materialId: 'fresh', driveVersion: CONTENT })]
    })
  );
  expect(result.current.state).toMatchObject({
    phase: 'finished',
    total: 2,
    ready: 0,
    unsupported: 1,
    failed: 1
  });
});

it('two browser instances share the same claim and only the holder dispatches the video', async () => {
  vi.useFakeTimers();
  const prep = {
    materialId: 'fresh',
    driveVersion: CONTENT,
    detectorVersion: RESTITCH_DETECTOR_VERSION,
    unsupportedReason: null
  };
  stubs.known.set('known', {
    ...prep,
    materialId: 'known',
    driveVersion: 'k'.repeat(64)
  });

  let holder: string | null = null;
  let saved = false;
  stubs.lease.mockImplementation(async (_team, _material, _revision, token, action) => {
    if (action === 'claim') {
      if (saved) return 'ready';
      if (holder) return 'busy';
      holder = token;
    }
    if (action === 'finish') {
      expect(token).toBe(holder);
      saved = true;
      return 'saved';
    }
    return 'claimed';
  });
  let publish: (report: unknown) => void = () => {
    throw new Error('missing agent poll');
  };
  stubs.report.mockImplementation(
    () =>
      new Promise(resolve => {
        publish = resolve;
      })
  );

  // A fresh module instance has its own tab-local run map.
  vi.resetModules();
  const second = await import('../apps/web/src/team/restitch/useRestitchPreparation');
  const firstTab = renderHook(() => useRestitchPreparation('shared-team'));
  const secondTab = renderHook(() => second.useRestitchPreparation('shared-team'));
  let firstRun!: Promise<void>;
  let secondRun!: Promise<void>;
  await act(async () => {
    firstRun = firstTab.result.current.prepare();
  });
  await act(async () => {
    secondRun = secondTab.result.current.prepare();
  });
  expect(stubs.prepare).toHaveBeenCalledTimes(1);
  expect(secondTab.result.current.state.waitingForPeer).toBe(true);

  await act(async () => {
    publish({ state: 'finished', findings: [{ materialId: 'fresh', state: 'prepared', prep }] });
    await firstRun;
    await vi.advanceTimersByTimeAsync(5_000);
    await secondRun;
  });
  expect(stubs.prepare).toHaveBeenCalledTimes(1);
  expect(firstTab.result.current.state).toMatchObject({ ready: 2, saved: 1 });
  expect(secondTab.result.current.state).toMatchObject({ ready: 2, saved: 0 });
});

it('discards the agent result that arrives after Pause and releases its claim', async () => {
  stubs.lease.mockResolvedValue('claimed');
  let publish: (report: unknown) => void = () => {
    throw new Error('missing agent poll');
  };
  stubs.report.mockImplementation(
    () =>
      new Promise(resolve => {
        publish = resolve;
      })
  );
  const { result } = renderHook(() => useRestitchPreparation('paused-team'));
  let run!: Promise<void>;
  await act(async () => {
    run = result.current.prepare();
  });
  await act(async () => {
    await result.current.cancel();
    publish({
      state: 'finished',
      findings: [
        {
          materialId: 'fresh',
          state: 'prepared',
          prep: { materialId: 'fresh', driveVersion: CONTENT }
        }
      ]
    });
    await run;
  });
  const actions = stubs.lease.mock.calls.map(call => call[4]);
  expect(actions).toEqual(['claim', 'renew', 'release']);
  expect(result.current.state).toMatchObject({ phase: 'canceled', ready: 0 });
});
