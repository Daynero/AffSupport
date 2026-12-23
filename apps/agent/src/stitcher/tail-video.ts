/**
 * A video as the tail of a re-stitched file (086).
 *
 * Two levels, so the compressor can use the first and keep its own sound and muxing:
 *
 * - `buildTailVideoPicture`: the picture alone, exactly `frames` frames at the body's shape.
 *   The video is read once for as long as the tail needs (rounded up to five-minute chunks),
 *   fitted to the body with the screen's own recipe at a low rate cap, and the fitted file is
 *   kept — a catalog makes dozens of variations from one video, and only the first pays.
 * - `buildTailVideoSegment`: that picture plus the body's own silence, muxed by the same
 *   `muxScreen` a picture tail uses, so the join sees no difference.
 *
 * A body of a common shape (19.12) needs no encode at all: the administrator's agent keeps ready
 * copies of the shared pool's videos for those shapes in R2, and a copy is downloaded into the
 * same `fitted/` cache an encode would have filled. A copy joins a body when width, height, frame
 * rate and bit depth agree (measured: the body's profile, level, timescale and encoder do not
 * matter, a mixed bit depth does), so a High body's own fit is made to that shape too — High or
 * High 10, the level x264 picks, the shape's own timescale — and the two are one cache entry.
 */

import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  tailCopyFrameRate,
  tailCopyShapeKey,
  tailCopyTimescale,
  TAIL_COPY_MAX_COVER_SECONDS,
  type ImageFitMode,
  type RestitchTailCopy,
  type SourceProfile,
  type StitchScreenSegmentPlan,
  type TailCopyShape
} from '@video-compressor/shared';
import { createReadStream } from 'node:fs';
import { ffmpegPath, ffprobePath } from '../ffmpeg/tools.js';
import {
  TAIL_COVER_CHUNK_SECONDS,
  TAIL_FIT_VERSION,
  buildTailVideoCutArgs,
  buildTailVideoFitArgs,
  concatListContents,
  type TailVideoTarget
} from '../ffmpeg/stitch-presets.js';
import {
  TAIL_FITTED_LIMIT_BYTES,
  tailVideosRoot,
  touchUsed,
  trimToLimit
} from '../files/tail-video-cache.js';
import { muxScreen } from './segments.js';
import { runTool, toolSucceeded, type ToolResult } from './run.js';

export {
  TAIL_VIDEO_BUFSIZE_KBPS,
  TAIL_VIDEO_CRF,
  TAIL_VIDEO_MAXRATE_KBPS,
  TAIL_FIT_VERSION,
  type TailVideoTarget
} from '../ffmpeg/stitch-presets.js';

export type TailVideoError =
  | 'TAIL_VIDEO_UNDECODABLE'
  | 'TAIL_VIDEO_FETCH_FAILED'
  | 'TAIL_VIDEO_ENCODE_FAILED'
  | 'STITCH_CANCELLED'
  | 'MEDIA_TOOL_UNAVAILABLE';

/** How a process is started; the compressor passes its own, the stitcher uses `runTool`. */
export type TailToolRunner = (
  command: string,
  args: readonly string[],
  options: { signal?: AbortSignal; onChild?: (child: ChildProcess) => void }
) => Promise<ToolResult>;

export interface TailVideoPictureOptions {
  /** The local reader's URL or a file path. */
  input: { url: string } | { path: string };
  /** Names the bytes: the caches and the refusal list key on it. */
  contentId: string;
  sourceDurationSeconds?: number | null;
  target: TailVideoTarget;
  frames: number;
  fitMode: ImageFitMode;
  workDir: string;
  /** Name stem; the picture is `<workDir>/<name>-v.mp4`. */
  name: string;
  threads?: number | null;
  signal?: AbortSignal;
  onChild?: (child: ChildProcess) => void;
  run?: TailToolRunner;
  /** Test seam: where the fitted files live. */
  cacheRoot?: string;
  fittedLimitBytes?: number;
  /** A ready copy of this video for the body's shape, tried before an encode (19.12). */
  copy?: TailCopySource | null;
}

