import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_ID,
  SPACE_DERIVATIVE_SPRITE,
  SPACE_DERIVATIVE_VARIANTS,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  isSpaceDerivativeVariant,
  parseSpaceDerivativeUrls,
  parseTeamTransferGrant,
  sniffSpaceDerivative,
  spaceDerivativeSlotsFor,
  type NativePreviewProgress,
  type SpaceDerivativeDeclaration,
  type SpaceDerivativeVariant,
  type SpaceMediaFacts,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { ffmpegPath, ffprobePath } from '../ffmpeg/tools.js';
import { decodePng, encodeWebp } from '../landing/webp.js';
import { activeGovernorOrNull, activeThreadBudget, spawnManaged } from '../power/spawn.js';
import { diagnostics } from '../server/diagnostics-log.js';
import type { DownloadedTeamSource, TeamSourceDownloadRequest } from './transfer.js';

/**
 * 057 T047: the pictures of an R2 file the uploading browser could not make (research R5).
 *
 * A member's page hands this computer one job of its space: a lease, a ticket for the file and
 * what is already there. The agent reads the file through space-storage (re-verified by content
 * id, `r2-transfer.ts`), asks ffprobe what it is, makes with its own ffmpeg whatever the space
 * still lacks — the three explorer sizes, and for a video the poster and the hover frames — plus
 * the codec and frame rate the browser cannot tell, and stages them with the lease. The server
 * checks each picture as it checks the browser's. A format nothing here can read (a PDF: the
 * bundled ffmpeg has no PDF renderer) is answered `unsupported`, and the file says so (FR-012).
 *
 * Nobody waits for these pictures, so every ffmpeg goes through the power governor, one job at
 * a time, at the lowest priority and on a couple of threads: a folder of HEVC clips never takes
 * the machine away from the person in front of it. A sprite seeks to its ten moments instead of
 * decoding the whole video for them. Paths are built with `path` and never through a shell, so
 * Windows and macOS run the same code.
 */

export interface SpaceDerivativeJobInput {
  teamId: string;
  objectId: string;
  contentId: string;
  contentType: string;
  category: string | null;
  bytes: number;
  made: SpaceDerivativeVariant[];
  needsMediaFacts: boolean;
  leaseToken: string;
  source: TeamTransferGrant;
  /** Jobs of the space still waiting after this one, when the server counts them. */
  remaining?: number;
}

export interface SpaceDerivativeRequest {
  job: SpaceDerivativeJobInput;
  transferUrl: string;
  cloudBaseUrl: string;
}

export interface SpaceDerivativeTransfer {
  downloadSource(
    request: TeamSourceDownloadRequest,
    signal: AbortSignal
  ): Promise<DownloadedTeamSource>;
}

/** The media tools, behind a seam the tests replace (no ffmpeg in CI). */
export interface SpaceDerivativeTools {
  /** ffprobe's JSON (`-show_streams -show_format`), unparsed. */
  probe(file: string, signal: AbortSignal): Promise<unknown>;
  /** One frame at `seconds` (images: the picture), fitted in `maxEdge`, as a PNG at `target`. */
  frame(
    input: { file: string; seconds: number | null; maxEdge: number; target: string },
    signal: AbortSignal
  ): Promise<boolean>;
  /** `frames` frames tiled `columns` wide, each fitted in `cellEdge`, as a PNG at `target`. */
  sprite(
    input: { file: string; durationSeconds: number; target: string },
    signal: AbortSignal
  ): Promise<boolean>;
  /** The PNG as WebP. */
  webp(png: string): Promise<Buffer>;
}

export interface SpaceDerivativeOutcome {
  state: string;
  accepted: SpaceDerivativeVariant[];
}

const DEFAULT_TIMEOUT_MS = 20 * 60_000;
/** One second in, as the browser's poster. */
const POSTER_SECONDS = 1;
/** How long a run of jobs stays one run between two of them (a claim and a hand-over). */
export const PREVIEW_RUN_GAP_MS = 20_000;

