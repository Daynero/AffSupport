import { execFile } from 'node:child_process';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SourceProfile, StitchScreenSegmentPlan } from '../packages/shared/src/stitcher.js';
import {
  TAIL_VIDEO_MAXRATE_KBPS,
  buildTailVideoPicture,
  buildTailVideoSegment,
  isTailFitWarm,
  tailCoverSeconds,
  tailFitKey,
  tailTargetOf
} from '../apps/agent/src/stitcher/tail-video.js';
import { exactFrameRate } from '../apps/agent/src/ffmpeg/stitch-presets.js';
import { probeSource } from '../apps/agent/src/stitcher/probe.js';
import { ensureSilenceBank } from '../apps/agent/src/stitcher/silence.js';
import { describeRequiring } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

const run = promisify(execFile);

async function ffmpeg(...args: string[]) {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}

async function probe(file: string) {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type,nb_frames,r_frame_rate,avg_frame_rate,duration,width,height,pix_fmt',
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
    frames: Number(video.nb_frames),
    rate: ratio(video.r_frame_rate!),
    average: ratio(video.avg_frame_rate!),
    width: Number(video.width),
    height: Number(video.height),
    videoSeconds: Number(video.duration),
    audioSeconds: audio ? Number(audio.duration) : null
  };
}

describe('tail video arithmetic', () => {
  it('covers the tail in whole five-minute chunks, never more than the video has', () => {
    // A tail is cut from as much of the video as it needs: 10 minutes from a one-hour video are
    // 600 s of it, not 300 s repeated; only a video shorter than the tail is repeated.
    expect(tailCoverSeconds(10 * 60, 3600)).toBe(600);
    expect(tailCoverSeconds(60 * 60, 3600)).toBe(3600);
    expect(tailCoverSeconds(60 * 60, 600)).toBe(600);
    expect(tailCoverSeconds(41 * 60, 3600)).toBe(2700);
    expect(tailCoverSeconds(44 * 60, 3600)).toBe(2700);
    expect(tailCoverSeconds(10, 3600)).toBe(300);
    expect(tailCoverSeconds(10, 4)).toBe(4);
    expect(tailCoverSeconds(300, 3600)).toBe(300);
    expect(tailCoverSeconds(301, 3600)).toBe(600);
  });

  it('is warm only when the fitted file covers what the tail takes', async () => {
    const root = await temporaryDirectory();
    try {
      const profile = {
        width: 1080,
        height: 1920,
        pixelFormat: 'yuv420p',
        colorRange: 'tv',
        videoTimescale: 15360,
        profile: 'High',
        level: 40
      } as unknown as SourceProfile;
      const screen = (seconds: number): StitchScreenSegmentPlan => ({
        frames: seconds * 30,
        frameRate: 30,
        durationSeconds: seconds,
        aacFrames: 0
      });
      const key = tailFitKey('content-hour', tailTargetOf(profile, 30), 'cover');
      const fitted = path.join(root.path, 'fitted');
      await mkdir(fitted, { recursive: true });
      // What a five-minute cover leaves behind (the file's bytes are never read here).
      await writeFile(path.join(fitted, `${key}-300000.mp4`), 'x');
      const ask = (seconds: number, source: number | null = 3600) =>
        isTailFitWarm({
          contentId: 'content-hour',
          sourceDurationSeconds: source,
          profile,
          screen: screen(seconds),
          fitMode: 'cover',
          cacheRoot: root.path
        });
      expect(await ask(120)).toBe(true);
      expect(await ask(300)).toBe(true);
      // The file holds five minutes; ten or sixty minutes of tail need more of the video.
      expect(await ask(600)).toBe(false);
      expect(await ask(3600)).toBe(false);
      // A video shorter than the file covers is repeated, so the file is enough for any length.
      expect(await ask(3600, 280)).toBe(true);
      await writeFile(path.join(fitted, `${key}-600000.mp4`), 'x');
      expect(await ask(600)).toBe(true);
      expect(await ask(601)).toBe(false);
      expect(await ask(600, null)).toBe(false);
    } finally {
      await root.cleanup();
    }
  });

  it('writes exact NTSC rates', () => {
    expect(exactFrameRate(30)).toBe('30');
    expect(exactFrameRate(29.97)).toBe('30000/1001');
    expect(exactFrameRate(23.976)).toBe('24000/1001');
  });

  it('keys the fitted file on everything that changes it', () => {
    const body = {
      width: 1080,
      height: 1920,
      frameRate: 30,
      pixelFormat: 'yuv420p',
      colorRange: 'tv' as const,
      videoTimescale: 15360,
      profile: 'High',
      level: 40
    };
    const key = tailFitKey('content-a', body, 'cover');
    expect(tailFitKey('content-a', body, 'cover')).toBe(key);
    expect(tailFitKey('content-b', body, 'cover')).not.toBe(key);
    expect(tailFitKey('content-a', body, 'contain')).not.toBe(key);
    expect(tailFitKey('content-a', { ...body, frameRate: 25 }, 'cover')).not.toBe(key);
    expect(tailFitKey('content-a', { ...body, width: 1920 }, 'cover')).not.toBe(key);
    // A High body's fit is made to its copy shape, so what only the sample description of the
    // body names (its timescale and level) is not in the key; for a Main body it still is.
    expect(tailFitKey('content-a', { ...body, videoTimescale: 12800 }, 'cover')).toBe(key);
    expect(tailFitKey('content-a', { ...body, level: 41 }, 'cover')).toBe(key);
    expect(tailFitKey('content-a', { ...body, pixelFormat: 'yuv420p10le' }, 'cover')).not.toBe(key);
    const main = { ...body, profile: 'Main' };
    expect(tailFitKey('content-a', main, 'cover')).not.toBe(key);
    expect(tailFitKey('content-a', { ...main, videoTimescale: 12800 }, 'cover')).not.toBe(
      tailFitKey('content-a', main, 'cover')
    );
  });
});