/** A ready copy and how to fetch its bytes. */
export interface TailCopySource {
  copy: RestitchTailCopy;
  /** Writes the copy's bytes to `file`. */
  download(file: string, signal?: AbortSignal): Promise<void>;
}

/** Where the fitted file came from: this computer's cache, a ready copy, or an encode just now. */
export type TailFitSource = 'cache' | 'copy' | 'encoded';

export type TailVideoPictureResult =
  | {
      ok: true;
      path: string;
      fitCacheHit: boolean;
      fitSource: TailFitSource;
      prepareMs: number;
      /**
       * The shape a ready copy could have saved this encode for: set only when it was encoded.
       * The caller reports it, so the administrator's agent can make that copy.
       */
      demandShape: string | null;
      /** Why a ready copy that was offered was not used. */
      copyFailure: string | null;
    }
  | { ok: false; error: TailVideoError };

/**
 * The shape a ready copy has for this body, or null when no copy may stand in for its own fit: a
 * profile other than High (a phone may refuse a High tail behind a Baseline body), a pixel format
 * other than 8- or 10-bit 4:2:0, a frame rate that is not a whole or NTSC rate.
 */
export function tailCopyShapeOf(
  target: TailVideoTarget,
  fitMode: ImageFitMode
): TailCopyShape | null {
  const profile = (target.profile ?? '').trim().toLowerCase();
  if (profile !== 'high' && profile !== 'high 10') return null;
  const bitDepth =
    target.pixelFormat === 'yuv420p' ? 8 : target.pixelFormat === 'yuv420p10le' ? 10 : null;
  const rate = tailCopyFrameRate(target.frameRate);
  if (!bitDepth || !rate) return null;
  const shape: TailCopyShape = {
    width: target.width,
    height: target.height,
    fpsNum: rate.num,
    fpsDen: rate.den,
    bitDepth,
    fitMode,
    recipe: TAIL_FIT_VERSION
  };
  try {
    tailCopyShapeKey(shape);
  } catch {
    return null;
  }
  return shape;
}

/**
 * What the fit is encoded to. A body with a copy shape gets the shape's own recipe, so its fit and
 * a ready copy are interchangeable; any other body gets its own profile and level, as before.
 */
export function tailFitTargetOf(target: TailVideoTarget, fitMode: ImageFitMode): TailVideoTarget {
  const shape = tailCopyShapeOf(target, fitMode);
  if (!shape) return target;
  return {
    width: shape.width,
    height: shape.height,
    frameRate: target.frameRate,
    pixelFormat: shape.bitDepth === 10 ? 'yuv420p10le' : 'yuv420p',
    colorRange: 'tv',
    videoTimescale: tailCopyTimescale(shape),
    profile: shape.bitDepth === 10 ? 'High 10' : 'High',
    level: null
  };
}

/** What decides whether a fitted file may stand in: the bytes, the body's shape and the recipe. */
export function tailFitKey(
  contentId: string,
  target: TailVideoTarget,
  fitMode: ImageFitMode
): string {
  const shape = tailCopyShapeOf(target, fitMode);
  if (shape)
    return createHash('sha256')
      .update([contentId, tailCopyShapeKey(shape)].join('|'))
      .digest('hex')
      .slice(0, 40);
  return createHash('sha256')
    .update(
      [
        contentId,
        target.width,
        target.height,
        target.frameRate,
        target.pixelFormat,
        target.colorRange,
        target.videoTimescale,
        target.profile ?? '',
        target.level ?? '',
        fitMode,
        TAIL_FIT_VERSION
      ].join('|')
    )
    .digest('hex')
    .slice(0, 40);
}

/**
 * Seconds of the video a fitted file holds for a tail of `needSeconds`: whole chunks, never more
 * than the video has. The tail is cut from it; only a video shorter than the tail is repeated.
 */