// ffprobe -----------------------------------------------------------------------------------

const finite = (value: unknown): number | null => {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : null;
};

function frameRate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,9})\/(\d{1,9})$/u.exec(value);
  if (!match) return finite(value);
  const den = Number(match[2]);
  return den > 0 ? finite(Number(match[1]) / den) : null;
}

/**
 * What ffprobe said, read as untrusted: only known fields, each within the server's bounds.
 * A stream without a picture, or anything malformed, gives nulls rather than a guess.
 */
export function parseFfprobeMedia(value: unknown): SpaceMediaFacts & { hasPicture: boolean } {
  const empty = {
    durationMs: null,
    width: null,
    height: null,
    codec: null,
    fps: null,
    hasPicture: false
  };
  if (!value || typeof value !== 'object') return empty;
  const record = value as { streams?: unknown; format?: unknown };
  const streams = Array.isArray(record.streams) ? record.streams : [];
  const video = streams.find(
    (stream): stream is Record<string, unknown> =>
      !!stream &&
      typeof stream === 'object' &&
      (stream as { codec_type?: unknown }).codec_type === 'video'
  );
  if (!video) return empty;
  const format =
    record.format && typeof record.format === 'object'
      ? (record.format as Record<string, unknown>)
      : {};
  const dimension = (item: unknown) => {
    const number = finite(item);
    return number !== null && Number.isInteger(number) && number <= 65_535 ? number : null;
  };
  const rotation = (() => {
    const sides = Array.isArray(video.side_data_list) ? video.side_data_list : [];
    const side = sides.find(item => item && typeof item === 'object' && 'rotation' in item) as
      { rotation?: unknown } | undefined;
    const tags =
      video.tags && typeof video.tags === 'object' ? (video.tags as { rotate?: unknown }) : {};
    const raw = Number(side?.rotation ?? tags.rotate ?? 0);
    return Number.isFinite(raw) ? ((Math.round(raw) % 360) + 360) % 360 : 0;
  })();
  let width = dimension(video.width);
  let height = dimension(video.height);
  if (rotation === 90 || rotation === 270) [width, height] = [height, width];
  const seconds = finite(video.duration) ?? finite(format.duration);
  const durationMs = seconds === null ? null : Math.round(seconds * 1000);
  const codec =
    typeof video.codec_name === 'string' &&
    /^[a-z0-9._-]{1,32}$/u.test(video.codec_name.toLowerCase())
      ? video.codec_name.toLowerCase()
      : null;
  const fps = frameRate(video.avg_frame_rate) ?? frameRate(video.r_frame_rate);
  const still =
    codec !== null &&
    ['mjpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'heic', 'hevc_image'].includes(codec);
  return {
    durationMs: durationMs !== null && durationMs <= 7 * 24 * 3600 * 1000 ? durationMs : null,
    width,
    height,
    codec,
    fps: still || fps === null || fps > 1000 ? null : Math.round(fps * 1000) / 1000,
    hasPicture: width !== null && height !== null
  };
}

/** What this job still needs, by the space's own slots for the file. */
export function variantsToMake(
  job: Pick<SpaceDerivativeJobInput, 'category' | 'made'>
): SpaceDerivativeVariant[] {
  return spaceDerivativeSlotsFor(job.category).filter(variant => !job.made.includes(variant));
}

// The bridge ----------------------------------------------------------------------------------

export class SpaceDerivativeBridge {
  readonly #transfer: SpaceDerivativeTransfer;
  readonly #tools: SpaceDerivativeTools;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  #active: AbortController | null = null;
  /** The current run of jobs: what is done, and what each space said it still holds. */
  #wave: { done: number; remaining: Map<string, number>; endedAt: number } | null = null;
  /** How the running job ended, for the journal; `error` until it is told to the server. */
  #outcome = 'error';

  constructor(options: {
    transfer: SpaceDerivativeTransfer;
    tools?: SpaceDerivativeTools;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    now?: () => number;
  }) {
    this.#transfer = options.transfer;
    this.#tools = options.tools ?? ffmpegDerivativeTools;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#now = options.now ?? Date.now;
  }

  busy(): boolean {
    return this.#active !== null;
  }

  /** «Previews · N of M» for the activity feed; null when there is no work to show. */
  progress(): NativePreviewProgress | null {
    const wave = this.#wave;
    if (!wave) return null;
    const running = this.#active !== null;
    let left: number | null = null;
    for (const count of wave.remaining.values()) left = (left ?? 0) + count;
    // Between two jobs the run holds on while more is known to wait, or may (no count).
    if (!running && (left === 0 || this.#now() - wave.endedAt > PREVIEW_RUN_GAP_MS)) return null;
    return {
      done: wave.done,
      total: left === null ? null : wave.done + (running ? 1 : 0) + left
    };
  }

  #joinWave(job: SpaceDerivativeJobInput): void {
    if (this.progress() === null) this.#wave = { done: 0, remaining: new Map(), endedAt: 0 };
    if (job.remaining !== undefined) this.#wave?.remaining.set(job.teamId, job.remaining);
  }

  #leaveWave(job: SpaceDerivativeJobInput): void {
    const wave = this.#wave;
    if (!wave) return;
    wave.done += 1;
    wave.endedAt = this.#now();
    diagnostics.record('team', 'space_derivative', {
      outcome: this.#outcome,
      ...(job.remaining !== undefined ? { remaining: job.remaining } : {})
    });
  }

  async shutdown(): Promise<void> {
    this.#active?.abort(new Error('DERIVATIVE_CANCELED'));
    this.#active = null;
  }

  async run(request: SpaceDerivativeRequest): Promise<SpaceDerivativeOutcome> {
    if (this.#active) throw new Error('WRONG_STATE');
    this.#joinWave(request.job);
    const controller = new AbortController();
    this.#active = controller;
    this.#outcome = 'error';
    const deadline = setTimeout(
      () => controller.abort(new Error('DERIVATIVE_TIMEOUT')),
      activeGovernorOrNull()?.scaleTimeout(this.#timeoutMs) ?? this.#timeoutMs
    );
    deadline.unref();
    const { job } = request;
    let downloaded: DownloadedTeamSource | null = null;
    try {
      // No PDF renderer ships with Soty: the first page is not made here, and the file says so.
      if (job.contentType === 'application/pdf')
        return await this.#finish(
          request,
          { outcome: 'unsupported', errorCode: 'UNSUPPORTED_FORMAT' },
          controller.signal
        );
      const wanted = variantsToMake(job);
      if (wanted.length === 0 && !job.needsMediaFacts)
        return await this.#finish(
          request,
          { outcome: 'ready', derivatives: [], media: null },
          controller.signal
        );
      try {
        downloaded = await this.#transfer.downloadSource(
          {
            operationId: `derivative:${job.objectId}`,
            transferUrl: request.transferUrl,
            grant: job.source
          },
          controller.signal
        );
      } catch (error) {
        if (controller.signal.aborted) throw error;
        return await this.#finish(
          request,
          { outcome: 'failed', errorCode: 'SOURCE_UNAVAILABLE' },
          controller.signal
        );
      }
      const media = parseFfprobeMedia(
        await this.#tools.probe(downloaded.file, controller.signal).catch(() => null)
      );
      if (!media.hasPicture)
        return await this.#finish(
          request,
          { outcome: 'unsupported', errorCode: 'UNSUPPORTED_FORMAT' },
          controller.signal
        );
      const made = await this.#make(downloaded, media, wanted, controller.signal);
      if (wanted.length > 0 && made.length === 0)
        return await this.#finish(
          request,
          { outcome: 'unsupported', errorCode: 'UNSUPPORTED_FORMAT' },
          controller.signal
        );
      const facts: SpaceMediaFacts = {
        durationMs: media.durationMs,
        width: media.width,
        height: media.height,
        codec: media.codec,
        fps: media.fps,
        // The agent's sprite spreads over the whole length; saying so replaces a browser's
        // shorter span left from before.
        spriteSpanMs: made.some(item => item.variant === 'sprite') ? media.durationMs : null
      };
      return await this.#finish(
        request,
        { outcome: 'ready', derivatives: made, media: facts },
        controller.signal
      );
    } finally {
      clearTimeout(deadline);
      if (this.#active === controller) this.#active = null;
      this.#leaveWave(job);
      await downloaded?.cleanup().catch(() => undefined);
    }
  }

  async #make(
    source: DownloadedTeamSource,
    media: ReturnType<typeof parseFfprobeMedia>,
    wanted: readonly SpaceDerivativeVariant[],
    signal: AbortSignal
  ): Promise<Array<SpaceDerivativeDeclaration & { bytes: number; body: Buffer }>> {
    const video = media.durationMs !== null && media.fps !== null;
    const seconds = video ? Math.min(POSTER_SECONDS, (media.durationMs ?? 0) / 2000) : null;
    const out: Array<SpaceDerivativeDeclaration & { bytes: number; body: Buffer }> = [];
    for (const variant of wanted) {
      if (signal.aborted) throw signal.reason ?? new Error('DERIVATIVE_CANCELED');
      const target = path.join(source.workspace, `derivative-${variant}.png`);
      const limit = SPACE_DERIVATIVE_VARIANTS[variant];
      try {
        const ok =
          variant === 'sprite'
            ? video && media.durationMs !== null
              ? await this.#tools.sprite(
                  { file: source.file, durationSeconds: media.durationMs / 1000, target },
                  signal
                )
              : false
            : await this.#tools.frame(
                {
                  file: source.file,
                  seconds,
                  maxEdge: Math.min(limit.maxWidth, limit.maxHeight),
                  target
                },
                signal
              );
        if (!ok) continue;
        const body = await this.#tools.webp(target);
        const sniffed = sniffSpaceDerivative(
          new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        );
        if (
          !sniffed ||
          body.byteLength < 1 ||
          body.byteLength > limit.maxBytes ||
          sniffed.width > limit.maxWidth ||
          sniffed.height > limit.maxHeight
        )
          continue;
        out.push({
          variant,
          contentType: sniffed.contentType,
          bytes: body.byteLength,
          width: sniffed.width,
          height: sniffed.height,
          md5: createHash('md5').update(body).digest('hex'),
          body
        });
      } finally {
        await rm(target, { force: true }).catch(() => undefined);
      }
    }
    return out;
  }

  async #edge(base: string, route: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const response = await this.#fetch(`${base.replace(/\/$/u, '')}${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
        'x-soty-client': `agent/${BUILD_ID}`
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        payload && typeof payload === 'object' && 'error' in payload
          ? (payload as { error?: { code?: unknown } }).error?.code
          : null;
      throw new Error(typeof code === 'string' ? code : 'STORAGE_UNAVAILABLE');
    }
    // space-storage answers `{ ok: true, value }` (successResponse), as r2-transfer reads it.
    if (!payload || typeof payload !== 'object' || (payload as { ok?: unknown }).ok !== true)
      throw new Error('INVALID_RESPONSE');
    return (payload as { value?: unknown }).value;
  }

  async #finish(
    request: SpaceDerivativeRequest,
    result:
      | {
          outcome: 'ready';
          derivatives: Array<SpaceDerivativeDeclaration & { body: Buffer }>;
          media: SpaceMediaFacts | null;
        }
      | { outcome: 'unsupported' | 'failed'; errorCode: string },
    signal: AbortSignal
  ): Promise<SpaceDerivativeOutcome> {
    const { job } = request;
    const lease = { teamId: job.teamId, objectId: job.objectId, leaseToken: job.leaseToken };
    let declared: SpaceDerivativeDeclaration[] = [];
    if (result.outcome === 'ready' && result.derivatives.length > 0) {
      declared = result.derivatives.map(({ body: _body, ...item }) => item);
      const staged = parseSpaceDerivativeUrls(
        await this.#edge(
          request.cloudBaseUrl,
          '/agent/derivatives/stage',
          { ...lease, derivatives: declared },
          signal
        )
      );
      if (!staged.ok) throw new Error('INVALID_RESPONSE');
      for (const target of staged.value) {
        const picture = result.derivatives.find(item => item.variant === target.variant);
        if (!picture) continue;
        const response = await this.#fetch(target.url, {
          method: 'PUT',
          headers: { 'Content-MD5': target.contentMd5, 'Content-Type': target.contentType },
          body: new Uint8Array(picture.body),
          redirect: 'error',
          signal
        });
        await response.body?.cancel().catch(() => undefined);
        // A refused PUT leaves the picture out; the server sees it missing and says so.
      }
    }
    const value = await this.#edge(
      request.cloudBaseUrl,
      '/agent/derivatives/finish',
      result.outcome === 'ready'
        ? {
            ...lease,
            outcome: 'ready',
            derivatives: declared,
            ...(result.media ? { media: result.media } : {})
          }
        : { ...lease, outcome: result.outcome, errorCode: result.errorCode },
      signal
    );
    this.#outcome = result.outcome;
    const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    return {
      state: typeof record.state === 'string' ? record.state : 'unknown',
      accepted: Array.isArray(record.accepted)
        ? record.accepted.filter(isSpaceDerivativeVariant)
        : []
    };
  }
}

