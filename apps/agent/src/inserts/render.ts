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
import {
  CAPTION_FRAME_FILE,
  captionConcatScript,
  encodeQoi,
  type CaptionFrameRef
} from '@video-compressor/shared';
import { ffmpegPath, probeMedia } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded, type ToolResult } from '../stitcher/run.js';
import { removeWorkDirectory } from './work-dir.js';
import { buildInsertsFfmpegArgs, type InsertRenderOptions } from './render-args.js';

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
  const blank = encodeQoi(width, height, new Uint8Array(width * height * 4));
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

export async function renderInsertsVariation(
  request: RenderVariationRequest
): Promise<RenderVariationResult> {
  const started = Date.now();
  const command = request.command ?? ffmpegPath;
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
    // Whether the hook has sound decides the audio join, so it is read, never assumed.
    let hook = request.hook ?? null;
    if (hook) {
      const media = await probeMedia(path.resolve(hook.path)).catch(() => null);
      hook = { ...hook, hasAudio: Boolean(media?.hasAudio) };
    }
    // FFmpeg runs inside the temp folder, so every media path must stand on its own.
    const args = buildInsertsFfmpegArgs({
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
    });
    const result = await runTool(command, args, {
      toolId: 'inserts',
      cwd: workDir,
      ...(request.signal ? { signal: request.signal } : {}),
      onLine: line => {
        const fraction = progressFraction(line, request.totalMs);
        if (fraction !== null) request.onProgress?.(fraction);
      }
    });
    return { ok: toolSucceeded(result), result, elapsedMs: Date.now() - started };
  } finally {
    await removeWorkDirectory(workDir);
  }
}
