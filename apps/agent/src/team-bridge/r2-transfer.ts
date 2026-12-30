/**
 * 057 T033: the agent's transfer for a Soty space on R2 (team workspace contract 3).
 *
 * The same two halves `TeamTransferClient` has for Drive, behind the same interface, chosen by the
 * address the web hands over (`space-storage`, never `drive-transfer`/`drive-ops`):
 *
 * - **source** — the operation ticket is traded at `/agent/source` for a files-host URL with a
 *   read grant, the size and the `content_id`. The bytes are read with Range in bounded pieces.
 *   A 401 means the read grant lapsed: the ticket is traded again and the same range repeated.
 *   Every byte feeds the part hashes, and the file is handed over only when the recomputed
 *   content id is the one the server named; otherwise it is removed and nothing is kept. A file
 *   this computer already holds by that content id is read from disk instead (F11, FR-037).
 * - **result** — the output is cut into the parts its size dictates, each part's MD5 computed,
 *   and the content id declared at `/process/output/start` (protocol 3). Parts go straight to R2
 *   on URLs signed with their `Content-MD5`, at most four at once and fewer when the power
 *   governor's thread budget is lower. Each part R2 acknowledges is written to a small journal,
 *   so a transfer that broke off resumes with the parts that were missing, on the same upload.
 *   An ETag that is not the part's MD5 stops the upload before anything is committed. The
 *   server completes the upload from R2's own part list at `/process/output/finalize`.
 *   A part whose bytes this computer has already put into a space is not sent again where the
 *   storage offers it: `/process/output/copy` has R2 copy it from the object that holds it.
 *   A part another upload of this computer is sending right now is waited for, then copied.
 *
 * Nothing here logs a URL: the files URL carries a read grant and the part URLs a signature.
 */
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BUILD_ID,
  normalizePartEtag,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  SPACE_STORAGE_LIMITS,
  spaceMd5HexToBase64,
  spacePartRange,
  type TeamFileOperationResult,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { activeGovernorOrNull } from '../power/spawn.js';
import type { TeamSourceCache } from './source-cache.js';
import { SpacePartHasher, spaceContentOfFile } from './space-content.js';
import { TeamSourceIntegrityError } from './source-integrity.js';
import type {
  DownloadedTeamSource,
  TeamResultUploadRequest,
  TeamSourceDownloadRequest
} from './transfer.js';

const FUNCTION_PATH = '/functions/v1/space-storage';
const MAX_TRANSFER_BYTES = SPACE_STORAGE_LIMITS.maxObjectBytes;
/** Fresh read grants one source may need: the first and one per lapse (each ≤10 minutes). */
const MAX_SOURCE_REFRESHES = 48;
const MAX_PART_ATTEMPTS = 4;
/** Waits before a safe step is asked again, in `retryDelayMs`: about forty seconds in all. */
const EDGE_RETRY_STEPS: readonly number[] = [1, 2, 4, 8, 12, 12];
/** Requests that hang before they fail are not asked for longer than this after the first one. */
const EDGE_RETRY_MAX_MS = 60_000;
const OUTPUT_UPLOAD_PROTOCOL = 3;
/** The version of `/process/output/copy` this agent speaks; a server names its own at the start. */
const PART_COPY_PROTOCOL = 1;
/** Copy calls one upload may make: each spends a use of the output ticket. */
const MAX_COPY_CALLS = 8;
/** Parts remembered as being in a space: 16 MiB each, so the last 32 GiB put there. */
const HELD_PARTS_MAX = 2048;
/** How long an upload waits for another one that is sending the same part, before sending it. */
const ARRIVING_WAIT_MS = 5 * 60_000;

/** True for the address of `space-storage/agent/source`, which only an R2 space hands out. */
export function isSpaceAgentSourceUrl(value: string): boolean {
  const url = safeUrl(value, false);
  return url !== null && url.pathname.endsWith(`${FUNCTION_PATH}/agent/source`);
}

/** True for the `space-storage` function itself, the base of an R2 run's output routes. */
export function isSpaceStorageBase(value: string): boolean {
  const url = safeUrl(value, false);
  return url !== null && url.pathname.replace(/\/$/u, '').endsWith(FUNCTION_PATH);
}

export type SpaceRangeFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface SpaceTransferOptions {
  fetchImpl?: typeof fetch;
  /**
   * How a source range is read. Defaults to the native HTTP reader below; a caller that wraps
   * `fetchImpl` for authorization wraps `fetchSourceRange` the same way instead of handing its
   * Undici-based fetch here (an Undici body paused for a disk write can end the process).
   */
  rangeFetchImpl?: SpaceRangeFetch;
  temporaryRoot?: string;
  /** Where part journals live; a resumed upload finds them here. Defaults under temporaryRoot. */
  journalRoot?: string;
  sourceCache?: Pick<TeamSourceCache, 'placeContent' | 'keepContent'> | null;
  /** How many threads the power governor allows; null when it sets no limit. */
  threadBudget?: () => number | null;
  retryDelayMs?: number;
  /** The longest an upload waits for another upload of the same part (five minutes). */
  arrivingWaitMs?: number;
}