/** The request as the page sends it, or null. Nothing else is read from it. */
export function spaceDerivativeRequest(value: unknown): SpaceDerivativeRequest | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  const job =
    body.job && typeof body.job === 'object' ? (body.job as Record<string, unknown>) : null;
  const uuid = (item: unknown): item is string =>
    typeof item === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(item);
  const source = job ? parseTeamTransferGrant(job.source) : null;
  const bytes =
    job && typeof job.bytes === 'string' && /^\d{1,15}$/u.test(job.bytes)
      ? Number(job.bytes)
      : null;
  if (
    !job ||
    !uuid(job.teamId) ||
    !uuid(job.objectId) ||
    typeof job.contentId !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(job.contentId) ||
    typeof job.contentType !== 'string' ||
    (job.category !== null && typeof job.category !== 'string') ||
    bytes === null ||
    !Array.isArray(job.made) ||
    !job.made.every(isSpaceDerivativeVariant) ||
    typeof job.needsMediaFacts !== 'boolean' ||
    typeof job.leaseToken !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/u.test(job.leaseToken) ||
    source?.purpose !== 'download_range' ||
    typeof body.transferUrl !== 'string' ||
    typeof body.cloudBaseUrl !== 'string' ||
    !/^https?:\/\//u.test(body.cloudBaseUrl)
  )
    return null;
  const remaining =
    typeof job.remaining === 'number' && Number.isSafeInteger(job.remaining) && job.remaining >= 0
      ? job.remaining
      : null;
  return {
    job: {
      teamId: job.teamId,
      objectId: job.objectId,
      contentId: job.contentId,
      contentType: job.contentType,
      category: job.category as string | null,
      bytes,
      made: [...job.made],
      needsMediaFacts: job.needsMediaFacts,
      leaseToken: job.leaseToken,
      source,
      ...(remaining !== null ? { remaining } : {})
    },
    transferUrl: body.transferUrl,
    cloudBaseUrl: body.cloudBaseUrl
  };
}

