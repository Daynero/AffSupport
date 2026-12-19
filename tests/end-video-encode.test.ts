import { execFile } from 'node:child_process';
import { mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { RestitchTailVideo, VideoAsset } from '../packages/shared/src/index.js';
import { createEndVideoTailFactory } from '../apps/agent/src/compressor/end-video-tail.js';
import { encodeVideo } from '../apps/agent/src/ffmpeg/encoder.js';
import { probeMedia } from '../apps/agent/src/ffmpeg/tools.js';
import { optimalEncoding, makeEmbedding } from './helpers.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The compressor's three-pass encode with a video as the tail, on real media: the body is
 * what it always was, the tail has the body's rate and none of its own sound, and the ways
 * the video can fail each end in the file the person is owed.
 */

const run = promisify(execFile);
const FPS = 30;
const BODY_SECONDS = 4;
const TAIL_SECONDS = 3;

let directory = '';
let bodyFile = '';
let tailFile = '';
let poolFile = '';
let brokenFile = '';
let pictureFile = '';

const ffmpeg = (...args: string[]) =>
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

const asset = (id: string, file: string): VideoAsset => ({
  id,
  fileName: path.basename(file),
  size: 1,
  durationSeconds: 2,
  width: 160,
  height: 90,
  extension: '.mp4'
});

/** A level of sound over a stretch, in dB; silence reads far below -60. */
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

async function frames(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-count_frames',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=nb_read_frames',
    '-of',
    'csv=p=0',
    file
  ]);
  return Number(stdout.trim());
}