export function tailCoverSeconds(needSeconds: number, sourceSeconds: number): number {
  return Math.min(
    sourceSeconds,
    Math.ceil(needSeconds / TAIL_COVER_CHUNK_SECONDS) * TAIL_COVER_CHUNK_SECONDS
  );
}

export const coverMs = (seconds: number) => Math.round(seconds * 1000);

function failed(result: ToolResult): TailVideoError {
  if (result.cancelled) return 'STITCH_CANCELLED';
  return result.spawnErrorCode ? 'MEDIA_TOOL_UNAVAILABLE' : 'TAIL_VIDEO_ENCODE_FAILED';
}

interface Probed {
  hasVideo: boolean;
  durationSeconds: number | null;
  frames: number | null;
}

async function probeVideo(
  input: string,
  run: TailToolRunner,
  signal: AbortSignal | undefined,
  exactFrames: boolean
): Promise<Probed | TailVideoError> {
  const result = await run(
    ffprobePath,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_type,nb_frames,duration:format=duration',
      '-of',
      'json',
      input
    ],
    { signal }
  );
  if (result.cancelled) return 'STITCH_CANCELLED';
  if (result.spawnErrorCode) return 'MEDIA_TOOL_UNAVAILABLE';
  if (!toolSucceeded(result)) return 'TAIL_VIDEO_UNDECODABLE';
  try {
    const json = JSON.parse(result.stdout) as {
      streams?: Array<{ nb_frames?: string; duration?: string }>;
      format?: { duration?: string };
    };
    const stream = json.streams?.[0];
    const number = (value: unknown) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };
    return {
      hasVideo: Boolean(stream),
      durationSeconds: number(stream?.duration) ?? number(json.format?.duration),
      frames: exactFrames ? number(stream?.nb_frames) : null
    };
  } catch {
    return 'TAIL_VIDEO_UNDECODABLE';
  }
}

/** The fitted file that already covers `coverNeededMs`, if one does. */
export async function findFitted(
  dir: string,
  key: string,
  coverNeededMs: number
): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  let best: { file: string; cover: number } | null = null;
  for (const name of names) {
    const match = /^([0-9a-f]+)-(\d+)\.mp4$/u.exec(name);
    if (!match || match[1] !== key) continue;
    const cover = Number(match[2]);
    // A millisecond of slack: the cover is rounded to whole milliseconds in the name.
    if (cover + 1 >= coverNeededMs && (!best || cover < best.cover))
      best = { file: path.join(dir, name), cover };
  }
  return best?.file ?? null;
}