// The bundled ffmpeg ----------------------------------------------------------------------------

function runTool(
  command: string,
  args: readonly string[],
  signal: AbortSignal,
  collect = false
): Promise<{ code: number | null; stdout: string }> {
  const child = spawnManaged(activeGovernorOrNull(), command, args, {
    toolId: 'space-derivatives',
    background: true
  });
  let stdout = '';
  if (collect)
    child.stdout.on('data', chunk => (stdout = (stdout + chunk.toString()).slice(-1_000_000)));
  else child.stdout.resume();
  child.stderr.resume();
  const abort = () => child.kill('SIGTERM');
  signal.addEventListener('abort', abort, { once: true });
  return new Promise(resolve => {
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      resolve({ code, stdout });
    });
    child.once('error', () => {
      signal.removeEventListener('abort', abort);
      resolve({ code: null, stdout });
    });
  });
}

const scale = (edge: number) =>
  `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`;

/** Two threads at most, a quarter of the cores, and never above the person's own limit. */
export function derivativeThreads(
  cpuCount = os.cpus().length,
  budget: number | null = activeThreadBudget()
): number {
  return Math.max(1, Math.min(2, Math.floor(cpuCount / 4), budget ?? 2));
}

export function derivativeFrameArgs(input: {
  file: string;
  seconds: number | null;
  maxEdge: number;
  target: string;
  threads: number;
}): string[] {
  const threads = String(input.threads);
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-filter_threads',
    threads,
    '-threads',
    threads,
    ...(input.seconds !== null ? ['-ss', String(input.seconds)] : []),
    '-i',
    input.file,
    '-frames:v',
    '1',
    '-vf',
    scale(input.maxEdge),
    '-pix_fmt',
    'rgba',
    '-c:v',
    'png',
    '-threads',
    threads,
    '-y',
    input.target
  ];
}