describeRequiring(ffmpegBinaries, 'the compressor with a video tail', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-end-video-encode-'));
    bodyFile = path.join(directory, 'body.mp4');
    tailFile = path.join(directory, 'own.mp4');
    poolFile = path.join(directory, 'pool.mp4');
    brokenFile = path.join(directory, 'broken.mp4');
    pictureFile = path.join(directory, 'picture.png');
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x180:rate=${FPS}:duration=${BODY_SECONDS}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:sample_rate=48000:duration=${BODY_SECONDS}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      bodyFile
    );
    // Shorter than the tail asks, so the loop is part of what is checked; another rate and
    // another size, with a loud track the result must not carry.
    for (const [file, rate, tone] of [
      [tailFile, 24, 1000],
      [poolFile, 25, 1500]
    ] as const) {
      await ffmpeg(
        '-f',
        'lavfi',
        '-i',
        `testsrc2=size=200x200:rate=${rate}:duration=2`,
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${tone}:sample_rate=44100:duration=2`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        file
      );
    }
    await writeFile(brokenFile, 'this is not a video');
    await ffmpeg('-f', 'lavfi', '-i', 'color=c=green:size=64x64', '-frames:v', '1', pictureFile);
  }, 120_000);

  afterAll(async () => {
    if (directory) await removeTemporaryDirectory(directory);
  });

  function factory(options: {
    pool?: string | null;
    refused?: Set<string>;
    cacheName: string;
    brokenOwn?: boolean;
  }) {
    const refused = options.refused ?? new Set<string>();
    return createEndVideoTailFactory({
      videoStore: {
        validate: async video =>
          options.brokenOwn ? brokenFile : video.id === 'own' ? tailFile : brokenFile
      },
      drawPool: async () =>
        options.pool
          ? ({
              source: 'global',
              id: 'pool',
              contentId: 'pool-video-aaaa',
              sizeBytes: 1,
              durationSeconds: 2,
              transfer: {} as never
            } satisfies RestitchTailVideo)
          : null,
      // The reader serves a local file here: FFmpeg reads a path as readily as a URL.
      reader: {
        register: async () => ({
          url: options.pool!,
          stats: () => ({ downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 }),
          failure: () => null,
          release: () => undefined
        }),
        download: async () => ({ downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 })
      },
      refusals: {
        isRefused: async id => refused.has(id),
        refuse: async id => void refused.add(id)
      },
      cacheRoot: path.join(directory, options.cacheName)
    });
  }

  async function encode(
    name: string,
    tailVideo: ReturnType<ReturnType<typeof factory>> | undefined,
    own: VideoAsset | null,
    endImagePath: string | null = null
  ) {
    const output = path.join(directory, `${name}.mp4`);
    const embedding = makeEmbedding({
      endKind: 'video',
      endVideo: own,
      endImage: endImagePath
        ? {
            id: 'pic',
            fileName: 'p.png',
            width: 64,
            height: 64,
            size: 1,
            mimeType: 'image/png',
            extension: '.png'
          }
        : null,
      finalDurationMode: 'custom',
      finalDurationSeconds: TAIL_SECONDS,
      fitMode: 'cover'
    });
    const progress: number[] = [];
    const operation = encodeVideo(
      bodyFile,
      output,
      BODY_SECONDS + TAIL_SECONDS,
      optimalEncoding,
      false,
      value => void (value !== null && progress.push(value)),
      {
        sourceStartSeconds: 0,
        sourceDurationSeconds: BODY_SECONDS,
        sourceHasAudio: true,
        width: 160,
        height: 90,
        frameRate: FPS,
        imageEmbedding: embedding,
        startImagePath: null,
        endImagePath,
        ...(tailVideo ? { tailVideo } : {})
      }
    );
    const result = await operation.done;
    return { result, output, progress };
  }

  it('makes the tail from the own video at the rate of the body, with the body sound only', async () => {
    const tails = factory({ cacheName: 'cache-own' });
    const { result, output, progress } = await encode(
      'own',
      tails(asset('own', tailFile)),
      asset('own', tailFile)
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.tail).toEqual({ kind: 'video', source: 'own', failures: [] });
    const media = await probeMedia(output);
    expect(media).toMatchObject({ width: 160, height: 90, hasAudio: true });
    // The header's own rate is the body's. (The file's average runs a little under it, by the
    // two frame intervals the join's container adds — exactly as with a held picture.)
    expect(media.nominalFrameRate).toBeCloseTo(FPS, 3);
    expect((await frames(output)) / (media.videoDuration ?? 1)).toBeGreaterThan(FPS - 0.5);
    expect(media.duration).toBeCloseTo(BODY_SECONDS + TAIL_SECONDS, 1);
    expect(Math.abs((media.audioDuration ?? 0) - (media.videoDuration ?? 0))).toBeLessThan(0.12);
    expect(
      Math.abs((await frames(output)) - (BODY_SECONDS + TAIL_SECONDS) * FPS)
    ).toBeLessThanOrEqual(1);
    // The body's tone is there, the video's own is not: the last stretch is the body's silence.
    expect(await level(output, 1, 1)).toBeGreaterThan(-40);
    expect(await level(output, BODY_SECONDS + 0.5, 2)).toBeLessThan(-60);
    expect(progress.at(-1)).toBe(100);
    // Nothing is left beside the result.
    expect((await readdir(directory)).filter(name => name.includes('own.mp4.body'))).toEqual([]);
  }, 120_000);

  it('takes the shared pool when the job drew no video of its own', async () => {
    const tails = factory({ pool: poolFile, cacheName: 'cache-pool' });
    const { result, output } = await encode('pool', tails(null), null);
    expect(result.code, result.stderr).toBe(0);
    expect(result.tail).toEqual({ kind: 'video', source: 'global', failures: [] });
    expect(
      Math.abs((await frames(output)) - (BODY_SECONDS + TAIL_SECONDS) * FPS)
    ).toBeLessThanOrEqual(1);
    expect((await probeMedia(output)).nominalFrameRate).toBeCloseTo(FPS, 3);
  }, 120_000);

  it('goes on to the pool when the own video cannot be decoded, and remembers it', async () => {
    const refused = new Set<string>();
    const tails = factory({ pool: poolFile, cacheName: 'cache-fallback', refused });
    const own = asset('broken-own', brokenFile);
    const { result } = await encode('fallback', tails(own), own);
    expect(result.code, result.stderr).toBe(0);
    expect(result.tail).toMatchObject({
      kind: 'video',
      source: 'global',
      failures: ['TAIL_VIDEO_UNDECODABLE']
    });
    expect([...refused]).toEqual([`local-broken-own-1`]);
  }, 120_000);

  it('holds the final picture when no video can be read', async () => {
    const tails = factory({ cacheName: 'cache-image' });
    const own = asset('broken-own', brokenFile);
    const { result, output } = await encode('image', tails(own), own, pictureFile);
    expect(result.code, result.stderr).toBe(0);
    expect(result.tail?.kind).toBe('image');
    const media = await probeMedia(output);
    expect(media.duration).toBeCloseTo(BODY_SECONDS + TAIL_SECONDS, 1);
    expect(
      Math.abs((await frames(output)) - (BODY_SECONDS + TAIL_SECONDS) * FPS)
    ).toBeLessThanOrEqual(1);
    expect(await level(output, BODY_SECONDS + 0.5, 2)).toBeLessThan(-60);
  }, 120_000);

  it('ends with the body, and says so, when there is neither a video nor a picture', async () => {
    const tails = factory({ cacheName: 'cache-none' });
    const own = asset('broken-own', brokenFile);
    const { result, output } = await encode('none', tails(own), own);
    expect(result.code, result.stderr).toBe(0);
    expect(result.tail).toMatchObject({ kind: 'none' });
    expect(result.tail?.failures.length).toBeGreaterThan(0);
    const media = await probeMedia(output);
    expect(media.duration).toBeCloseTo(BODY_SECONDS, 1);
    expect(media.hasAudio).toBe(true);
    expect(media.frameRate).toBeCloseTo(FPS, 2);
    expect((await stat(output)).size).toBeGreaterThan(1000);
    expect((await readdir(directory)).filter(name => name.endsWith('.body.mp4'))).toEqual([]);
  }, 120_000);

  it('writes no result when it is stopped while the tail is being made', async () => {
    const stop = vi.fn(async () => ({ ok: false as const, cancelled: true, failures: [] }));
    const { result, output } = await encode('stopped', { build: stop }, null);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.cancelled).toBe(true);
    expect(result.code).toBeNull();
    await expect(stat(output)).rejects.toThrow();
    expect((await readdir(directory)).filter(name => name.startsWith('stopped'))).toEqual([]);
  }, 120_000);
});