/** An output on its way into a space; `over` ends when its upload does, whichever way. */
interface Arrival {
  contentId: string;
  over: Promise<void>;
}

interface SpaceSource {
  url: string;
  bytes: number;
  contentId: string;
}

interface UploadJournal {
  operationId: string;
  contentId: string;
  bytes: number;
  uploadId: string;
  etags: Record<string, string>;
}

export class SpaceR2Transfer {
  readonly #fetch: typeof fetch;
  readonly #fetchRange: SpaceRangeFetch;
  readonly #temporaryRoot: string;
  readonly #journalRoot: string;
  readonly #sourceCache: Pick<TeamSourceCache, 'placeContent' | 'keepContent'> | null;
  readonly #threadBudget: () => number | null;
  readonly #retryDelayMs: number;
  readonly #arrivingWaitMs: number;
  /**
   * Sources being read from R2 right now, by content. Variations of one video handed over
   * together each asked for it at the same moment, found the cache empty and read it whole —
   * three reads of the same 42 MB in a pool of three (measured). The later ones wait for the
   * first and are placed from the cache it fills; if that read fails they read for themselves.
   */
  readonly #reading = new Map<string, Promise<void>>();
  /**
   * Parts of the outputs this computer has put into spaces, by what they are (address of the
   * storage, length, MD5), each with the object and the offset the same bytes lie at.
   *
   * Every variation of a re-stitched video carries the same body, and laid out first in the
   * file that body is whole parts. A storage that can copy asks nothing of the link for them:
   * it takes the bytes from the variation it already holds. This is only where to look — the
   * storage counts a part as copied when the MD5 R2 computes for it is the one declared here,
   * and a part it does not copy is uploaded like any other.
   */
  readonly #held = new Map<string, { contentId: string; offset: number }>();
  /**
   * Parts on their way into a space right now, by what they are, each with the output whose
   * upload is sending them.
   *
   * Variations are handed over three at a time, and the first three of a video all start
   * before any of them is in the space: with nothing to copy from, each sent the same body.
   * So the second and the third send what is their own, wait for the first, and have the body
   * copied. If the first fails, or is not over in time, they send the body themselves.
   */
  readonly #arriving = new Map<string, Arrival>();

  constructor(options: SpaceTransferOptions = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#fetchRange = options.rangeFetchImpl ?? options.fetchImpl ?? fetchSourceRange;
    this.#temporaryRoot = options.temporaryRoot ?? os.tmpdir();
    this.#journalRoot = options.journalRoot ?? path.join(this.#temporaryRoot, 'soty-space-uploads');
    this.#sourceCache = options.sourceCache ?? null;
    this.#threadBudget =
      options.threadBudget ?? (() => activeGovernorOrNull()?.budget().threadBudget ?? null);
    this.#retryDelayMs = options.retryDelayMs ?? 1000;
    this.#arrivingWaitMs = options.arrivingWaitMs ?? ARRIVING_WAIT_MS;
  }

  // Source ----------------------------------------------------------------------------------

