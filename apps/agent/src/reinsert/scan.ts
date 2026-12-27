/**
 * "Replace the inserts" (088), the agent's half of finding them: where the old inserts of a
 * finished video stand, and how the captions burned into it look.
 *
 * The web asks with a download ticket for the finished video in the space. The file is read
 * through the content cache, so a later export finds it on disk. The work goes in steps, and
 * only the middle one is somebody else's:
 *
 * 1. read every frame as a 64×64 picture, find the cuts and the shots between them;
 * 2. cut one picture out of each shot worth showing, find the captions, learn their style and
 *    check it on frames of the video; then stop in `asking`, which says whether the captions
 *    carry over: the web sends the pictures to the paid step and brings back a label for every
 *    shot (main footage, insert, card);
 * 3. with the labels, refine the places frame by frame and mark those where the captions may
 *    not carry over.
 *
 * Everything the core decides lives in `@video-compressor/shared`; this file only reads frames
 * and hands them over, and keeps the answer by the video's content id.
 */

import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readSync, writeSync } from 'node:fs';
import { mkdtemp, readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BAND_MIN_ROWS,
  CUT_FRAME_BYTES,
  DOUBTFUL_UNSURE_SHARE,
  FOUND_VERSION,
  MAX_KEY_FRAMES,
  MAX_REINSERT_HOURS,
  SHADOW_CUT_BELOW,
  captionCutFrames,
  createBandFinder,
  createCaptionLayerer,
  createCaptionLooker,
  createCutFinder,
  createStyleLearner,
  cutawayShots,
  joinZoomJumpsSteps,
  keepPresenterLead,
  inkSampleFrames,
  isBarRows,
  lettersMissed,
  lookFrames,
  parseFoundInserts,
  persistenceCuts,
  pickKeyFrames,
  refineSlotsSteps,
  shadowSampleFrames,
  type BandResult,
  type BandRows,
  type BurnedCaptions,
  type CaptionLook,
  type CaptionsCarry,
  type CutResult,
  type CutSegment,
  type FoundInserts,
  type FoundSlot,
  type ReinsertGrid,
  type SeenLetter,
  type SegmentLabel,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { ffmpegPath, gridFrameRate, probeMedia, type MediaInfo } from '../ffmpeg/tools.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';
import { runTool, toolFailureCode, type ToolResult } from '../stitcher/run.js';
import type { TeamProcessTransfer } from '../team-bridge/process.js';
import { parseInsertsAnalyzeRequest } from '../inserts/analyze.js';
import { InsertsRunError, isDiskFull } from '../inserts/delegate.js';
import { removeWorkDirectory } from '../inserts/work-dir.js';
import { runPaced } from './paced.js';
import { cropRows } from './strip.js';

/** Finished answers kept by content key, and the jobs that can be asked about. */
export const REINSERT_SCAN_CACHE = 20;
/** A finished video is a minute or two; an hour of it is still far under this. */
export const REINSERT_VIDEO_MAX_BYTES = 8 * 1024 * 1024 * 1024;
/**
 * The scratch folder starts with a prefix the start-up sweep (`VIDEO_TEMP_PREFIXES`) already
 * knows, so a folder a killed process left behind is cleared a day later like the others.
 */
export const REINSERT_TEMP_PREFIX = 'soty-inserts-reinsert-';
/** The picture a model is shown of each shot, in pixels a side. */
const STILL_SIDE = 256;
/** JPEG quality of those pictures (FFmpeg `-q:v`: lower is better). */
const STILL_QUALITY = 5;
/** A `select` with more terms than this in one group fails; the groups are joined with `+`. */
const SELECT_GROUP = 40;
/** A frame is taken for a doubtful-place check at most this many times per place. */
const DOUBT_FRAMES_PER_SLOT = 6;
/**
 * Strips kept from the one reading of the captions, for the check of the style learned from
 * them: this many bytes at most, and this many frames.
 */
const CHECK_BYTES = 96 * 1024 * 1024;
const CHECK_FRAMES = 240;
/** Hard cuts read whole to find what stays put across them, at most. */
const BAND_CUTS = 80;
/** The letters the style misses, of all that were seen: more than this and it is not trusted. */
export const LETTERS_MISSED_SHARE = 0.1;
/** What keeps this many pieces, give or take, in at least this many frames is a logo, not words. */
export const STILL_PIECES = 1;
export const STILL_MIN_FRAMES = 5;
/** Letters may reach this much of their line past a strip that stayed put and still stand on it. */
const BAR_LETTERS_OUT = 0.25;
/** Left free beside the small frames: the pictures of the shots, and room for the other work. */
export const REINSERT_DISK_RESERVE_BYTES = 64 * 1024 * 1024;
/** A job that waits for labels this long is given up, and its video is let go. */
export const REINSERT_ASK_TTL_MS = 30 * 60_000;

export interface ReinsertScanRequest {
  /** The video's content id: the same video answers from the cache. */
  contentKey: string;
  transferUrl: string;
  grant: TeamTransferGrant;
}

export interface AskedFrame {
  /** The shot's number: the label that comes back names it. */
  n: number;
  /** A 256×256 JPEG, base64. */
  jpeg: string;
}

export type ReinsertLabel = SegmentLabel;

export type ReinsertScanState =
  | {
      state: 'running';
      stage: 'downloading' | 'looking' | 'measuring';
      progress: number;
    }
  | {
      state: 'asking';
      grid: ReinsertGrid;
      durationMs: number;
      frames: AskedFrame[];
      /** Whether the captions burned into the video carry over: said before anything is paid. */
      captions: CaptionsCarry;
    }
  | { state: 'done'; found: FoundInserts }
  | { state: 'failed'; errorCode: string };

/** What reading a video's frames takes; a test puts its own in place of FFmpeg. */
export interface ReinsertFrameTools {
  /**
   * Every frame the filter lets through, `frameBytes` of RGB each. The buffer handed to `each`
   * is reused: copy what has to outlive the call. Answers how many frames there were.
   */
  readFrames(options: {
    file: string;
    filter: string;
    frameBytes: number;
    /** No more frames than this come out of the filter: reading may stop at the last of them. */
    stopAfter?: number;
    signal: AbortSignal;
    each: (frame: Uint8Array, index: number) => void;
  }): Promise<number>;
  /** One JPEG for each of the grid frames (ascending), in the same order. */
  stills(options: {
    file: string;
    lead: string;
    frames: readonly number[];
    dir: string;
    signal: AbortSignal;
  }): Promise<Buffer[]>;
}

export interface ReinsertScannerDependencies {
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  probe?: (file: string) => Promise<MediaInfo>;
  tools?: ReinsertFrameTools;
  /** Where the scratch folders go. */
  tempRoot?: string;
  /** Bytes free on the disk of a folder. */
  freeBytes?: (dir: string) => Promise<number>;
  /** Called when a step ends, with how long it took. */
  onStage?: (stage: string, ms: number) => void;
  askTtlMs?: number;
}

/** The request body is read as strictly as the voiceover's: same ticket, same limits. */
export function parseReinsertScanRequest(value: unknown): ReinsertScanRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const parsed = parseInsertsAnalyzeRequest({ ...value, language: 'auto' });
  return parsed
    ? { contentKey: parsed.contentKey, transferUrl: parsed.transferUrl, grant: parsed.grant }
    : null;
}