export async function buildTailVideoPicture(
  options: TailVideoPictureOptions
): Promise<TailVideoPictureResult> {
  const started = performance.now();
  const run: TailToolRunner = options.run ?? ((command, args, o) => runTool(command, args, o));
  const { signal, target } = options;
  const toolOptions = { signal, onChild: options.onChild };
  const input = 'url' in options.input ? options.input.url : options.input.path;
  if (signal?.aborted) return { ok: false, error: 'STITCH_CANCELLED' };
  if (!(options.frames >= 1) || !(target.frameRate > 0))
    return { ok: false, error: 'TAIL_VIDEO_ENCODE_FAILED' };

  const need = options.frames / target.frameRate;
  const key = tailFitKey(options.contentId, target, options.fitMode);
  const shape = tailCopyShapeOf(target, options.fitMode);
  const fittedDir = path.join(options.cacheRoot ?? tailVideosRoot(), 'fitted');
  const limit = options.fittedLimitBytes ?? TAIL_FITTED_LIMIT_BYTES;

  // A duration the caller already knows lets a warm cache answer without reading the video.
  let sourceSeconds = options.sourceDurationSeconds ?? null;
  let fitted: string | null = null;
  let fitSource: TailFitSource = 'cache';
  let copyFailure: string | null = null;
  let demandShape: string | null = null;
  if (sourceSeconds && sourceSeconds > 0) {
    const cover = tailCoverSeconds(need, sourceSeconds);
    fitted = await findFitted(fittedDir, key, coverMs(cover));
    // Not on this computer: a ready copy of this shape is a download, not an encode.
    if (!fitted && shape && options.copy) {
      const taken = await takeCopy({
        source: options.copy,
        shapeKey: tailCopyShapeKey(shape),
        coverNeededMs: coverMs(cover),
        fittedDir,
        key,
        target: tailFitTargetOf(target, options.fitMode),
        run,
        signal
      });
      if (taken.ok) {
        fitted = taken.path;
        fitSource = 'copy';
        await trimToLimit(fittedDir, limit, new Set([taken.path])).catch(() => undefined);
      } else if (taken.error === 'STITCH_CANCELLED') {
        return { ok: false, error: 'STITCH_CANCELLED' };
      } else {
        copyFailure = taken.error;
      }
    }
  }
  if (!fitted) {
    const probed = await probeVideo(input, run, signal, false);
    if (typeof probed === 'string')
      return {
        ok: false,
        error:
          probed === 'TAIL_VIDEO_UNDECODABLE' && !(await reachable(options))
            ? 'TAIL_VIDEO_FETCH_FAILED'
            : probed
      };
    if (!probed.hasVideo || !probed.durationSeconds)
      return { ok: false, error: 'TAIL_VIDEO_UNDECODABLE' };
    sourceSeconds = probed.durationSeconds;
    const cover = tailCoverSeconds(need, sourceSeconds);
    fitted = await findFitted(fittedDir, key, coverMs(cover));
    if (!fitted) {
      fitSource = 'encoded';
      // A copy could have saved this encode when the tail is within what a copy holds.
      if (shape && need <= TAIL_COPY_MAX_COVER_SECONDS) demandShape = tailCopyShapeKey(shape);
      const encoded = await encodeFitted({
        input,
        key,
        cover,
        fittedDir,
        target: tailFitTargetOf(target, options.fitMode),
        fitMode: options.fitMode,
        threads: options.threads,
        run,
        toolOptions
      });
      if (!encoded.ok) return encoded;
      fitted = encoded.path;
      await trimToLimit(fittedDir, limit, new Set([fitted])).catch(() => undefined);
    }
  }
  await touchUsed(fitted);

  // What the fitted file really holds, not what its cover promised.
  const measured = await probeVideo(fitted, run, signal, true);
  if (typeof measured === 'string') return { ok: false, error: measured };
  const held = measured.frames;
  if (!held) {
    await rm(fitted, { force: true }).catch(() => undefined);
    return { ok: false, error: 'TAIL_VIDEO_ENCODE_FAILED' };
  }

  const output = path.join(options.workDir, `${options.name}-v.mp4`);
  const loop = held < options.frames;
  let cutInput = fitted;
  if (loop) {
    const repeats = Math.ceil(options.frames / held);
    cutInput = path.join(options.workDir, `${options.name}-v-loop.txt`);
    await writeFile(cutInput, concatListContents(Array.from({ length: repeats }, () => fitted)));
  }
  const cut = await run(
    ffmpegPath,
    buildTailVideoCutArgs({
      input: cutInput,
      loop,
      output,
      frames: options.frames,
      videoTimescale: target.videoTimescale
    }),
    toolOptions
  );
  if (!toolSucceeded(cut)) return { ok: false, error: failed(cut) };
  if (!(await stat(output).catch(() => null))?.size)
    return { ok: false, error: 'TAIL_VIDEO_ENCODE_FAILED' };
  return {
    ok: true,
    path: output,
    fitCacheHit: fitSource === 'cache',
    fitSource,
    prepareMs: Math.round(performance.now() - started),
    demandShape,
    copyFailure
  };
}