  async downloadSource(
    request: TeamSourceDownloadRequest,
    signal: AbortSignal
  ): Promise<DownloadedTeamSource> {
    const endpoint = requireUrl(request.transferUrl);
    if (!endpoint.pathname.endsWith(`${FUNCTION_PATH}/agent/source`))
      throw new Error('INVALID_INPUT');
    const maximumBytes = request.maxTotalBytes ?? MAX_TRANSFER_BYTES;
    const maximumRetries = request.maxRetries ?? 4;
    const trade = () =>
      this.#source(endpoint.toString(), request.operationId, request.grant, signal);
    let source = await trade();
    if (source.bytes > maximumBytes) throw new Error('TOO_LARGE');

    await mkdir(this.#temporaryRoot, { recursive: true });
    const workspace = await mkdtemp(path.join(this.#temporaryRoot, 'soty-team-process-'));
    await request.onWorkspace?.(workspace);
    const cleanup = (() => {
      let cleaned = false;
      return async () => {
        if (cleaned) return;
        cleaned = true;
        await rm(workspace, { recursive: true, force: true });
      };
    })();
    const reading = `${source.contentId}:${source.bytes}`;
    let finished = () => {};
    try {
      if (this.#sourceCache) {
        const held = path.join(workspace, 'source-held.bin');
        for (;;) {
          const placed = await this.#sourceCache.placeContent(
            source.contentId,
            source.bytes,
            held,
            signal
          );
          if (placed) {
            request.onProgress?.(source.bytes, source.bytes);
            return {
              workspace,
              file: held,
              sizeBytes: source.bytes,
              sourceVersion: source.contentId,
              // The MD5 delegates key on, from the same read that verified the held copy.
              sourceChecksum: placed.md5,
              cleanup
            };
          }
          const other = this.#reading.get(reading);
          if (!other) break;
          await settledOrAborted(other, signal);
          throwIfAborted(signal);
        }
        // No await between the look above and this: exactly one run becomes the reader.
        const mine = new Promise<void>(resolve => (finished = resolve));
        this.#reading.set(reading, mine);
        const release = finished;
        finished = () => {
          if (this.#reading.get(reading) === mine) this.#reading.delete(reading);
          release();
        };
      }

      const file = path.join(workspace, 'source.bin');
      const handle = await open(file, 'wx', 0o600);
      const hasher = new SpacePartHasher(source.bytes);
      let offset = 0;
      let refreshes = 0;
      let retries = 0;
      try {
        while (offset < source.bytes) {
          throwIfAborted(signal);
          const end = Math.min(offset + request.grant.maxRangeBytes, source.bytes) - 1;
          const checkpoint = hasher.checkpoint();
          let response: Response | null = null;
          try {
            response = await this.#fetchRange(source.url, {
              method: 'GET',
              headers: { range: `bytes=${offset}-${end}` },
              cache: 'no-store',
              redirect: 'error',
              signal
            });
            if (response.status === 401) {
              // The read grant lapsed (≤10 minutes) or its key rotated: trade the ticket again.
              await response.body?.cancel().catch(() => undefined);
              refreshes += 1;
              if (refreshes > MAX_SOURCE_REFRESHES) throw new Error('PERMISSION_DENIED');
              const next = await trade();
              if (next.contentId !== source.contentId || next.bytes !== source.bytes)
                throw new Error('SOURCE_CHANGED');
              source = next;
              continue;
            }
            if (response.status === 403) throw fixed('PERMISSION_DENIED');
            if (response.status === 404) throw fixed('SOURCE_CHANGED');
            if (response.status !== 206 && !(response.status === 200 && offset === 0))
              throw transient(response.status);
            const written = await writeRange(
              response,
              handle,
              offset,
              end,
              source.bytes,
              hasher,
              signal
            );
            offset += written;
            retries = 0;
            request.onProgress?.(offset, source.bytes);
          } catch (error) {
            throwIfAborted(signal);
            hasher.restore(checkpoint);
            await handle.truncate(offset);
            await response?.body?.cancel().catch(() => undefined);
            if (!retryable(error) || retries >= maximumRetries) throw mapped(error);
            retries += 1;
            await pause(this.#retryDelayMs * Math.min(retries, 2), signal);
          }
        }
        throwIfAborted(signal);
        const facts = await hasher.finish();
        if (facts.contentId !== source.contentId)
          throw new TeamSourceIntegrityError('checksum_mismatch');
        if ((await handle.stat()).size !== source.bytes)
          throw new TeamSourceIntegrityError('size_mismatch');
        // Closed first: Windows will not link or copy a file another handle still writes.
        await handle.close();
        await this.#sourceCache?.keepContent(source.contentId, source.bytes, file);
        return {
          workspace,
          file,
          sizeBytes: source.bytes,
          sourceVersion: source.contentId,
          sourceChecksum: facts.md5,
          cleanup
        };
      } finally {
        await handle.close().catch(() => undefined);
      }
    } catch (error) {
      await cleanup().catch(() => undefined);
      throw error;
    } finally {
      finished();
    }
  }

  async #source(
    endpoint: string,
    operationId: string,
    grant: TeamTransferGrant,
    signal: AbortSignal
  ): Promise<SpaceSource> {
    const value = await this.#asked(
      endpoint,
      {
        ...(grant.purpose === 'process_input' ? { operationId } : {}),
        ticket: grant.ticket,
        purpose: grant.purpose
      },
      signal
    );
    const url = isRecord(value) && typeof value.url === 'string' ? safeUrl(value.url, true) : null;
    if (
      !isRecord(value) ||
      !url ||
      !Number.isSafeInteger(value.bytes) ||
      (value.bytes as number) < 1 ||
      (value.bytes as number) > MAX_TRANSFER_BYTES ||
      typeof value.contentId !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(value.contentId)
    )
      throw new Error('INVALID_RESPONSE');
    return { url: url.toString(), bytes: value.bytes as number, contentId: value.contentId };
  }

  // Result ----------------------------------------------------------------------------------

