import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { planStitch, type StitchScreens } from '../packages/shared/src/stitcher.js';
import {
  DiagnosticsLog,
  setActiveDiagnosticsLog
} from '../apps/agent/src/server/diagnostics-log.js';
import { createRestitchDelegate } from '../apps/agent/src/team-bridge/restitch.js';
import { PreparedBodyCache } from '../apps/agent/src/stitcher/body-cache.js';
import { topLevelLayout } from '../apps/agent/src/stitcher/body-first.js';
import { runStitchPipeline } from '../apps/agent/src/stitcher/pipeline.js';
import { detectStitching } from '../apps/agent/src/stitcher/plan.js';
import { probeSource } from '../apps/agent/src/stitcher/probe.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import { measureSegment } from '../apps/agent/src/stitcher/verify.js';
import { probeBodyFrameRate, probeMedia } from '../apps/agent/src/ffmpeg/tools.js';
import { detectStaticEdgeTrims } from '../apps/agent/src/images/static-edges.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The whole pipeline against a real media engine, on a creative shaped like the ones this
 * tool exists for: a one-frame photo intro, moving content, and a long photo outro, all
 * encoded in one pass — which is what the compressor produces and therefore what has to be
 * taken apart again.
 *
 * Small on purpose (320×320). Every assertion here is about structure and correctness;
 * the performance numbers belong to `quickstart.md`, where they are measured at full size.
 */

let directory = '';
// Keep silence banks isolated too: a cold-cache regression must not depend on the
// developer's installed Soty data or write new banks into it.
vi.mock('../apps/agent/src/files/support-dir.js', () => ({
  applicationSupportRoot: () => directory
}));
let legacy = '';
let clean = '';
let photoTail = '';
let cardThenPhoto = '';
let bframeCut = '';
let photo = '';

const SCREENS: StitchScreens = {
  startImageId: 'start',
  endImageId: 'end',
  fitMode: 'cover',
  endDurationSeconds: 6,
  startDurationSeconds: null
};

/** The compressor library the space draws from, as the agent would report it. */
const library = {
  enabled: true,
  startEnabled: true,
  endEnabled: true,
  startImages: [
    {
      id: 'start',
      fileName: 'start.png',
      width: 320,
      height: 320,
      size: 10,
      mimeType: 'image/png' as const,
      extension: '.png' as const
    }
  ],
  endImages: [
    {
      id: 'end',
      fileName: 'end.png',
      width: 320,
      height: 320,
      size: 10,
      mimeType: 'image/png' as const,
      extension: '.png' as const
    }
  ],
  disabledImageIds: [],
  replaceExisting: true,
  finalDurationMode: 'custom' as const,
  customFinalDurationSeconds: 6,
  startDurationMode: 'one-frame' as const,
  customStartDurationMs: 100,
  fitMode: 'cover' as const
};

/** What a space stores: ids and choices, never pictures. */
const spaceDefaults = {
  operation: 'restitch' as const,
  startImageIds: ['start'],
  endImageIds: ['end'],
  fitMode: 'cover' as const,
  finalDurationMode: 'custom' as const,
  customFinalDurationSeconds: 6,
  configured: true,
  updatedAt: '2026-09-02T00:00:00.000Z',
  updatedBy: 'someone'
};

/**
 * Narrowing that fails rather than skips: a bare early return inside a test callback reports
 * as passed, which is the failure mode this repository lints against.
 */
function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(String(result.error));
  return result.value;
}

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

/** The colour of one pixel, so a screen can be told from the body without eyes. */
async function pixelAt(file: string, seconds: number): Promise<string> {
  const result = await runTool('ffmpeg', [
    '-v',
    'error',
    '-ss',
    String(seconds),
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'scale=1:1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-'
  ]);
  return Buffer.from(result.stdout, 'binary').toString('hex');
}

async function stitch(
  source: string,
  screens = SCREENS,
  extra: {
    bodyFirst?: { minLeadingBytes: number };
    sharedRepeats?: { minSharedBytes: number };
    groupSamples?: boolean;
  } = {}
) {
  const probed = await probeSource(source);
  expect(probed.ok).toBe(true);
  if (!probed.ok) throw new Error(probed.error);
  const detected = await detectStitching(probed.value);
  const planned = planStitch(probed.value, detected, screens);
  expect(planned.ok).toBe(true);
  if (!planned.ok) throw new Error(planned.error);

  const workDir = await mkdtemp(path.join(directory, 'run-'));
  const produced = await runStitchPipeline({
    request: {
      profile: probed.value,
      plan: planned.value,
      screens,
      destination: { kind: 'beside' },
      outputSuffix: ''
    },
    workDir,
    threads: null,
    signal: new AbortController().signal,
    onChild: () => {},
    onStage: () => {},
    imagePathFor: async () => photo,
    bodies: new PreparedBodyCache({ root: directory }),
    ...extra
  });
  return { produced, plan: planned.value, detected, profile: probed.value };
}

