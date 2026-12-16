import { execFile } from 'node:child_process';
import { mkdtemp, open, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { planStitch, type StitchScreens } from '../packages/shared/src/stitcher.js';
import { PreparedBodyCache } from '../apps/agent/src/stitcher/body-cache.js';
import { runStitchPipeline, type TailVideoProvider } from '../apps/agent/src/stitcher/pipeline.js';
import { detectStitching } from '../apps/agent/src/stitcher/plan.js';
import { probeSource } from '../apps/agent/src/stitcher/probe.js';
import { buildTailVideoSegment } from '../apps/agent/src/stitcher/tail-video.js';
import { describeRequiring } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

/**
 * The whole re-stitch with a video as its tail (086), on real media: the body keeps its
 * picture rate and its sound, the tail brings its picture only, and the file the join writes
 * passes the same verification a picture tail does.
 */

let directory = '';
vi.mock('../apps/agent/src/files/support-dir.js', () => ({
  applicationSupportRoot: () => directory
}));

const run = promisify(execFile);
const ffmpeg = (...args: string[]) =>
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

const SCREENS: StitchScreens = {
  startImageId: null,
  endImageId: 'end',
  fitMode: 'cover',
  endDurationSeconds: 3,
  startDurationSeconds: null
};

async function facts(file: string) {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'stream=codec_type,nb_read_frames,r_frame_rate,avg_frame_rate,duration,width,height',
    '-of',
    'json',
    file
  ]);
  const streams = JSON.parse(stdout).streams as Array<Record<string, string>>;
  const video = streams.find(stream => stream.codec_type === 'video')!;
  const audio = streams.find(stream => stream.codec_type === 'audio');
  const ratio = (value: string) => {
    const [a = '0', b = '1'] = value.split('/');
    return Number(a) / Number(b);
  };
  return {
    frames: Number(video.nb_read_frames),
    rate: ratio(video.r_frame_rate!),
    average: ratio(video.avg_frame_rate!),
    width: Number(video.width),
    height: Number(video.height),
    videoSeconds: Number(video.duration),
    audioSeconds: audio ? Number(audio.duration) : null
  };
}

/** Mean level of a stretch of the file's sound, in dB; silence is far below -60. */
async function level(file: string, from: number, seconds: number): Promise<number> {
  const result = await run('ffmpeg', [
    '-hide_banner',
    '-ss',
    String(from),
    '-t',
    String(seconds),
    '-i',
    file,
    '-vn',
    '-af',
    'volumedetect',
    '-f',
    'null',
    '-'
  ]).catch(error => error as { stderr: string });
  const match = /mean_volume: (-?[\d.]+|-inf) dB/u.exec(result.stderr);
  return match ? (match[1] === '-inf' ? -200 : Number(match[1])) : -200;
}

/** `moov` before `mdat`: the file can play before it has finished downloading. */
async function faststart(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    let offset = 0;
    for (let index = 0; index < 8; index += 1) {
      const header = Buffer.alloc(16);
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) return false;
      const type = header.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      let size = header.readUInt32BE(0);
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      if (size < 8) return false;
      offset += size;
    }
    return false;
  } finally {
    await handle.close();
  }
}