  async uploadResult(
    request: TeamResultUploadRequest,
    signal: AbortSignal
  ): Promise<TeamFileOperationResult> {
    const base = requireUrl(request.cloudBaseUrl).toString().replace(/\/$/u, '');
    if (!base.endsWith(FUNCTION_PATH)) throw new Error('INVALID_INPUT');
    throwIfAborted(signal);
    const facts = await spaceContentOfFile(request.file, request.sizeBytes, signal);
    const ticket = request.finalizeGrant.ticket;
    const link = new LinkWaits(request.onWaiting);
    const started = await this.#asked(
      `${base}/process/output/start`,
      {
        operationId: request.operationId,
        ticket,
        bytes: request.sizeBytes,
        contentId: facts.contentId,
        contentType: request.mimeType,
        derivatives: [],
        outputUploadProtocolVersion: OUTPUT_UPLOAD_PROTOCOL
      },
      signal,
      link
    );
    if (!isRecord(started) || typeof started.uploadId !== 'string')
      throw new Error('INVALID_RESPONSE');
    const uploadId = started.uploadId;
    let over = () => {};
    const arrival: Arrival = {
      contentId: facts.contentId,
      over: new Promise<void>(resolve => (over = resolve))
    };
    try {
      if (started.kind === 'session') {
        if (started.partCount !== facts.partMd5s.length) throw new Error('INVALID_RESPONSE');
        await this.#uploadParts(
          request,
          base,
          uploadId,
          facts,
          partCopyOf(started.partCopy),
          arrival,
          link,
          signal
        );
      } else if (started.kind !== 'exists') {
        throw new Error('INVALID_RESPONSE');
      }
      const finalized = await this.#asked(
        `${base}/process/output/finalize`,
        {
          operationId: request.operationId,
          ticket,
          uploadId,
          ...(request.audioFingerprint && /^[a-f0-9]{64}$/u.test(request.audioFingerprint)
            ? { audioFingerprint: request.audioFingerprint }
            : {}),
          // 071 on R2: a background re-stitch's finding, bound to the content id it read.
          ...(request.restitchPrep ? { restitchPrep: request.restitchPrep } : {})
        },
        signal,
        link
      );
      if (
        !isRecord(finalized) ||
        finalized.operationId !== request.operationId ||
        !['succeeded', 'failed', 'canceled'].includes(String(finalized.state)) ||
        (finalized.materialId !== null && typeof finalized.materialId !== 'string') ||
        typeof finalized.reused !== 'boolean'
      )
        throw new Error('INVALID_RESPONSE');
      await rm(this.#journalPath(request.operationId), { force: true }).catch(() => undefined);
      // 079 US6.3: the poster and thumbnails of this content are made next (a derivative job
      // keyed by the same content id). Kept here, the job reads this file instead of
      // downloading back from R2 what was uploaded a moment ago. The cache's own cap and
      // eviction bound the disk; a file it cannot keep is simply downloaded as before.
      if (finalized.state === 'succeeded') {
        await this.#sourceCache?.keepContent(facts.contentId, request.sizeBytes, request.file);
        this.#remember(base, request.sizeBytes, facts);
      }
      return finalized as unknown as TeamFileOperationResult;
    } finally {
      // Remembered or not, the parts are no longer on their way: whoever waited goes on.
      for (const [key, sending] of this.#arriving)
        if (sending === arrival) this.#arriving.delete(key);
      over();
    }
  }

  /** The parts of an object that is now in the space, as places to copy the same bytes from. */
  #remember(base: string, sizeBytes: number, facts: { partMd5s: string[]; contentId: string }) {
    facts.partMd5s.forEach((md5, index) => {
      const range = spacePartRange(sizeBytes, index + 1);
      const key = heldPartKey(base, range.bytes, md5);
      // Re-inserted, so the map's own order is "least recently put there first".
      this.#held.delete(key);
      this.#held.set(key, { contentId: facts.contentId, offset: range.start });
    });
    for (const key of this.#held.keys()) {
      if (this.#held.size <= HELD_PARTS_MAX) break;
      this.#held.delete(key);
    }
  }

  /**
   * Asks the storage to make, from objects it already holds, the parts this computer has put
   * there before. Answers the parts it made. Never a reason to fail: a refusal, a lost answer
   * or a part that is no longer where it was leaves that part to be uploaded.
   */
  async #copyHeldParts(
    request: TeamResultUploadRequest,
    base: string,
    uploadId: string,
    contentId: string,
    missing: readonly { partNumber: number; md5: string }[],
    batchSize: number,
    signal: AbortSignal
  ): Promise<Set<number>> {
    const candidates = missing
      .flatMap(part => {
        const key = heldPartKey(
          base,
          spacePartRange(request.sizeBytes, part.partNumber).bytes,
          part.md5
        );
        const source = this.#held.get(key);
        return source && source.contentId !== contentId ? [{ ...part, key, source }] : [];
      })
      .slice(0, batchSize * MAX_COPY_CALLS);
    const copied = new Set<number>();
    for (let index = 0; index < candidates.length; index += batchSize) {
      const batch = candidates.slice(index, index + batchSize);
      let value: unknown;
      try {
        value = await this.#edge(
          `${base}/process/output/copy`,
          {
            operationId: request.operationId,
            ticket: request.finalizeGrant.ticket,
            uploadId,
            parts: batch.map(part => ({
              partNumber: part.partNumber,
              md5: part.md5,
              source: part.source
            }))
          },
          signal
        );
      } catch {
        throwIfAborted(signal);
        break;
      }
      const made = new Set<number>();
      if (isRecord(value) && Array.isArray(value.parts))
        for (const part of value.parts)
          if (isRecord(part) && part.copied === true && Number.isSafeInteger(part.partNumber))
            made.add(part.partNumber as number);
      for (const part of batch) {
        if (made.has(part.partNumber)) copied.add(part.partNumber);
        // Not there any more (the object was removed, or it is another space): not asked again.
        else this.#held.delete(part.key);
      }
    }
    return copied;
  }

  async #uploadParts(
    request: TeamResultUploadRequest,
    base: string,
    uploadId: string,
    facts: { partMd5s: string[]; contentId: string },
    copyBatch: number | null,
    arrival: Arrival,
    link: LinkWaits,
    signal: AbortSignal
  ): Promise<void> {
    const journal = await this.#readJournal(request.operationId, {
      contentId: facts.contentId,
      bytes: request.sizeBytes,
      uploadId
    });
    let missing = facts.partMd5s
      .map((md5, index) => ({ partNumber: index + 1, md5 }))
      .filter(part => journal.etags[String(part.partNumber)] !== part.md5);
    const total = facts.partMd5s.length;
    let completed = total - missing.length;
    request.onProgress?.(completed, total);
    const copyHeld = async (parts: readonly { partNumber: number; md5: string }[]) => {
      if (copyBatch === null || parts.length === 0) return parts;
      const copied = await this.#copyHeldParts(
        request,
        base,
        uploadId,
        facts.contentId,
        parts,
        copyBatch,
        signal
      );
      if (copied.size === 0) return parts;
      // Acknowledged like an uploaded part: R2 holds it under the MD5 named here.
      for (const part of parts)
        if (copied.has(part.partNumber)) journal.etags[String(part.partNumber)] = part.md5;
      await this.#writeJournal(journal);
      completed += copied.size;
      request.onProgress?.(completed, total);
      return parts.filter(part => !copied.has(part.partNumber));
    };
    missing = [...(await copyHeld(missing))];
    // What another upload is sending right now is left for later; the rest is this upload's
    // to send, and is said to be on its way. No `await` between the look and the claim.
    const later: { partNumber: number; md5: string; over: Promise<void> }[] = [];
    if (copyBatch !== null) {
      const own: typeof missing = [];
      for (const part of missing) {
        const key = heldPartKey(
          base,
          spacePartRange(request.sizeBytes, part.partNumber).bytes,
          part.md5
        );
        const sending = this.#arriving.get(key);
        if (sending && sending.contentId !== facts.contentId) {
          later.push({ ...part, over: sending.over });
          continue;
        }
        if (!sending) this.#arriving.set(key, arrival);
        own.push(part);
      }
      missing = own;
    }
    const handle = await open(request.file, 'r');
    try {
      const send = async (parts: readonly { partNumber: number; md5: string }[]) => {
        for (let index = 0; index < parts.length; index += SPACE_STORAGE_LIMITS.partUrlBatch) {
          const batch = parts.slice(index, index + SPACE_STORAGE_LIMITS.partUrlBatch);
          let urls = await this.#signParts(base, request, uploadId, batch, link, signal);
          const queue = [...batch];
          const width = this.#concurrency();
          let resigned = false;
          const worker = async () => {
            while (queue.length > 0) {
              throwIfAborted(signal);
              const part = queue.shift()!;
              let busy = 0;
              const wait = link.step(this.#retryDelayMs);
              try {
                for (;;) {
                  const outcome = await this.#putPart(
                    handle,
                    request.sizeBytes,
                    part,
                    urls.get(part.partNumber)!,
                    signal
                  );
                  if (outcome === 'ok') break;
                  if (outcome === 'expired' && !resigned) {
                    // The signed URLs lapsed (10 minutes) under a slow link: sign what is left once.
                    resigned = true;
                    urls = await this.#signParts(
                      base,
                      request,
                      uploadId,
                      [part, ...queue],
                      link,
                      signal
                    );
                    continue;
                  }
                  if (outcome === 'mismatch') throw fixed('CHECKSUM_MISMATCH');
                  if (outcome === 'away') {
                    if (await wait.pause(signal)) continue;
                  } else if (outcome === 'busy' && ++busy < MAX_PART_ATTEMPTS) {
                    await pause(this.#retryDelayMs * Math.min(busy, 2), signal);
                    continue;
                  }
                  throw new Error('STORAGE_UNAVAILABLE');
                }
              } finally {
                wait.over();
              }
              journal.etags[String(part.partNumber)] = part.md5;
              await this.#writeJournal(journal);
              completed += 1;
              request.onProgress?.(completed, total);
            }
          };
          await Promise.all(Array.from({ length: Math.min(width, batch.length) }, worker));
        }
      };
      await send(missing);
      if (later.length > 0) {
        await this.#arrived(
          later.map(part => part.over),
          signal
        );
        // In the space now, if that upload ended well; sent from here if it did not.
        await send(await copyHeld(later));
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /** Waits for uploads of other outputs to be over, and no longer than this computer will. */
  async #arrived(over: readonly Promise<void>[], signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const limit = new AbortController();
    const stop = () => limit.abort();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await Promise.race([
        Promise.all(over),
        delay(this.#arrivingWaitMs, undefined, { signal: limit.signal })
      ]);
    } catch {
      // The run was cancelled while it waited: told below.
    } finally {
      signal.removeEventListener('abort', stop);
      limit.abort();
    }
    throwIfAborted(signal);
  }

  /** ≤4 parts at once (FR-017), fewer while the power governor holds the threads down. */
  #concurrency(): number {
    const budget = this.#threadBudget();
    const cap = SPACE_STORAGE_LIMITS.agentParallelParts;
    if (budget === null || !Number.isFinite(budget)) return cap;
    return Math.max(1, Math.min(cap, Math.floor(budget)));
  }

  async #signParts(
    base: string,
    request: TeamResultUploadRequest,
    uploadId: string,
    parts: readonly { partNumber: number; md5: string }[],
    link: LinkWaits,
    signal: AbortSignal
  ): Promise<Map<number, string>> {
    const value = await this.#asked(
      `${base}/process/output/parts`,
      {
        operationId: request.operationId,
        ticket: request.finalizeGrant.ticket,
        uploadId,
        parts: parts.map(part => ({ partNumber: part.partNumber, md5: part.md5 }))
      },
      signal,
      link
    );
    const urls = new Map<number, string>();
    if (isRecord(value) && Array.isArray(value.parts))
      for (const part of value.parts) {
        const url = isRecord(part) && typeof part.url === 'string' ? safeUrl(part.url, true) : null;
        if (isRecord(part) && Number.isSafeInteger(part.partNumber) && url)
          urls.set(part.partNumber as number, url.toString());
      }
    if (parts.some(part => !urls.has(part.partNumber))) throw new Error('INVALID_RESPONSE');
    return urls;
  }

  async #putPart(
    handle: Awaited<ReturnType<typeof open>>,
    totalBytes: number,
    part: { partNumber: number; md5: string },
    url: string,
    signal: AbortSignal
  ): Promise<'ok' | 'away' | 'busy' | 'refused' | 'expired' | 'mismatch'> {
    const range = spacePartRange(totalBytes, part.partNumber);
    const contentMd5 = spaceMd5HexToBase64(part.md5);
    if (!contentMd5) throw new Error('INVALID_RESPONSE');
    const bytes = Buffer.allocUnsafe(range.bytes);
    const { bytesRead } = await handle.read(bytes, 0, range.bytes, range.start);
    if (bytesRead !== range.bytes) throw new Error('SOURCE_CHANGED');
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'PUT',
        headers: {
          'content-length': String(range.bytes),
          'content-md5': contentMd5
        },
        body: bytes,
        cache: 'no-store',
        redirect: 'error',
        signal
      });
    } catch (error) {
      throwIfAborted(signal);
      if (error instanceof TypeError) return 'away';
      throw error;
    }
    await response.body?.cancel().catch(() => undefined);
    // R2 refuses bytes that are not the signed MD5 (400 BadDigest): the file changed under us
    // or the link damaged it. Never retried into a commit.
    if (response.status === 400) return 'mismatch';
    if (response.status === 403) return 'expired';
    if (AWAY_STATUSES.has(response.status)) return 'away';
    if (response.status === 429 || response.status >= 500) return 'busy';
    if (response.status !== 200) return 'refused';
    const etag = normalizePartEtag(response.headers.get('etag'));
    if (etag !== part.md5) return 'mismatch';
    return 'ok';
  }

  async ackUploadQuiescence(request: {
    operationId: string;
    cloudBaseUrl: string;
    finalizeGrant: TeamTransferGrant;
  }): Promise<void> {
    const base = requireUrl(request.cloudBaseUrl).toString().replace(/\/$/u, '');
    if (!base.endsWith(FUNCTION_PATH)) throw new Error('INVALID_INPUT');
    await this.#edge(
      `${base}/process/output/quiesced`,
      { operationId: request.operationId, ticket: request.finalizeGrant.ticket },
      AbortSignal.timeout(10_000)
    );
  }

  // Journal ---------------------------------------------------------------------------------

  #journalPath(operationId: string): string {
    if (!/^[A-Za-z0-9._:-]{1,160}$/u.test(operationId)) throw new Error('INVALID_INPUT');
    return path.join(this.#journalRoot, `${operationId.replaceAll(':', '_')}.json`);
  }

  /** The parts R2 already holds for this output, if the journal is for these very bytes. */
  async #readJournal(
    operationId: string,
    expected: { contentId: string; bytes: number; uploadId: string }
  ): Promise<UploadJournal> {
    const fresh: UploadJournal = { operationId, ...expected, etags: {} };
    try {
      const value: unknown = JSON.parse(await readFile(this.#journalPath(operationId), 'utf8'));
      if (
        isRecord(value) &&
        value.operationId === operationId &&
        value.contentId === expected.contentId &&
        value.bytes === expected.bytes &&
        value.uploadId === expected.uploadId &&
        isRecord(value.etags)
      ) {
        const etags: Record<string, string> = {};
        for (const [part, etag] of Object.entries(value.etags))
          if (
            /^[1-9][0-9]{0,4}$/u.test(part) &&
            typeof etag === 'string' &&
            /^[0-9a-f]{32}$/u.test(etag)
          )
            etags[part] = etag;
        return { ...fresh, etags };
      }
    } catch {
      // No journal, or one that cannot be read: every part is sent.
    }
    return fresh;
  }

  async #writeJournal(journal: UploadJournal): Promise<void> {
    const target = this.#journalPath(journal.operationId);
    const staging = `${target}.${process.pid}-${Math.random().toString(16).slice(2)}.tmp`;
    try {
      await mkdir(this.#journalRoot, { recursive: true });
      await writeFile(staging, JSON.stringify(journal), { mode: 0o600 });
      await rename(staging, target);
    } catch {
      // A journal that could not be written only costs re-sending parts after a break.
      await rm(staging, { force: true }).catch(() => undefined);
    }
  }

  // Edge ------------------------------------------------------------------------------------

  /**
   * A step that is safe to ask again: the server opens one upload per operation, signing writes
   * nothing, and finalization answers the same twice. The storage's functions are away for some
   * seconds whenever they are laid out anew or restarted; a finished video outlives that.
   */
  async #asked(
    url: string,
    body: unknown,
    signal: AbortSignal,
    link: LinkWaits = new LinkWaits()
  ): Promise<unknown> {
    const wait = link.step(this.#retryDelayMs);
    try {
      for (;;) {
        try {
          return await this.#edge(url, body, signal);
        } catch (error) {
          throwIfAborted(signal);
          if (!isAway(error) || !(await wait.pause(signal))) throw mapped(error);
        }
      }
    } finally {
      wait.over();
    }
  }

  async #edge(url: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const response = await this.#fetch(url, {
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
        isRecord(payload) && isRecord(payload.error) && typeof payload.error.code === 'string'
          ? payload.error.code
          : response.status === 403
            ? 'PERMISSION_DENIED'
            : 'STORAGE_UNAVAILABLE';
      const flag =
        isRecord(payload) && isRecord(payload.error) && typeof payload.error.retryable === 'boolean'
          ? payload.error.retryable
          : undefined;
      throw Object.assign(new Error(code), {
        retryable: flag,
        away: flag !== false && AWAY_STATUSES.has(response.status)
      });
    }
    if (!isRecord(payload) || payload.ok !== true || !('value' in payload))
      throw new Error('INVALID_RESPONSE');
    return payload.value;
  }
}