/** The labels of a request body: one for every shot that was asked about, none for any other. */
export function parseReinsertLabels(
  value: unknown,
  asked: ReadonlySet<number>
): Map<number, ReinsertLabel> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const list = (value as { labels?: unknown }).labels;
  if (!Array.isArray(list) || list.length !== asked.size) return null;
  const labels = new Map<number, ReinsertLabel>();
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const { n, kind } = item as { n?: unknown; kind?: unknown };
    if (typeof n !== 'number' || !asked.has(n) || labels.has(n)) return null;
    if (kind !== 'main' && kind !== 'insert' && kind !== 'card') return null;
    labels.set(n, kind);
  }
  return labels;
}

/** `select` of the given frame numbers, in groups so the filter parser does not choke. */
export function selectFrames(frames: readonly number[]): string {
  const groups: string[] = [];
  for (let from = 0; from < frames.length; from += SELECT_GROUP)
    groups.push(
      `(${frames
        .slice(from, from + SELECT_GROUP)
        .map(n => `eq(n\\,${n})`)
        .join('+')})`
    );
  return `select='${groups.join('+')}'`;
}

/**
 * The frame rate the frames are counted on: what the file's moving part runs at, not the
 * average a held tail drags down, and not rounded. The render reads the same value.
 */
export function gridRate(media: MediaInfo): number | null {
  return gridFrameRate(media);
}

/** A few frames of each place, spread inside it and away from its edges. */
export function doubtFrames(slots: readonly FoundSlot[]): number[][] {
  return slots.map(slot => {
    const out: number[] = [];
    const step = Math.max(1, Math.floor((slot.end - slot.start) / DOUBT_FRAMES_PER_SLOT));
    for (let n = slot.start + 1; n < slot.end - 1 && out.length < DOUBT_FRAMES_PER_SLOT; n += step)
      out.push(n);
    return out;
  });
}