/** The video encoded once to `target` for `cover` seconds, into the fitted cache. */
export async function encodeFitted(options: {
  input: string;
  key: string;
  cover: number;
  fittedDir: string;
  target: TailVideoTarget;
  fitMode: ImageFitMode;
  threads?: number | null;
  run: TailToolRunner;
  toolOptions: { signal?: AbortSignal; onChild?: (child: ChildProcess) => void };
}): Promise<{ ok: true; path: string } | { ok: false; error: TailVideoError }> {
  const { fittedDir, key, cover, run } = options;
  await mkdir(fittedDir, { recursive: true });
  const staged = path.join(fittedDir, `${key}-${coverMs(cover)}.mp4.${randomUUID()}.part`);
  let args: string[];
  try {
    args = buildTailVideoFitArgs({
      input: options.input,
      output: staged,
      target: options.target,
      fitMode: options.fitMode,
      coverSeconds: cover,
      threads: options.threads
    });
  } catch {
    return { ok: false, error: 'TAIL_VIDEO_ENCODE_FAILED' };
  }
  // `-f mp4` because the staging name does not end in a container extension.
  args.splice(args.length - 1, 0, '-f', 'mp4');
  const encoded = await run(ffmpegPath, args, options.toolOptions);
  if (!toolSucceeded(encoded)) {
    await rm(staged, { force: true }).catch(() => undefined);
    if (encoded.cancelled || encoded.spawnErrorCode) return { ok: false, error: failed(encoded) };
    // A read that broke mid-way is the network's, a decode that broke is the file's.
    return {
      ok: false,
      error: /decod|invalid data|moov|corrupt/iu.test(encoded.stderr)
        ? 'TAIL_VIDEO_UNDECODABLE'
        : 'TAIL_VIDEO_FETCH_FAILED'
    };
  }
  const final = path.join(fittedDir, `${key}-${coverMs(cover)}.mp4`);
  await rename(staged, final);
  await dropSmallerCovers(fittedDir, key, coverMs(cover));
  return { ok: true, path: final };
}

/** Smaller covers of the same key are redundant once a larger one is held. */
async function dropSmallerCovers(fittedDir: string, key: string, cover: number) {
  for (const name of await readdir(fittedDir).catch(() => [] as string[])) {
    const match = /^([0-9a-f]+)-(\d+)\.mp4$/u.exec(name);
    if (match && match[1] === key && Number(match[2]) < cover)
      await rm(path.join(fittedDir, name), { force: true }).catch(() => undefined);
  }
}

export type TailCopyError =
  | 'TAIL_COPY_SHAPE'
  | 'TAIL_COPY_COVER'
  | 'TAIL_COPY_FETCH_FAILED'
  | 'TAIL_COPY_CHECKSUM'
  | 'TAIL_COPY_MISMATCH'
  | 'STITCH_CANCELLED';

/**
 * A ready copy into the fitted cache, under the name an encode of the same shape would have
 * given it. The copy is checked before it stands in: its bytes against the checksum the
 * administrator's agent recorded, then what FFprobe reads in it against the shape — size, pixel
 * format, rate and frame count.
 */