function heldPartKey(base: string, bytes: number, md5: string): string {
  return `${base}|${bytes}|${md5}`;
}

/** How many parts one copy call may name, when the storage offers copies this agent speaks. */
function partCopyOf(value: unknown): number | null {
  if (!isRecord(value) || value.version !== PART_COPY_PROTOCOL) return null;
  const batch = value.batch;
  return typeof batch === 'number' && Number.isSafeInteger(batch) && batch >= 1
    ? Math.min(batch, SPACE_STORAGE_LIMITS.partUrlBatch)
    : null;
}

// Node's bundled Undici can terminate the process if the peer ends a socket while
// a streamed body is paused for a disk write (nodejs/undici#5360). The native HTTP
// stream handles that as a stream error. The caller still owns retries and integrity.
// A stalled socket (Wi-Fi change, a Mac waking from sleep) gets no answer and no error; after
// this long without a byte in either direction the request is destroyed and the range retried.
const SOURCE_RANGE_IDLE_MS = 60_000;

export function fetchSourceRange(url: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const address = new URL(url);
    const get = address.protocol === 'https:' ? httpsGet : httpGet;
    const headers = new Headers(init.headers);
    headers.set('accept-encoding', 'identity');
    const request = get(
      address,
      { headers: Object.fromEntries(headers), signal: init.signal ?? undefined },
      incoming => {
        const status = incoming.statusCode;
        if (status === undefined || status < 200 || status > 599) {
          incoming.destroy();
          reject(transient(0));
          return;
        }
        const responseHeaders = new Headers();
        for (const [name, values] of Object.entries(incoming.headersDistinct)) {
          for (const value of values ?? []) responseHeaders.append(name, value);
        }
        if (status === 204 || status === 205 || status === 304) {
          incoming.resume();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }
        const body = Readable.toWeb(incoming, {
          strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength }
        }) as ReadableStream<Uint8Array>;
        resolve(new Response(body, { status, headers: responseHeaders }));
      }
    );
    // `on`, not `once`: a second error from the same request must not become an uncaught one.
    // After the response settles, a late error reaches the body stream; here it is only swallowed.
    request.on('error', () => reject(transient(0)));
    request.setTimeout(SOURCE_RANGE_IDLE_MS, () => request.destroy(transient(0)));
  });
}

