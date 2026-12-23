import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { planStitch, type StitchScreens } from '../packages/shared/src/stitcher.js';
import type { VideoAsset } from '../packages/shared/src/types.js';
import { createEndVideoTailFactory } from '../apps/agent/src/compressor/end-video-tail.js';
import { VideoAssetError } from '../apps/agent/src/images/video-store.js';
import { PreparedBodyCache } from '../apps/agent/src/stitcher/body-cache.js';
import { stitchEndVideo } from '../apps/agent/src/stitcher/end-video.js';
import { runStitchPipeline } from '../apps/agent/src/stitcher/pipeline.js';
import { probeSource } from '../apps/agent/src/stitcher/probe.js';
import { describeRequiring } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

/**
 * The local stitcher's video end through the real pipeline, on media of a few small seconds: the
 * clip is repeated to the length, brings no sound, and the file keeps one constant rate.
 */

let directory = '';
vi.mock('../apps/agent/src/files/support-dir.js', () => ({
  applicationSupportRoot: () => directory
}));

const run = promisify(execFile);
const ffmpeg = (...args: string[]) =>
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

/** The join counts in ticks, so a constant rate reads a hair off a whole number. */
async function averageRate(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    ...['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=avg_frame_rate'],
    ...['-of', 'default=nw=1:nk=1', file]
  ]);
  const [frames = 0, seconds = 1] = stdout.trim().split('/').map(Number);
  return frames / seconds;
}

const OWN: VideoAsset = {
  id: '11111111-1111-4111-8111-111111111111',
  fileName: 'clip.mp4',
  size: 1000,
  durationSeconds: 1,
  width: 160,
  height: 120,
  extension: '.mp4'
};

describeRequiring(ffmpegBinaries, 'stitching a video end locally', () => {
  let body = '';
  let clip = '';
  let photo = '';

  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-stitch-end-'));
    body = path.join(directory, 'body.mp4');
    clip = path.join(directory, 'clip.mp4');
    photo = path.join(directory, 'photo.png');
    const media = (size: string, rate: number, seconds: number, tone: number, file: string) =>
      ffmpeg(
        ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`],
        ...['-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000:duration=${seconds}`],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25'],
        ...['-c:a', 'aac', '-ac', '2', '-shortest', file]
      );
    await media('180x320', 25, 2, 440, body);
    await media('160x120', 24, 1, 1200, clip);
    await ffmpeg('-f', 'lavfi', '-i', 'color=c=red:s=180x320', '-frames:v', '1', photo);
  }, 120_000);
  afterAll(async () => {
    if (directory) await removeTemporaryDirectory(directory);
  });

  async function stitch(options: { gone?: boolean; picture?: boolean }) {
    const probed = await probeSource(body);
    if (!probed.ok) throw new Error(probed.error);
    const screens: StitchScreens = {
      startImageId: null,
      endImageId: options.picture ? 'photo' : null,
      fitMode: 'cover',
      endDurationSeconds: 3,
      startDurationSeconds: null,
      endKind: 'video',
      endVideo: OWN
    };
    const planned = planStitch(
      probed.value,
      { startSeconds: 0, endSeconds: 0, adjustedByUser: false },
      screens,
      'stitch'
    );
    if (!planned.ok) throw new Error(planned.error);
    const end = stitchEndVideo(
      createEndVideoTailFactory({
        videoStore: {
          validate: async () => {
            if (options.gone) throw new VideoAssetError('VIDEO_UNAVAILABLE');
            return clip;
          }
        },
        refusals: { isRefused: async () => false, refuse: async () => {} },
        cacheRoot: path.join(directory, 'cache')
      }),
      OWN
    );
    const produced = await runStitchPipeline({
      request: {
        profile: probed.value,
        plan: planned.value,
        screens,
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir: await mkdtemp(path.join(directory, 'run-')),
      threads: 2,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: directory }),
      tailVideo: end.provider
    });
    return { produced, tail: end.summary() };
  }

  it('repeats a short clip to the length at the body rate, every key picture seekable', async () => {
    const { produced, tail } = await stitch({});
    if (!produced.ok) throw new Error(produced.error);
    expect(tail).toEqual({ kind: 'video', source: 'own', failures: [] });
    expect(produced.verification.mismatches).toEqual([]);
    expect(produced.verification.frameCount).toBe(5 * 25);
    // The container rounds a 5 s length by a millisecond (0.005 fps); one lost frame is 0.2.
    expect(await averageRate(produced.stagedPath)).toBeCloseTo(25, 1);
    // Cut in at a key picture of the tail, the rest has to decode without a complaint.
    const seek = await run('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'warning', '-ss', '3.1', '-i', produced.stagedPath],
      ...['-f', 'null', '-']
    ]);
    expect(seek.stderr.trim()).toBe('');
  }, 120_000);

  it('holds the picture when the video is gone from the disk', async () => {
    const { produced, tail } = await stitch({ gone: true, picture: true });
    if (!produced.ok) throw new Error(produced.error);
    expect(tail).toEqual({ kind: 'image', failures: ['VIDEO_UNAVAILABLE'] });
    expect(await averageRate(produced.stagedPath)).toBeCloseTo(25, 1);
  }, 120_000);

  it('says so when there is no picture either', async () => {
    const { produced } = await stitch({ gone: true });
    expect(produced).toEqual({ ok: false, error: 'STITCH_VIDEO_UNAVAILABLE' });
  }, 120_000);
});
