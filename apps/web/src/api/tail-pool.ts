import {
  parseTailPoolVideo,
  SpaceMd5,
  spaceMd5HexToBase64,
  spacePartCount,
  spacePartRange,
  tailPoolName,
  TAIL_POOL_LIMITS,
  type TailPoolVideo
} from '@video-compressor/shared';
import type { Json } from '../lib/database.types';
import { request, requestBody } from './client';
import { requireSupabaseClient } from '../lib/supabase';
import { spaceStorageRequestHeaders } from './space-storage';
import { invokeTeamFunction, TeamApiError } from './team';

/**
 * Soty's shared pool of tail videos (086) for the admin page: the list, retiring a video, and
 * adding one. Adding is `scripts/restitch-global-videos.mjs add` in the browser: the chosen file
 * becomes the pool's light mezzanine here (WebCodecs through mediabunny: H.264, the longer side at
 * most 1080, no sound, `moov` first), goes up in parts straight to R2 on URLs `space-storage`
 * signs, and the function proves the stored file before it registers it.
 */

export type { TailPoolVideo } from '@video-compressor/shared';

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

async function door<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await requireSupabaseClient().rpc('admin_tail_pool', {
    p_action: action,
    p_payload: payload as Json
  });
  if (error) {
    const code = /PERMISSION_DENIED|NOT_FOUND|INVALID_INPUT/u.exec(error.message)?.[0];
    throw new TeamApiError((code ?? 'INVALID_RESPONSE') as never, false);
  }
  if (!isObject(data)) throw new TeamApiError('INVALID_RESPONSE', false);
  return data as T;
}

export const tailPool = {
  async list(): Promise<TailPoolVideo[]> {
    const data = await door<{ videos?: unknown }>('list');
    if (!Array.isArray(data.videos)) throw new TeamApiError('INVALID_RESPONSE', false);
    return data.videos.map(parseTailPoolVideo).filter((v): v is TailPoolVideo => v !== null);
  },
  retire: (id: string) => door<{ id: string; state: string }>('retire', { id }),
  async copies(): Promise<TailCopiesView> {
    return parseTailCopiesView(await door<unknown>('copies'));
  }
};

// Ready copies (19.12) ------------------------------------------------------------------------------

export interface TailCopyEntry {
  id: string;
  videoId: string;
  shapeKey: string;
  kind: 'base' | 'demand';
  state: 'uploading' | 'ready';
  sizeBytes: number;
  takenCount: number;
}

export interface TailCopyDemandEntry {
  shapeKey: string;
  people: number;
  reports: number;
}

