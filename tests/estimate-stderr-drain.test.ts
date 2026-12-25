import { afterEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CompressionJob } from '../packages/shared/src/types.js';
import { makeJob } from './helpers.js';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { waitFor } from './support/wait.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/*
 * An estimate sample must finish however much FFmpeg says on the way.
 *
 * On 1.8.5 a sample of an AV1 source sat for thirteen hours: the bundled FFmpeg cannot
 * decode AV1 on a Mac without AV1 hardware, logs three lines for every packet, and the
 * agent never read the pipe. Once it held 64 KB FFmpeg blocked on its next write, and the
 * estimate queue waited on it until the agent restarted. The stand-in below says 256 KB
 * and then writes its sample, which is the same pipe filling without the codec.
 */

// The stand-in is a shell script, and Windows starts only a real program in FFmpeg's place.
const describePosix = describeRequiring.bind(null, requirePlatform('darwin', 'linux'));

let directory = '';
afterEach(async () => {
  if (directory) await removeTemporaryDirectory(directory);
  directory = '';
});

describePosix('estimate samples and FFmpeg output', () => {
  it('finishes a sample whose FFmpeg writes far more than a pipe holds', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'estimate-stderr-'));
    const source = path.join(directory, 'source.mp4');
    expect(await makeVideo(source)).toBe(0);

    const talkative = path.join(directory, 'ffmpeg');
    await writeFile(
      talkative,
      [
        '#!/bin/sh',
        'for argument in "$@"; do output="$argument"; done',
        "head -c 262144 /dev/zero | tr '\\000' e >&2",
        'printf sample > "$output"',
        'exit 0',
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
      await waitFor(() => ['estimated', 'unavailable'].includes(jobs[0].estimateStatus), {
        timeoutMs: 20_000,
        describe: 'the estimate to settle although FFmpeg filled its pipe'
      });
      // The sample counted as read: a six-byte stand-in is too little to price a file, which
      // is a verdict on the numbers, reached only after FFmpeg had exited cleanly.
      expect(jobs[0].estimateErrorCode ?? null).not.toBe('ESTIMATE_SAMPLES_UNREADABLE');
      expect(jobs[0].estimateErrorCode ?? null).not.toBe('MEDIA_TOOL_UNAVAILABLE');
    } finally {
      await worker.shutdown();
    }
  }, 30_000);
});

function makeEstimationJob(inputPath: string) {
  return makeJob('talkative', 'ready', {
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
        '2',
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
