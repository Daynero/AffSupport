import { describe, expect, it, vi } from 'vitest';
import {
  keepBothName,
  withRootRenamed,
  withoutRoot,
  keepBothFileName
} from '../apps/web/src/team/explorer/folderClash';
import { keptBesideInR2 } from '../apps/web/src/team/explorer/workspaceOperationHelpers';
import type { LocalManifest } from '../apps/web/src/team/explorer/localManifest';

/**
 * Owner, 2026-12-04: dropping the same folder twice poured the second copy into the first and
 * asked about every file inside. A clashing folder is now asked about once: keep both (the new
 * one arrives as "Name (2)"), merge, or skip.
 */
function drop(): LocalManifest {
  const file = (relativePath: string, parentKey: string, sizeBytes: number) =>
    ({
      kind: 'file',
      clientItemKey: `file:${relativePath}:${sizeBytes}`,
      relativePath,
      parentKey,
      sizeBytes,
      mimeType: 'video/mp4',
      source: {} as File
    }) as unknown as LocalManifest['entries'][number];
  return {
    roots: [
      { clientItemKey: 'directory:Clips', kind: 'directory', name: 'Clips' },
      { clientItemKey: 'directory:Other', kind: 'directory', name: 'Other' }
    ],
    entries: [
      {
        kind: 'directory',
        clientItemKey: 'directory:Clips',
        relativePath: 'Clips',
        parentKey: null
      } as unknown as LocalManifest['entries'][number],
      {
        kind: 'directory',
        clientItemKey: 'directory:Clips/Inner',
        relativePath: 'Clips/Inner',
        parentKey: 'directory:Clips'
      } as unknown as LocalManifest['entries'][number],
      file('Clips/a.mp4', 'directory:Clips', 10),
      file('Clips/Inner/b.mp4', 'directory:Clips/Inner', 20),
      {
        kind: 'directory',
        clientItemKey: 'directory:Other',
        relativePath: 'Other',
        parentKey: null
      } as unknown as LocalManifest['entries'][number],
      file('Other/c.mp4', 'directory:Other', 5),
      file('Clipsy.mp4', 'directory:Other', 7)
    ],
    issues: [],
    totalFiles: 4,
    totalDirectories: 3,
    totalBytes: 42
  };
}

describe('a dropped folder whose name is already taken', () => {
  it('keeps both under the first free "Name (n)"', () => {
    expect(keepBothName('Clips', new Set(['clips']))).toBe('Clips (2)');
    expect(keepBothName('Clips', new Set(['clips', 'clips (2)', 'clips (3)']))).toBe('Clips (4)');
  });

  it('renames the folder and everything under it, and nothing else', () => {
    const renamed = withRootRenamed(drop(), 'Clips', 'Clips (2)');
    expect(renamed.entries.map(entry => entry.relativePath)).toEqual([
      'Clips (2)',
      'Clips (2)/Inner',
      'Clips (2)/a.mp4',
      'Clips (2)/Inner/b.mp4',
      'Other',
      'Other/c.mp4',
      'Clipsy.mp4'
    ]);
    expect(renamed.entries.map(entry => entry.clientItemKey)).toEqual(
      drop().entries.map(entry => entry.clientItemKey)
    );
    expect(renamed.roots[0]!.name).toBe('Clips (2)');
  });

  it('drops a skipped folder with its contents and recounts the drop', () => {
    const left = withoutRoot(drop(), 'Clips');
    expect(left.entries.map(entry => entry.relativePath)).toEqual([
      'Other',
      'Other/c.mp4',
      'Clipsy.mp4'
    ]);
    expect(left.roots.map(root => root.name)).toEqual(['Other']);
    expect(left.totalFiles).toBe(2);
    expect(left.totalDirectories).toBe(1);
    expect(left.totalBytes).toBe(12);
  });
});

describe('a file kept beside one of the same name in Soty storage (owner, 2026-12-04)', () => {
  it('takes the first free "name (n).ext"', () => {
    expect(keepBothFileName('clip.mp4', new Set(['clip.mp4']))).toBe('clip (2).mp4');
    expect(keepBothFileName('Clip.MP4', new Set(['clip.mp4', 'clip (2).mp4']))).toBe(
      'Clip (3).MP4'
    );
    expect(keepBothFileName('notes', new Set(['notes']))).toBe('notes (2)');
  });

  it('asks the folder for the names, and keeps the bytes', async () => {
    const file = new File(['bytes'], 'clip.mp4', { type: 'video/mp4' });
    const find = vi.fn(
      async () =>
        new Map([
          ['clip.mp4', 'a'],
          ['clip (2).mp4', 'b']
        ])
    );
    const kept = await keptBesideInR2(file, 'folder', find);
    expect(find).toHaveBeenCalledWith(
      'folder',
      expect.arrayContaining(['clip.mp4', 'clip (2).mp4'])
    );
    expect((kept as File).name).toBe('clip (3).mp4');
    expect((kept as File).type).toBe('video/mp4');
    expect(await (kept as File).text()).toBe('bytes');
  });

  it('leaves the file alone where the storage names the copy itself', async () => {
    const file = new File(['bytes'], 'clip.mp4');
    expect(await keptBesideInR2(file, 'folder', undefined)).toBe(file);
  });
});