/** At most `most` of the list, evenly taken. */
export function spread<T>(list: readonly T[], most: number): T[] {
  if (list.length <= most) return [...list];
  return Array.from({ length: most }, (_, k) => list[Math.floor((k * list.length) / most)]);
}

/** What the layer of one frame carried: pieces kept and unsure, letters seen there and missed. */
export interface LetterCheck {
  frame: number;
  kept: number;
  unsure: number;
  seen: number;
  missed: number;
}

interface LearnedCaptions {
  captions: BurnedCaptions | null;
  carry: CaptionsCarry;
  checks: LetterCheck[];
}

/**
 * The rows of the captions, from the two ways they are looked for. Letters seen in the same rows
 * in shot after shot are the captions; what stayed put across the cuts widens them a little, or
 * stands alone where the letters could not be told apart.
 */
export function captionRows(
  stayed: BandRows | null,
  look: Pick<CaptionLook, 'rows'>,
  height: number
): BandRows | null {
  const { rows } = look;
  if (!rows) return stayed;
  if (stayed && isBarRows(stayed, height) && stayed.top <= rows.top && stayed.bottom >= rows.bottom)
    return stayed;
  // Rows that stayed put and reach further than a line beyond the letters are a picture that
  // stayed, not the captions.
  const line = rows.bottom - rows.top;
  if (
    !stayed ||
    stayed.bottom <= rows.top ||
    stayed.top >= rows.bottom ||
    stayed.top < rows.top - line ||
    stayed.bottom > rows.bottom + line
  )
    return line > BAND_MIN_ROWS ? { ...rows, persistence: 0 } : stayed;
  return {
    top: Math.max(0, Math.min(rows.top, stayed.top)),
    bottom: Math.min(height, Math.max(rows.bottom, stayed.bottom)),
    // A strip that stayed put is a bar only if the letters stand on it, not half on the picture.
    persistence:
      Math.max(stayed.top - rows.top, rows.bottom - stayed.bottom) > line * BAR_LETTERS_OUT
        ? 0
        : stayed.persistence
  };
}

const unsureShare = (checks: readonly LetterCheck[]) => {
  let kept = 0;
  let unsure = 0;
  for (const check of checks) {
    kept += check.kept;
    unsure += check.unsure + check.missed;
  }
  return kept + unsure ? unsure / (kept + unsure) : 0;
};

/** The style takes the letters that were seen, on the whole video. */
export function lettersCarry(checks: readonly LetterCheck[], loose = false): boolean {
  let seen = 0;
  let missed = 0;
  for (const check of checks) {
    seen += check.seen;
    missed += check.missed;
  }
  // Letters nobody saw may be the very ones it loses: such a style is not trusted, unless it is
  // the same in every frame and nothing else may be words (`loose`). Words change; a logo does not.
  const kept = checks.map(check => check.kept);
  const still =
    !loose &&
    kept.length >= STILL_MIN_FRAMES &&
    Math.max(...kept) - Math.min(...kept) <= STILL_PIECES;
  return (
    (seen > 0 || still) &&
    missed <= seen * LETTERS_MISSED_SHARE &&
    checks.some(check => check.kept > 0) &&
    unsureShare(checks) <= DOUBTFUL_UNSURE_SHARE
  );
}

/** Indexes of the places where the captions may not carry over whole. */
export function doubtfulPlaces(
  slots: readonly FoundSlot[],
  checks: readonly LetterCheck[],
  carry: CaptionsCarry
): number[] {
  if (carry === 'none') return [];
  return slots.flatMap((slot, i) =>
    carry === 'unsure' ||
    unsureShare(checks.filter(c => c.frame >= slot.start && c.frame < slot.end)) >
      DOUBTFUL_UNSURE_SHARE
      ? [i]
      : []
  );
}

const RAW_ARGS = ['-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'] as const;

/**
 * FFmpeg's arguments for frames as raw bytes on its output. With `stopAfter` it ends at that many
 * frames: a filter that picks frames by number has nothing to find after the last of them, and
 * what follows may be half of the file (the held tail of a catalog video).
 */
export function rawFrameArgs(file: string, filter: string, stopAfter?: number): string[] {
  return [
    '-v',
    'error',
    '-nostdin',
    '-i',
    file,
    '-an',
    '-vf',
    filter,
    ...(stopAfter && stopAfter > 0 ? ['-frames:v', String(stopAfter)] : []),
    ...RAW_ARGS
  ];
}

/** What the small frames of a video this long take on the disk, with the reserve beside them. */
export function reinsertScratchBytes(frames: number): number {
  return frames * CUT_FRAME_BYTES + REINSERT_DISK_RESERVE_BYTES;
}

async function diskFreeBytes(dir: string): Promise<number> {
  const disk = await statfs(dir);
  return disk.bavail * disk.bsize;
}

