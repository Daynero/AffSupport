/**
 * One variation from plan to finished file.
 *
 * Captions arrive as pictures the web drew (see `inserts-captions.ts` in the shared package):
 * the shipped FFmpeg has no libass and no fonts, so it only lays them over. The pictures and
 * their concat script go into a private temp folder that is also FFmpeg's working directory,
 * so the command names them by plain relative names and never has to quote a Windows path.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Writable } from 'node:stream';
import {
  CAPTION_FRAME_FILE,
  captionConcatScript,
  createCaptionLayerer,
  encodeQoi,
  type CaptionFrameRef
} from '@video-compressor/shared';
import { capabilities } from '../platform/platform.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';
import { ffmpegPath } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded, type ToolResult } from '../stitcher/run.js';
import { removeWorkDirectory } from './work-dir.js';
import {
  buildCaptionReaderArgs,
  buildInsertsFfmpegArgs,
  laidFrameSpans,
  reinsertBand,
  reinsertFirstFrame,
  type InsertEncoder,
  type InsertRenderOptions
} from './render-args.js';
import { pumpCaptionLayers, spawnCaptionReader } from './caption-pump.js';
import { fitReinsertQuality } from './reinsert-quality.js';

const CAPTIONS_SCRIPT = 'captions.ffconcat';
/** More pictures than this is not a caption track: a 3-hour karaoke video stays well under. */
export const CAPTION_MAX_FRAMES = 20_000;
/** A full-frame caption picture is mostly one run of clear pixels; 8 MB is far above any. */
export const CAPTION_MAX_FRAME_BYTES = 8 * 1024 * 1024;

export interface RenderCaptions {
  /** QOI pictures the size of the output frame, drawn by the web. */
  frames: readonly Uint8Array[];
  /** When each picture is on screen, in the output's time; gaps need no entry. */
  segments: readonly CaptionFrameRef[];
}

export interface RenderVariationRequest extends Omit<InsertRenderOptions, 'captionsScript'> {
  captions?: RenderCaptions | null;
  /** Output length in ms, to turn `out_time` into a fraction. */
  totalMs: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  command?: string;
  operationId?: string;
}

export interface RenderVariationResult {
  ok: boolean;
  result: ToolResult;
  elapsedMs: number;
}

/** `out_time_us=12345678` / `out_time_ms=` (also microseconds, an FFmpeg quirk). */
export function progressFraction(line: string, totalMs: number): number | null {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line);
  if (!match || totalMs <= 0) return null;
  return Math.min(1, Number(match[1]) / 1000 / totalMs);
}

/** Why a caption track cannot be used, or null when it can. */
export function captionsProblem(captions: RenderCaptions): string | null {
  if (captions.frames.length > CAPTION_MAX_FRAMES) return 'CAPTIONS_TOO_MANY';
  for (const frame of captions.frames) {
    if (frame.length > CAPTION_MAX_FRAME_BYTES) return 'CAPTIONS_FRAME_TOO_BIG';
    // "qoif", then width and height, then 4 channels.
    const magic = frame.length >= 14 && String.fromCharCode(...frame.subarray(0, 4)) === 'qoif';
    if (!magic || frame[12] !== 4) return 'CAPTIONS_NOT_QOI';
  }
  for (const segment of captions.segments) {
    const { startMs, endMs, frame } = segment;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) {
      return 'CAPTIONS_SEGMENT_INVALID';
    }
    if (
      frame !== null &&
      (!Number.isInteger(frame) || frame < 0 || frame >= captions.frames.length)
    ) {
      return 'CAPTIONS_SEGMENT_INVALID';
    }
  }
  return null;
}

