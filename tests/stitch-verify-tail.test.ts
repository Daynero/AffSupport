import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { SourceProfile, StitchPlan } from '../packages/shared/src/stitcher.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import {
  compareToPlan,
  measureOutput,
  measureOutputByTail,
  verifyOutput
} from '../apps/agent/src/stitcher/verify.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A long finished file is measured by its packet count and the packets of its last seconds.
 * That is only allowed to be faster: on real files it has to give the measurement the
 * packet-by-packet probe gives, number for number, and decline whenever it cannot.
 */

let directory: string;
let reordered: string;
let held: string;
let short: string;

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

describeRequiring(ffmpegBinaries, 'measuring a long finished file by its end', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-verify-tail-'));
    reordered = path.join(directory, 'reordered.mp4');
    held = path.join(directory, 'held.mp4');
    short = path.join(directory, 'short.mp4');
    // Moving pictures with B-frames to the very end: the last packet of the file is not the
    // last picture shown, which is the case the packet list is read for.
    await ffmpeg([
      ...['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'],
      ...['-t', '130', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '3', '-g', '300'],
      ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', reordered]
    ]);
    // The shape of a re-stitched creative's screen: one picture held at sixty frames a
    // second, a full picture only every 9 000 frames, so the end is read from far back.
    await ffmpeg([
      ...['-f', 'lavfi', '-i', 'color=c=navy:size=320x180:rate=60'],
      ...['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'],
      ...['-t', '200', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-g', '9000'],
      ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', held]
    ]);
    await ffmpeg([
      ...['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30'],
      ...['-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', short]
    ]);
  }, 120_000);

  afterAll(async () => {
    await removeTemporaryDirectory(directory);
  });

  it('gives the packet-by-packet measurement of a file whose last pictures are reordered', async () => {
    const full = await measureOutput(reordered);
    expect(full).not.toBeNull();
    expect(full!.frameCount).toBe(3900);
    expect(await measureOutputByTail(reordered)).toEqual(full);
  });

  it('gives the packet-by-packet measurement of a held screen with far-apart full pictures', async () => {
    const full = await measureOutput(held);
    expect(full).not.toBeNull();
    expect(full!.frameCount).toBe(12_000);
    expect(await measureOutputByTail(held)).toEqual(full);
  });

  it('declines a short file and a file it cannot read, so they are measured the long way', async () => {
    expect(await measureOutputByTail(short)).toBeNull();
    expect(await measureOutputByTail(path.join(directory, 'absent.mp4'))).toBeNull();
    expect(await measureOutput(short)).not.toBeNull();
  });

  it('verifies a long file and a short one to the verdict the full measurement gives', async () => {
    for (const file of [held, reordered, short]) {
      const full = await measureOutput(file);
      const plan = {
        promisedDurationSeconds: full!.videoTrackSeconds,
        promisedFrameCount: full!.frameCount
      } as StitchPlan;
      const profile = {
        videoCodec: full!.videoCodec,
        audioCodec: full!.audioCodec,
        hasAudio: full!.audioCodec !== null,
        audioSampleRate: 48_000,
        frameRate: file === held ? 60 : 30,
        width: full!.width,
        height: full!.height,
        pixelFormat: full!.pixelFormat
      } as SourceProfile;
      const verified = await verifyOutput(file, plan, profile);
      expect(verified).toEqual(compareToPlan(full!, plan, profile));
      expect(verified?.withinTolerance).toBe(true);
      // And it still refuses what the full measurement refuses: a file a second too short.
      const longer = { ...plan, promisedDurationSeconds: plan.promisedDurationSeconds + 1 };
      expect((await verifyOutput(file, longer, profile))?.mismatches).toContain('duration');
    }
  });
});