/**
 * The sprite's moments are the middles of ten equal stretches, as in the browser's (the first
 * frame is so often black). The file is opened once per moment and sought there, so an hour of
 * video costs ten short decodes rather than all of it.
 */
export function derivativeSpriteArgs(input: {
  file: string;
  durationSeconds: number;
  target: string;
  threads: number;
}): string[] {
  const { frames, columns, frameMaxEdge } = SPACE_DERIVATIVE_SPRITE;
  const rows = Math.ceil(frames / columns);
  const threads = String(input.threads);
  const moments = Array.from({ length: frames }, (_, index) => index);
  const cells = moments.map(
    index =>
      `[${index}:v:0]trim=end_frame=1,${scale(frameMaxEdge)},setsar=1,setpts=PTS-STARTPTS[f${index}]`
  );
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-filter_complex_threads',
    threads,
    ...moments.flatMap(index => [
      '-threads',
      threads,
      '-ss',
      ((input.durationSeconds * (index + 0.5)) / frames).toFixed(3),
      '-i',
      input.file
    ]),
    '-filter_complex',
    `${cells.join(';')};${moments.map(index => `[f${index}]`).join('')}` +
      `concat=n=${frames}:v=1:a=0,tile=${columns}x${rows}[sprite]`,
    '-map',
    '[sprite]',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgba',
    '-c:v',
    'png',
    '-threads',
    threads,
    '-y',
    input.target
  ];
}

export const ffmpegDerivativeTools: SpaceDerivativeTools = {
  async probe(file, signal) {
    const result = await runTool(
      ffprobePath,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
      signal,
      true
    );
    if (result.code !== 0) return null;
    try {
      return JSON.parse(result.stdout) as unknown;
    } catch {
      return null;
    }
  },
  async frame(input, signal) {
    const result = await runTool(
      ffmpegPath,
      derivativeFrameArgs({ ...input, threads: derivativeThreads() }),
      signal
    );
    if (signal.aborted) throw signal.reason ?? new Error('DERIVATIVE_CANCELED');
    return result.code === 0;
  },
  async sprite(input, signal) {
    const result = await runTool(
      ffmpegPath,
      derivativeSpriteArgs({ ...input, threads: derivativeThreads() }),
      signal
    );
    if (signal.aborted) throw signal.reason ?? new Error('DERIVATIVE_CANCELED');
    return result.code === 0;
  },
  async webp(png) {
    return encodeWebp(await decodePng(await readFile(png)), 'optimal');
  }
};
