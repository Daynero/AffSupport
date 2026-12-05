// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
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
