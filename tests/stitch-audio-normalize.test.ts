import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  planStitch,
  type SourceProfile,
  type StitchScreens
} from '../packages/shared/src/stitcher.js';
import {
  DiagnosticsLog,
  setActiveDiagnosticsLog
} from '../apps/agent/src/server/diagnostics-log.js';
import { agreeOnSound } from '../apps/agent/src/stitcher/audio-normalize.js';
import { measureAudioShape } from '../apps/agent/src/stitcher/audio-shape.js';
import { PreparedBodyCache } from '../apps/agent/src/stitcher/body-cache.js';
import { runStitchPipeline } from '../apps/agent/src/stitcher/pipeline.js';
import { probeSource } from '../apps/agent/src/stitcher/probe.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * Production, the thirty days to 2026-12-10: 77 re-stitches refused with STITCH_AUDIO_MISMATCH,
 * 49 of them since 12-09, most in one space. The guard was right that the parts could not be
 * joined as they were — a track that changes its sound halfway is silent in QuickTime, Safari
 * and Telegram — and nothing went on to make them joinable.
 *
 * Every creative here carries the same mark in both tracks: the picture is white and a tone
 * sounds from 2 s to 4 s, and is black and silent otherwise. A finished file is then judged
 * the way a person would judge it — the tone starts when the picture turns white, lasts as
 * long, and is as loud as it was — on real files, through the real pipeline.
 */

let directory = '';
// Silence banks go beside the fixtures, never into the developer's installed Soty data.
vi.mock('../apps/agent/src/files/support-dir.js', () => ({
  applicationSupportRoot: () => directory
}));
let photo = '';

const SCREENS: StitchScreens = {
  startImageId: 'start',
  endImageId: 'end',
  fitMode: 'cover',
  endDurationSeconds: 2,
  startDurationSeconds: null
};
const NOTHING_STITCHED = { startSeconds: 0, endSeconds: 0, adjustedByUser: false };
/** The tone's amplitude in every channel that carries it. */
const LEVEL = 0.25;
const TONE = `${LEVEL}*sin(2*PI*1000*t)*between(t,2,4)`;
const SOUND = {
  mono: { exprs: TONE, layout: 'mono' },
  stereo: { exprs: `${TONE}|${TONE}`, layout: 'stereo' },
  // Front left, front right and centre speak; the subwoofer and the surrounds are silent.
  surround: { exprs: `${TONE}|${TONE}|${TONE}|0|0|0`, layout: '5.1' }
} as const;

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

/** Six seconds, thirty frames a second, B-frames, the mark from 2 s to 4 s in both tracks. */
async function creative(
  name: string,
  sound: { exprs: string; layout: string } | null,
  sampleRate = 44100
): Promise<string> {
  const file = path.join(directory, `${name}.mp4`);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    "color=c=black:s=160x160:r=30:d=6,drawbox=color=white:t=fill:enable='between(t,2,3.99)'",
    ...(sound
      ? [
          '-f',
          'lavfi',
          '-i',
          `aevalsrc=exprs='${sound.exprs}':channel_layout=${sound.layout}:sample_rate=${sampleRate}:duration=6`
        ]
      : []),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '30',
    '-bf',
    '2',
    ...(sound ? ['-c:a', 'aac', '-b:a', sound.layout === '5.1' ? '320k' : '128k'] : []),
    file
  ]);
  return file;
}

async function profileOf(file: string): Promise<SourceProfile> {
  const probed = await probeSource(file);
  if (!probed.ok) throw new Error(probed.error);
  return probed.value;
}