describeRequiring(ffmpegBinaries, 'stitching a real creative', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-stitch-it-'));
    legacy = path.join(directory, 'legacy.mp4');
    clean = path.join(directory, 'clean.mp4');
    photoTail = path.join(directory, 'photo-tail.mp4');
    cardThenPhoto = path.join(directory, 'card-then-photo.mp4');
    bframeCut = path.join(directory, 'bframe-cut.mp4');
    photo = path.join(directory, 'photo.png');

    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=320x320:d=1',
      '-frames:v',
      '1',
      photo
    ]);
    // A creative in the shape the compressor makes: one photo frame, 6 s of motion, a 6 s
    // photo outro, all in a single encode — so the body does not start on a keyframe.
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=6',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x320:d=1',
      '-filter_complex',
      '[2:v]scale=320:320,setsar=1,format=yuv420p,fps=30,trim=end_frame=1,setpts=PTS-STARTPTS[sv];' +
        'anullsrc=r=48000:cl=stereo:d=0.0333[sa];' +
        '[0:v]setsar=1,format=yuv420p[mv];[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[ma];' +
        '[2:v]scale=320:320,setsar=1,format=yuv420p,fps=30,trim=duration=6,setpts=PTS-STARTPTS[ev];' +
        'anullsrc=r=48000:cl=stereo:d=6[ea];' +
        '[sv][sa][mv][ma][ev][ea]concat=n=3:v=1:a=1[v][a]',
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      // A keyframe every second, so the body has one to copy from after the group of frames
      // at the cut has been rebuilt. Real creatives carry one roughly every eight seconds;
      // this keeps the fixture short without removing the case being tested.
      '-g',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-fps_mode',
      'cfr',
      '-movflags',
      '+faststart',
      legacy
    ]);
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=6',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-fps_mode',
      'cfr',
      '-movflags',
      '+faststart',
      clean
    ]);
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=9',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=9',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-g',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      bframeCut
    ]);
    /*
     * The shape that broke the detector on a real file: a long tail held on a *detailed*
     * picture.
     *
     * The other fixtures end on a flat colour, whose keyframe costs almost nothing — so any
     * way of measuring the tail called it cheap. A photograph's keyframe is enormous, and a
     * measurement that averaged it over the two seconds after it declared a 50-minute screen
     * more expensive than the footage it followed and threw the screen away. Noise is the
     * cheapest way to ask for an expensive keyframe; held from a file rather than generated
     * per frame, because the point is a picture that does not change.
     */
    const noise = path.join(directory, 'noise.png');
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'nullsrc=s=320x320:d=1,geq=random(1)*255:128:128,format=yuv420p',
      '-frames:v',
      '1',
      noise
    ]);
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=6',
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      '20',
      '-i',
      noise,
      '-filter_complex',
      '[0:v]setsar=1,format=yuv420p[mv];[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[ma];' +
        '[2:v]scale=320:320,setsar=1,format=yuv420p,fps=30[ev];' +
        'anullsrc=r=48000:cl=stereo:d=20[ea];' +
        '[mv][ma][ev][ea]concat=n=2:v=1:a=1[v][a]',
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-fps_mode',
      'cfr',
      '-movflags',
      '+faststart',
      photoTail
    ]);
    /*
     * Two held pictures at the tail, which is what a real creative looks like: its own end
     * card, and then the photo screen someone appended after it.
     *
     * The card hides from the search that anchors on the last frame of the file — it does not
     * match the photo, so the run stops at the card's last frame and the card is left behind,
     * five seconds of the previous stitching sitting in front of the new one. The card is a
     * flat colour rather than a photograph, and cheap, which is exactly why telling it from
     * the body needs more than one measurement.
     */
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=6',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x101828:s=320x320:rate=30:duration=5',
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      '20',
      '-i',
      noise,
      '-filter_complex',
      '[0:v]setsar=1,format=yuv420p[mv];[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[ma];' +
        '[2:v]setsar=1,format=yuv420p,fps=30[cv];anullsrc=r=48000:cl=stereo:d=5[ca];' +
        '[3:v]scale=320:320,setsar=1,format=yuv420p,fps=30[ev];' +
        'anullsrc=r=48000:cl=stereo:d=20[ea];' +
        '[mv][ma][cv][ca][ev][ea]concat=n=3:v=1:a=1[v][a]',
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-fps_mode',
      'cfr',
      '-movflags',
      '+faststart',
      cardThenPhoto
    ]);
  }, 180_000);

  afterAll(async () => {
    await removeTemporaryDirectory(directory);
  });

  it('finds the screens a one-pass creative was built with', async () => {
    const probed = { ok: true as const, value: unwrap(await probeSource(legacy)) };
    const detected = await detectStitching(probed.value);
    expect(detected.startSeconds).toBeGreaterThan(0);
    expect(detected.startSeconds).toBeLessThan(0.5);
    expect(detected.endSeconds).toBeGreaterThan(5);
  }, 60_000);

  it('preserves the moving body and a one-frame intro boundary behind a sparse long screen', async () => {
    const sparse = path.join(directory, 'sparse-tail.mp4');
    const made = await runTool('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x160:r=30:d=0.033333',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x160:r=30:d=6',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x160:r=1:d=120',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map',
      '[v]',
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-g',
      '30',
      sparse
    ]);
    expect(made.code).toBe(0);
    const profile = unwrap(await probeSource(sparse));
    expect(profile.frameRate).toBeCloseTo(30);
    // A container may declare a common multiple of the body's cadence.
    expect(await probeBodyFrameRate(sparse, 120)).toBeCloseTo(30);
    const detected = await detectStitching(profile);
    expect(detected.startSeconds).toBeCloseTo(1 / 30, 5);
    expect(profile.durationSeconds - detected.endSeconds).toBeCloseTo(6 + 1 / 30, 1);

    // The compressor and its estimate worker use this probe/scan pair.
    const media = await probeMedia(sparse);
    expect(media.frameRate).toBeCloseTo(30);
    const trims = await detectStaticEdgeTrims(sparse, media.duration!, media.frameRate!);
    expect(trims.startSeconds).toBeCloseTo(1 / 30, 5);
    expect(media.duration! - trims.endSeconds).toBeCloseTo(6 + 1 / 30, 1);

    const plan = unwrap(planStitch(profile, detected, SCREENS, 'unstitch'));
    const workDir = await mkdtemp(path.join(directory, 'sparse-unstitch-'));
    const produced = await runStitchPipeline({
      request: {
        profile,
        plan,
        screens: SCREENS,
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir,
      threads: null,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: workDir })
    });
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.videoTrackSeconds).toBeCloseTo(6, 0);
    expect(produced.verification.frameCount).toBeGreaterThanOrEqual(175);
  }, 120_000);

  it('recovers a truncated copied body without shortening the promised result', async () => {
    const profile = unwrap(await probeSource(legacy));
    const plan = unwrap(planStitch(profile, await detectStitching(profile), SCREENS, 'unstitch'));
    const workDir = await mkdtemp(path.join(directory, 'truncated-body-'));
    const produced = await runStitchPipeline({
      request: {
        profile: { ...profile, frameRate: 1.1 },
        plan,
        screens: SCREENS,
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir,
      threads: null,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: workDir })
    });
    expect(produced.ok).toBe(true);
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.videoTrackSeconds).toBeCloseTo(6, 0);
    expect(produced.verification.withinTolerance).toBe(true);
  }, 120_000);

  // Production 2026-11-24 (onemedia, «KZ v12»): a creative whose sound ends before its picture
  // failed every re-stitch with BODY_RECOVERY_VERIFICATION_FAILED.
  it('stitches a creative whose sound ends before its picture', async () => {
    const shortSound = path.join(directory, 'short-sound.mp4');
    await ffmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x320:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=4.5',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '30',
      '-c:a',
      'aac',
      shortSound
    ]);
    const { produced } = await stitch(shortSound);
    expect(produced.ok, produced.ok ? '' : produced.error).toBe(true);
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.withinTolerance).toBe(true);
  }, 120_000);

  it('places the end screen after every B-frame of the cut body', async () => {
    const profile = unwrap(await probeSource(bframeCut));
    const screens = { ...SCREENS, startImageId: null, endDurationSeconds: 1200 };
    const plan = unwrap(
      planStitch(profile, { startSeconds: 0, endSeconds: 0.43, adjustedByUser: true }, screens)
    );
    const workDir = await mkdtemp(path.join(directory, 'bframe-seam-'));
    const produced = await runStitchPipeline({
      request: { profile, plan, screens, destination: { kind: 'beside' }, outputSuffix: '' },
      workDir,
      threads: null,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: workDir })
    });
    if (!produced.ok) throw new Error(produced.error);
    const packets = await runTool('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=pts_time',
      '-of',
      'csv=p=0',
      produced.stagedPath
    ]);
    const times = packets.stdout
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(Number)
      .filter(Number.isFinite);
    // The screen is the last pictures of the file, one per frame period of the body.
    const screenFrames = plan.endScreen?.frames ?? 0;
    expect(screenFrames).toBe(Math.round(1200 * profile.frameRate));
    const firstScreenIndex = times.length - screenFrames;
    expect(firstScreenIndex).toBeGreaterThan(0);
    const previousBodyPresentation = Math.max(...times.slice(0, firstScreenIndex));
    expect(times[firstScreenIndex]!).toBeGreaterThan(previousBodyPresentation);
    // And from there the file keeps the body's own rate to its last frame: no gap for a
    // re-encoder to average into a slideshow.
    const period = 1 / profile.frameRate;
    for (let index = firstScreenIndex + 1; index < times.length; index += 1)
      expect(Math.abs(times[index]! - times[index - 1]! - period)).toBeLessThan(period * 0.02);
  }, 120_000);

  it('re-stitches it into a file that matches what it promised', async () => {
    const { produced } = await stitch(legacy);
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.mismatches).toEqual([]);
    expect(produced.verification.withinTolerance).toBe(true);
    // The two tracks agreeing is the assertion that catches a screen whose timestamps run
    // backwards into the body — the defect that B-frames at 1 fps produced.
    expect(
      Math.abs(produced.verification.videoTrackSeconds - produced.verification.audioTrackSeconds)
    ).toBeLessThan(0.1);
    expect(produced.verification.width).toBe(320);
    expect(produced.verification.pixelFormat).toBe('yuv420p');
  }, 120_000);

  it('leaves the new end screen seekable (D2)', async () => {
    const { produced, plan } = await stitch(legacy);
    if (!produced.ok) throw new Error(produced.error);
    const middleOfEndScreen =
      produced.verification.durationSeconds - (plan.endScreen?.durationSeconds ?? 0) / 2;
    // A single-frame end screen returns nothing here; one with a picture per frame returns the photo.
    expect(await pixelAt(produced.stagedPath, middleOfEndScreen)).not.toBe('');
  }, 120_000);

  it('carries the body over without re-encoding it', async () => {
    const { produced, plan } = await stitch(legacy);
    if (!produced.ok) throw new Error(produced.error);
    // Past the one group of frames that had to be rebuilt at the cut, every packet is the
    // source's own — compared by encoded-frame hash, so "the same" means bit-for-bit rather
    // than merely looking alike.
    expect(plan.headReencodeUntilSeconds).not.toBeNull();
    expect(plan.headReencodeUntilSeconds ?? 0).toBeLessThan(plan.bodyEndSeconds);
    const output = await frameHashes(produced.stagedPath);
    const source = await frameHashes(legacy);
    const shared = source.filter(hash => output.includes(hash));
    // The copied stretch of this fixture is about four of its six body seconds.
    expect(shared.length).toBeGreaterThan(100);
  }, 120_000);

  it('lays the result out as the muxer does unless grouping is asked for, as release 1.8.1 did', async () => {
    const { produced } = await stitch(legacy);
    if (!produced.ok) throw new Error(produced.error);
    const remuxed = path.join(directory, 'remuxed.mp4');
    await ffmpeg([
      '-y',
      '-i',
      produced.stagedPath,
      '-map',
      '0',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      remuxed
    ]);
    const made = await indexCounts(produced.stagedPath);
    const left = await indexCounts(remuxed);
    expect(made.samples).toBeGreaterThan(100);
    expect(made.samples).toBe(left.samples);
    // The tracks alternate sample by sample, as the muxer writes them left to itself.
    expect(made.chunks).toBe(left.chunks);
  }, 120_000);

  it('writes a second of each track to a chunk, and every packet stays the one it was', async () => {
    const { produced } = await stitch(legacy, SCREENS, { groupSamples: true });
    if (!produced.ok) throw new Error(produced.error);
    // The same file as the muxer lays it out left to itself: the tracks alternate sample by
    // sample, and every such run is a chunk with its own rows in the index.
    const alone = path.join(directory, 'ungrouped.mp4');
    await ffmpeg([
      '-y',
      '-i',
      produced.stagedPath,
      '-map',
      '0',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      alone
    ]);
    const grouped = await indexCounts(produced.stagedPath);
    const ungrouped = await indexCounts(alone);
    expect(grouped.samples).toBe(ungrouped.samples);
    expect(grouped.samples).toBeGreaterThan(100);
    expect(grouped.chunks).toBeLessThan(ungrouped.chunks / 3);
    expect((await stat(produced.stagedPath)).size).toBeLessThan((await stat(alone)).size);
    // Only where the samples lie in the file changed: every packet of either track has the
    // timestamps, the length, the size and the key-frame mark it had, and the same bytes.
    for (const track of ['v:0', 'a:0']) {
      const before = await packetTable(alone, track);
      expect(before.split('\n').length).toBeGreaterThan(50);
      expect(await packetTable(produced.stagedPath, track)).toBe(before);
    }
    expect(await frameHashes(produced.stagedPath)).toEqual(await frameHashes(alone));
    for (const field of ['r_frame_rate', 'avg_frame_rate', 'nb_frames'])
      expect(await videoFact(produced.stagedPath, field)).toBe(await videoFact(alone, field));
  }, 120_000);

  it('lays the body first when asked, as the same media the join made', async () => {
    const plain = await stitch(legacy);
    const first = await stitch(legacy, SCREENS, { bodyFirst: { minLeadingBytes: 1024 } });
    if (!plain.produced.ok) throw new Error(plain.produced.error);
    if (!first.produced.ok) throw new Error(first.produced.error);
    expect(await topLevelLayout(plain.produced.stagedPath)).toEqual([
      'ftyp',
      'moov',
      'free',
      'mdat'
    ]);
    expect(await topLevelLayout(first.produced.stagedPath)).toEqual([
      'ftyp',
      'mdat',
      'mdat',
      'moov'
    ]);
    // The two runs encode the same screens from the same plan, so their results are the same
    // packets; only where they lie differs.
    for (const track of ['v:0', 'a:0'])
      expect(await packetTable(first.produced.stagedPath, track)).toBe(
        await packetTable(plain.produced.stagedPath, track)
      );
    expect(await frameHashes(first.produced.stagedPath)).toEqual(
      await frameHashes(plain.produced.stagedPath)
    );
    // And the pipeline's own verification holds for the file that ships.
    const measured = await measureSegment(first.produced.stagedPath);
    expect(measured?.frameCount).toBe(first.produced.verification.frameCount);
    // A body too small to fill a part is left alone: the gain is the only reason to move it.
    const small = await stitch(legacy, SCREENS, {
      bodyFirst: { minLeadingBytes: 16 * 1024 * 1024 }
    });
    if (!small.produced.ok) throw new Error(small.produced.error);
    expect(await topLevelLayout(small.produced.stagedPath)).toEqual([
      'ftyp',
      'moov',
      'free',
      'mdat'
    ]);
  }, 180_000);

  it('stores the repeats of a long end screen once when asked, as the same media', async () => {
    // Two minutes of one picture: long enough for the empty frames to repeat by the kilobyte.
    const screens = { ...SCREENS, endDurationSeconds: 120 };
    const plain = await stitch(legacy, screens);
    const shared = await stitch(legacy, screens, { sharedRepeats: { minSharedBytes: 1024 } });
    const both = await stitch(legacy, screens, {
      bodyFirst: { minLeadingBytes: 1024 },
      sharedRepeats: { minSharedBytes: 1024 }
    });
    if (!plain.produced.ok) throw new Error(plain.produced.error);
    if (!shared.produced.ok) throw new Error(shared.produced.error);
    if (!both.produced.ok) throw new Error(both.produced.error);
    const sizeOf = async (file: string) => (await stat(file)).size;
    // On its own the index stays in front; with the body first it goes last, as without it.
    expect(await topLevelLayout(shared.produced.stagedPath)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(await topLevelLayout(both.produced.stagedPath)).toEqual([
      'ftyp',
      'mdat',
      'mdat',
      'moov'
    ]);
    const plainBytes = await sizeOf(plain.produced.stagedPath);
    expect(await sizeOf(shared.produced.stagedPath)).toBeLessThan(plainBytes - 1024);
    expect(await sizeOf(both.produced.stagedPath)).toBeLessThan(plainBytes - 1024);
    // The three runs encode the same screens from the same plan: the same packets, the same
    // frames, the same rates — only where the bytes lie differs.
    for (const made of [shared, both]) {
      if (!made.produced.ok) throw new Error(made.produced.error);
      for (const track of ['v:0', 'a:0'])
        expect(await packetTable(made.produced.stagedPath, track)).toBe(
          await packetTable(plain.produced.stagedPath, track)
        );
      expect(await frameHashes(made.produced.stagedPath)).toEqual(
        await frameHashes(plain.produced.stagedPath)
      );
      for (const field of ['r_frame_rate', 'avg_frame_rate', 'nb_frames'])
        expect(await videoFact(made.produced.stagedPath, field)).toBe(
          await videoFact(plain.produced.stagedPath, field)
        );
      const measured = await measureSegment(made.produced.stagedPath);
      expect(measured?.frameCount).toBe(made.produced.verification.frameCount);
    }
    // A screen of a few seconds repeats too little to be worth an unusual file: left alone.
    const short = await stitch(legacy, SCREENS, { sharedRepeats: { minSharedBytes: 1024 * 1024 } });
    if (!short.produced.ok) throw new Error(short.produced.error);
    expect(await topLevelLayout(short.produced.stagedPath)).toEqual([
      'ftyp',
      'moov',
      'free',
      'mdat'
    ]);
  }, 240_000);

  it('finds a long screen held on a detailed photograph', async () => {
    const probed = { ok: true as const, value: unwrap(await probeSource(photoTail)) };
    const detected = await detectStitching(probed.value);
    // Twenty seconds of held picture after six of motion. The figure that matters is that
    // the screen was found at all: measured the wrong way it came back as zero.
    expect(detected.endSeconds).toBeGreaterThan(15);
    expect(probed.value.durationSeconds - detected.endSeconds).toBeGreaterThan(2);
  }, 120_000);

  it('finds an end screen whose keyframe falls between two milliseconds', async () => {
    // Thirty frames a second and a keyframe every 250: three still seconds, a cut that starts a
    // new group, and the next keyframe is at 11.333333, a third of a second into the held end.
    const file = path.join(directory, 'keyframe-between-milliseconds.mp4');
    const size = 's=180x320:r=30';
    await ffmpeg([
      ...['-f', 'lavfi', '-i', `color=c=navy:${size}:d=3`],
      ...['-f', 'lavfi', '-i', `testsrc2=${size}:d=8`],
      ...['-f', 'lavfi', '-i', `color=c=darkred:${size}:d=6`],
      ...['-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1,format=yuv420p[v]', '-map', '[v]'],
      ...['-c:v', 'libx264', '-g', '250', '-sc_threshold', '0'],
      ...['-force_key_frames', '0,3,11.333333', file]
    ]);
    const profile = unwrap(await probeSource(file));
    expect(profile.keyframeTimes.some(time => Math.abs(time - 11.333333) < 0.0001)).toBe(true);
    const detected = await detectStitching(profile);
    expect(detected.startSeconds).toBeCloseTo(3, 1);
    expect(detected.endSeconds).toBeCloseTo(6, 1);
  });

  it('takes the end card in front of the screen, not just the screen', async () => {
    const probed = { ok: true as const, value: unwrap(await probeSource(cardThenPhoto)) };
    const detected = await detectStitching(probed.value);
    // Twenty seconds of photo plus five of card. Finding only the photo is the defect: it
    // leaves the card between the body and the new screen.
    expect(detected.endSeconds).toBeGreaterThan(24);
    // …and the six seconds of motion in front of it are still there.
    expect(probed.value.durationSeconds - detected.endSeconds).toBeGreaterThan(4);
  }, 120_000);

  it('adds screens to a video that has none, and never trims one that is all motion', async () => {
    const probed = { ok: true as const, value: unwrap(await probeSource(clean)) };
    const detected = await detectStitching(probed.value);
    const planned = {
      ok: true as const,
      value: unwrap(planStitch(probed.value, detected, SCREENS))
    };
    // Whatever the detector thought it saw, a body has to remain.
    expect(planned.value.bodyEndSeconds - planned.value.bodyStartSeconds).toBeGreaterThan(1);

    const { produced } = await stitch(clean);
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.mismatches).toEqual([]);
    const measured = await measureSegment(produced.stagedPath);
    expect(measured?.durationSeconds ?? 0).toBeGreaterThan(6);
  }, 120_000);

  it('removes the screens and gives back the body', async () => {
    const probed = await probeSource(legacy);
    if (!probed.ok) throw new Error(probed.error);
    const detected = await detectStitching(probed.value);
    const planned = {
      ok: true as const,
      value: unwrap(planStitch(probed.value, detected, SCREENS, 'unstitch'))
    };
    expect(planned.value.startScreen).toBeNull();
    expect(planned.value.endScreen).toBeNull();

    const workDir = await mkdtemp(path.join(directory, 'unstitch-'));
    const produced = await runStitchPipeline({
      request: {
        profile: probed.value,
        plan: planned.value,
        screens: { ...SCREENS, startImageId: null, endImageId: null },
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir,
      threads: null,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: directory })
    });
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.mismatches).toEqual([]);
    // Six seconds of motion, back on its own, without the seven seconds of photo.
    expect(produced.verification.durationSeconds).toBeGreaterThan(5.5);
    expect(produced.verification.durationSeconds).toBeLessThan(7);
  }, 120_000);

  /**
   * A team delivery, end to end against the real engine.
   *
   * The rest of this file proves the pipeline; this proves the path a member actually takes —
   * the space's defaults in, a finished file out, the member's own bytes untouched, and the
   * body carried over rather than rebuilt.
   */
  it('re-stitches a launch with an automatic source frame and no image library or saved setup', async () => {
    const journal = new DiagnosticsLog({ file: null });
    setActiveDiagnosticsLog(journal);
    const profile = unwrap(await probeSource(legacy));
    const detected = await detectStitching(profile);
    const workDir = await mkdtemp(path.join(directory, 'automatic-launch-'));
    const delegate = createRestitchDelegate({
      embedding: () => {
        throw new Error('automatic launch must not require local settings');
      },
      imagePathFor: async () => {
        throw new Error('automatic launch must not require a library');
      },
      bodies: new PreparedBodyCache({ root: directory })
    });
    const delivered = await delegate({
      operationId: 'automatic-launch',
      workspace: workDir,
      sourceFile: legacy,
      sourceSizeBytes: (await stat(legacy)).size,
      sourceVersion: '1',
      sourceChecksum: null,
      options: {
        defaults: {
          ...spaceDefaults,
          startImageIds: [],
          endImageIds: [],
          sourceMode: 'drive',
          automaticEndFrame: true,
          startEnabled: false,
          endEnabled: true,
          finalDurationMode: 'custom',
          customFinalDurationSeconds: 2
        },
        screens: [],
        prepared: {
          materialId: 'material',
          driveVersion: '1',
          detectedStartSeconds: detected.startSeconds,
          detectedEndSeconds: detected.endSeconds,
          profile,
          unsupportedReason: null,
          preparedAt: ''
        }
      },
      signal: new AbortController().signal,
      onProgress: () => {},
      pausable: () => {}
    });
    const output = unwrap(await probeSource(delivered.file));
    const expectedBody = profile.durationSeconds - detected.startSeconds - detected.endSeconds;
    expect(output.durationSeconds).toBeCloseTo(expectedBody + 2, 0);
    expect(
      journal
        .since(0)
        .filter(record => record.code.startsWith('automatic_frame_'))
        .map(record => ({ code: record.code, runId: record.props?.runId }))
    ).toEqual([
      { code: 'automatic_frame_started', runId: 'automatic-launch' },
      { code: 'automatic_frame_completed', runId: 'automatic-launch' }
    ]);
    setActiveDiagnosticsLog(null);
    expect(delivered.sizeBytes).toBeGreaterThan(0);
  }, 120_000);

  it('delivers a space’s re-stitch from a prepared record, in seconds', async () => {
    const probed = unwrap(await probeSource(legacy));
    const detected = await detectStitching(probed);
    const before = createHash('sha256')
      .update(await readFile(legacy))
      .digest('hex');

    const workDir = await mkdtemp(path.join(directory, 'delivery-'));
    const delegate = createRestitchDelegate({
      embedding: () => library,
      imagePathFor: async () => photo,
      bodies: new PreparedBodyCache({ root: directory })
    });
    const started = Date.now();
    const delivered = await delegate({
      operationId: 'delivery-1',
      workspace: workDir,
      sourceFile: legacy,
      sourceSizeBytes: (await stat(legacy)).size,
      sourceVersion: '7',
      sourceChecksum: null,
      options: {
        defaults: spaceDefaults,
        // Prepared on some other machine: the path in it is theirs, and this run must work on
        // the copy in front of it.
        prepared: {
          materialId: 'material-1',
          driveVersion: '7',
          detectedStartSeconds: detected.startSeconds,
          detectedEndSeconds: detected.endSeconds,
          profile: { ...probed, path: '/somewhere/else/legacy.mp4' },
          unsupportedReason: null,
          preparedAt: '2026-09-02T00:00:00.000Z'
        }
      },
      signal: new AbortController().signal,
      onProgress: () => {},
      pausable: () => {}
    });

    expect(delivered.sizeBytes).toBeGreaterThan(0);
    // Prepared means the six-to-fourteen seconds of looking is not spent; what is left is the
    // local half of the budget, which is asserted rather than only recorded (SC-002).
    expect(Date.now() - started).toBeLessThan(5_000);
    // The one guarantee this cannot be forgiven for breaking: the member's file is theirs.
    expect(
      createHash('sha256')
        .update(await readFile(legacy))
        .digest('hex')
    ).toBe(before);
    // And the body it handed back is the source's own packets, not a re-encode of them.
    const output = await frameHashes(delivered.file);
    const source = await frameHashes(legacy);
    expect(source.filter(hash => output.includes(hash)).length).toBeGreaterThan(100);
  }, 180_000);

  it('declines a source the fast path cannot serve, without touching it', async () => {
    const hevc = path.join(directory, 'hevc.mp4');
    // Shipping FFmpeg decodes HEVC but deliberately does not ship an HEVC
    // encoder. Refusing an existing source must not depend on generating it.
    await copyFile(new URL('./fixtures/stitcher-hevc-hvc1.mp4', import.meta.url), hevc);
    const before = createHash('sha256')
      .update(await readFile(hevc))
      .digest('hex');
    const probed = { ok: true as const, value: unwrap(await probeSource(hevc)) };
    expect(planStitch(probed.value, await detectStitching(probed.value), SCREENS)).toEqual({
      ok: false,
      error: 'video-codec'
    });
    expect(
      createHash('sha256')
        .update(await readFile(hevc))
        .digest('hex')
    ).toBe(before);
  }, 120_000);

  /** Every encoded video frame's hash, so "the same frames" means bit-for-bit. */
  async function frameHashes(file: string): Promise<string[]> {
    const result = await runTool('ffmpeg', [
      '-v',
      'error',
      '-i',
      file,
      '-map',
      '0:v',
      '-c',
      'copy',
      '-f',
      'framemd5',
      '-'
    ]);
    return result.stdout
      .split('\n')
      .filter(line => line && !line.startsWith('#'))
      .map(line => line.trim().split(/\s+/).pop() ?? '');
  }

  /** Chunks and samples of an MP4, counted in its own index (`stco`/`co64`, `stsz`). */
  async function indexCounts(file: string): Promise<{ chunks: number; samples: number }> {
    const bytes = await readFile(file);
    const counts = { chunks: 0, samples: 0 };
    const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
    const walk = (start: number, end: number): void => {
      for (let at = start; at + 8 <= end;) {
        const size = bytes.readUInt32BE(at);
        const kind = bytes.toString('latin1', at + 4, at + 8);
        // The media data closes the file, with a size that may not fit this field.
        if (size < 8 || kind === 'mdat') return;
        if (containers.has(kind)) walk(at + 8, at + size);
        else if (kind === 'stco' || kind === 'co64') counts.chunks += bytes.readUInt32BE(at + 12);
        else if (kind === 'stsz') counts.samples += bytes.readUInt32BE(at + 16);
        at += size;
      }
    };
    walk(0, bytes.length);
    return counts;
  }

  /** Every packet of one track as the demuxer reads it: timestamps, length, size, flags. */
  async function packetTable(file: string, track: string): Promise<string> {
    const result = await runTool('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      track,
      '-show_entries',
      'packet=pts,dts,duration,size,flags',
      '-of',
      'csv',
      file
    ]);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  }

  async function videoFact(file: string, field: string): Promise<string> {
    const result = await runTool('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      `stream=${field}`,
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      file
    ]);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  }

  /**
   * 030 — a delivery whose pictures the server drew from the space's Drive pools.
   *
   * The screens arrive with the job and are resolved by the screen cache, never by the
   * compressor's library; and a phone photograph stored sideways comes out upright, because
   * the turn is read from its bytes and applied with FFmpeg's own autorotation switched off.
   */
  describe('a delivery with the space’s own pictures (030)', () => {
    const TEAM = '30000000-0000-4000-8000-0000000000f0';
    const materialOf = (n: number) => `32000000-0000-4000-8000-00000000000${n}`;

    /**
     * The first frame of a file, shrunk to 2×2 and read as RGB: four corners, twelve bytes.
     * Converted to RGB *before* the shrink: in 4:2:0 a 2×2 frame has one chroma sample, and
     * red and blue would average to purple.
     */
    async function corners(file: string, seekSeconds = 0): Promise<number[]> {
      const out = path.join(directory, `corners-${Date.now()}-${Math.random()}.rgb`);
      const result = await runTool('ffmpeg', [
        '-v',
        'error',
        '-ss',
        String(seekSeconds),
        '-i',
        file,
        '-frames:v',
        '1',
        '-vf',
        'format=rgb24,scale=2:2:flags=area',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-y',
        out
      ]);
      if (result.code !== 0) throw new Error(result.stderr);
      return [...(await readFile(out))];
    }
    const red = (px: number[]) => px[0]! > 150 && px[2]! < 100;
    const blue = (px: number[]) => px[2]! > 150 && px[0]! < 100;

    it('cuts with the drawn pictures from the cache, and stands a sideways photo upright', async () => {
      const { RESTITCH_FIXTURES, restitchFixturePath } =
        await import('./fixtures/restitch-images/index.js');
      const { TeamScreenCache, screenAssetId } =
        await import('../apps/agent/src/team-bridge/screen-cache.js');
      const { createHash: md5 } = await import('node:crypto');

      // A transfer that hands back the fixture the material names, as the edge function would.
      const byMaterial = new Map([
        [materialOf(1), 'exif-6.jpg' as const],
        [materialOf(2), 'plain.png' as const]
      ]);
      const cache = new TeamScreenCache(
        {
          transfer: {
            downloadSource: async request => {
              const name = byMaterial.get(request.operationId.slice('screen:'.length))!;
              const workspace = await mkdtemp(path.join(directory, 'screen-transfer-'));
              const file = path.join(workspace, 'source.bin');
              const bytes = await readFile(restitchFixturePath(name));
              await (await import('node:fs/promises')).writeFile(file, bytes);
              return {
                workspace,
                file,
                sizeBytes: bytes.length,
                sourceVersion: '1',
                sourceChecksum: md5('md5').update(bytes).digest('hex'),
                cleanup: async () => {}
              };
            }
          }
        },
        path.join(directory, 'TeamScreens')
      );
      const grant = {
        ticket: 't',
        purpose: 'download_range',
        expiresAt: '2099-01-01T00:00:00Z',
        maxRangeBytes: 1 << 20,
        maxUses: 10
      };
      const screens = [
        {
          slot: 'start' as const,
          materialId: materialOf(1),
          checksum: RESTITCH_FIXTURES['exif-6.jpg'].md5,
          mimeType: 'image/jpeg' as const,
          fileName: 'exif-6.jpg',
          sizeBytes: RESTITCH_FIXTURES['exif-6.jpg'].bytes,
          transfer: { transferUrl: 'https://edge.test/range', grant }
        },
        {
          slot: 'end' as const,
          materialId: materialOf(2),
          checksum: RESTITCH_FIXTURES['plain.png'].md5,
          mimeType: 'image/png' as const,
          fileName: 'plain.png',
          sizeBytes: RESTITCH_FIXTURES['plain.png'].bytes,
          transfer: { transferUrl: 'https://edge.test/range', grant }
        }
      ];

      const workDir = await mkdtemp(path.join(directory, 'delivery-030-'));
      const delegate = createRestitchDelegate({
        embedding: () => {
          throw new Error('the library must not be read for a job that carries screens');
        },
        imagePathFor: async () => null,
        screenCache: cache,
        bodies: new PreparedBodyCache({ root: directory })
      });
      const delivered = await delegate({
        operationId: 'delivery-030',
        teamId: TEAM,
        workspace: workDir,
        sourceFile: legacy,
        sourceSizeBytes: (await stat(legacy)).size,
        sourceVersion: '7',
        sourceChecksum: null,
        options: {
          defaults: {
            ...spaceDefaults,
            sourceMode: 'drive',
            fitMode: 'cover',
            // Two whole seconds of opening screen, so the sample below lands inside it.
            startDurationMode: 'custom',
            customStartDurationMs: 2000
          },
          prepared: null,
          screens,
          teamId: TEAM
        },
        signal: new AbortController().signal,
        onProgress: () => {},
        pausable: () => {}
      });
      expect(delivered.sizeBytes).toBeGreaterThan(0);
      // Both pictures live in the cache now, under the material and its bytes.
      expect(cache.pathFor(screenAssetId(screens[0]!))).toContain(
        RESTITCH_FIXTURES['exif-6.jpg'].md5
      );
      expect(cache.pathFor(screenAssetId(screens[1]!))).toContain(
        RESTITCH_FIXTURES['plain.png'].md5
      );

      // The opening screen is the sideways photo: stored red-left/blue-right with "turn 90° CW"
      // in EXIF, so upright it is red on top and blue below, and the cover crop keeps that.
      const opening = await corners(delivered.file, 0.5);
      const [tl, tr, bl, br] = [
        opening.slice(0, 3),
        opening.slice(3, 6),
        opening.slice(6, 9),
        opening.slice(9, 12)
      ];
      expect([red(tl), red(tr), blue(bl), blue(br)]).toEqual([true, true, true, true]);

      // The closing screen is the plain picture: red left, blue right, as stored. Sampled in the
      // middle of its six seconds: at one frame a second the last half-second may hold no frame.
      const probedOut = unwrap(await probeSource(delivered.file));
      const tail = await corners(delivered.file, Math.max(0, probedOut.durationSeconds - 3));
      expect([red(tail.slice(0, 3)), blue(tail.slice(3, 6))]).toEqual([true, true]);
    }, 180_000);
  });
});
