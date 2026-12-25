/**
 * The administrator's agent makes the ready copies of Soty's shared tail videos (19.12).
 *
 * The admin page («Відео зашивки») hands this agent its session (as for the compressor's pool)
 * and asks it to prepare. The agent asks the pool what it lacks — every ready video times every
 * base shape and every shape enough people asked for, less the copies that exist — and works
 * through it one copy at a time: it reads the video with a ticket like any agent, encodes it with
 * the recipe every agent uses (`encodeFitted`, so the copy and an agent's own fit are the same
 * file), then uploads it in parts on URLs `space-storage` signs, and `copy-complete` proves the
 * stored object before any agent is handed it.
 *
 * One run at a time; the page reads `status()` for its progress. A copy that fails is left out
 * and the next one is made: the page shows which and why.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  BUILD_ID,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  TAIL_COPY_BASE_SHAPES,
  isRecord,
  parseRestitchTailVideos,
  parseTailCopyShapeKey,
  tailCopyCoverSeconds,
  tailCopyDemandQualifies,
  tailCopyShapeKey,
  tailCopyTimescale,
  type RestitchTailVideo,
  type TailCopyShape
} from '@video-compressor/shared';
import { TAIL_FIT_VERSION, type TailVideoTarget } from '../ffmpeg/stitch-presets.js';
import { tailVideosRoot } from '../files/tail-video-cache.js';
import {
  coverMs,
  encodeFitted,
  findFitted,
  probeTailCopy,
  tailFitKey,
  type TailToolRunner
} from '../stitcher/tail-video.js';
import { runTool } from '../stitcher/run.js';
import type { TailVideoReader } from '../team-bridge/tail-video-reader.js';
import type { TailPoolSession } from './tail-pool.js';

export type TailCopyJobState = 'queued' | 'encoding' | 'uploading' | 'done' | 'failed';

export interface TailCopyJob {
  videoId: string;
  shapeKey: string;
  kind: 'base' | 'demand';
  state: TailCopyJobState;
  error: string | null;
  sizeBytes: number | null;
}

export interface TailCopyPrepareStatus {
  running: boolean;
  recipe: number;
  jobs: TailCopyJob[];
  startedAt: string | null;
  finishedAt: string | null;
  /** Why the run as a whole stopped: no session, the list could not be read. */
  error: string | null;
}

