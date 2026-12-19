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
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type {
  ImageFitMode,
  SourceProfile,
  StitchScreenSegmentPlan
} from '@video-compressor/shared';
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
}

export type TailVideoPictureResult =
  | { ok: true; path: string; fitCacheHit: boolean; prepareMs: number }
  | { ok: false; error: TailVideoError };

/** What decides whether a fitted file may stand in: the bytes, the body's shape and the recipe. */
export function tailFitKey(
  contentId: string,
  target: TailVideoTarget,
  fitMode: ImageFitMode
): string {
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

const coverMs = (seconds: number) => Math.round(seconds * 1000);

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
async function findFitted(dir: string, key: string, coverNeededMs: number): Promise<string | null> {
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
  const fittedDir = path.join(options.cacheRoot ?? tailVideosRoot(), 'fitted');
  const limit = options.fittedLimitBytes ?? TAIL_FITTED_LIMIT_BYTES;

  // A duration the caller already knows lets a warm cache answer without reading the video.
  let sourceSeconds = options.sourceDurationSeconds ?? null;
  let fitted: string | null = null;
  let hit = false;
  if (sourceSeconds && sourceSeconds > 0) {
    fitted = await findFitted(fittedDir, key, coverMs(tailCoverSeconds(need, sourceSeconds)));
    hit = fitted !== null;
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
    hit = fitted !== null;
    if (!fitted) {
      await mkdir(fittedDir, { recursive: true });
      const staged = path.join(fittedDir, `${key}-${coverMs(cover)}.mp4.${randomUUID()}.part`);
      let args: string[];
      try {
        args = buildTailVideoFitArgs({
          input,
          output: staged,
          target,
          fitMode: options.fitMode,
          coverSeconds: cover,
          threads: options.threads
        });
      } catch {
        return { ok: false, error: 'TAIL_VIDEO_ENCODE_FAILED' };
      }
      // `-f mp4` because the staging name does not end in a container extension.
      args.splice(args.length - 1, 0, '-f', 'mp4');
      const encoded = await run(ffmpegPath, args, toolOptions);
      if (!toolSucceeded(encoded)) {
        await rm(staged, { force: true }).catch(() => undefined);
        if (encoded.cancelled || encoded.spawnErrorCode)
          return { ok: false, error: failed(encoded) };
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
      fitted = final;
      // Smaller covers of the same key are now redundant.
      for (const name of await readdir(fittedDir).catch(() => [] as string[])) {
        const match = /^([0-9a-f]+)-(\d+)\.mp4$/u.exec(name);
        if (match && match[1] === key && Number(match[2]) < coverMs(cover))
          await rm(path.join(fittedDir, name), { force: true }).catch(() => undefined);
      }
      await trimToLimit(fittedDir, limit, new Set([final])).catch(() => undefined);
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
    fitCacheHit: hit,
    prepareMs: Math.round(performance.now() - started)
  };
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
}

export type TailVideoSegmentResult =
  | { ok: true; path: string; fitCacheHit: boolean; prepareMs: number }
  | { ok: false; error: TailVideoError };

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
    fittedLimitBytes: options.fittedLimitBytes
  });
  if (!picture.ok) return picture;
  const muxed = await muxScreen({
    videoPath: picture.path,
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
  return {
    ok: true,
    path: muxed.path,
    fitCacheHit: picture.fitCacheHit,
    prepareMs: picture.prepareMs
  };
}
