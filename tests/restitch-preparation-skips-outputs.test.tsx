// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

/**
 * Owner, 2026-12-05: «тут наче обробляються відоси з хеша ще й. не треба так» — preparing a space
 * was reading «TR_33 restitched 1.mp4» and counted the copies in «Готово 24 з 114 відео». What
 * re-stitching itself made is left out of the list and of the count: everything in «Restitched»,
 * and every video the server knows as a re-stitch output wherever it lies.
 */

const FOLDERS = [
  { id: 'm-work', driveFileId: 'work', parentFolderId: null, name: 'Work' },
  { id: 'm-copies', driveFileId: 'copies', parentFolderId: null, name: 'Restitched' },
  { id: 'm-deep', driveFileId: 'deep', parentFolderId: 'copies', name: '2026-12' },
  { id: 'm-deeper', driveFileId: 'deeper', parentFolderId: 'deep', name: 'old' },
  { id: 'm-named', driveFileId: 'named', parentFolderId: 'work', name: 'restitched' }
];
const VIDEOS: Record<string, string[]> = {
  root: ['original', 'moved-copy'],
  work: ['creative'],
  copies: ['copy-1'],
  deep: ['copy-2'],
  deeper: ['copy-3'],
  named: ['mine']
};
const seams = vi.hoisted(() => ({
  page: vi.fn(),
  outputs: vi.fn()
}));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    listFolderTree: async () => FOLDERS,
    listFolderPage: seams.page,
    listRestitchOutputs: seams.outputs,
    getMaterialRestitchPrep: async () => new Map()
  }
}));
vi.mock('../apps/web/src/api/client', () => ({}));
vi.mock('../apps/web/src/api/space-storage', () => ({ isR2Space: () => false }));
vi.mock('../apps/web/src/analytics/service', () => ({}));
const { listVideos, restitchedFolderIds } =
  await import('../apps/web/src/team/restitch/useRestitchPreparation');

seams.page.mockImplementation(async (_team: string, input: { parentFolderId: string | null }) => ({
  rows: (VIDEOS[input.parentFolderId ?? 'root'] ?? []).map(id => ({
    id,
    kind: 'video',
    name: `${id}.mp4`,
    driveVersion: '1'
  })),
  next: null
}));
const asked = () =>
  seams.page.mock.calls.map(
    ([, input]) => (input as { parentFolderId: string | null }).parentFolderId
  );

it('knows «Restitched» and everything under it, and no folder that only resembles it', () => {
  expect([...restitchedFolderIds(FOLDERS)].sort()).toEqual(['copies', 'deep', 'deeper']);
  expect(restitchedFolderIds([FOLDERS[0]!, FOLDERS[4]!]).size).toBe(0);
});

it('lists the originals only: no «Restitched» folder is read, no output is kept', async () => {
  seams.page.mockClear();
  seams.outputs.mockResolvedValue(new Set(['moved-copy']));
  const videos = await listVideos('team', new AbortController().signal);
  expect(videos.map(video => video.id)).toEqual(['original', 'creative', 'mine']);
  // The copies are not even asked for: a space of thousands of copies costs nothing here.
  expect(asked()).toEqual([null, 'work', 'named']);
});

it('a server that cannot name the outputs yet still leaves «Restitched» out', async () => {
  seams.page.mockClear();
  seams.outputs.mockRejectedValue(new Error('PGRST202'));
  const videos = await listVideos('team', new AbortController().signal);
  expect(videos.map(video => video.id)).toEqual(['original', 'moved-copy', 'creative', 'mine']);
  expect(asked()).toEqual([null, 'work', 'named']);
});