/** When the tone is heard in a file, as FFmpeg plays it: start, end, peak and whole length. */
async function soundOf(file: string) {
  const rate = 48000;
  const pcm = path.join(directory, `${randomUUID()}.pcm`);
  await ffmpeg([
    '-i',
    file,
    '-map',
    '0:a:0',
    // Places the sound on the file's own timeline, so a track that starts late stays late.
    '-af',
    `aresample=${rate}:async=1:first_pts=0`,
    '-ac',
    '1',
    '-f',
    's16le',
    pcm
  ]);
  const bytes = await readFile(pcm);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
  const audible = (LEVEL / 4) * 32768;
  let first = -1;
  let last = -1;
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const level = Math.abs(samples[index] ?? 0);
    if (level > peak) peak = level;
    if (level < audible) continue;
    if (first < 0) first = index;
    last = index;
  }
  return {
    onset: first / rate,
    end: (last + 1) / rate,
    peak: peak / 32768,
    seconds: samples.length / rate
  };
}

/** When the picture is white in a file: the first white frame and the first one after it. */
async function pictureOf(file: string) {
  const raw = path.join(directory, `${randomUUID()}.gray`);
  await ffmpeg([
    '-i',
    file,
    '-map',
    '0:v:0',
    '-vf',
    'scale=2:2,format=gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    raw
  ]);
  const frames = await readFile(raw);
  const probed = await runTool('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'packet=pts_time',
    '-of',
    'csv=p=0',
    file
  ]);
  expect(probed.code, probed.stderr).toBe(0);
  const times = probed.stdout
    .split('\n')
    .map(line => Number.parseFloat(line))
    .filter(time => Number.isFinite(time))
    .sort((left, right) => left - right);
  expect(times.length).toBe(frames.length / 4);
  const white = times.map((_, index) => (frames[index * 4] ?? 0) > 128);
  const first = white.indexOf(true);
  const after = white.indexOf(false, first);
  return { onset: times[first] ?? NaN, end: times[after] ?? NaN, frames: times.length };
}

/** A prepared-body cache that hands out one file: a body this build would never make. */
function bodyFrom(file: string): PreparedBodyCache {
  return {
    prepare: async () => ({
      ok: true,
      value: { path: file, headWasReencoded: false, fromCache: true }
    })
  } as unknown as PreparedBodyCache;
}

/** The whole of a creative as a body, its picture copied, with the sound `audio` asks for. */
async function bodyOf(source: string, name: string, audio: string[]): Promise<string> {
  const file = path.join(directory, `${name}.mp4`);
  await ffmpeg([
    '-i',
    source,
    '-map',
    '0',
    '-c:v',
    'copy',
    ...audio,
    '-movie_timescale',
    '1000',
    '-avoid_negative_ts',
    'make_zero',
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    file
  ]);
  return file;
}