/** Refuses before anything is read or paid for; a disk that cannot say is not a full one. */
async function requireRoom(
  freeBytes: (dir: string) => Promise<number>,
  dir: string,
  wanted: number
): Promise<void> {
  const free = await freeBytes(dir).catch(() => null);
  if (free !== null && free < wanted) throw new InsertsRunError('INSERTS_DISK_FULL');
}

/** A tool that did not end well fails the search; a full disk is named as one. */
function requireRead(result: ToolResult): void {
  if (result.code === 0 && !result.stalled) return;
  if (toolFailureCode(result, 'READ') === 'DISK_FULL')
    throw new InsertsRunError('INSERTS_DISK_FULL');
  throw new Error('REINSERT_READ_FAILED');
}

/**
 * Runs a tool that writes raw frames on its output and hands them over one by one.
 *
 * `each` runs inside a stream's event, where nobody catches: an error thrown there (a full disk
 * under the scratch file) would end the whole program with every other job in it. It is kept
 * here instead, this one tool is stopped, and the caller gets it once the tool is gone.
 */
export async function readRawFrames(
  command: string,
  args: readonly string[],
  {
    frameBytes,
    signal,
    each
  }: Pick<Parameters<ReinsertFrameTools['readFrames']>[0], 'frameBytes' | 'signal' | 'each'>
): Promise<number> {
  const frame = new Uint8Array(frameBytes);
  let filled = 0;
  let count = 0;
  const broken = new AbortController();
  let failure: { error: unknown } | null = null;
  const take = (chunk: Buffer) => {
    let at = 0;
    while (at < chunk.length) {
      const part = Math.min(frameBytes - filled, chunk.length - at);
      frame.set(chunk.subarray(at, at + part), filled);
      filled += part;
      at += part;
      if (filled === frameBytes) {
        filled = 0;
        each(frame, count++);
      }
    }
  };
  // stdout carries the frames as bytes, so it cannot be collected as text; stderr is read by
  // the runner (a full pipe stops FFmpeg) and kept as its short tail.
  const result = await runTool(command, args, {
    toolId: 'reinsert',
    captureStdout: false,
    signal: AbortSignal.any([signal, broken.signal]),
    onChild: child =>
      child.stdout?.on('data', (chunk: Buffer) => {
        // What the tool still had in the pipe when it was stopped is let go.
        if (failure) return;
        try {
          take(chunk);
        } catch (error) {
          failure = { error };
          broken.abort();
        }
      })
  });
  signal.throwIfAborted();
  if (failure) throw (failure as { error: unknown }).error;
  requireRead(result);
  return count;
}

/** The real thing: FFmpeg through the program's one place that starts child processes. */
export const ffmpegFrameTools: ReinsertFrameTools = {
  readFrames({ file, filter, stopAfter, ...reading }) {
    return readRawFrames(ffmpegPath, rawFrameArgs(file, filter, stopAfter), reading);
  },
  async stills({ file, lead, frames, dir, signal }) {
    if (!frames.length) return [];
    const result = await runTool(
      ffmpegPath,
      [
        '-v',
        'error',
        '-nostdin',
        '-i',
        file,
        '-an',
        '-vf',
        `${lead}${selectFrames(frames)},scale=${STILL_SIDE}:${STILL_SIDE}`,
        // The last picture asked for is the last one read.
        '-frames:v',
        String(frames.length),
        '-fps_mode',
        'passthrough',
        '-q:v',
        String(STILL_QUALITY),
        // A relative name inside the scratch folder: no path to quote on Windows.
        'still-%04d.jpg'
      ],
      { toolId: 'reinsert', cwd: dir, captureStdout: false, signal }
    );
    signal.throwIfAborted();
    requireRead(result);
    const pictures: Buffer[] = [];
    for (let i = 1; i <= frames.length; i++)
      pictures.push(await readFile(path.join(dir, `still-${String(i).padStart(4, '0')}.jpg`)));
    return pictures;
  }
};

/** The small frames of the whole video in one scratch file, read back by number. */
class FrameFile {
  readonly #fd: number;
  readonly #slice = Buffer.alloc(CUT_FRAME_BYTES);

  constructor(file: string) {
    this.#fd = openSync(file, 'w+');
  }

