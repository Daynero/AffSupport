/**
 * One variation from plan to finished file.
 *
 * Captions arrive as pictures the web drew (see `inserts-captions.ts` in the shared package):
 * the shipped FFmpeg has no libass and no fonts, so it only lays them over. The pictures and
 * their concat script go into a private temp folder that is also FFmpeg's working directory,
 * so the command names them by plain relative names and never has to quote a Windows path.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Writable } from 'node:stream';
import {
  CAPTION_FRAME_FILE,
  captionConcatScript,
  createCaptionLayerer,
  encodeQoi,
  INSERTS_CAPTIONS_MAX_PICTURES,
  type CaptionFrameRef,
  unpackCaptionPicture
} from '@video-compressor/shared';
import { capabilities } from '../platform/platform.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';
import { ffmpegPath } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded, type ToolResult } from '../stitcher/run.js';
import { removeWorkDirectory } from './work-dir.js';
import {
  buildCaptionReaderArgs,
  buildInsertsFfmpegArgs,
  buildJoinArgs,
  buildPieceArgs,
  graphFromFile,
  insertPieces,
  laidFrameSpans,
  pieceCaptionRefs,
  pieceFiles,
  PIECES_SCRIPT,
  piecesScript,
  reinsertBand,
  reinsertFirstFrame,
  type InsertEncoder,
  type InsertPiece,
  type InsertRenderOptions
} from './render-args.js';
import { pumpCaptionLayers, spawnCaptionReader } from './caption-pump.js';
import { fitReinsertQuality } from './reinsert-quality.js';

const CAPTIONS_SCRIPT = 'captions.ffconcat';
/** More pictures than this is not a caption track: a 3-hour karaoke video stays well under. */
export const CAPTION_MAX_FRAMES = INSERTS_CAPTIONS_MAX_PICTURES;
/** A full-frame caption picture is mostly one run of clear pixels; 8 MB is far above any. */
export const CAPTION_MAX_FRAME_BYTES = 8 * 1024 * 1024;