async function writeRange(
  response: Response,
  handle: Awaited<ReturnType<typeof open>>,
  offset: number,
  end: number,
  total: number,
  hasher: SpacePartHasher,
  signal: AbortSignal
): Promise<number> {
  const expected = end - offset + 1;
  if (response.status === 206) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
    if (
      !match ||
      Number(match[1]) !== offset ||
      Number(match[2]) !== end ||
      Number(match[3]) !== total
    )
      throw new Error('INVALID_RESPONSE');
  } else if (end + 1 !== total) {
    // A whole-file 200 is only acceptable when the first range was the whole file.
    throw new Error('INVALID_RESPONSE');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('INVALID_RESPONSE');
  let received = 0;
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await reader.read().catch(() => {
        throw transient(0);
      });
      if (done) break;
      if (received + value.byteLength > expected) throw new Error('INVALID_RESPONSE');
      let written = 0;
      while (written < value.byteLength) {
        const result = await handle.write(
          value,
          written,
          value.byteLength - written,
          offset + received + written
        );
        if (result.bytesWritten < 1) throw new Error('INVALID_RESPONSE');
        written += result.bytesWritten;
      }
      hasher.update(value);
      received += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (received !== expected) throw transient(0);
  return received;
}

function safeUrl(value: string, allowAnyPath: boolean): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.hash
  )
    return null;
  if (!allowAnyPath) url.search = '';
  return url;
}