export async function takeCopy(options: {
  source: TailCopySource;
  shapeKey: string;
  coverNeededMs: number;
  fittedDir: string;
  key: string;
  target: TailVideoTarget;
  run: TailToolRunner;
  signal?: AbortSignal;
}): Promise<{ ok: true; path: string } | { ok: false; error: TailCopyError }> {
  const { copy } = options.source;
  if (copy.shapeKey !== options.shapeKey) return { ok: false, error: 'TAIL_COPY_SHAPE' };
  // A millisecond of slack, as findFitted: the cover is rounded to whole milliseconds.
  if (copy.coverMs + 1 < options.coverNeededMs) return { ok: false, error: 'TAIL_COPY_COVER' };
  await mkdir(options.fittedDir, { recursive: true });
  const staged = path.join(
    options.fittedDir,
    `${options.key}-${copy.coverMs}.mp4.${randomUUID()}.part`
  );
  const fail = async (error: TailCopyError) => {
    await rm(staged, { force: true }).catch(() => undefined);
    return { ok: false as const, error };
  };
  try {
    await options.source.download(staged, options.signal);
  } catch {
    return fail(options.signal?.aborted ? 'STITCH_CANCELLED' : 'TAIL_COPY_FETCH_FAILED');
  }
  if (options.signal?.aborted) return fail('STITCH_CANCELLED');
  const held = await stat(staged).catch(() => null);
  if (!held || held.size !== copy.sizeBytes) return fail('TAIL_COPY_CHECKSUM');
  const hash = createHash('sha256');
  await pipeline(createReadStream(staged), hash);
  if (hash.digest('hex') !== copy.sha256) return fail('TAIL_COPY_CHECKSUM');
  const facts = await probeTailCopy(staged, options.run, options.signal);
  const rate = tailCopyFrameRate(options.target.frameRate);
  if (
    !facts ||
    facts.codec !== 'h264' ||
    facts.width !== options.target.width ||
    facts.height !== options.target.height ||
    facts.pixelFormat !== options.target.pixelFormat ||
    !rate ||
    facts.rateNum * rate.den !== rate.num * facts.rateDen ||
    facts.frames !== copy.frames ||
    facts.streams !== 1
  )
    return fail(options.signal?.aborted ? 'STITCH_CANCELLED' : 'TAIL_COPY_MISMATCH');
  const final = path.join(options.fittedDir, `${options.key}-${copy.coverMs}.mp4`);
  await rename(staged, final);
  await dropSmallerCovers(options.fittedDir, options.key, copy.coverMs);
  return { ok: true, path: final };
}

export interface CopyFacts {
  codec: string;
  width: number;
  height: number;
  pixelFormat: string;
  rateNum: number;
  rateDen: number;
  frames: number;
  streams: number;
}

export async function probeTailCopy(
  file: string,
  run: TailToolRunner,
  signal: AbortSignal | undefined
): Promise<CopyFacts | null> {
  const result = await run(
    ffprobePath,
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,nb_frames',
      '-of',
      'json',
      file
    ],
    { signal }
  );
  if (!toolSucceeded(result)) return null;
  try {
    const json = JSON.parse(result.stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        r_frame_rate?: string;
        nb_frames?: string;
      }>;
    };
    const streams = json.streams ?? [];
    const video = streams.find(stream => stream.codec_type === 'video');
    const [num, den] = (video?.r_frame_rate ?? '').split('/').map(Number);
    if (!video || !num || !den) return null;
    return {
      codec: video.codec_name ?? '',
      width: video.width ?? 0,
      height: video.height ?? 0,
      pixelFormat: video.pix_fmt ?? '',
      rateNum: num,
      rateDen: den,
      frames: Number(video.nb_frames ?? 0),
      streams: streams.length
    };
  } catch {
    return null;
  }
}

/** Whether the input answers at all; a probe that fails on an unreachable reader is not the file's fault. */
async function reachable(options: TailVideoPictureOptions): Promise<boolean> {
  if (!('url' in options.input)) return true;
  try {
    const response = await fetch(options.input.url, { method: 'HEAD', signal: options.signal });
    return response.ok;
  } catch {
    return false;
  }
}

export interface TailVideoSegmentOptions {
  input: { url: string } | { path: string };
  contentId: string;
  sourceDurationSeconds?: number | null;
  /** The body: its shape is the tail's shape. */
  profile: SourceProfile;
  /** The end screen the plan made: frames, rate and AAC frames. */
  screen: StitchScreenSegmentPlan;
  fitMode: ImageFitMode;
  workDir: string;
  name: string;
  silenceBankPath: string | null;
  threads?: number | null;
  signal?: AbortSignal;
  onChild?: (child: ChildProcess) => void;
  cacheRoot?: string;
  fittedLimitBytes?: number;
  copy?: TailCopySource | null;
}

export type TailVideoSegmentResult = TailVideoPictureResult;

