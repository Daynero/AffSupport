/**
 * One variation from plan to finished file.
 *
 * The caption file lives in a private temp folder that is also FFmpeg's working directory,
 * so the filter graph names it as `subs.ass` and never has to escape a Windows path. The
 * shipped FFmpeg is built without libass; `ass` is probed once and captions are skipped
 * (reported, not failed) when it is missing.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { InsertCaptionLayout, InsertCaptionStyle, InsertWord } from '@video-compressor/shared';
import { ffmpegPath, probeMedia } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded, type ToolResult } from '../stitcher/run.js';
import { buildAssSubtitles } from './captions.js';
import { buildInsertsFfmpegArgs, type InsertRenderOptions } from './render-args.js';

const SUBTITLES_FILE = 'subs.ass';

let assSupport: Promise<boolean> | null = null;

/** Whether this FFmpeg can burn captions. Cached for the life of the agent. */
export function ffmpegCanBurnCaptions(command = ffmpegPath): Promise<boolean> {
  assSupport ??= runTool(command, ['-hide_banner', '-filters'], { toolId: 'inserts-probe' }).then(
    result => toolSucceeded(result) && /^\s*\S+\s+ass\s/m.test(result.stdout)
  );
  return assSupport;
}

/** For tests: forget the cached probe. */
export function resetCaptionSupportProbe(): void {
  assSupport = null;
}

export interface RenderVariationRequest extends Omit<InsertRenderOptions, 'subtitlesFile'> {
  words: readonly InsertWord[];
  captions: InsertCaptionStyle;
  captionLayout?: InsertCaptionLayout;
  /** Text drawn over the opening seconds, when the hook is a line of text. */
  hookText?: string;
  hookTextMs?: number;
  /** Where the voiceover starts in the output (prepended hook length), for caption timing. */
  captionOffsetMs?: number;
  /** Output length in ms, to turn `out_time` into a fraction. */
  totalMs: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  command?: string;
}

export interface RenderVariationResult {
  ok: boolean;
  result: ToolResult;
  /** Captions or hook text were asked for but this FFmpeg cannot draw them. */
  captionsSkipped: boolean;
  elapsedMs: number;
}

/** `out_time_us=12345678` / `out_time_ms=` (also microseconds, an FFmpeg quirk). */
export function progressFraction(line: string, totalMs: number): number | null {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line);
  if (!match || totalMs <= 0) return null;
  return Math.min(1, Number(match[1]) / 1000 / totalMs);
}

export async function renderInsertsVariation(
  request: RenderVariationRequest
): Promise<RenderVariationResult> {
  const started = Date.now();
  const command = request.command ?? ffmpegPath;
  const wantsText = request.captions !== 'none' || Boolean(request.hookText?.trim());
  const canDraw = wantsText ? await ffmpegCanBurnCaptions(command) : false;
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'soty-inserts-'));
  try {
    let subtitlesFile: string | null = null;
    if (wantsText && canDraw) {
      const ass = buildAssSubtitles(
        request.words,
        request.captions,
        request.width,
        request.height,
        {
          offsetMs: request.captionOffsetMs ?? 0,
          ...(request.captionLayout ? { layout: request.captionLayout } : {}),
          ...(request.hookText?.trim()
            ? { hookText: request.hookText.trim(), hookDurationMs: request.hookTextMs ?? 3000 }
            : {})
        }
      );
      await writeFile(path.join(workDir, SUBTITLES_FILE), ass, 'utf8');
      subtitlesFile = SUBTITLES_FILE;
    }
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
      subtitlesFile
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
    return {
      ok: toolSucceeded(result),
      result,
      captionsSkipped: wantsText && !canDraw,
      elapsedMs: Date.now() - started
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