export interface TailCopiesView {
  copies: TailCopyEntry[];
  demand: TailCopyDemandEntry[];
  ceilingBytes: number;
  demandBytes: number;
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

export function parseTailCopiesView(value: unknown): TailCopiesView {
  const record = isObject(value) ? value : {};
  const list = (entry: unknown) => (Array.isArray(entry) ? entry : []);
  return {
    copies: list(record.copies).flatMap((copy): TailCopyEntry[] =>
      isObject(copy) &&
      typeof copy.id === 'string' &&
      typeof copy.videoId === 'string' &&
      typeof copy.shapeKey === 'string' &&
      (copy.kind === 'base' || copy.kind === 'demand') &&
      (copy.state === 'uploading' || copy.state === 'ready')
        ? [
            {
              id: copy.id,
              videoId: copy.videoId,
              shapeKey: copy.shapeKey,
              kind: copy.kind,
              state: copy.state,
              sizeBytes: count(copy.sizeBytes),
              takenCount: count(copy.takenCount)
            }
          ]
        : []
    ),
    demand: list(record.demand).flatMap((entry): TailCopyDemandEntry[] =>
      isObject(entry) && typeof entry.shapeKey === 'string'
        ? [{ shapeKey: entry.shapeKey, people: count(entry.people), reports: count(entry.reports) }]
        : []
    ),
    ceilingBytes: count(record.ceilingBytes),
    demandBytes: count(record.demandBytes)
  };
}

/** What the administrator's agent reports of the copies it makes. */
export interface TailCopyRun {
  running: boolean;
  recipe: number;
  jobs: Array<{
    videoId: string;
    shapeKey: string;
    kind: 'base' | 'demand';
    state: 'queued' | 'encoding' | 'uploading' | 'done' | 'failed';
    error: string | null;
  }>;
  error: string | null;
}

export const tailCopiesAgent = {
  status: () => request<TailCopyRun>('/api/end-videos/copies/status'),
  prepare: () => requestBody<TailCopyRun>('/api/end-videos/copies/prepare', {}),
  stop: () => requestBody<TailCopyRun>('/api/end-videos/copies/stop', {})
};

// Adding ------------------------------------------------------------------------------------------

/** Why a file could not be added; the panel names each. */
export type TailUploadProblem =
  'NOT_VIDEO' | 'CANNOT_PREPARE' | 'TOO_LARGE' | 'REFUSED' | 'NETWORK' | 'FORBIDDEN';

export class TailUploadError extends Error {
  constructor(readonly problem: TailUploadProblem) {
    super(problem);
    this.name = 'TailUploadError';
  }
}

export type TailUploadStage = 'prepare' | 'upload' | 'check';

/**
 * One file on its way into the pool. The job keeps what is already done — the prepared video,
 * the R2 upload and the parts R2 took — so «Повторити» after a failure carries on from there
 * instead of preparing and sending the whole file again.
 */
export interface TailUploadJob {
  file: File;
  prepared?: { blob: Blob; poster: string | null };
  upload?: { videoId: string; uploadId: string; etags: Map<number, string> };
}

export interface TailUploadDeps {
  prepare: (
    file: File,
    options: { signal: AbortSignal; onProgress: (ratio: number) => void }
  ) => Promise<{ blob: Blob; poster: string | null }>;
  call: <T>(route: string, body: Record<string, unknown>, signal: AbortSignal) => Promise<T>;
  put: (
    url: string,
    contentMd5: string,
    body: Blob,
    signal: AbortSignal
  ) => Promise<{ status: number; etag: string | null }>;
  md5: (blob: Blob) => Promise<string>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

const PARALLEL_PARTS = 4;
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 20_000];

export const TAIL_VIDEO_PATTERN = /\.(?:mp4|mov|m4v|webm|mkv)$/iu;
export const isTailVideoFile = (file: File): boolean =>
  file.type.startsWith('video/') || TAIL_VIDEO_PATTERN.test(file.name);

function refusal(error: unknown): TailUploadError {
  if (error instanceof TailUploadError) return error;
  if (error instanceof TeamApiError) {
    if (error.code === 'PERMISSION_DENIED') return new TailUploadError('FORBIDDEN');
    if (error.code === 'TOO_LARGE') return new TailUploadError('TOO_LARGE');
    if (error.code === 'UNSUPPORTED_MEDIA' || error.code === 'INVALID_INPUT')
      return new TailUploadError('REFUSED');
  }
  return new TailUploadError('NETWORK');
}

async function md5Hex(blob: Blob): Promise<string> {
  const md5 = new SpaceMd5();
  const slice = 4 * 1024 * 1024;
  for (let offset = 0; offset < blob.size; offset += slice)
    md5.update(new Uint8Array(await blob.slice(offset, offset + slice).arrayBuffer()));
  return Array.from(md5.digest(), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function defaultTailUploadDeps(): TailUploadDeps {
  return {
    prepare: prepareTailVideo,
    call: <T>(route: string, body: Record<string, unknown>, signal: AbortSignal) =>
      invokeTeamFunction(`space-storage/tail-pool/${route}`, body, isObject, {
        headers: spaceStorageRequestHeaders(),
        signal
      }) as Promise<T>,
    async put(url, contentMd5, body, signal) {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-MD5': contentMd5 },
        body,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal
      });
      const answer = { status: response.status, etag: response.headers.get('ETag') };
      await response.body?.cancel().catch(() => undefined);
      return answer;
    },
    md5: md5Hex,
    wait: (ms, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      })
  };
}

/**
 * Prepare, upload and register one file. Progress is reported per stage as 0…1. Throws
 * `TailUploadError`; an aborted signal throws the abort as it is.
 */
