import { afterEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CompressionJob } from '../packages/shared/src/types.js';
import { makeJob } from './helpers.js';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { waitFor } from './support/wait.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/*
 * A source FFmpeg has no decoder for is named as such, after one sample rather than all.
 *
 * The stand-in answers the way the bundled FFmpeg 7.1 answers an AV1 source on a Mac
 * without AV1 hardware: the three lines for every packet, then exit 69 and no output. Each
 * sample reads the whole file to fail, so the estimate stops at the first one.
 */

// The stand-in is a shell script, and Windows starts only a real program in FFmpeg's place.
const describePosix = describeRequiring.bind(null, requirePlatform('darwin', 'linux'));

let directory = '';
afterEach(async () => {
  if (directory) await removeTemporaryDirectory(directory);
  directory = '';
});

describePosix('estimate of a source FFmpeg cannot decode', () => {
  it('says the codec is unsupported and stops after the first sample', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'estimate-codec-'));
    const source = path.join(directory, 'source.mp4');
    expect(await makeVideo(source)).toBe(0);

    const calls = path.join(directory, 'calls');
    const talkative = path.join(directory, 'ffmpeg');
    await writeFile(
      talkative,
      [
        '#!/bin/sh',
        `echo call >> '${calls}'`,
        'for packet in 1 2 3 4 5 6 7 8; do',
        `  echo "[av1 @ 0x1] Your platform doesn't support hardware accelerated AV1 decoding." >&2`,
        "  echo '[av1 @ 0x1] Failed to get pixel format.' >&2",
        "  echo '[vist#0:0/av1 @ 0x2] Error submitting packet to decoder: Function not implemented' >&2",
        'done',
        'exit 69',
        ''
      ].join('\n')
    );
    await chmod(talkative, 0o755);

    const previous = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = talkative;
    const { EstimationWorker } = await import('../apps/agent/src/estimate/worker.js');
    const { EstimateCache } = await import('../apps/agent/src/estimate/cache.js');
    if (previous === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previous;

    const jobs: CompressionJob[] = [makeEstimationJob(source)];
    const worker = new EstimationWorker(
      () => jobs,
      (id, patch) =>
        Object.assign(
          jobs.find(job => job.id === id)!,
          patch
        ),
      () => false,
      new EstimateCache(path.join(directory, 'cache.json'))
    );
    await worker.init();
    try {
      await waitFor(() => jobs[0].estimateStatus === 'unavailable', {
        timeoutMs: 20_000,
        describe: 'the estimate to give up on the source'
      });
      expect(jobs[0].estimateErrorCode).toBe('UNSUPPORTED_CODEC');
      expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(1);
    } finally {
      await worker.shutdown();
    }
  }, 30_000);
});

function makeEstimationJob(inputPath: string) {
  return makeJob('undecodable', 'ready', {
    inputPath,
    outputPath: `${inputPath}.out.mp4`,
    fileName: path.basename(inputPath),
    originalSize: 10_000,
    durationSeconds: null,
    sourceWidth: null,
    sourceHeight: null,
    sourceFrameRate: null,
    sourceBitrate: null,
    sourceCodec: null
  });
}

function makeVideo(file: string) {
  return new Promise<number | null>((resolve, reject) => {
    const process = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=96x54:rate=5',
        '-t',
        '30',
        '-c:v',
        'libx264',
        '-an',
        file
      ],
      { shell: false }
    );
    process.on('error', reject);
    process.on('close', resolve);
  });
}