export function tailTargetOf(profile: SourceProfile, frameRate: number): TailVideoTarget {
  return {
    width: profile.width,
    height: profile.height,
    frameRate,
    pixelFormat: profile.pixelFormat,
    colorRange: profile.colorRange,
    videoTimescale: profile.videoTimescale,
    profile: profile.profile,
    level: profile.level
  };
}

/**
 * Whether this video's fitted file for the body's shape is already on this computer and covers
 * what a tail of `needSeconds` takes from it, so a tail made from it needs no encode. Answers false when the duration is not known: a cache that
 * cannot be read without probing the video is not worth a probe to find out.
 */
export async function isTailFitWarm(options: {
  contentId: string;
  sourceDurationSeconds?: number | null;
  profile: SourceProfile;
  screen: StitchScreenSegmentPlan;
  fitMode: ImageFitMode;
  cacheRoot?: string;
}): Promise<boolean> {
  const source = options.sourceDurationSeconds;
  if (!source || !(source > 0)) return false;
  if (!(options.screen.frames >= 1) || !(options.screen.frameRate > 0)) return false;
  const need = options.screen.frames / options.screen.frameRate;
  const key = tailFitKey(
    options.contentId,
    tailTargetOf(options.profile, options.screen.frameRate),
    options.fitMode
  );
  const dir = path.join(options.cacheRoot ?? tailVideosRoot(), 'fitted');
  return (await findFitted(dir, key, coverMs(tailCoverSeconds(need, source)))) !== null;
}

export async function buildTailVideoSegment(
  options: TailVideoSegmentOptions
): Promise<TailVideoSegmentResult> {
  const picture = await buildTailVideoPicture({
    input: options.input,
    contentId: options.contentId,
    sourceDurationSeconds: options.sourceDurationSeconds,
    target: tailTargetOf(options.profile, options.screen.frameRate),
    frames: options.screen.frames,
    fitMode: options.fitMode,
    workDir: options.workDir,
    name: options.name,
    threads: options.threads,
    signal: options.signal,
    onChild: options.onChild,
    cacheRoot: options.cacheRoot,
    fittedLimitBytes: options.fittedLimitBytes,
    copy: options.copy
  });
  if (!picture.ok) return picture;
  const muxed = await muxTailPicture(picture.path, options);
  return muxed.ok ? { ...picture, path: muxed.path } : muxed;
}

/** A tail's picture with the body's own silence under it: the segment the join takes. */
export async function muxTailPicture(
  picturePath: string,
  options: Pick<
    TailVideoSegmentOptions,
    'profile' | 'screen' | 'workDir' | 'name' | 'silenceBankPath' | 'signal' | 'onChild'
  >
): Promise<{ ok: true; path: string } | { ok: false; error: TailVideoError }> {
  const muxed = await muxScreen({
    videoPath: picturePath,
    audioPath: path.join(options.workDir, `${options.name}-a.aac`),
    output: path.join(options.workDir, `${options.name}.mp4`),
    silenceBankPath: options.silenceBankPath,
    aacFrames: options.screen.aacFrames,
    videoTimescale: options.profile.videoTimescale,
    signal: options.signal,
    onChild: options.onChild
  });
  if (!muxed.ok) {
    return {
      ok: false,
      error:
        muxed.error === 'STITCH_CANCELLED' || muxed.error === 'MEDIA_TOOL_UNAVAILABLE'
          ? muxed.error
          : 'TAIL_VIDEO_ENCODE_FAILED'
    };
  }
  return { ok: true, path: muxed.path };
}

/** The copy shape of a body's tail, as a candidate's copies name it; null when none may serve. */
export function tailCopyShapeKeyFor(
  profile: SourceProfile,
  frameRate: number,
  fitMode: ImageFitMode
): string | null {
  const shape = tailCopyShapeOf(tailTargetOf(profile, frameRate), fitMode);
  return shape ? tailCopyShapeKey(shape) : null;
}