describeRequiring(ffmpegBinaries, 'a video tail on real media', () => {
  let work: Awaited<ReturnType<typeof temporaryDirectory>>;
  let silenceBank: string;
  const bodies: Record<'vertical' | 'horizontal', SourceProfile> = {} as never;
  const sources: Record<string, string> = {};

  async function makeBody(name: string, size: string, rate: number) {
    const file = path.join(work.path, `${name}.mp4`);
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${size}:rate=${rate}:duration=3`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-shortest',
      file
    );
    const probed = await probeSource(file, {});
    if (!probed.ok) throw new Error('body unreadable');
    return probed.value;
  }
  async function makeSource(name: string, size: string, rate: number, seconds: number) {
    const file = path.join(work.path, `${name}.mp4`);
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=900:sample_rate=44100:duration=' + seconds,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      file
    );
    sources[name] = file;
  }
  const planFor = (profile: SourceProfile, seconds: number): StitchScreenSegmentPlan => {
    const frameRate = profile.frameRate;
    const frames = Math.round(seconds * frameRate);
    const sampleRate = profile.audioSampleRate ?? 48000;
    return {
      frames,
      frameRate,
      durationSeconds: frames / frameRate,
      aacFrames: Math.floor(((frames / frameRate) * sampleRate) / 1024)
    };
  };

  beforeAll(async () => {
    work = await temporaryDirectory();
    bodies.vertical = await makeBody('body-v', '1080x1920', 30);
    bodies.horizontal = await makeBody('body-h', '1920x1080', 25);
    await makeSource('wide25', '640x360', 25, 4);
    await makeSource('tall60', '360x640', 60, 4);
    await makeSource('short1', '320x240', 30, 1);
    const bank = await ensureSilenceBank({
      sampleRate: 48000,
      channels: 2,
      neededSeconds: 10,
      root: path.join(work.path, 'support')
    });
    if (!bank.ok) throw new Error('no silence bank');
    silenceBank = bank.path;
  }, 180_000);
  afterAll(async () => work?.cleanup());

  async function tail(options: {
    body: 'vertical' | 'horizontal';
    source: string;
    seconds: number;
    fit: 'cover' | 'contain' | 'stretch';
    name: string;
    cacheRoot?: string;
    sourceDuration?: number | null;
    contentId?: string;
  }) {
    const profile = bodies[options.body];
    const screen = planFor(profile, options.seconds);
    const dir = path.join(work.path, options.name);
    await mkdir(dir, { recursive: true });
    const result = await buildTailVideoSegment({
      input: { path: sources[options.source]! },
      contentId: options.contentId ?? `content-${options.source}`,
      sourceDurationSeconds: options.sourceDuration,
      profile,
      screen,
      fitMode: options.fit,
      workDir: dir,
      name: 'outro',
      silenceBankPath: silenceBank,
      cacheRoot: options.cacheRoot ?? path.join(work.path, `cache-${options.name}`)
    });
    return { result, screen, profile };
  }

  it.each([
    ['25 to 30 frames a second, wide into tall, cover', 'vertical', 'wide25', 'cover', 2, 'a'],
    [
      '60 to 25 frames a second, tall into wide, contain',
      'horizontal',
      'tall60',
      'contain',
      2,
      'b'
    ],
    ['a source longer than the tail is cut to the frame', 'vertical', 'wide25', 'stretch', 1.5, 'c']
  ] as const)(
    '%s',
    async (_title, body, source, fit, seconds, name) => {
      const { result, screen, profile } = await tail({ body, source, seconds, fit, name });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(`tail failed: ${JSON.stringify(result)}`);
      expect(result.fitCacheHit).toBe(false);
      const facts = await probe(result.path);
      expect(facts.frames).toBe(screen.frames);
      expect(facts.rate).toBeCloseTo(profile.frameRate, 3);
      expect(facts.average).toBeCloseTo(profile.frameRate, 2);
      expect(facts.width).toBe(profile.width);
      expect(facts.height).toBe(profile.height);
      // The body's own silence, whole AAC frames: sound and picture end together.
      expect(facts.audioSeconds).not.toBeNull();
      expect(Math.abs((facts.audioSeconds ?? 0) - facts.videoSeconds)).toBeLessThan(0.05);
      // The size stays near the rate cap: a few seconds of 280 kbit/s, plus the container.
      const bytes = (await stat(path.join(path.dirname(result.path), 'outro-v.mp4'))).size;
      expect(bytes).toBeLessThan(((TAIL_VIDEO_MAXRATE_KBPS * 1000) / 8) * seconds * 2 + 40_000);
    },
    120_000
  );

  it('loops a source shorter than the tail, frame for frame', async () => {
    const { result, screen } = await tail({
      body: 'vertical',
      source: 'short1',
      seconds: 3,
      fit: 'cover',
      name: 'loop'
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`tail failed: ${JSON.stringify(result)}`);
    const facts = await probe(result.path);
    expect(facts.frames).toBe(screen.frames);
    expect(facts.videoSeconds).toBeCloseTo(3, 1);
  }, 120_000);

  it('reuses the fitted file for the next variation', async () => {
    const cacheRoot = path.join(work.path, 'shared-cache');
    const first = await tail({
      body: 'vertical',
      source: 'wide25',
      seconds: 2,
      fit: 'cover',
      name: 'hit-1',
      cacheRoot
    });
    const second = await tail({
      body: 'vertical',
      source: 'wide25',
      seconds: 1.5,
      fit: 'cover',
      name: 'hit-2',
      cacheRoot,
      sourceDuration: 4
    });
    expect(first.result.ok && first.result.fitCacheHit).toBe(false);
    expect(second.result.ok && second.result.fitCacheHit).toBe(true);
    expect(
      (await readdir(path.join(cacheRoot, 'fitted'))).filter(name => name.endsWith('.mp4'))
    ).toHaveLength(1);
    // Another body shape is another file.
    const other = await tail({
      body: 'horizontal',
      source: 'wide25',
      seconds: 2,
      fit: 'cover',
      name: 'hit-3',
      cacheRoot
    });
    expect(other.result.ok && other.result.fitCacheHit).toBe(false);
  }, 180_000);

  it('knows whether a video is already fitted for a body, without reading it', async () => {
    const cacheRoot = path.join(work.path, 'warm-cache');
    const ask = (body: 'vertical' | 'horizontal', contentId: string, duration: number | null) => {
      const profile = bodies[body];
      return isTailFitWarm({
        contentId,
        sourceDurationSeconds: duration,
        profile,
        screen: planFor(profile, 2),
        fitMode: 'cover',
        cacheRoot
      });
    };
    expect(await ask('vertical', 'content-wide25', 4)).toBe(false);
    const built = await tail({
      body: 'vertical',
      source: 'wide25',
      seconds: 2,
      fit: 'cover',
      name: 'warm-1',
      cacheRoot
    });
    expect(built.result.ok).toBe(true);
    expect(await ask('vertical', 'content-wide25', 4)).toBe(true);
    // Another body shape, another video, or a duration nobody told us: not warm.
    expect(await ask('horizontal', 'content-wide25', 4)).toBe(false);
    expect(await ask('vertical', 'content-other', 4)).toBe(false);
    expect(await ask('vertical', 'content-wide25', null)).toBe(false);
  }, 180_000);

  it('keeps the fitted cache under its limit', async () => {
    const cacheRoot = path.join(work.path, 'small-cache');
    const picture = (name: string, contentId: string) =>
      buildTailVideoPicture({
        input: { path: sources.wide25! },
        contentId,
        target: tailTargetOf(bodies.vertical, 30),
        frames: 30,
        fitMode: 'cover',
        workDir: path.join(work.path, name),
        name: 'p',
        cacheRoot,
        fittedLimitBytes: 1
      });
    await mkdir(path.join(work.path, 'lim-1'), { recursive: true });
    await mkdir(path.join(work.path, 'lim-2'), { recursive: true });
    expect((await picture('lim-1', 'content-one-aaaa')).ok).toBe(true);
    expect((await picture('lim-2', 'content-two-bbbb')).ok).toBe(true);
    // A limit of one byte leaves only the file the last run is using.
    expect(
      (await readdir(path.join(cacheRoot, 'fitted'))).filter(name => name.endsWith('.mp4'))
    ).toHaveLength(1);
  }, 120_000);

  it('calls a broken file undecodable', async () => {
    const broken = path.join(work.path, 'broken.mp4');
    await writeFile(broken, Buffer.from('this is not a video'));
    sources.broken = broken;
    const { result } = await tail({
      body: 'vertical',
      source: 'broken',
      seconds: 1,
      fit: 'cover',
      name: 'broken'
    });
    expect(result).toEqual({ ok: false, error: 'TAIL_VIDEO_UNDECODABLE' });
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await buildTailVideoSegment({
      input: { path: sources.wide25! },
      contentId: 'content-cancel-aaa',
      profile: bodies.vertical,
      screen: planFor(bodies.vertical, 1),
      fitMode: 'cover',
      workDir: work.path,
      name: 'cancelled',
      silenceBankPath: silenceBank,
      signal: controller.signal,
      cacheRoot: path.join(work.path, 'cache-cancel')
    });
    expect(result).toEqual({ ok: false, error: 'STITCH_CANCELLED' });
  });
});
