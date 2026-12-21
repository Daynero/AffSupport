/**
 * 088: the VideoToolbox quality of a replaced video, fitted to the video itself.
 *
 * A fixed quality costs what the picture costs. A finished video that was already pressed hard
 * comes back at its own size at quality 60, and the new clips, held to the same quality, cost
 * far more than the ones they replace: a real 8-minute catalog video grew by a half, all of it
 * in the new clips. A rate limit is no answer (VideoToolbox starves motion under one). So a
 * few seconds of the video itself are encoded at the two ends of the range, and the quality is
 * the lowest one that does both: the video's own picture costs a set share of what it costs in
 * the file, and no frame of it falls under the floor that the eye forgives.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath, probeText } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded, type ToolResult } from '../stitcher/run.js';
import {
  REINSERT_VIDEOTOOLBOX_FLOOR,
  REINSERT_VIDEOTOOLBOX_QUALITY,
  laidFrameSpans,
  type InsertRenderOptions
} from './render-args.js';

/** The two ends of the range: what a replaced video was always encoded at, and the lowest it may be. */
const REINSERT_QUALITY_TOP = REINSERT_VIDEOTOOLBOX_QUALITY;
const REINSERT_QUALITY_BOTTOM = REINSERT_VIDEOTOOLBOX_FLOOR;
/**
 * What the video's own picture should cost again, as a share of what it costs in the file. The
 * new clips cost more than the old ones at any quality (1.7 times on the measured video), so
 * the share is under one for the whole file to land near its source.
 */
export const REINSERT_OWN_SHARE = 0.7;
/** No frame of the video's own picture may fall under this, dB (the bar the fixed 60 was chosen by). */
export const REINSERT_PSNR_FLOOR = 40;
/** How many pieces of the video are tried, and how long each is, seconds. */
const PIECES = 3;
const PIECE_SECONDS = 3;
/** A stretch between clips shorter than this is not tried, and this much of each end is left out (a cut is not on the frame the plan names). */
const MIN_GAP_SECONDS = 1.5;
const GAP_EDGE_SECONDS = 0.25;

export interface QualitySample {
  /** Bytes the tried pieces take in the finished video. */
  source: number;
  /** Bytes they take encoded at the top and at the bottom of the range. */
  top: number;
  bottom: number;
  /** The worst frame of each against the video, dB. */
  topWorst: number;
  bottomWorst: number;
}

/** The quality between the two ends that a sample asks for; the top when it says nothing usable. */
export function fittedQuality(sample: QualitySample): number {
  const { source, top, bottom, topWorst, bottomWorst } = sample;
  const usable = [source, top, bottom, topWorst, bottomWorst].every(
    n => Number.isFinite(n) && n > 0
  );
  if (!usable) return REINSERT_QUALITY_TOP;
  const span = REINSERT_QUALITY_TOP - REINSERT_QUALITY_BOTTOM;
  // Size falls by a steady factor for each step down, so it is a line in the logarithm.
  let forSize = REINSERT_QUALITY_TOP;
  const wanted = source * REINSERT_OWN_SHARE;
  if (top > wanted)
    forSize =
      bottom >= wanted || bottom >= top
        ? REINSERT_QUALITY_BOTTOM
        : REINSERT_QUALITY_TOP - (span * Math.log(top / wanted)) / Math.log(top / bottom);
  // The worst frame falls by a steady step, so it is a line as it is.
  let forPicture = REINSERT_QUALITY_BOTTOM;
  if (bottomWorst < REINSERT_PSNR_FLOOR)
    forPicture =
      topWorst <= REINSERT_PSNR_FLOOR || topWorst <= bottomWorst
        ? REINSERT_QUALITY_TOP
        : REINSERT_QUALITY_BOTTOM +
          (span * (REINSERT_PSNR_FLOOR - bottomWorst)) / (topWorst - bottomWorst);
  const quality = Math.ceil(Math.max(forSize, forPicture) - 1e-9);
  return Math.max(REINSERT_QUALITY_BOTTOM, Math.min(REINSERT_QUALITY_TOP, quality));
}

