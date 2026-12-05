// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * Owner, 2026-12-05: «якщо я запустив і потім вийшов назад до простору то це не має стопатись,
 * робить оце все в фоні». The loop that hands the agent one video after another lived in the
 * settings page's hook and was aborted when the page was left, so «Готово 9 з 114» stayed at 9.
 * The run now belongs to the space for as long as the app is open: leaving the page changes
 * nothing, coming back shows the run where it is, and it stops only on Pause, at its end, or when
 * another account signs in.
 */

const seams = vi.hoisted(() => ({
  read: vi.fn(),
  cancel: vi.fn(async () => true),
  store: vi.fn(async () => undefined),
  prepare: vi.fn(async (_input: { operationId: string; materials: { materialId: string }[] }) => {})
}));
vi.mock('../apps/web/src/api/client', () => ({
  agentCanRestitch: async () => 'yes',
  readTeamRestitchPreparation: seams.read,
  cancelTeamRestitchPreparation: seams.cancel,
  prepareTeamRestitchMaterials: seams.prepare
}));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    ensureWorkspaceFolder: async () => undefined,
    listFolderTree: async () => [],
    listFolderPage: async () => ({
      rows: ['one', 'two', 'three'].map(id => ({
        id,
        kind: 'video',
        name: `${id}.mp4`,
        driveVersion: '1'
      })),
      next: null
    }),
    getMaterialRestitchPrep: async () => new Map(),
    requestDownload: async () => ({
      kind: 'agent',
      transferUrl: 'http://localhost/transfer',
      grant: 'fixture'
    }),
    setMaterialRestitchPrep: seams.store
  }
}));
vi.mock('../apps/web/src/api/space-storage', () => ({ isR2Space: () => false }));
vi.mock('../apps/web/src/analytics/service', () => ({
  startTeamWorkflow: () => ({ flowId: 'flow' }),
  completeTeamWorkflow: vi.fn()
}));
const { useRestitchPreparation } =
  await import('../apps/web/src/team/restitch/useRestitchPreparation');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');

/** The agent finishes whichever video it was last handed, on the first read after `release`. */
let released = 0;
const handed = () => seams.prepare.mock.calls.map(([input]) => input.materials[0]!.materialId);
beforeEach(() => {
  vi.useFakeTimers();
  seams.read.mockReset();
  seams.prepare.mockClear();
  seams.store.mockClear();
  seams.cancel.mockClear();
  released = 0;
  seams.read.mockImplementation(async () => {
    const materialId = handed().at(-1)!;
    return handed().length <= released
      ? { state: 'finished', findings: [{ materialId, state: 'prepared', prep: { materialId } }] }
      : { state: 'running', findings: [], phase: 'reading', currentProgress: 0.5 };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

it('goes on to the next videos after the settings page is left, and shows them on return', async () => {
  const page = renderHook(() => useRestitchPreparation('space-a'));
  await act(async () => {
    void page.result.current.prepare();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(page.result.current.state).toMatchObject({ phase: 'running', done: 0, total: 3 });
  expect(handed()).toEqual(['one']);

  // The member goes back to the space.
  page.unmount();
  released = 2;
  await tick(1500);
  expect(seams.cancel).not.toHaveBeenCalled();
  expect(handed()).toEqual(['one', 'two', 'three']);
  expect(seams.store).toHaveBeenCalledTimes(2);

  // And comes back to the settings: the same run, where it is now.
  const back = renderHook(() => useRestitchPreparation('space-a'));
  expect(back.result.current.state).toMatchObject({
    phase: 'running',
    done: 2,
    ready: 2,
    total: 3,
    current: { name: 'three.mp4' }
  });
  released = 3;
  await tick(1500);
  expect(back.result.current.state).toMatchObject({ phase: 'finished', done: 3, ready: 3 });
});

it('a run that ended while nobody watched is shown once, then the card starts afresh', async () => {
  const page = renderHook(() => useRestitchPreparation('space-b'));
  await act(async () => {
    void page.result.current.prepare();
    await vi.advanceTimersByTimeAsync(0);
  });
  page.unmount();
  released = 3;
  await tick(3000);
  const back = renderHook(() => useRestitchPreparation('space-b'));
  expect(back.result.current.state).toMatchObject({ phase: 'finished', done: 3, total: 3 });
  back.unmount();
  const later = renderHook(() => useRestitchPreparation('space-b'));
  expect(later.result.current.state).toMatchObject({ phase: 'idle', total: 0 });
});

it('Pause from a later visit stops the run that was started on an earlier one', async () => {
  const page = renderHook(() => useRestitchPreparation('space-c'));
  await act(async () => {
    void page.result.current.prepare();
    await vi.advanceTimersByTimeAsync(0);
  });
  page.unmount();
  const back = renderHook(() => useRestitchPreparation('space-c'));
  await act(async () => {
    await back.result.current.cancel();
  });
  expect(seams.cancel).toHaveBeenCalledExactlyOnceWith(seams.prepare.mock.calls[0]![0].operationId);
  released = 3;
  await tick(3000);
  expect(handed()).toEqual(['one']);
  expect(back.result.current.state.phase).toBe('canceled');
});

it('one space’s run is not another’s', async () => {
  const a = renderHook(() => useRestitchPreparation('space-d'));
  const b = renderHook(() => useRestitchPreparation('space-e'));
  await act(async () => {
    void a.result.current.prepare();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(a.result.current.state.phase).toBe('running');
  expect(b.result.current.state.phase).toBe('idle');
  await act(async () => {
    await a.result.current.cancel();
  });
});

it('stops when another account signs in, and goes on through the same person’s access refresh', async () => {
  setPrivateCacheScope('person-1', 'access-1');
  const page = renderHook(() => useRestitchPreparation('space-f'));
  await act(async () => {
    void page.result.current.prepare();
    await vi.advanceTimersByTimeAsync(0);
  });
  page.unmount();

  setPrivateCacheScope('person-1', 'access-2');
  released = 1;
  await tick(1500);
  expect(handed()).toEqual(['one', 'two']);
  expect(seams.cancel).not.toHaveBeenCalled();

  setPrivateCacheScope('person-2', 'access-1');
  expect(seams.cancel).toHaveBeenCalledExactlyOnceWith(seams.prepare.mock.calls[1]![0].operationId);
  released = 3;
  await tick(3000);
  expect(handed()).toEqual(['one', 'two']);
  const other = renderHook(() => useRestitchPreparation('space-f'));
  expect(other.result.current.state.phase).toBe('idle');
});