  write(frame: Uint8Array) {
    // A disk with room for a part of the frame takes that part and says so with the count only.
    let done = 0;
    while (done < frame.length) {
      const wrote = writeSync(this.#fd, frame, done, frame.length - done);
      if (!wrote) throw new InsertsRunError('INSERTS_DISK_FULL');
      done += wrote;
    }
  }

  /** The frame is valid until the next call: the refinement uses one frame at a time (and copies what it keeps). */
  at(n: number): Uint8Array {
    const got = readSync(this.#fd, this.#slice, 0, CUT_FRAME_BYTES, n * CUT_FRAME_BYTES);
    if (got !== CUT_FRAME_BYTES) throw new Error('REINSERT_SCRATCH_SHORT');
    return this.#slice;
  }

  close() {
    try {
      closeSync(this.#fd);
    } catch {
      /* Already closed. */
    }
  }
}

interface Job {
  key: string;
  state: ReinsertScanState;
  controller: AbortController;
  /** Set while the job waits for labels: the shots it asked about, and the way to hand them in. */
  waiting: { asked: Set<number>; accept: (labels: Map<number, ReinsertLabel>) => void } | null;
}

export type LabelsOutcome = 'accepted' | 'not_found' | 'not_asking' | 'invalid';

export class ReinsertScanner {
  readonly #deps: ReinsertScannerDependencies;
  readonly #tools: ReinsertFrameTools;
  readonly #jobs = new Map<string, Job>();
  /** Finished answers by content key, newest last. */
  readonly #done = new Map<string, FoundInserts>();

  constructor(deps: ReinsertScannerDependencies) {
    this.#deps = deps;
    this.#tools = deps.tools ?? ffmpegFrameTools;
  }

  /** Starts (or joins) the search in one video; answers the id to ask about. */
  start(request: ReinsertScanRequest): { id: string } {
    for (const [id, job] of this.#jobs)
      if (
        job.key === request.contentKey &&
        (job.state.state === 'running' || job.state.state === 'asking')
      )
        return { id };
    const cached = this.#done.get(request.contentKey);
    const id = randomBytes(12).toString('hex');
    const job: Job = {
      key: request.contentKey,
      state: cached
        ? { state: 'done', found: cached }
        : { state: 'running', stage: 'downloading', progress: 0 },
      controller: new AbortController(),
      waiting: null
    };
    this.#jobs.set(id, job);
    this.#trimJobs();
    if (!cached) void this.#run(job, request);
    return { id };
  }

  /**
   * Whether a search is reading or measuring a video right now. One that waits for the page's
   * labels is not: nothing runs on this computer then, and sleep would interrupt nothing.
   */
  busy(): boolean {
    for (const job of this.#jobs.values()) if (job.state.state === 'running') return true;
    return false;
  }

  status(id: string): ReinsertScanState | null {
    return this.#jobs.get(id)?.state ?? null;
  }

  /** Stops a search that is running or waiting for labels. */
  cancel(id: string): boolean {
    const job = this.#jobs.get(id);
    if (!job || (job.state.state !== 'running' && job.state.state !== 'asking')) return false;
    job.controller.abort(new Error('REINSERT_SCAN_CANCELED'));
    return true;
  }

  /** Hands in the labels of the shots that were asked about; the search goes on with them. */
  labels(id: string, body: unknown): LabelsOutcome {
    const job = this.#jobs.get(id);
    if (!job) return 'not_found';
    const waiting = job.waiting;
    if (job.state.state !== 'asking' || !waiting) return 'not_asking';
    const labels = parseReinsertLabels(body, waiting.asked);
    if (!labels) return 'invalid';
    job.waiting = null;
    // Not "asking" any more from this moment: a second answer is refused.
    job.state = { state: 'running', stage: 'measuring', progress: 60 };
    waiting.accept(labels);
    return 'accepted';
  }

  async #stage<T>(name: string, work: () => Promise<T> | T): Promise<T> {
    const started = Date.now();
    try {
      return await work();
    } finally {
      this.#deps.onStage?.(name, Date.now() - started);
    }
  }

  async #run(job: Job, request: ReinsertScanRequest) {
    const signal = job.controller.signal;
    const started = Date.now();
    let cleanup: (() => Promise<void>) | null = null;
    let dir: string | null = null;
    let scratch: FrameFile | null = null;
    let ttl: ReturnType<typeof setTimeout> | null = null;
    const record = (props: Record<string, string | number | boolean>) =>
      diagnostics.record('team', 'reinsert_scan', props);
    record({ stage: 'started' });
    try {
      const downloaded = await this.#stage('download', () =>
        this.#deps.transfer.downloadSource(
          {
            operationId: `reinsert-scan:${request.contentKey.slice(0, 120)}`,
            transferUrl: request.transferUrl,
            grant: request.grant,
            maxTotalBytes: REINSERT_VIDEO_MAX_BYTES,
            maxRetries: 2,
            onProgress: (written, total) => {
              if (total)
                job.state = {
                  state: 'running',
                  stage: 'downloading',
                  progress: Math.round((written / total) * 30)
                };
            }
          },
          signal
        )
      );
      cleanup = downloaded.cleanup;
      signal.throwIfAborted();
      const media = await (this.#deps.probe ?? probeMedia)(downloaded.file);
      const fps = gridRate(media);
      if (!media.width || !media.height || !media.duration || !fps)
        throw new Error('REINSERT_SOURCE_NOT_VIDEO');
      if (media.duration > MAX_REINSERT_HOURS * 3600) throw new Error('REINSERT_TOO_LONG');
      const { width, height } = media;
      // The same reading as the render's: the exact rate, never a rounded one.
      const lead = `fps=${fps},`;
      const expected = Math.max(1, Math.round(media.duration * fps));
      const tempRoot = this.#deps.tempRoot ?? os.tmpdir();
      await requireRoom(
        this.#deps.freeBytes ?? diskFreeBytes,
        tempRoot,
        reinsertScratchBytes(expected)
      );
      dir = await mkdtemp(path.join(tempRoot, REINSERT_TEMP_PREFIX));

      // 1. Every frame as a small picture: cuts and shots; the pictures are kept for later.
      job.state = { state: 'running', stage: 'looking', progress: 30 };
      scratch = new FrameFile(path.join(dir, 'small.rgb'));
      const small = scratch;
      const cutFinder = createCutFinder(fps);
      const cut: CutResult = await this.#stage('look', async () => {
        await this.#tools.readFrames({
          file: downloaded.file,
          filter: `${lead}scale=64:64:flags=area`,
          frameBytes: CUT_FRAME_BYTES,
          signal,
          each: (frame, index) => {
            small.write(frame);
            cutFinder.push(frame);
            if (index % 500 === 0)
              job.state = {
                state: 'running',
                stage: 'looking',
                progress: 30 + Math.min(20, Math.round((index / expected) * 20))
              };
          }
        });
        return cutFinder.finish();
      });
      if (cut.frames < 1) throw new Error('REINSERT_SOURCE_NOT_VIDEO');
      const grid: ReinsertGrid = { fps, frames: cut.frames, width, height };

