// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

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
  known: new Map<string, unknown>()
}));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    ensureWorkspaceFolder: stubs.ensureFolder,
    listFolderTree: vi.fn(async () => []),
    listFolderPage: stubs.list,
    getMaterialRestitchPrep: vi.fn(async () => stubs.known),
    requestDownload: stubs.download,
    setMaterialRestitchPrep: vi.fn()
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
  cancelTeamRestitchPreparation: vi.fn(),
  prepareTeamRestitchMaterials: stubs.prepare,
  readTeamRestitchPreparation: vi.fn(async () => null)
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  startTeamWorkflow: vi.fn(() => ({})),
  completeTeamWorkflow: vi.fn()
}));
const { RESTITCH_DETECTOR_VERSION } = await import('@video-compressor/shared');
const { useRestitchPreparation } =
  await import('../apps/web/src/team/restitch/useRestitchPreparation');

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
  expect(result.current.state).toMatchObject({ phase: 'finished', total: 2, ready: 1 });
});