describeRequiring(ffmpegBinaries, 're-stitching with a video as the tail', () => {
  const sources: Record<string, string> = {};
  let tailFile = '';

  async function makeCreative(name: string, size: string, rate: number, audio: boolean) {
    const file = path.join(directory, `${name}.mp4`);
    // A creative as the compressor makes it: a held picture, moving content, a held outro.
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${size}:rate=${rate}:duration=6`,
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6'] : []),
      '-f',
      'lavfi',
      '-i',
      `color=c=red:s=${size}:rate=${rate}:d=3`,
      '-filter_complex',
      `[0:v]setsar=1,format=yuv420p[mv];[${audio ? 2 : 1}:v]setsar=1,format=yuv420p[ev];` +
        (audio
          ? '[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[ma];' +
            'anullsrc=r=48000:cl=stereo:d=3[ea];[mv][ma][ev][ea]concat=n=2:v=1:a=1[v][a]'
          : '[mv][ev]concat=n=2:v=1:a=0[v]'),
      '-map',
      '[v]',
      ...(audio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '96k', '-ar', '48000'] : []),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '32',
      '-pix_fmt',
      'yuv420p',
      '-g',
      String(rate),
      '-fps_mode',
      'cfr',
      '-movflags',
      '+faststart',
      file
    );
    sources[name] = file;
  }

  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-tail-pipeline-'));
    await makeCreative('tall30', '1080x1920', 30, true);
    await makeCreative('wide25', '1920x1080', 25, false);
    // The tail video: another size, another rate and a loud track that must not survive.
    tailFile = path.join(directory, 'tail-source.mp4');
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=24:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1200:sample_rate=44100:duration=2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      tailFile
    );
  }, 240_000);
  afterAll(async () => {
    if (directory) await removeTemporaryDirectory(directory);
  });

  async function stitchWithTail(source: string) {
    const probed = await probeSource(sources[source]!);
    if (!probed.ok) throw new Error(probed.error);
    const detected = await detectStitching(probed.value);
    const planned = planStitch(probed.value, detected, SCREENS);
    if (!planned.ok) throw new Error(planned.error);
    const provider: TailVideoProvider = async request => {
      const built = await buildTailVideoSegment({
        input: { path: tailFile },
        contentId: `pipeline-${source}-tail`,
        profile: request.profile,
        screen: request.screen,
        fitMode: request.fitMode,
        workDir: request.workDir,
        name: request.name,
        silenceBankPath: request.silenceBankPath,
        signal: request.signal,
        onChild: request.onChild,
        cacheRoot: path.join(directory, `cache-${source}`)
      });
      return built.ok
        ? { ok: true, path: built.path }
        : { ok: false, cancelled: built.error === 'STITCH_CANCELLED' };
    };
    const workDir = await mkdtemp(path.join(directory, 'run-'));
    const produced = await runStitchPipeline({
      request: {
        profile: probed.value,
        plan: planned.value,
        screens: SCREENS,
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir,
      threads: null,
      signal: new AbortController().signal,
      onChild: () => {},
      onStage: () => {},
      imagePathFor: async () => null,
      bodies: new PreparedBodyCache({ root: directory }),
      tailVideo: provider
    });
    return { produced, plan: planned.value, profile: probed.value };
  }

  it('keeps the body rate, the body sound and the length, with a silent tail', async () => {
    const { produced, plan, profile } = await stitchWithTail('tall30');
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.mismatches).toEqual([]);
    expect(produced.verification.withinTolerance).toBe(true);
    const out = await facts(produced.stagedPath);
    const bodySeconds = plan.bodyEndSeconds - plan.bodyStartSeconds;
    const tailSeconds = plan.endScreen!.durationSeconds;
    const expected = bodySeconds + tailSeconds + (plan.startScreen?.durationSeconds ?? 0);
    expect(Math.abs(out.videoSeconds - expected)).toBeLessThanOrEqual(1 / profile.frameRate + 0.02);
    expect(out.rate).toBeCloseTo(profile.frameRate, 3);
    expect(out.average).toBeCloseTo(profile.frameRate, 2);
    expect(out.width).toBe(1080);
    expect(out.height).toBe(1920);
    expect(Math.abs(out.frames - Math.round(expected * profile.frameRate))).toBeLessThanOrEqual(1);
    // The sound runs the whole length: the body's tone first, silence under the tail.
    expect(out.audioSeconds).not.toBeNull();
    expect(Math.abs((out.audioSeconds ?? 0) - out.videoSeconds)).toBeLessThan(0.1);
    expect(await level(produced.stagedPath, 1, 1)).toBeGreaterThan(-40);
    expect(await level(produced.stagedPath, out.videoSeconds - 1.2, 1)).toBeLessThan(-60);
    expect(await faststart(produced.stagedPath)).toBe(true);
    expect((await readFile(produced.stagedPath)).length).toBeGreaterThan(1000);
  }, 240_000);

  it('does the same for a wide body at 25 frames a second with no sound', async () => {
    const { produced, plan, profile } = await stitchWithTail('wide25');
    if (!produced.ok) throw new Error(produced.error);
    expect(produced.verification.mismatches).toEqual([]);
    const out = await facts(produced.stagedPath);
    const expected =
      plan.bodyEndSeconds -
      plan.bodyStartSeconds +
      plan.endScreen!.durationSeconds +
      (plan.startScreen?.durationSeconds ?? 0);
    expect(profile.frameRate).toBeCloseTo(25, 3);
    expect(Math.abs(out.videoSeconds - expected)).toBeLessThanOrEqual(1 / 25 + 0.02);
    expect(out.rate).toBeCloseTo(25, 3);
    expect(out.average).toBeCloseTo(25, 2);
    expect(out.width).toBe(1920);
    expect(out.height).toBe(1080);
    expect(Math.abs(out.frames - Math.round(expected * 25))).toBeLessThanOrEqual(1);
    expect(await faststart(produced.stagedPath)).toBe(true);
  }, 240_000);
});