export interface TailCopyPreparerDeps {
  backendOrigin: string;
  session: Pick<TailPoolSession, 'headers'>;
  reader: Pick<TailVideoReader, 'register'>;
  fetchImpl?: typeof fetch;
  run?: TailToolRunner;
  cacheRoot?: string;
  /** Encoder threads, as the power governor allows now; null is FFmpeg's own choice. */
  threads?: () => number | null;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const RESPONSE_LIMIT_BYTES = 4 * 1024 * 1024;
/** Part URLs one `/tail-pool/copy-parts` call signs (TAIL_POOL_LIMITS.partUrlBatch). */
const PART_BATCH = 64;

class PrepareError extends Error {}

/** The page's session is gone or expired: every later call is refused the same way. */
const SESSION_LOST = /^(AUTH_REQUIRED|TAIL_POOL_SESSION_REQUIRED|HTTP_401|PERMISSION_DENIED)/u;

/** The fit a copy of `shape` is: what `tailFitTargetOf` makes of a body of that shape. */
export function tailCopyTarget(shape: TailCopyShape): TailVideoTarget {
  return {
    width: shape.width,
    height: shape.height,
    frameRate: shape.fpsNum / shape.fpsDen,
    pixelFormat: shape.bitDepth === 10 ? 'yuv420p10le' : 'yuv420p',
    colorRange: 'tv',
    videoTimescale: tailCopyTimescale(shape),
    profile: shape.bitDepth === 10 ? 'High 10' : 'High',
    level: null
  };
}

interface PoolList {
  videos: Array<{ id: string; durationSeconds: number }>;
  copies: Array<{ videoId: string; shapeKey: string }>;
  demand: Array<{ shapeKey: string; people: number; reports: number }>;
}

/** What the pool lacks, base shapes first in their order, then demand by need. */
export function planTailCopyJobs(list: PoolList, recipe: number): TailCopyJob[] {
  const shapes: Array<{ shapeKey: string; kind: 'base' | 'demand' }> = TAIL_COPY_BASE_SHAPES.map(
    shape => ({ shapeKey: tailCopyShapeKey({ ...shape, recipe }), kind: 'base' as const })
  );
  for (const demand of list.demand) {
    const shape = parseTailCopyShapeKey(demand.shapeKey);
    if (!shape || shape.recipe !== recipe || !tailCopyDemandQualifies(demand)) continue;
    if (shapes.some(entry => entry.shapeKey === demand.shapeKey)) continue;
    shapes.push({ shapeKey: demand.shapeKey, kind: 'demand' });
  }
  const held = new Set(list.copies.map(copy => `${copy.videoId}|${copy.shapeKey}`));
  const jobs: TailCopyJob[] = [];
  for (const { shapeKey, kind } of shapes)
    for (const video of list.videos)
      if (!held.has(`${video.id}|${shapeKey}`))
        jobs.push({
          videoId: video.id,
          shapeKey,
          kind,
          state: 'queued',
          error: null,
          sizeBytes: null
        });
  return jobs;
}

export function parsePoolList(value: unknown): PoolList {
  const record = isRecord(value) ? value : {};
  const list = (entry: unknown): unknown[] => (Array.isArray(entry) ? entry : []);
  return {
    videos: list(record.videos).flatMap(video =>
      isRecord(video) &&
      typeof video.id === 'string' &&
      typeof video.durationSeconds === 'number' &&
      video.durationSeconds > 0
        ? [{ id: video.id, durationSeconds: video.durationSeconds }]
        : []
    ),
    // Only a ready copy is held: an upload left behind by a stopped agent is made again (the
    // database lets the same administrator replace it).
    copies: list(record.copies).flatMap(copy =>
      isRecord(copy) &&
      typeof copy.videoId === 'string' &&
      typeof copy.shapeKey === 'string' &&
      (copy.state === undefined || copy.state === 'ready')
        ? [{ videoId: copy.videoId, shapeKey: copy.shapeKey }]
        : []
    ),
    demand: list(record.demand).flatMap(demand =>
      isRecord(demand) &&
      typeof demand.shapeKey === 'string' &&
      typeof demand.people === 'number' &&
      typeof demand.reports === 'number'
        ? [{ shapeKey: demand.shapeKey, people: demand.people, reports: demand.reports }]
        : []
    )
  };
}

export class TailCopyPreparer {
  readonly #deps: TailCopyPreparerDeps;
  #status: TailCopyPrepareStatus = {
    running: false,
    recipe: TAIL_FIT_VERSION,
    jobs: [],
    startedAt: null,
    finishedAt: null,
    error: null
  };
  #abort: AbortController | null = null;

  constructor(deps: TailCopyPreparerDeps) {
    this.#deps = deps;
  }

  status(): TailCopyPrepareStatus {
    return { ...this.#status, jobs: this.#status.jobs.map(job => ({ ...job })) };
  }

  /** Starts a run unless one is under way; the answer is whether this call started it. */
  start(): boolean {
    if (this.#status.running) return false;
    const abort = new AbortController();
    this.#abort = abort;
    this.#status = {
      running: true,
      recipe: TAIL_FIT_VERSION,
      jobs: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null
    };
    void this.#run(abort.signal).finally(() => {
      this.#status.running = false;
      this.#status.finishedAt = new Date().toISOString();
      if (this.#abort === abort) this.#abort = null;
    });
    return true;
  }

  stop(): void {
    this.#abort?.abort();
  }