async function stitch(
  source: string,
  options: {
    /** What the run is told about the source, when that is not what the file says. */
    told?: (profile: SourceProfile) => SourceProfile;
    bodies?: PreparedBodyCache;
    screens?: StitchScreens;
  } = {}
) {
  const profile = (options.told ?? (value => value))(await profileOf(source));
  const screens = options.screens ?? SCREENS;
  const planned = planStitch(profile, NOTHING_STITCHED, screens);
  if (!planned.ok) throw new Error(planned.error);
  const workDir = await mkdtemp(path.join(directory, 'run-'));
  const journal = new DiagnosticsLog({ file: null });
  setActiveDiagnosticsLog(journal);
  try {
    const produced = await runStitchPipeline({
      runId: '00000000-0000-4000-8000-000000000077',
      request: {
        profile,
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
      bodies: options.bodies ?? new PreparedBodyCache({ root: workDir })
    });
    const agreed = journal
      .since(0)
      .filter(record => record.category === 'stitcher' && record.code === 'audio_normalized')
      .map(record => record.props ?? {});
    return { produced, plan: planned.value, profile, workDir, agreed };
  } finally {
    setActiveDiagnosticsLog(null);
  }
}

/**
 * The finished file, judged: it passed the pipeline's own verification, its one sound track
 * is the shape expected, and the tone is where the white picture is, for as long, as loud.
 */
async function expectSoundInStep(
  run: Awaited<ReturnType<typeof stitch>>,
  expected: { sampleRate: number; channels: number; peak?: [number, number] }
) {
  const { produced, plan } = run;
  expect(produced.ok, produced.ok ? '' : produced.error).toBe(true);
  if (!produced.ok) throw new Error(produced.error);
  expect(produced.verification.withinTolerance).toBe(true);
  expect(produced.verification.mismatches).toEqual([]);
  expect(await measureAudioShape(produced.stagedPath)).toEqual({
    codec: 'aac',
    profile: 'LC',
    sampleRate: expected.sampleRate,
    channels: expected.channels
  });

  // Start screen, six seconds of body, end screen: nothing lost and nothing added.
  const screensSeconds =
    (plan.startScreen?.durationSeconds ?? 0) + (plan.endScreen?.durationSeconds ?? 0);
  expect(produced.verification.videoTrackSeconds).toBeGreaterThan(6 + screensSeconds - 0.05);
  expect(produced.verification.videoTrackSeconds).toBeLessThan(6 + screensSeconds + 0.1);
  expect(produced.verification.frameCount).toBe(
    180 + (plan.startScreen?.frames ?? 0) + (plan.endScreen?.frames ?? 0)
  );

  const picture = await pictureOf(produced.stagedPath);
  const sound = await soundOf(produced.stagedPath);
  expect(picture.frames).toBe(produced.verification.frameCount);
  // The sound track runs the whole file, screens included.
  expect(Math.abs(sound.seconds - produced.verification.videoTrackSeconds)).toBeLessThan(0.07);
  // In step: the tone begins and ends with the white picture, to well inside one frame.
  expect(Math.abs(sound.onset - picture.onset)).toBeLessThan(0.015);
  expect(Math.abs(sound.end - picture.end)).toBeLessThan(0.015);
  expect(picture.end - picture.onset).toBeCloseTo(2, 2);
  // Not quiet, and not clipped.
  const [quietest, loudest] = expected.peak ?? [LEVEL * 0.8, LEVEL * 1.25];
  expect(sound.peak).toBeGreaterThan(quietest);
  expect(sound.peak).toBeLessThan(loudest);
  return { picture, sound };
}

describeRequiring(ffmpegBinaries, 'parts that disagree about their sound', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-stitch-sound-'));
    photo = path.join(directory, 'photo.png');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=160x160', '-frames:v', '1', photo]);
  }, 60_000);

  afterAll(async () => {
    if (directory) await removeTemporaryDirectory(directory);
  });

  it('joins parts that agree exactly as before, and says nothing', async () => {
    const run = await stitch(await creative('plain', SOUND.stereo));
    await expectSoundInStep(run, { sampleRate: 44100, channels: 2 });
    expect(run.agreed).toEqual([]);
    const made = await readdir(run.workDir);
    expect(made.filter(name => name.includes('refit') || name.includes('body-sound'))).toEqual([]);
  }, 120_000);

  it('cuts 44.1 kHz silence for a body the run was told is 48 kHz', async () => {
    // A description stored by another computer, or of the file as it once was.
    const run = await stitch(await creative('told-48k', SOUND.stereo), {
      told: profile => ({ ...profile, audioSampleRate: 48000 })
    });
    await expectSoundInStep(run, { sampleRate: 44100, channels: 2 });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'rate', body: 'kept', screens: 2, sampleRate: 44100, channels: 2 }
    ]);
  }, 120_000);

  it('cuts mono silence for a mono body whose description names no rate and no channels', async () => {
    // Read as 48 kHz stereo — which is what the screens were first given.
    const run = await stitch(await creative('untold-mono', SOUND.mono), {
      told: profile => ({ ...profile, audioSampleRate: null, audioChannels: null })
    });
    await expectSoundInStep(run, { sampleRate: 44100, channels: 1 });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'rate+channels', body: 'kept', screens: 2, channels: 1 }
    ]);
  }, 120_000);

  it('cuts stereo silence for a stereo body the run was told is mono, with one screen', async () => {
    const run = await stitch(await creative('told-mono', SOUND.stereo, 48000), {
      told: profile => ({ ...profile, audioChannels: 1 }),
      screens: { ...SCREENS, startImageId: null }
    });
    await expectSoundInStep(run, { sampleRate: 48000, channels: 2 });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'channels', body: 'kept', screens: 1 }
    ]);
  }, 120_000);

  it('brings a 5.1 body down to stereo instead of refusing it', async () => {
    // Nothing is told wrong here: this is the file as it is, and it was refused every time.
    const run = await stitch(await creative('surround', SOUND.surround, 48000));
    // Left carries the front left and the centre at −3 dB; nothing is turned down to fit.
    const loud = LEVEL * (1 + Math.SQRT1_2);
    await expectSoundInStep(run, {
      sampleRate: 48000,
      channels: 2,
      peak: [loud * 0.8, loud * 1.25]
    });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'channels', body: 'encoded', screens: 0, channels: 2 }
    ]);
  }, 120_000);

  it('rebuilds a body whose sound is another codec as AAC', async () => {
    const source = await creative('other-codec', SOUND.stereo);
    const body = await bodyOf(source, 'body-ac3', ['-c:a', 'ac3', '-b:a', '192k']);
    expect((await measureAudioShape(body))?.codec).toBe('ac3');
    const run = await stitch(source, { bodies: bodyFrom(body) });
    await expectSoundInStep(run, { sampleRate: 44100, channels: 2 });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'codec+profile', body: 'encoded', screens: 0 }
    ]);
  }, 120_000);

  it('gives a body with no sound silence for its whole length', async () => {
    const source = await creative('body-mute', SOUND.stereo);
    const body = await bodyOf(source, 'body-no-sound', ['-an']);
    expect(await measureAudioShape(body)).toBeNull();
    const run = await stitch(source, { bodies: bodyFrom(body) });
    const { produced, plan } = run;
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.withinTolerance).toBe(true);
    expect(await measureAudioShape(produced.stagedPath)).toEqual({
      codec: 'aac',
      profile: 'LC',
      sampleRate: 44100,
      channels: 2
    });
    const whole =
      6 + (plan.startScreen?.durationSeconds ?? 0) + (plan.endScreen?.durationSeconds ?? 0);
    const sound = await soundOf(produced.stagedPath);
    // A sound track as long as the picture, with nothing in it.
    expect(Math.abs(sound.seconds - whole)).toBeLessThan(0.07);
    expect(sound.peak).toBeLessThan(0.001);
    expect((await pictureOf(produced.stagedPath)).frames).toBe(produced.verification.frameCount);
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'presence', body: 'silence', screens: 0 }
    ]);
  }, 120_000);

  it('gives the screens silence when only the body has sound', async () => {
    // Told there is no sound at all, so the screens were built without any.
    const run = await stitch(await creative('told-silent', SOUND.stereo), {
      told: profile => ({
        ...profile,
        hasAudio: false,
        audioCodec: null,
        audioSampleRate: null,
        audioChannels: null,
        audioBitrateKbps: null
      })
    });
    await expectSoundInStep(run, { sampleRate: 44100, channels: 2 });
    expect(run.agreed).toMatchObject([
      { applied: true, disagreed: 'presence', body: 'kept', screens: 2 }
    ]);
  }, 120_000);

  it('still refuses parts it cannot read, and says why', async () => {
    const source = await creative('unreadable', SOUND.stereo);
    const run = await stitch(source);
    if (!run.produced.ok) throw new Error(run.produced.error);
    const broken = path.join(run.workDir, 'not-a-video.mp4');
    await writeFile(broken, 'this is not a video');
    const agreed = await agreeOnSound({
      intro: path.join(run.workDir, 'intro.mp4'),
      outro: null,
      startScreen: run.plan.startScreen,
      endScreen: null,
      body: broken,
      bodyPictureSeconds: 6,
      profile: run.profile,
      workDir: run.workDir,
      signal: new AbortController().signal
    });
    expect(agreed).toMatchObject({
      ok: false,
      error: 'STITCH_AUDIO_MISMATCH',
      report: { reason: 'unreadable', body: 'kept', screens: 0 }
    });
  }, 120_000);
});
