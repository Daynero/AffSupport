/**
 * Reading a tail video in parts, for FFmpeg (086).
 *
 * A tail is cut from the first minutes of a file that may be an hour long, and FFmpeg can read
 * a URL with `Range` — but the video lives behind a grant, not behind a plain URL. So the agent
 * runs a small server of its own on this computer's loopback address: FFmpeg reads
 * `http://127.0.0.1:<port>/<token>`, and every `Range` it sends is answered from 4 MiB blocks
 * that are fetched with the grant (the same protocol the space source uses: trade the ticket
 * for an address, read ranges from it, trade again when it lapses) and kept on disk. FFmpeg
 * with `-t` asks for the index and the first stretch only, so the rest is never downloaded.
 *
 * The path is a random token nobody can guess and the socket is bound to 127.0.0.1 only; a
 * registration ends with the run that made it.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BUILD_ID,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  type RestitchTailVideo
} from '@video-compressor/shared';
import {
  TAIL_BLOCKS_LIMIT_BYTES,
  bytesHeld,
  tailVideosRoot,
  touchUsed,
  trimToLimit
} from '../files/tail-video-cache.js';
import { fetchSourceRange, type SpaceRangeFetch } from './r2-transfer.js';

export const TAIL_BLOCK_BYTES = 4 * 1024 * 1024;
/**
 * What one answer of `/agent/tail` carries at most (TAIL_RANGE_LIMIT_BYTES of space-storage), even
 * when the ticket allows more: a range asked past it is refused (beta 19.12, a whole-copy download
 * asked the ticket's 32 MiB).
 */
export const TAIL_RANGE_ANSWER_BYTES = 16 * 1024 * 1024;
const MAX_RETRIES = 4;
const MAX_TRADES = 48;
const SAFE_ID = /^[A-Za-z0-9_-]{8,128}$/u;

export interface TailVideoReaderOptions {
  root?: string;
  blockBytes?: number;
  maxCacheBytes?: number;
  /** Trades a ticket for an address (the `/agent/source` and `/agent/tail` call). */
  fetchImpl?: typeof fetch;
  rangeFetch?: SpaceRangeFetch;
  retryDelayMs?: number;
}

export interface TailVideoStats {
  /** Bytes this source pulled over the network. */
  downloadedBytes: number;
  blocksFetched: number;
  blocksFromCache: number;
}

export interface RegisteredTailVideo {
  /** What FFmpeg and FFprobe read. */
  url: string;
  stats(): TailVideoStats;
  /** The code of the last block that could not be fetched, if any. */
  failure(): string | null;
  release(): void;
}

class Failure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

/** What is read: a video, or one of a shared video's ready copies with the same ticket (19.12). */
type Readable = Pick<RestitchTailVideo, 'contentId' | 'sizeBytes' | 'transfer'> & {
  copyId?: string;
};

interface Registered {
  video: Readable;
  signal: AbortSignal | undefined;
  address: { url: string } | null;
  trades: number;
  stats: TailVideoStats;
  failure: string | null;
}

function endpointOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Failure('INVALID_INPUT', false);
  }
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.hash ||
    !/\/agent\/(source|tail)$/u.test(url.pathname)
  )
    throw new Failure('INVALID_INPUT', false);
  return url.toString();
}