  async #run(signal: AbortSignal): Promise<void> {
    let list: PoolList;
    try {
      list = parsePoolList(await this.#call('/tail-pool/copy-list', {}, signal));
    } catch (error) {
      this.#status.error = error instanceof Error ? error.message : 'TAIL_COPY_LIST_FAILED';
      return;
    }
    this.#status.jobs = planTailCopyJobs(list, TAIL_FIT_VERSION);
    const durations = new Map(list.videos.map(video => [video.id, video.durationSeconds]));
    const sources = new Map<string, RestitchTailVideo>();
    for (const job of this.#status.jobs) {
      if (signal.aborted) {
        job.state = 'failed';
        job.error = 'STITCH_CANCELLED';
        continue;
      }
      try {
        let source = sources.get(job.videoId);
        if (!source) {
          const answer = await this.#call(
            '/tail-pool/copy-source',
            { videoId: job.videoId },
            signal
          );
          source = parseRestitchTailVideos([isRecord(answer) ? answer.video : null])[0];
          if (!source) throw new PrepareError('TAIL_COPY_SOURCE');
          sources.set(job.videoId, source);
        }
        job.sizeBytes = await this.#makeCopy(
          job,
          source,
          durations.get(job.videoId) ?? source.durationSeconds ?? 0,
          signal
        );
        job.state = 'done';
      } catch (error) {
        job.state = 'failed';
        // Without a session nothing after this succeeds either: the run stops, and the page says
        // why. What was encoded stays in the fitted cache and is not encoded again.
        if (!signal.aborted && error instanceof Error && SESSION_LOST.test(error.message)) {
          job.error = error.message;
          this.#status.error = error.message;
          break;
        }
        job.error = signal.aborted
          ? 'STITCH_CANCELLED'
          : error instanceof Error && /^[A-Z_]{3,48}$/u.test(error.message)
            ? error.message
            : 'TAIL_COPY_FAILED';
      }
    }
  }

  async #makeCopy(
    job: TailCopyJob,
    source: RestitchTailVideo,
    durationSeconds: number,
    signal: AbortSignal
  ): Promise<number> {
    const shape = parseTailCopyShapeKey(job.shapeKey);
    if (!shape || !(durationSeconds > 0)) throw new PrepareError('TAIL_COPY_SHAPE');
    const run: TailToolRunner =
      this.#deps.run ?? ((command, args, options) => runTool(command, args, options));
    const target = tailCopyTarget(shape);
    const cover = tailCopyCoverSeconds(durationSeconds);
    const key = tailFitKey(source.contentId, target, shape.fitMode);
    const fittedDir = path.join(this.#deps.cacheRoot ?? tailVideosRoot(), 'fitted');

    job.state = 'encoding';
    let fitted = await findFitted(fittedDir, key, coverMs(cover));
    if (!fitted) {
      const registered = await this.#deps.reader.register(source, signal);
      try {
        const encoded = await encodeFitted({
          input: registered.url,
          key,
          cover,
          fittedDir,
          target,
          fitMode: shape.fitMode,
          threads: this.#deps.threads?.() ?? null,
          run,
          toolOptions: { signal }
        });
        if (!encoded.ok) throw new PrepareError(registered.failure() ?? encoded.error);
        fitted = encoded.path;
      } finally {
        registered.release();
      }
    }
    // The cover a copy is named by is the one an agent asks for: min(video, an hour).
    const facts = await probeTailCopy(fitted, run, signal);
    if (!facts || !(facts.frames > 0)) throw new PrepareError('TAIL_COPY_MISMATCH');
    const sizeBytes = (await stat(fitted)).size;
    const sha256 = createHash('sha256');
    await pipeline(createReadStream(fitted), sha256);

    job.state = 'uploading';
    const begun = await this.#call(
      '/tail-pool/copy-begin',
      {
        videoId: job.videoId,
        shapeKey: job.shapeKey,
        kind: job.kind,
        coverMs: coverMs(cover),
        frames: facts.frames,
        sizeBytes,
        sha256: sha256.digest('hex')
      },
      signal
    );
    if (
      !isRecord(begun) ||
      typeof begun.copyId !== 'string' ||
      typeof begun.uploadId !== 'string' ||
      typeof begun.partBytes !== 'number' ||
      typeof begun.partCount !== 'number'
    )
      throw new PrepareError('INVALID_RESPONSE');
    const upload = {
      videoId: job.videoId,
      copyId: begun.copyId,
      uploadId: begun.uploadId,
      sizeBytes
    };
    try {
      await this.#uploadParts(fitted, upload, begun.partBytes, begun.partCount, signal);
      await this.#call('/tail-pool/copy-complete', upload, signal);
    } catch (error) {
      await this.#call('/tail-pool/copy-abort', upload, AbortSignal.timeout(20_000)).catch(
        () => undefined
      );
      throw error;
    }
    return sizeBytes;
  }

  async #uploadParts(
    file: string,
    upload: { videoId: string; copyId: string; uploadId: string; sizeBytes: number },
    partBytes: number,
    partCount: number,
    signal: AbortSignal
  ): Promise<void> {
    const call = this.#deps.fetchImpl ?? fetch;
    const handle = await open(file, 'r');
    try {
      for (let first = 1; first <= partCount; first += PART_BATCH) {
        const numbers = Array.from(
          { length: Math.min(PART_BATCH, partCount - first + 1) },
          (_, index) => first + index
        );
        const bodies = new Map<number, Buffer>();
        const parts: Array<{ partNumber: number; md5: string }> = [];
        for (const partNumber of numbers) {
          const start = (partNumber - 1) * partBytes;
          const length = Math.min(partBytes, upload.sizeBytes - start);
          const body = Buffer.alloc(length);
          await handle.read(body, 0, length, start);
          bodies.set(partNumber, body);
          parts.push({ partNumber, md5: createHash('md5').update(body).digest('hex') });
        }
        const signed = await this.#call('/tail-pool/copy-parts', { ...upload, parts }, signal);
        const list = isRecord(signed) && Array.isArray(signed.parts) ? signed.parts : [];
        for (const part of list) {
          if (
            !isRecord(part) ||
            typeof part.partNumber !== 'number' ||
            typeof part.url !== 'string' ||
            typeof part.contentMd5 !== 'string' ||
            !bodies.has(part.partNumber)
          )
            throw new PrepareError('INVALID_RESPONSE');
          let sent = false;
          for (let attempt = 0; attempt < 3 && !sent; attempt += 1) {
            const response = await call(part.url, {
              method: 'PUT',
              headers: { 'Content-MD5': part.contentMd5 },
              body: new Uint8Array(bodies.get(part.partNumber)!),
              signal
            }).catch(() => null);
            await response?.body?.cancel().catch(() => undefined);
            sent = response?.ok === true;
          }
          if (!sent) throw new PrepareError('TAIL_COPY_UPLOAD_FAILED');
        }
        if (list.length !== numbers.length) throw new PrepareError('INVALID_RESPONSE');
      }
    } finally {
      await handle.close();
    }
  }

  async #call(route: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const auth = this.#deps.session.headers;
    if (!auth) throw new PrepareError('TAIL_POOL_SESSION_REQUIRED');
    let url: URL;
    try {
      url = new URL(this.#deps.backendOrigin);
    } catch {
      throw new PrepareError('INVALID_INPUT');
    }
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))))
      throw new PrepareError('INVALID_INPUT');
    const response = await (this.#deps.fetchImpl ?? fetch)(
      `${url.origin}/functions/v1/space-storage${route}`,
      {
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'application/json',
          [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
          'x-soty-client': `agent/${BUILD_ID}`
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
      }
    );
    const text = await response.text();
    if (text.length > RESPONSE_LIMIT_BYTES) throw new PrepareError('INVALID_RESPONSE');
    let payload: unknown = null;
    try {
      payload = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!response.ok || !isRecord(payload) || payload.ok !== true) {
      const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
      const code = error && typeof error.code === 'string' ? error.code : `HTTP_${response.status}`;
      const reason =
        error && isRecord(error.details) && typeof error.details.reason === 'string'
          ? `_${error.details.reason}`
          : '';
      throw new PrepareError(`${code}${reason}`.slice(0, 48));
    }
    return payload.value;
  }
}