export async function uploadTailVideo(
  job: TailUploadJob,
  input: {
    signal: AbortSignal;
    onProgress: (stage: TailUploadStage, ratio: number) => void;
    deps?: TailUploadDeps;
  }
): Promise<TailPoolVideo> {
  const deps = input.deps ?? defaultTailUploadDeps();
  const { signal } = input;
  try {
    if (!job.prepared) {
      input.onProgress('prepare', 0);
      job.prepared = await deps.prepare(job.file, {
        signal,
        onProgress: ratio => input.onProgress('prepare', ratio)
      });
    }
    const { blob, poster } = job.prepared;
    if (blob.size > TAIL_POOL_LIMITS.maxBytes) throw new TailUploadError('TOO_LARGE');
    const total = blob.size;
    if (!job.upload) {
      const begun = await deps.call<{ videoId: string; uploadId: string }>(
        'begin',
        { sizeBytes: total },
        signal
      );
      job.upload = { videoId: begun.videoId, uploadId: begun.uploadId, etags: new Map() };
    }
    const { videoId, uploadId, etags } = job.upload;
    const count = spacePartCount(total);
    const report = () => input.onProgress('upload', etags.size / count);
    report();
    const queue = Array.from({ length: count }, (_, index) => index + 1).filter(
      part => !etags.has(part)
    );
    const sendPart = async (partNumber: number) => {
      const range = spacePartRange(total, partNumber);
      const body = blob.slice(range.start, range.end + 1);
      const md5 = await deps.md5(body);
      const contentMd5 = spaceMd5HexToBase64(md5);
      if (!contentMd5) throw new TailUploadError('NETWORK');
      for (let failures = 0; ; failures += 1) {
        let answer: { status: number; etag: string | null } | null = null;
        try {
          const signed = await deps.call<{ parts: { url: string }[] }>(
            'parts',
            { videoId, uploadId, sizeBytes: total, parts: [{ partNumber, md5 }] },
            signal
          );
          const url = signed.parts[0]?.url;
          if (!url) throw new TeamApiError('INVALID_RESPONSE', false);
          answer = await deps.put(url, contentMd5, body, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof TeamApiError && error.code === 'PERMISSION_DENIED') throw error;
        }
        if (answer && answer.status >= 200 && answer.status < 300 && answer.etag) {
          etags.set(partNumber, answer.etag);
          report();
          return;
        }
        const delay = RETRY_DELAYS_MS[failures];
        if (delay === undefined) throw new TailUploadError('NETWORK');
        await deps.wait(delay, signal);
      }
    };
    const worker = async () => {
      for (let part = queue.shift(); part !== undefined; part = queue.shift()) await sendPart(part);
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, queue.length) }, worker));

    input.onProgress('check', 0);
    let answer: { video?: unknown } | null = null;
    for (let failures = 0; !answer; failures += 1) {
      try {
        answer = await deps.call<{ video?: unknown }>(
          'complete',
          { videoId, uploadId, sizeBytes: total, name: tailPoolName(job.file.name), poster },
          signal
        );
      } catch (error) {
        if (signal.aborted) throw error;
        const problem = refusal(error);
        // Only a lost answer is asked again: a refusal is the file's, not the network's.
        if (problem.problem !== 'NETWORK') throw problem;
        const delay = RETRY_DELAYS_MS[failures];
        if (delay === undefined) throw problem;
        await deps.wait(delay, signal);
      }
    }
    const video = parseTailPoolVideo(answer.video);
    if (!video) throw new TailUploadError('NETWORK');
    input.onProgress('check', 1);
    return video;
  } catch (error) {
    if (signal.aborted) throw error;
    const problem = refusal(error);
    // A refused file starts from nothing next time; the server already deleted what it stored.
    if (problem.problem === 'REFUSED' || problem.problem === 'TOO_LARGE') delete job.upload;
    throw problem;
  }
}