/**
 * Where the tried pieces lie, seconds: in the longest stretches between the clips, which is the
 * picture that stays (what the clips cover is thrown away, so neither its cost nor its look says
 * anything). A video with no stretch of its own to speak of is tried across its whole body.
 */
export function samplePieces(options: InsertRenderOptions): { starts: number[]; seconds: number } {
  const fps = options.reinsert?.fps && options.reinsert.fps > 0 ? options.reinsert.fps : 30;
  const spans = laidFrameSpans(options)
    .map(span => ({ first: span.first / fps, last: span.last / fps }))
    .sort((a, b) => a.first - b.first);
  const body = Math.max(0, ...spans.map(span => span.last));
  if (!(body > 1)) return { starts: [], seconds: 0 };
  const gaps: { from: number; length: number }[] = [];
  let covered = 0;
  for (const span of spans) {
    if (span.first - covered >= MIN_GAP_SECONDS)
      gaps.push({ from: covered, length: span.first - covered });
    covered = Math.max(covered, span.last);
  }
  const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
  if (gaps.length) {
    // The longest first, one piece each, then a second round: one long stretch holds all three.
    const chosen = gaps.sort((a, b) => b.length - a.length).slice(0, PIECES);
    const pieces = chosen.map(() => 0);
    for (let left = PIECES, turn = 0; left > 0 && turn < PIECES * PIECES; turn++) {
      const at = turn % chosen.length;
      const room = Math.floor((chosen[at]!.length - 2 * GAP_EDGE_SECONDS) / PIECE_SECONDS);
      if (pieces[at]! < Math.max(1, room)) {
        pieces[at]!++;
        left--;
      }
    }
    // One length for all, so the pieces weigh the same: what the tightest of them has, less its edges.
    const seconds = round(
      Math.min(
        PIECE_SECONDS,
        ...chosen.map((gap, at) => gap.length / Math.max(1, pieces[at]!) - 2 * GAP_EDGE_SECONDS)
      )
    );
    const starts = chosen.flatMap((gap, at) =>
      Array.from({ length: pieces[at]! }, (_, i) =>
        round(gap.from + (gap.length * (2 * i + 1)) / (2 * pieces[at]!) - seconds / 2)
      )
    );
    return { starts: starts.sort((a, b) => a - b), seconds };
  }
  const seconds = round(Math.min(PIECE_SECONDS, body / PIECES));
  const starts = Array.from({ length: PIECES }, (_, i) =>
    round(Math.max(0, (body * (2 * i + 1)) / (2 * PIECES) - seconds / 2))
  );
  return { starts, seconds };
}

const pieceInputs = (file: string, starts: readonly number[], seconds: number) =>
  starts.flatMap(start => ['-ss', String(start), '-t', String(seconds), '-i', file]);