export interface RenderCaptions {
  /** QOI pictures the size of the output frame, drawn by the web. */
  frames: readonly Uint8Array[];
  /** They are packed (`packCaptionPicture`), and unpacked one by one onto the disk. */
  packed?: true;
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

/** A picture of a track as plain QOI; null when it was packed wrong. */
const captionPicture = (captions: RenderCaptions, frame: Uint8Array) =>
  captions.packed ? unpackCaptionPicture(frame, CAPTION_MAX_FRAME_BYTES) : frame;

/** Why a caption track cannot be used, or null when it can. */
export function captionsProblem(captions: RenderCaptions): string | null {
  if (captions.frames.length > CAPTION_MAX_FRAMES) return 'CAPTIONS_TOO_MANY';
  for (const sent of captions.frames) {
    const frame = captionPicture(captions, sent);
    if (!frame || frame.length > CAPTION_MAX_FRAME_BYTES) return 'CAPTIONS_FRAME_TOO_BIG';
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
    await writeFile(
      path.join(dir, CAPTION_FRAME_FILE(frame)),
      captionPicture(captions, captions.frames[frame]!)!
    );
  }
  await writeFile(path.join(dir, CAPTIONS_SCRIPT), captionConcatScript(captions.segments), 'utf8');
  return CAPTIONS_SCRIPT;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** What a program dies of by itself. Any other signal is sent to it, as the app closes. */
const CRASHES = new Set<string>(['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE']);

// Only completed, unsuccessful encoder processes are eligible for a software retry.
// Do not include raw FFmpeg output in the journal.
function encodeFailure(result: ToolResult) {
  if (result.spawnErrorCode) return 'spawn_failed';
  if (result.stalled) return 'stalled';
  if (result.signal && CRASHES.has(result.signal)) return 'crashed';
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
 * FFmpeg ended with an error of its own, or crashed. A full disk, a missing encoder and a stall would be the
 * same again; an FFmpeg that was told to stop (the app is closing) is not to be started anew.
 */
const worthRepeating = (result: ToolResult) => {
  if (result.cancelled) return false;
  const reason = encodeFailure(result);
  return (
    reason === 'crashed' || (reason === 'ffmpeg_exit' && !/received signal/iu.test(result.stderr))
  );
};

/**
 * The caption layer's writer for one encoding attempt (088), or null when the run has none.
 * A new reader is started for every attempt: the stream is consumed once.
 */
function captionLayerWriter(
  options: InsertRenderOptions,
  command: string,
  cwd: string,
  signal: AbortSignal,
  piece?: InsertPiece
): ((stream: Writable) => Promise<void>) | null {
  const band = reinsertBand(options);
  const captions = options.reinsert?.captions;
  if (!band || !captions) return null;
  const layerer = createCaptionLayerer(band.width, captions);
  const spans = laidFrameSpans(options);
  const first = piece ? piece.first : reinsertFirstFrame(options);
  const args = buildCaptionReaderArgs(options, piece);
  return stream =>
    pumpCaptionLayers(spawnCaptionReader(command, args, cwd), stream, {
      width: band.width,
      height: band.height,
      covered: n => spans.some(span => n + first >= span.first && n + first < span.last),
      layer: (strip, out) => void layerer.layer(strip, 3, out),
      signal
    });
}

/** One run of FFmpeg, of the one or the several that make a video. */
interface EncodeStep {
  args: string[];
  /** What it lays, for the caption layer of a replaced video; null: it lays nothing. */
  options: InsertRenderOptions | null;
  piece?: InsertPiece;
  /** Its part of the whole work: from this share of it, this much. */
  from: number;
  share: number;
  /** The length its own clock runs to. */
  totalMs: number;
}

/** The graph of the run going on, in its working folder. */
const GRAPH_FILE = 'graph.txt';

/** What laying the sound under the joined pieces is of the whole work: they are only copied. */
const JOIN_SHARE = 0.03;

/**
 * The runs of FFmpeg a video takes: one, or a piece after another and the joining of them (see
 * `insertPieces`). What the pieces read beside the clips is written into the working folder once.
 */
async function encodeSteps(
  options: InsertRenderOptions,
  totalMs: number,
  cwd: string
): Promise<(encoder: InsertEncoder) => EncodeStep[]> {
  const pieces = insertPieces(options);
  if (pieces.length === 1)
    return encoder => [
      { args: buildInsertsFfmpegArgs(options, encoder), options, from: 0, share: 1, totalMs }
    ];
  const parts = pieces.map(({ first, last, inserts }, index) => ({
    piece: { first, last },
    options: {
      ...options,
      inserts,
      hook: index === 0 ? (options.hook ?? null) : null,
      music: null,
      captionsScript: options.captionsScript ? pieceFiles(index).captions : null
    } satisfies InsertRenderOptions
  }));
  if (options.captionsScript)
    for (const [index, { piece }] of parts.entries())
      await writeFile(
        path.join(cwd, pieceFiles(index).captions),
        captionConcatScript(pieceCaptionRefs(options, piece)),
        'utf8'
      );
  await writeFile(path.join(cwd, PIECES_SCRIPT), piecesScript(options, pieces), 'utf8');
  const fps = options.frameRate > 0 ? options.frameRate : 30;
  const all = Math.max(1, totalMs);
  const at = (frame: number | null) =>
    Math.min(1, (frame === null ? all : (frame * 1000) / fps) / all);
  const join: EncodeStep = {
    args: buildJoinArgs(
      options,
      parts.map(part => part.options)
    ),
    options: null,
    from: 1 - JOIN_SHARE,
    share: JOIN_SHARE,
    totalMs
  };
  return encoder => [
    ...parts.map(({ piece, options: own }, index) => {
      const part = Math.max(0, at(piece.last) - at(piece.first));
      return {
        args: buildPieceArgs(own, piece, index, encoder),
        options: own,
        piece,
        from: at(piece.first) * (1 - JOIN_SHARE),
        share: part * (1 - JOIN_SHARE),
        totalMs: Math.max(1, part * all)
      };
    }),
    join
  ];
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
  const stepsWith = await encodeSteps(fitted, request.totalMs, cwd);
  const command = request.command ?? ffmpegPath;
  const runStep = async (step: EncodeStep): Promise<ToolResult> => {
    const { args, graph } = graphFromFile(step.args, GRAPH_FILE);
    if (graph !== null) await writeFile(path.join(cwd, GRAPH_FILE), graph, 'utf8');
    const pumpStop = new AbortController();
    const writer = step.options
      ? captionLayerWriter(step.options, command, cwd, pumpStop.signal, step.piece)
      : null;
    let pumped: Promise<void> = Promise.resolve();
    let pumpFailure: string | null = null;
    const ran = await run(command, args, {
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
        const fraction = progressFraction(line, step.totalMs);
        // A failed hardware pass can already have reached the final timestamp.
        const next = Math.min(step.from + (fraction ?? 0) * step.share, 0.99);
        if (next <= progress) return;
        progress = next;
        request.onProgress?.(progress);
      }
    });
    // Whatever ended the encoder, the reader ends with it, and is gone before the next run.
    pumpStop.abort();
    await pumped.catch(() => undefined);
    // The pump's own reason is told only when it is what stopped the encoder.
    return pumpFailure && ran.code !== 0 && !ran.cancelled
      ? { ...ran, stderr: `${ran.stderr}\n[caption layer] ${pumpFailure}`.slice(-4_000) }
      : ran;
  };
  const attempt = async (encoder: InsertEncoder, number: number) => {
    request.signal?.throwIfAborted();
    const started = Date.now();
    const steps = stepsWith(encoder);
    const props = {
      ...(request.operationId ? { operationId: request.operationId } : {}),
      encoder,
      attempt: number,
      ...(steps.length > 1 ? { pieces: steps.length - 1 } : {})
    };
    diagnostics.record('team', 'inserts_encode', { ...props, stage: 'started' });
    let last = steps[0]!;
    let result: ToolResult;
    let repeated = false;
    for (const step of steps) {
      last = step;
      result = await runStep(step);
      // One piece of a long video that failed is made once more before anything is made anew: the
      // ones before it are whole, and a failure of the moment costs a piece and not the montage.
      if (step.piece && !request.signal?.aborted && worthRepeating(result)) {
        repeated = true;
        diagnostics.record('team', 'inserts_encode', {
          ...props,
          stage: 'repeat',
          piece: steps.indexOf(step) + 1
        });
        result = await runStep(step);
      }
      if (!toolSucceeded(result) || request.signal?.aborted) break;
    }
    result = result!;
    const cancelled = result.cancelled || request.signal?.aborted;
    const reason = cancelled ? 'cancelled' : encodeFailure(result);
    // The join encodes no picture: another encoder would do every piece again to fail there too.
    const joining = steps.length > 1 && last === steps.at(-1);
    const retry =
      encoder === 'h264_videotoolbox' &&
      !joining &&
      (reason === 'encoder_unavailable' || reason === 'ffmpeg_exit' || reason === 'crashed');
    const stage = cancelled ? 'cancelled' : !reason ? 'done' : retry ? 'fallback' : 'failed';
    diagnostics.record('team', 'inserts_encode', {
      ...props,
      stage,
      ...(reason ? { reason } : {}),
      ...(repeated ? { repeated } : {}),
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
  // Beside the result: the pieces of a long video take as much room again, and the folder of the
  // result is the one that was chosen for its room. Both are private folders of this run.
  const workDir = await mkdtemp(path.join(path.dirname(request.outputPath), 'soty-inserts-'));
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
      captionsScript,
      ...(request.captions ? { captionRefs: request.captions.segments } : {})
    };
    const result = await encodeInserts(options, request, workDir);
    return { ok: toolSucceeded(result), result, elapsedMs: Date.now() - started };
  } finally {
    await removeWorkDirectory(workDir);
  }
}