/** Writes the pictures, a clear one and the concat script into `dir`; returns the script's name. */
export async function writeCaptionStream(
  dir: string,
  captions: RenderCaptions,
  width: number,
  height: number
): Promise<string | null> {
  const used = captions.segments.filter(segment => segment.frame !== null);
  if (!used.length) return null;
  const problem = captionsProblem(captions);
  if (problem) throw new Error(problem);
  const blank = encodeQoi(width, height, new Uint8Array(0));
  await writeFile(path.join(dir, CAPTION_FRAME_FILE(null)), blank);
  const written = new Set<number>();
  for (const segment of used) {
    const frame = segment.frame!;
    if (written.has(frame)) continue;
    written.add(frame);
    await writeFile(path.join(dir, CAPTION_FRAME_FILE(frame)), captions.frames[frame]);
  }
  await writeFile(path.join(dir, CAPTIONS_SCRIPT), captionConcatScript(captions.segments), 'utf8');
  return CAPTIONS_SCRIPT;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

// Only completed, unsuccessful encoder processes are eligible for a software retry.
// Do not include raw FFmpeg output in the journal.
function encodeFailure(result: ToolResult) {
  if (result.spawnErrorCode) return 'spawn_failed';
  if (result.stalled) return 'stalled';
  if (result.code === null) return 'interrupted';
  if (result.code === 0) return undefined;
  if (
    /no space left on device|permission denied|read-only file system|no such file or directory|input\/output error/iu.test(
      result.stderr
    )
  ) {
    return 'file_error';
  }
  if (/unknown encoder|encoder .* not found/iu.test(result.stderr)) return 'encoder_unavailable';
  return 'ffmpeg_exit';
}

/**
 * The caption layer's writer for one encoding attempt (088), or null when the run has none.
 * A new reader is started for every attempt: the stream is consumed once.
 */
function captionLayerWriter(
  options: InsertRenderOptions,
  command: string,
  cwd: string,
  signal: AbortSignal
): ((stream: Writable) => Promise<void>) | null {
  const band = reinsertBand(options);
  const captions = options.reinsert?.captions;
  if (!band || !captions) return null;
  const layerer = createCaptionLayerer(band.width, captions);
  const spans = laidFrameSpans(options);
  const first = reinsertFirstFrame(options);
  return stream =>
    pumpCaptionLayers(spawnCaptionReader(command, buildCaptionReaderArgs(options), cwd), stream, {
      width: band.width,
      height: band.height,
      covered: n => spans.some(span => n + first >= span.first && n + first < span.last),
      layer: (strip, out) => void layerer.layer(strip, 3, out),
      signal
    });
}

export async function encodeInserts(
  options: InsertRenderOptions,
  request: Pick<
    RenderVariationRequest,
    'signal' | 'onProgress' | 'totalMs' | 'operationId' | 'command'
  >,
  cwd: string,
  videoToolbox = capabilities().videoToolbox === true,
  run = runTool,
  fit: typeof fitReinsertQuality = fitReinsertQuality
): Promise<ToolResult> {
  let progress = 0;
  // A replaced video on VideoToolbox: its quality is fitted to the video before the long run.
  let fitted = options;
  if (options.reinsert && videoToolbox && options.reinsert.quality == null) {
    const quality = await fit(options, cwd, request.signal, request.command ?? ffmpegPath);
    if (quality !== null) fitted = { ...options, reinsert: { ...options.reinsert, quality } };
  }
  const attempt = async (encoder: InsertEncoder, number: number) => {
    request.signal?.throwIfAborted();
    const started = Date.now();
    const props = {
      ...(request.operationId ? { operationId: request.operationId } : {}),
      encoder,
      attempt: number
    };
    diagnostics.record('team', 'inserts_encode', { ...props, stage: 'started' });
    const command = request.command ?? ffmpegPath;
    const pumpStop = new AbortController();
    const writer = captionLayerWriter(options, command, cwd, pumpStop.signal);
    let pumped: Promise<void> = Promise.resolve();
    let pumpFailure: string | null = null;
    const ran = await run(command, buildInsertsFfmpegArgs(fitted, encoder), {
      toolId: 'inserts',
      cwd,
      captureStdout: false,
      ...(request.signal ? { signal: request.signal } : {}),
      ...(writer
        ? {
            stdin: stream => {
              pumped = writer(stream).catch(error => {
                pumpFailure = error instanceof Error ? error.message : String(error);
                throw error;
              });
              return pumped;
            }
          }
        : {}),
      onLine: line => {
        const fraction = progressFraction(line, request.totalMs);
        // A failed hardware pass can already have reached the final timestamp.
        const next = Math.min(fraction ?? 0, 0.99);
        if (next <= progress) return;
        progress = next;
        request.onProgress?.(progress);
      }
    });
    // Whatever ended the encoder, the reader ends with it, and is gone before the next attempt.
    pumpStop.abort();
    await pumped.catch(() => undefined);
    // The pump's own reason is told only when it is what stopped the encoder.
    const result =
      pumpFailure && ran.code !== 0 && !ran.cancelled
        ? { ...ran, stderr: `${ran.stderr}\n[caption layer] ${pumpFailure}`.slice(-4_000) }
        : ran;
    const cancelled = result.cancelled || request.signal?.aborted;
    const reason = cancelled ? 'cancelled' : encodeFailure(result);
    const retry =
      encoder === 'h264_videotoolbox' &&
      (reason === 'encoder_unavailable' || reason === 'ffmpeg_exit');
    const stage = cancelled ? 'cancelled' : !reason ? 'done' : retry ? 'fallback' : 'failed';
    diagnostics.record('team', 'inserts_encode', {
      ...props,
      stage,
      ...(reason ? { reason } : {}),
      duration: durationBucket(Date.now() - started)
    });
    if (stage === 'done') request.onProgress?.(1);
    return { result: cancelled ? { ...result, cancelled: true } : result, retry };
  };

  // Both attempts target the same private workspace file (-y); the delegate only
  // publishes the successful attempt after the first process has closed.
  if (videoToolbox) {
    const first = await attempt('h264_videotoolbox', 1);
    if (!first.retry) return first.result;
  }
  return (await attempt('libx264', videoToolbox ? 2 : 1)).result;
}

export async function renderInsertsVariation(
  request: RenderVariationRequest
): Promise<RenderVariationResult> {
  const started = Date.now();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'soty-inserts-'));
  try {
    const captionsScript = request.captions
      ? await writeCaptionStream(
          workDir,
          request.captions,
          even(request.width),
          even(request.height)
        )
      : null;
    const hook = request.hook ?? null;
    // FFmpeg runs inside the temp folder, so every media path must stand on its own.
    const options: InsertRenderOptions = {
      ...request,
      mainPath: path.resolve(request.mainPath),
      outputPath: path.resolve(request.outputPath),
      inserts: request.inserts.map(insert => ({
        ...insert,
        clipPath: path.resolve(insert.clipPath)
      })),
      hook: hook ? { ...hook, path: path.resolve(hook.path) } : null,
      music: request.music ? { ...request.music, path: path.resolve(request.music.path) } : null,
      captionsScript
    };
    const result = await encodeInserts(options, request, workDir);
    return { ok: toolSucceeded(result), result, elapsedMs: Date.now() - started };
  } finally {
    await removeWorkDirectory(workDir);
  }
}