const joined = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `[${i}:v]`).join('')}concat=n=${count}:v=1:a=0`;
const encoder = (quality: number) => [
  '-c:v',
  'h264_videotoolbox',
  '-allow_sw',
  '0',
  '-q:v',
  String(quality),
  '-g',
  '240'
];

/** One run: the pieces, joined, encoded at both ends of the range. */
export function buildSampleEncodeArgs(file: string, starts: readonly number[], seconds: number) {
  return [
    '-v',
    'error',
    '-nostdin',
    '-y',
    ...pieceInputs(file, starts, seconds),
    '-filter_complex',
    `${joined(starts.length)},split[top][bottom]`,
    '-map',
    '[top]',
    ...encoder(REINSERT_QUALITY_TOP),
    'fit-top.mp4',
    '-map',
    '[bottom]',
    ...encoder(REINSERT_QUALITY_BOTTOM),
    'fit-bottom.mp4'
  ];
}

/** One run: both encodings against the pieces themselves, frame by frame. */
export function buildSampleCompareArgs(file: string, starts: readonly number[], seconds: number) {
  const n = starts.length;
  return [
    '-v',
    'error',
    '-nostdin',
    ...pieceInputs(file, starts, seconds),
    '-i',
    'fit-top.mp4',
    '-i',
    'fit-bottom.mp4',
    '-filter_complex',
    `${joined(n)},split[a][b];[a][${n}:v]psnr=stats_file=fit-top.log[x];[b][${n + 1}:v]psnr=stats_file=fit-bottom.log[y]`,
    '-map',
    '[x]',
    '-map',
    '[y]',
    '-f',
    'null',
    '-'
  ];
}

/** The worst frame of a `psnr` statistics file, dB; null when it holds none. */
export function worstFrame(stats: string): number | null {
  let worst: number | null = null;
  for (const match of stats.matchAll(/psnr_avg:(\S+)/g)) {
    const value = match[1] === 'inf' ? 100 : Number(match[1]);
    if (Number.isFinite(value) && (worst === null || value < worst)) worst = value;
  }
  return worst;
}

/** Bytes of the picture's packets that are shown inside the pieces. */
export function pieceBytes(packets: string, starts: readonly number[], seconds: number): number {
  let bytes = 0;
  for (const line of packets.split('\n')) {
    const [time, size] = line.split(',');
    const at = Number(time);
    const length = Number(size);
    if (!Number.isFinite(at) || !Number.isFinite(length)) continue;
    if (starts.some(start => at >= start && at < start + seconds)) bytes += length;
  }
  return bytes;
}

export interface FitTools {
  run: typeof runTool;
  packets: (args: string[]) => Promise<string | null>;
}
const realTools: FitTools = { run: runTool, packets: args => probeText(args) };

/**
 * The quality for this video, or null when it could not be measured (the caller keeps the top).
 * Costs two short runs of FFmpeg over nine seconds of the video.
 */
export async function fitReinsertQuality(
  options: InsertRenderOptions,
  cwd: string,
  signal?: AbortSignal,
  command: string = ffmpegPath,
  tools: FitTools = realTools
): Promise<number | null> {
  if (!options.reinsert) return null;
  const { starts, seconds } = samplePieces(options);
  if (!starts.length) return null;
  const file = options.mainPath;
  const runOptions = {
    toolId: 'inserts',
    cwd,
    captureStdout: false,
    ...(signal ? { signal } : {})
  };
  try {
    const packets = await tools.packets([
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-read_intervals',
      starts.map(start => `${start}%+${seconds + 1}`).join(','),
      '-show_entries',
      'packet=pts_time,size',
      '-of',
      'csv=p=0',
      file
    ]);
    const source = packets ? pieceBytes(packets, starts, seconds) : 0;
    if (!(source > 0)) return null;
    const ok = (result: ToolResult) => toolSucceeded(result) && !result.cancelled;
    if (!ok(await tools.run(command, buildSampleEncodeArgs(file, starts, seconds), runOptions)))
      return null;
    if (!ok(await tools.run(command, buildSampleCompareArgs(file, starts, seconds), runOptions)))
      return null;
    const [top, bottom, topStats, bottomStats] = await Promise.all([
      stat(path.join(cwd, 'fit-top.mp4')),
      stat(path.join(cwd, 'fit-bottom.mp4')),
      readFile(path.join(cwd, 'fit-top.log'), 'utf8'),
      readFile(path.join(cwd, 'fit-bottom.log'), 'utf8')
    ]);
    const topWorst = worstFrame(topStats);
    const bottomWorst = worstFrame(bottomStats);
    if (topWorst === null || bottomWorst === null) return null;
    return fittedQuality({ source, top: top.size, bottom: bottom.size, topWorst, bottomWorst });
  } catch {
    // A measurement that fails costs nothing but itself: the video is encoded as it always was.
    return null;
  }
}
