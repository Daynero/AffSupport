import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from './support/wait.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The file-manager host waits for `/native/actions` to answer. A cold or slow ffprobe takes
 * half a minute a file, so the transcription queue hands the job over before probing it.
 */
const probe = vi.hoisted(() => ({ releases: [] as (() => void)[] }));

vi.mock('../apps/agent/src/ffmpeg/tools.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/ffmpeg/tools.js')>()),
  probeDuration: () =>
    new Promise<number>(resolve => {
      probe.releases.push(() => resolve(12));
    })
}));

const { TranscriptionQueue } = await import('../apps/agent/src/queue/transcription-queue.js');

let directory = '';

afterEach(async () => {
  probe.releases.length = 0;
  if (directory) await removeTemporaryDirectory(directory);
  directory = '';
});

describe('adding a file for the file manager', () => {
  it('answers with the job before its probe, probing one file at a time', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'finder-acknowledge-'));
    const files = [path.join(directory, 'a.mp4'), path.join(directory, 'b.mp4')];
    for (const file of files) await writeFile(file, 'video');
    const queue = new TranscriptionQueue({ ffmpeg: false, whisper: false }, () => {});

    const ids: string[] = [];
    for (const file of files) ids.push((await queue.addLocalTracked(file)).jobId as string);

    expect(ids.map(id => queue.jobSnapshot(id)?.status)).toEqual(['analyzing', 'analyzing']);
    // An update must not take the files away while they are only on their way.
    expect(queue.workActive()).toBe(true);
    await waitFor(() => probe.releases.length === 1, { describe: 'the first probe' });

    probe.releases[0]();
    await waitFor(() => probe.releases.length === 2, { describe: 'the second probe' });
    expect(queue.jobSnapshot(ids[0])).toMatchObject({ status: 'ready', durationSeconds: 12 });

    probe.releases[1]();
    await waitFor(() => !queue.workActive(), { describe: 'the probes to finish' });
    expect(queue.jobSnapshot(ids[1])?.status).toBe('ready');
  });
});