/** Leave an unfinished upload behind cleanly (the panel's «Скасувати»). Never throws. */
export async function abortTailUpload(
  job: TailUploadJob,
  deps: TailUploadDeps = defaultTailUploadDeps()
): Promise<void> {
  const upload = job.upload;
  if (!upload) return;
  delete job.upload;
  await deps
    .call(
      'abort',
      { videoId: upload.videoId, uploadId: upload.uploadId },
      new AbortController().signal
    )
    .catch(() => undefined);
}

// Preparing ---------------------------------------------------------------------------------------

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/**
 * The script's ffmpeg step in the browser: decode the chosen file and encode its first video
 * track into H.264 (the longer side at most 1080, at most 60 frames a second, a key frame every
 * four seconds, no sound, `moov` first), then draw a small JPEG poster from the result. The
 * library is loaded only here, so it weighs nothing on any other page.
 */
export async function prepareTailVideo(
  file: File,
  options: { signal: AbortSignal; onProgress: (ratio: number) => void }
): Promise<{ blob: Blob; poster: string | null }> {
  const media = await import('./tail-media');
  const input = new media.Input({
    source: new media.BlobSource(file),
    formats: media.TAIL_FORMATS
  });
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null);
    if (!track) throw new TailUploadError('NOT_VIDEO');
    if (!(await track.canDecode())) throw new TailUploadError('CANNOT_PREPARE');
    const scale = Math.min(
      1,
      TAIL_POOL_LIMITS.maxSide / Math.max(track.displayWidth, track.displayHeight)
    );
    const stats = await track.computePacketStats(120).catch(() => null);
    const output = new media.Output({
      format: new media.Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new media.BufferTarget()
    });
    const conversion = await media.Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        codec: 'avc',
        width: even(track.displayWidth * scale),
        height: even(track.displayHeight * scale),
        fit: 'fill',
        // An object: a bare number is a quality level from 0 to 1, not a bitrate (beta 2026-12-18:
        // `new Quality(1_000_000)` made 12 Mbit/s, an hour would have been 5 GB).
        quality: new media.Quality({ bitrate: TAIL_POOL_LIMITS.bitrate, bitrateMode: 'variable' }),
        keyFrameInterval: TAIL_POOL_LIMITS.keyFrameIntervalSeconds,
        forceTranscode: true,
        allowTransformationMetadata: false,
        ...(stats && stats.averagePacketRate > TAIL_POOL_LIMITS.maxFrameRate
          ? { frameRate: TAIL_POOL_LIMITS.maxFrameRate }
          : {})
      },
      audio: { discard: true },
      showWarnings: false
    });
    if (!conversion.isValid) throw new TailUploadError('CANNOT_PREPARE');
    conversion.onProgress = ratio => options.onProgress(Math.min(1, Math.max(0, ratio)));
    const cancel = () => void conversion.cancel();
    options.signal.addEventListener('abort', cancel, { once: true });
    try {
      await conversion.execute();
    } catch (error) {
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      throw error instanceof TailUploadError ? error : new TailUploadError('CANNOT_PREPARE');
    } finally {
      options.signal.removeEventListener('abort', cancel);
    }
    const buffer = output.target.buffer;
    if (!buffer) throw new TailUploadError('CANNOT_PREPARE');
    const blob = new Blob([buffer], { type: 'video/mp4' });
    return { blob, poster: await posterOf(media, blob) };
  } finally {
    input.dispose();
  }
}

/** A JPEG of a frame a second or so in, at most 320 pixels wide; null when none can be drawn. */
async function posterOf(media: typeof import('./tail-media'), blob: Blob): Promise<string | null> {
  const input = new media.Input({
    source: new media.BlobSource(blob),
    formats: media.TAIL_FORMATS
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const duration = await track.computeDuration();
    const sink = new media.CanvasSink(track, { width: 320, fit: 'contain' });
    const frame = await sink.getCanvas(Math.min(1, duration / 2));
    if (!frame) return null;
    for (const quality of [0.72, 0.5, 0.3]) {
      const url = await canvasJpeg(frame.canvas, quality);
      if (url && url.length <= TAIL_POOL_LIMITS.maxPosterLength) return url;
    }
    return null;
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

async function canvasJpeg(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  quality: number
): Promise<string | null> {
  if ('toDataURL' in canvas) return canvas.toDataURL('image/jpeg', quality);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}