function requireUrl(value: string): URL {
  const url = safeUrl(value, false);
  if (!url) throw new Error('INVALID_INPUT');
  return url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fixed(code: string): Error {
  return Object.assign(new Error(code), { retryable: false });
}

function transient(status: number): Error {
  return Object.assign(new Error(status === 429 ? 'RATE_LIMITED' : 'STORAGE_UNAVAILABLE'), {
    retryable: true
  });
}

function retryable(error: unknown): boolean {
  if (error && typeof error === 'object' && 'retryable' in error && error.retryable === false)
    return false;
  return (
    error instanceof TypeError ||
    (error instanceof Error &&
      (error.message === 'STORAGE_UNAVAILABLE' || error.message === 'RATE_LIMITED'))
  );
}

/** The gateway answered for a function that was not there. */
const AWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * Tells once that an upload waits for the link, and once that it no longer does: its parts are
 * sent several at a time, and each may be waiting on its own.
 */
class LinkWaits {
  #waiting = 0;
  constructor(private readonly tell: (waiting: boolean) => void = () => undefined) {}

  /** One request asked until it is answered: `pause` waits before the next try, `over` ends it. */
  step(unitMs: number): { pause(signal: AbortSignal): Promise<boolean>; over(): void } {
    let tries = 0;
    let brokenAt = 0;
    return {
      /** False when it was asked long enough. */
      pause: async signal => {
        const wait = EDGE_RETRY_STEPS[tries];
        if (tries === 0) brokenAt = Date.now();
        if (wait === undefined || Date.now() - brokenAt >= EDGE_RETRY_MAX_MS) return false;
        if (tries === 0 && ++this.#waiting === 1) this.tell(true);
        tries += 1;
        await pause(unitMs * wait, signal);
        return true;
      },
      over: () => {
        if (tries > 0 && --this.#waiting === 0) this.tell(false);
      }
    };
  }
}

/** Nobody answered: the link broke, or the gateway had no function behind it. A refusal is not. */
function isAway(error: unknown): boolean {
  return (
    error instanceof TypeError || (error instanceof Error && 'away' in error && error.away === true)
  );
}

function mapped(error: unknown): unknown {
  return error instanceof TypeError ? new Error('STORAGE_UNAVAILABLE') : error;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new Error('PROCESS_CANCELED');
}

/** Resolves when `work` has ended either way, or at once when the run is aborted. */
function settledOrAborted(work: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const stop = () => resolve();
    signal.addEventListener('abort', stop, { once: true });
    void work.finally(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  }
}