function parseRange(
  header: string | undefined,
  size: number
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match) return null;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const tail = Number(last);
    if (!(tail > 0)) return 'unsatisfiable';
    return { start: Math.max(0, size - tail), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

export class TailVideoReader {
  readonly #root: string;
  readonly #block: number;
  readonly #maxCache: number;
  readonly #fetch: typeof fetch;
  readonly #rangeFetch: SpaceRangeFetch;
  readonly #retryDelayMs: number;
  readonly #sources = new Map<string, Registered>();
  readonly #inflight = new Map<string, Promise<Buffer>>();
  #server: Server | null = null;
  #starting: Promise<number> | null = null;
  #trimming: Promise<void> = Promise.resolve();

  constructor(options: TailVideoReaderOptions = {}) {
    this.#root = options.root ?? tailVideosRoot();
    this.#block = options.blockBytes ?? TAIL_BLOCK_BYTES;
    this.#maxCache = options.maxCacheBytes ?? TAIL_BLOCKS_LIMIT_BYTES;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#rangeFetch = options.rangeFetch ?? fetchSourceRange;
    this.#retryDelayMs = options.retryDelayMs ?? 1000;
  }

  /** Makes a video readable by URL for as long as the registration lasts. */
  async register(video: Readable, signal?: AbortSignal): Promise<RegisteredTailVideo> {
    if (!SAFE_ID.test(video.contentId) || !(video.sizeBytes > 0))
      throw new Failure('INVALID_INPUT', false);
    endpointOf(video.transfer.transferUrl);
    const port = await this.#listen();
    const token = randomBytes(24).toString('hex');
    const entry: Registered = {
      video,
      signal,
      address: null,
      trades: 0,
      stats: { downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 },
      failure: null
    };
    this.#sources.set(token, entry);
    return {
      url: `http://127.0.0.1:${port}/${token}`,
      stats: () => ({ ...entry.stats }),
      failure: () => entry.failure,
      release: () => {
        this.#sources.delete(token);
      }
    };
  }

  /**
   * The whole file into `file`, read in the ticket's largest ranges, past the block cache: a ready
   * copy (19.12) is kept whole in the fitted cache, and its blocks would only hold it twice.
   */
  async download(video: Readable, file: string, signal?: AbortSignal): Promise<TailVideoStats> {
    if (!SAFE_ID.test(video.contentId) || !(video.sizeBytes > 0))
      throw new Failure('INVALID_INPUT', false);
    endpointOf(video.transfer.transferUrl);
    const entry: Registered = {
      video,
      signal,
      address: null,
      trades: 0,
      stats: { downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 },
      failure: null
    };
    const span = Math.max(
      1,
      Math.min(video.transfer.grant.maxRangeBytes || this.#block, TAIL_RANGE_ANSWER_BYTES)
    );
    const handle = await open(file, 'w', 0o600);
    try {
      for (let offset = 0; offset < video.sizeBytes; offset += span) {
        const length = Math.min(span, video.sizeBytes - offset);
        const bytes = await this.#readSpan(entry, offset, length);
        await handle.write(bytes, 0, bytes.length, offset);
      }
    } finally {
      await handle.close();
    }
    return { ...entry.stats };
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#starting = null;
    this.#sources.clear();
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  #listen(): Promise<number> {
    if (this.#starting) return this.#starting;
    this.#starting = new Promise<number>((resolve, reject) => {
      const server = createServer((request, response) => {
        void this.#serve(request, response);
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        this.#server = server;
        resolve((server.address() as AddressInfo).port);
      });
    });
    this.#starting.catch(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = (request.url ?? '').split('?')[0]?.slice(1) ?? '';
    const source = this.#sources.get(token);
    if (!source) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const size = source.video.sizeBytes;
    const asked = parseRange(request.headers.range, size);
    if (asked === 'unsatisfiable') {
      response.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return;
    }
    const range = asked ?? { start: 0, end: size - 1 };
    const length = range.end - range.start + 1;
    response.writeHead(asked ? 206 : 200, {
      'accept-ranges': 'bytes',
      'content-type': 'application/octet-stream',
      'content-length': String(length),
      ...(asked ? { 'content-range': `bytes ${range.start}-${range.end}/${size}` } : {})
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const gone = new AbortController();
    response.on('close', () => gone.abort());
    try {
      for (
        let index = Math.floor(range.start / this.#block);
        index * this.#block <= range.end;
        index += 1
      ) {
        if (gone.signal.aborted) return;
        const block = await this.#blockOf(source, index);
        const from = Math.max(range.start, index * this.#block) - index * this.#block;
        const to = Math.min(range.end + 1, (index + 1) * this.#block) - index * this.#block;
        if (!response.write(block.subarray(from, to)))
          await new Promise<void>(resolve => {
            const done = () => {
              response.off('drain', done);
              response.off('close', done);
              resolve();
            };
            response.on('drain', done);
            response.on('close', done);
          });
      }
      response.end();
    } catch (error) {
      if (!(error instanceof Failure && error.message === 'PROCESS_CANCELED'))
        source.failure ??= error instanceof Error ? error.message : 'TAIL_VIDEO_FETCH_FAILED';
      // A body shorter than its Content-Length is an error to the reader, which is the point.
      response.destroy();
    }
  }

  #blockFile(contentId: string, index: number): string {
    return path.join(this.#root, 'blocks', contentId, String(index));
  }

  async #blockOf(source: Registered, index: number): Promise<Buffer> {
    if (source.signal?.aborted) throw new Failure('PROCESS_CANCELED', false);
    const { contentId, sizeBytes } = source.video;
    const expected = Math.min(this.#block, sizeBytes - index * this.#block);
    const file = this.#blockFile(contentId, index);
    try {
      const held = await readFile(file);
      if (held.length === expected) {
        source.stats.blocksFromCache += 1;
        await touchUsed(file);
        return held;
      }
      await rm(file, { force: true });
    } catch {
      /* not held */
    }
    const key = `${contentId}/${index}`;
    let work = this.#inflight.get(key);
    if (!work) {
      work = this.#fetchBlock(source, index, expected, file).finally(() => {
        this.#inflight.delete(key);
      });
      this.#inflight.set(key, work);
    }
    return work;
  }

  async #fetchBlock(
    source: Registered,
    index: number,
    expected: number,
    file: string
  ): Promise<Buffer> {
    const buffer = await this.#readSpan(source, index * this.#block, expected);
    source.stats.blocksFetched += 1;
    await this.#keep(file, buffer);
    return buffer;
  }

  /** `expected` bytes from `offset`, in ranges the grant allows, trading the ticket as it lapses. */
  async #readSpan(source: Registered, offset: number, expected: number): Promise<Buffer> {
    const buffer = Buffer.alloc(expected);
    let have = 0;
    let retries = 0;
    const grantMax = Math.max(
      1,
      Math.min(source.video.transfer.grant.maxRangeBytes || this.#block, TAIL_RANGE_ANSWER_BYTES)
    );
    while (have < expected) {
      if (source.signal?.aborted) throw new Failure('PROCESS_CANCELED', false);
      const start = offset + have;
      const end = Math.min(start + grantMax, offset + expected) - 1;
      try {
        const address = source.address ?? (await this.#trade(source));
        const response = await this.#rangeFetch(address.url, {
          method: 'GET',
          headers: { range: `bytes=${start}-${end}` },
          cache: 'no-store',
          redirect: 'error',
          signal: source.signal
        });
        if (response.status === 401) {
          await response.body?.cancel().catch(() => undefined);
          source.address = null;
          if (source.trades > MAX_TRADES) throw new Failure('PERMISSION_DENIED', false);
          continue;
        }
        if (response.status === 403) throw new Failure('PERMISSION_DENIED', false);
        if (response.status === 404) throw new Failure('SOURCE_CHANGED', false);
        const whole = response.status === 200 && start === 0 && end + 1 >= source.video.sizeBytes;
        if (response.status !== 206 && !whole) {
          await response.body?.cancel().catch(() => undefined);
          throw new Failure('STORAGE_UNAVAILABLE', true);
        }
        const part = Buffer.from(await response.arrayBuffer());
        if (part.length !== end - start + 1) throw new Failure('INVALID_RESPONSE', true);
        part.copy(buffer, have);
        have += part.length;
        source.stats.downloadedBytes += part.length;
        retries = 0;
      } catch (error) {
        if (source.signal?.aborted) throw new Failure('PROCESS_CANCELED', false);
        const retryable = error instanceof Failure ? error.retryable : true;
        if (!retryable || retries >= MAX_RETRIES)
          throw error instanceof Failure ? error : new Failure('STORAGE_UNAVAILABLE', false);
        retries += 1;
        await delay(this.#retryDelayMs * Math.min(retries, 2), undefined, {
          signal: source.signal
        }).catch(() => undefined);
      }
    }
    return buffer;
  }

  /** The ticket for an address to read from. */
  async #trade(source: Registered): Promise<{ url: string }> {
    source.trades += 1;
    const { transfer, sizeBytes } = source.video;
    const response = await this.#fetch(endpointOf(transfer.transferUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
        'x-soty-client': `agent/${BUILD_ID}`
      },
      body: JSON.stringify({
        ticket: transfer.grant.ticket,
        purpose: transfer.grant.purpose,
        ...(source.video.copyId ? { copy: source.video.copyId } : {})
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: source.signal
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        payload &&
        typeof payload === 'object' &&
        'error' in payload &&
        payload.error &&
        typeof payload.error === 'object' &&
        'code' in payload.error &&
        typeof payload.error.code === 'string'
          ? payload.error.code
          : response.status === 403
            ? 'PERMISSION_DENIED'
            : 'STORAGE_UNAVAILABLE';
      throw new Failure(code, code !== 'PERMISSION_DENIED' && code !== 'NOT_FOUND');
    }
    const value =
      payload && typeof payload === 'object' && 'value' in payload
        ? (payload.value as Record<string, unknown> | null)
        : null;
    if (
      !value ||
      typeof value.url !== 'string' ||
      !/^https:|^http:\/\/(127\.0\.0\.1|localhost)[:/]/u.test(value.url) ||
      value.bytes !== sizeBytes
    )
      throw new Failure(
        value && value.bytes !== sizeBytes ? 'SOURCE_CHANGED' : 'INVALID_RESPONSE',
        false
      );
    source.address = { url: value.url };
    return source.address;
  }

  /** Writes a block atomically and, past the limit, drops the least recently used ones. */
  async #keep(file: string, buffer: Buffer): Promise<void> {
    try {
      await mkdir(path.dirname(file), { recursive: true });
      const staged = `${file}.${randomUUID()}.part`;
      await writeFile(staged, buffer, { mode: 0o600 });
      await rename(staged, file);
    } catch {
      // A block that cannot be kept is still served; only the next run reads it again.
      return;
    }
    const blocks = path.join(this.#root, 'blocks');
    this.#trimming = this.#trimming.then(async () => {
      if ((await bytesHeld(blocks)) > this.#maxCache)
        await trimToLimit(blocks, this.#maxCache, new Set([file]));
    });
    await this.#trimming.catch(() => undefined);
  }
}