      // 2. One picture of each shot worth showing, then wait for what the model says of them.
      const key = pickKeyFrames(cut.segments, fps, MAX_KEY_FRAMES);
      const pictures = await this.#stage('stills', () =>
        this.#tools.stills({
          file: downloaded.file,
          lead,
          frames: key.map(k => k.frame),
          dir: dir!,
          signal
        })
      );
      job.state = { state: 'running', stage: 'looking', progress: 55 };
      // The captions too, before anything is paid for: whoever pays is told first if they
      // would not carry over.
      const learned = await this.#learnCaptions(
        downloaded.file,
        lead,
        grid,
        cut,
        n => small.at(n),
        signal
      );
      let labels = new Map<number, ReinsertLabel>();
      if (key.length) {
        const frames = key.map((k, at) => ({
          n: k.segment,
          jpeg: pictures[at].toString('base64')
        }));
        const labelled = new Promise<Map<number, ReinsertLabel>>((resolve, reject) => {
          job.waiting = { asked: new Set(frames.map(frame => frame.n)), accept: resolve };
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        ttl = setTimeout(
          () => job.controller.abort(new Error('REINSERT_ASK_TIMEOUT')),
          this.#deps.askTtlMs ?? REINSERT_ASK_TTL_MS
        );
        ttl.unref();
        job.state = {
          state: 'asking',
          grid,
          durationMs: Math.round(media.duration * 1000),
          frames,
          captions: learned.carry
        };
        record({
          stage: 'asking',
          frames: frames.length,
          shots: cut.segments.length,
          carry: learned.carry
        });
        labels = await labelled;
        clearTimeout(ttl);
        ttl = null;
      }
      signal.throwIfAborted();

      // 3. The places, and which of them the captions may not carry over in.
      job.state = { state: 'running', stage: 'measuring', progress: 60 };
      // Every frame against every reference: minutes of this thread's time on a long video,
      // so it is done in turns with the program's other work, and a stop is heard between them.
      const { slots } = await this.#stage('refine', async () => {
        const refined = await runPaced(
          refineSlotsSteps({
            fps,
            frames: cut.frames,
            segments: cut.segments,
            labels,
            frameAt: n => small.at(n)
          }),
          signal
        );
        // A few frames of the presenter before the first insert are not a part of it.
        const led = keepPresenterLead(
          refined.slots,
          cut.segments[0]?.end ?? 0,
          n => small.at(n),
          cut.frames,
          fps
        );
        // One clip with a zoom move jumps every second: put its pieces back together.
        return runPaced(
          joinZoomJumpsSteps(led, n => small.at(n), fps),
          signal
        );
      });
      const { captions, carry, checks } = learned;
      const doubtful = doubtfulPlaces(slots, checks, carry);
      const found = parseFoundInserts({
        version: FOUND_VERSION,
        grid,
        slots,
        captions,
        carry,
        doubtful
      });
      if (!found) throw new Error('REINSERT_RESULT_INVALID');
      this.#keep(request.contentKey, found);
      job.state = { state: 'done', found };
      record({
        stage: 'done',
        slots: found.slots.length,
        doubtful: found.doubtful.length,
        captions: found.captions ? found.captions.kind : 'none',
        carry,
        duration: durationBucket(Date.now() - started)
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const errorCode =
        isDiskFull(error) || message === 'INSERTS_DISK_FULL'
          ? 'INSERTS_DISK_FULL'
          : /^REINSERT_[A-Z_]+$/u.test(message)
            ? message
            : signal.aborted
              ? 'REINSERT_SCAN_CANCELED'
              : 'REINSERT_SCAN_FAILED';
      job.state = { state: 'failed', errorCode };
      record({
        stage: errorCode === 'REINSERT_SCAN_CANCELED' ? 'cancelled' : 'failed',
        reason: errorCode,
        duration: durationBucket(Date.now() - started)
      });
    } finally {
      if (ttl) clearTimeout(ttl);
      job.waiting = null;
      scratch?.close();
      if (dir) await removeWorkDirectory(dir);
      await cleanup?.().catch(() => undefined);
    }
  }

  /**
   * The captions burned into the video: where they stand, what they are made of and whether they
   * carry over to another picture. All of it is known before the page is asked for anything that
   * costs money, so it is learned from the shots between the cuts, not from the places.
   */
  async #learnCaptions(
    file: string,
    lead: string,
    grid: ReinsertGrid,
    cut: CutResult,
    frameAt: (n: number) => Uint8Array,
    signal: AbortSignal
  ): Promise<LearnedCaptions> {
    const shots = cutawayShots(cut.segments, frameAt);
    const { band, look } = await this.#stage('band', () =>
      this.#findBand(file, lead, grid, shots, cut, signal)
    );
    const main = captionRows(band?.main ?? null, look, grid.height);
    const lost = look.rows || look.hint ? 'unsure' : 'none';
    if (!main) return { captions: null, carry: lost, checks: [] };
    const style = await this.#stage('style', () =>
      this.#learnStyle(file, lead, grid, shots, cut, main, band?.palette ?? [], look, signal)
    );
    // Rows that stay put and hold no writing are a logo or a frame of the picture. Rows of
    // letters with no style learned from them are captions that would be lost.
    if (!style.captions) return { captions: null, carry: lost, checks: [] };
    const { checks } = style;
    // A bar is carried whole, with whatever is written on it: there are no letters to miss.
    const whole = style.captions.kind === 'bar' || lettersCarry(checks, look.loose);
    const sure = style.sure && !look.elsewhere && !look.hint && whole;
    return { captions: style.captions, carry: sure ? 'sure' : 'unsure', checks };
  }

  /**
   * Full frames, read once for two looks at them: what stays the same across the hard cuts, and
   * what is written in the same rows in shot after shot.
   */
  async #findBand(
    file: string,
    lead: string,
    grid: ReinsertGrid,
    shots: readonly CutSegment[],
    cut: CutResult,
    signal: AbortSignal
  ): Promise<{ band: BandResult | null; look: CaptionLook }> {
    const cuts = new Set(spread(persistenceCuts(shots, cut.segments, cut.frames), BAND_CUTS));
    const views = new Map(lookFrames(cut.segments).map(view => [view.frame, view.shot]));
    const want = [...new Set([...[...cuts].flatMap(n => [n - 1, n]), ...views.keys()])].sort(
      (a, b) => a - b
    );
    const finder = createBandFinder(grid.width, grid.height);
    const looker = createCaptionLooker(grid.width, grid.height);
    const previous = new Uint8Array(grid.width * grid.height * 3);
    let previousN = -9;
    if (want.length)
      await this.#tools.readFrames({
        file,
        filter: `${lead}${selectFrames(want)}`,
        frameBytes: previous.length,
        stopAfter: want.length,
        signal,
        each: (frame, index) => {
          const n = want[index];
          const shot = views.get(n);
          if (shot !== undefined) looker.push(frame, shot, n);
          if (n === previousN + 1 && cuts.has(n)) finder.push(previous, frame);
          if (!cuts.has(n + 1)) return;
          previous.set(frame);
          previousN = n;
        }
      });
    return { band: cuts.size ? finder.finish() : null, look: looker.finish() };
  }

  /**
   * The colours, the shadow and the box of the captions, and the check of them: the real layer
   * over frames of every shot, which says what it keeps, what it is not sure of, and which of the
   * letters seen there (`look`) it does not carry. The video is decoded once for all of it when
   * the letters were seen, since their colours are then known beforehand.
   */
  async #learnStyle(
    file: string,
    lead: string,
    grid: ReinsertGrid,
    shots: readonly FoundSlot[],
    cut: CutResult,
    main: BandRows,
    palette: BandResult['palette'],
    look: CaptionLook,
    signal: AbortSignal
  ): Promise<{ captions: BurnedCaptions | null; sure: boolean; checks: LetterCheck[] }> {
    const learner = createStyleLearner({
      width: grid.width,
      height: grid.height,
      main,
      palette,
      look
    });
    if (learner.kind === 'bar')
      return { captions: learner.finish(), sure: learner.sure, checks: [] };
    const rows = learner.bandBottom - learner.bandTop;
    const crop = cropRows(grid.width, rows, learner.bandTop);
    const bandBytes = grid.width * rows * 3;
    const strips = async (
      frames: readonly number[],
      each: (strip: Uint8Array, index: number) => void
    ) => {
      if (frames.length)
        await this.#tools.readFrames({
          file,
          filter: `${lead}${selectFrames(frames)},${crop}`,
          frameBytes: bandBytes,
          stopAfter: frames.length,
          signal,
          each
        });
    };
    if (!look.inks.length)
      await strips(inkSampleFrames(shots), strip => learner.pushInkSample(strip));
    if (!learner.finishInks().length) return { captions: null, sure: false, checks: [] };

    const letters = new Map<number, SeenLetter[]>();
    for (const letter of look.letters)
      letters.set(letter.frame, [...(letters.get(letter.frame) ?? []), letter]);
    const most = Math.min(CHECK_FRAMES, Math.max(1, Math.floor(CHECK_BYTES / bandBytes)));
    const views = spread([...letters.keys()], most);
    const others = doubtFrames(cut.segments.filter(shot => !shot.tail)).flat();
    const checked = new Set([...views, ...spread(others, most - views.length)]);
    const shadow = new Set(shadowSampleFrames(shots));
    const want = [...new Set([...checked, ...shadow])].sort((a, b) => a - b);
    const kept: { frame: number; strip: Uint8Array }[] = [];
    await strips(want, (strip, index) => {
      const frame = want[index];
      if (shadow.has(frame)) learner.pushShadowSample(strip);
      if (checked.has(frame)) kept.push({ frame, strip: Uint8Array.from(strip) });
    });
    // Too few frames to see the shadow in: the surest way left is a caption across a hard cut.
    if (learner.shadowFrames < SHADOW_CUT_BELOW) {
      const starts = new Set(captionCutFrames(cut.segments, cut.frames));
      const pairs = [...new Set([...starts].flatMap(n => [n - 1, n]))].sort((a, b) => a - b);
      let before: Uint8Array | null = null;
      let beforeN = -9;
      await strips(pairs, (strip, index) => {
        const n = pairs[index];
        if (before && n === beforeN + 1 && starts.has(n)) learner.pushCutPair(before, strip);
        before = Uint8Array.from(strip);
        beforeN = n;
      });
    }
    const captions = learner.finish();
    if (!captions) return { captions: null, sure: false, checks: [] };
    const layerer = createCaptionLayerer(grid.width, captions);
    const out = new Uint8ClampedArray(grid.width * layerer.height * 4);
    const check = function* (): Generator<void, LetterCheck[], void> {
      const checks: LetterCheck[] = [];
      for (const { frame, strip } of kept) {
        const { kept: whole, unsure } = layerer.layer(strip, 3, out);
        const seen = letters.get(frame) ?? [];
        checks.push({
          frame,
          kept: whole,
          unsure,
          seen: seen.length,
          missed: lettersMissed(out, grid.width, layerer.height, captions.top, seen, learner.plate)
        });
        yield;
      }
      return checks;
    };
    const checks = await runPaced(check(), signal);
    return { captions, sure: learner.sure, checks };
  }

  #keep(key: string, found: FoundInserts) {
    this.#done.delete(key);
    this.#done.set(key, found);
    while (this.#done.size > REINSERT_SCAN_CACHE) {
      const oldest = this.#done.keys().next().value;
      if (oldest === undefined) break;
      this.#done.delete(oldest);
    }
  }

  #trimJobs() {
    while (this.#jobs.size > REINSERT_SCAN_CACHE * 2) {
      const finished = [...this.#jobs].find(
        ([, job]) => job.state.state === 'done' || job.state.state === 'failed'
      );
      if (!finished) break;
      this.#jobs.delete(finished[0]);
    }
  }
}
