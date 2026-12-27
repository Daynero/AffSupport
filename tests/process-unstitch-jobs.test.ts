// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spaceStorageApi } from '../apps/web/src/api/space-storage';
import { teamApi } from '../apps/web/src/api/team';
import { takeOriginalsPlace } from '../apps/web/src/team/explorer/originalsPlace';
import {
  DEFAULT_UNSTITCH_PREFIX,
  unstitchJobs
} from '../apps/web/src/team/processing/UnstitchChoice';

/*
 * «Видалити зашивку» under Process (owner, 2026-12-05): instead of the originals by default,
 * or beside them under a prefix. Where the storage keeps no versions (R2) the original goes to
 * the trash and the clean video takes its name.
 */

const videos = [{ id: 'v1', name: 'BD_1.mp4', parentFolderId: 'f1' }];

describe('unstitch jobs', () => {
  it('writes over the original as a new version where versions exist', () => {
    const [job] = unstitchJobs(videos, 'replace', '', false);
    expect(job).toMatchObject({
      id: 'v1',
      tool: 'restitch',
      outputName: 'BD_1.mp4',
      versionOf: 'v1',
      folderId: 'f1'
    });
    expect(job).not.toHaveProperty('replaces');
    expect((job!.options as { defaults: { operation: string } }).defaults.operation).toBe(
      'unstitch'
    );
  });

  it('replaces through the trash where the storage keeps no versions', () => {
    const [job] = unstitchJobs(videos, 'replace', '', true);
    expect(job).toMatchObject({ outputName: 'BD_1.mp4', replaces: 'v1' });
    expect(job).not.toHaveProperty('versionOf');
  });

  it('puts the clean video beside the original under the prefix, the default when empty', () => {
    expect(unstitchJobs(videos, 'beside', 'x_', true)[0]).toMatchObject({
      outputName: 'x_BD_1.mp4'
    });
    expect(unstitchJobs(videos, 'beside', '  ', false)[0]!.outputName).toBe(
      `${DEFAULT_UNSTITCH_PREFIX}BD_1.mp4`
    );
    expect(unstitchJobs(videos, 'beside', 'x_', true)[0]).not.toHaveProperty('replaces');
  });
});

describe('«instead of the originals» where the trash takes catalogs along', () => {
  afterEach(() => vi.restoreAllMocks());

  const catalog = { id: 'c1', name: 'C' };

  function watch() {
    return {
      trash: vi.spyOn(teamApi, 'trashMaterial').mockResolvedValue({} as never),
      rename: vi.spyOn(teamApi, 'renameMaterial').mockResolvedValue({} as never)
    };
  }

  it.each([
    ['goes with the video', { leaving: [catalog], standing: [] }],
    ['goes on using the video', { leaving: [], standing: [catalog] }]
  ])('leaves the original alone when a catalog %s', async (_, effect) => {
    const calls = watch();
    vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue(effect);
    await expect(takeOriginalsPlace('t1', 'v1', 'clean', 'BD_1.mp4')).resolves.toBe(
      'teamUnstitchKeptBesideCatalog'
    );
    expect(calls.trash).not.toHaveBeenCalled();
    expect(calls.rename).not.toHaveBeenCalled();
  });

  it('leaves the original alone when the catalogs could not be read', async () => {
    const calls = watch();
    vi.spyOn(spaceStorageApi, 'deletionEffect').mockRejectedValue(new Error('NETWORK'));
    await expect(takeOriginalsPlace('t1', 'v1', 'clean', 'BD_1.mp4')).resolves.toBe(
      'teamUnstitchKeptUnchecked'
    );
    expect(calls.trash).not.toHaveBeenCalled();
  });

  it('takes the place of a video no catalog uses', async () => {
    const calls = watch();
    vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
    await expect(takeOriginalsPlace('t1', 'v1', 'clean', 'BD_1.mp4')).resolves.toBe(null);
    expect(calls.trash).toHaveBeenCalledWith(expect.objectContaining({ materialId: 'v1' }));
    expect(calls.rename).toHaveBeenCalledWith(
      expect.objectContaining({ materialId: 'clean', newName: 'BD_1.mp4' })
    );
  });
});
