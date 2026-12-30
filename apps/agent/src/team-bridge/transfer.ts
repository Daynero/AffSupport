import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { TeamFileOperationResult, TeamTransferGrant } from '@video-compressor/shared';
import type { TeamSourceCache } from './source-cache.js';
import {
  isSpaceAgentSourceUrl,
  isSpaceStorageBase,
  SpaceR2Transfer,
  type SpaceRangeFetch
} from './r2-transfer.js';
import { TeamSourceIntegrityError, discoveryDescribesSource } from './source-integrity.js';

const MAX_RANGE_BYTES = 32 * 1024 * 1024;
const MAX_TRANSFER_BYTES = 100 * 1024 * 1024 * 1024;
const UPLOAD_CHUNK_MULTIPLE = 256 * 1024;
// Drive requires 256 KiB alignment, not one request per 256 KiB. Larger chunks
// avoid thousands of sequential round trips for catalog videos while keeping
// each upload buffer bounded and retaining progress between acknowledgements.
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

export { TeamSourceIntegrityError, type TeamSourceIntegrityReason } from './source-integrity.js';

export interface TeamSourceDownloadRequest {
  operationId: string;
  transferUrl: string;
  grant: TeamTransferGrant;
  /** A narrower consumer ceiling, checked before reading or writing provider bytes. */
  maxTotalBytes?: number;
  maxRetries?: number;
  /**
   * How much of the source is here, as it arrives.
   *
   * The transfer is the first half of a delivery's wait and used to report nothing at all —
   * one "0%" at the start, then silence until the processing began. Bytes are the only
   * honest measure of it, and the range loop already counts them.
   */
  onProgress?: (bytesWritten: number, totalBytes: number | null) => void;
  /** Told of the scratch folder before anything is put in it; the transfer waits for the answer. */
  onWorkspace?: (workspace: string) => Promise<void>;
}

/** 071: the preparation a re-stitch found, keyed to the Drive version of the bytes it read. */
export interface TeamRestitchPrepReport {
  driveVersion: string;
  detectorVersion: number;
  detectedStartSeconds: number;
  detectedEndSeconds: number;
  profile: Record<string, unknown>;
}

/**
 * The discovery a re-stitch delegate hands back, narrowed to what the finalize may carry.
 * Anything malformed is dropped: storing it is an optimisation, never a reason to fail a file.
 * So is a finding about a file of another size than the one downloaded (`sourceSizeBytes`).
 */
export function restitchPrepReport(
  discovered: unknown,
  driveVersion: string | null,
  sourceSizeBytes?: number
): TeamRestitchPrepReport | undefined {
  if (!driveVersion || driveVersion.length > 1024 || !isRecord(discovered)) return undefined;
  if (sourceSizeBytes !== undefined && !discoveryDescribesSource(discovered, sourceSizeBytes))
    return undefined;
  const { detectorVersion, detectedStartSeconds, detectedEndSeconds, profile } = discovered;
  if (
    !Number.isSafeInteger(detectorVersion) ||
    (detectorVersion as number) < 1 ||
    typeof detectedStartSeconds !== 'number' ||
    !Number.isFinite(detectedStartSeconds) ||
    detectedStartSeconds < 0 ||
    typeof detectedEndSeconds !== 'number' ||
    !Number.isFinite(detectedEndSeconds) ||
    detectedEndSeconds < 0 ||
    !isRecord(profile)
  )
    return undefined;
  // The profile travels whole, as a manual delivery stores it: its `path` is this machine's copy
  // and is replaced by whoever uses the record, but the shared parser requires one.
  return {
    driveVersion,
    detectorVersion: detectorVersion as number,
    detectedStartSeconds,
    detectedEndSeconds,
    profile
  };
}

export interface DownloadedTeamSource {
  workspace: string;
  file: string;
  sizeBytes: number;
  sourceVersion: string | null;
  sourceChecksum: string | null;
  cleanup: () => Promise<void>;
}

export interface TeamResultUploadRequest {
  operationId: string;
  cloudBaseUrl: string;
  finalizeGrant: TeamTransferGrant;
  file: string;
  mimeType: string;
  sizeBytes: number;
  /** 012 (T004): the source's decoded-audio fingerprint, reported with the finalize. */
  audioFingerprint?: string;
  /**
   * 071: what a re-stitch had to find out about its source (edges and profile), with the Drive
   * version of the bytes it read. The server stores it as the material's preparation record, so
   * the next re-stitch of the same video skips the reading. Numbers and a profile only.
   */
  restitchPrep?: TeamRestitchPrepReport;
  onProgress?: (completed: number, total: number) => void;
  /** The storage is away and is asked again (true), or it answered or was given up (false). */
  onWaiting?: (waiting: boolean) => void;
}

export interface TeamTransferClientOptions {
  fetchImpl?: typeof fetch;
  /** 057: how an R2 source range is read (see `SpaceTransferOptions.rangeFetchImpl`). */
  rangeFetchImpl?: SpaceRangeFetch;
  temporaryRoot?: string;
  /**
   * Sources already held on this computer, by content identity. When the first ranged read
   * names bytes the cache holds, the rest of the download is read from disk (verified).
   */
  sourceCache?: Pick<TeamSourceCache, 'place' | 'keep'> &
    Partial<Pick<TeamSourceCache, 'placeContent' | 'keepContent'>>;
  /** 057: the R2 half, injectable for tests; built from the options above otherwise. */
  space?: SpaceR2Transfer;
}

export interface CachedSpaceTransferOptions {
  /** Files of a Soty space this computer already holds, by content id. */
  sourceCache: Pick<TeamSourceCache, 'placeContent' | 'keepContent'>;
  fetchImpl?: typeof fetch;
  rangeFetchImpl?: SpaceRangeFetch;
  temporaryRoot?: string;
}

/**
 * The transfer for work that reads the same video of a Soty space more than once: the tools
 * (the process bridge) and the look-ahead that inspects a video.
 *
 * Its R2 half shares the content cache. Every re-stitched variation of a catalog is its own
 * run over the same video, and 93 % of the sets production made in two weeks read a source
 * another set had just read: without the cache each of them downloaded the whole video again,
 * and each finished output was downloaded back for its poster (the derivative bridge looks in
 * this same cache for it). The Drive half is left exactly as it was.
 */
export function createCachedSpaceTransfer(options: CachedSpaceTransferOptions): TeamTransferClient {
  const shared = {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.temporaryRoot ? { temporaryRoot: options.temporaryRoot } : {})
  };
  return new TeamTransferClient({
    ...shared,
    space: new SpaceR2Transfer({
      ...shared,
      ...(options.rangeFetchImpl ? { rangeFetchImpl: options.rangeFetchImpl } : {}),
      sourceCache: options.sourceCache
    })
  });
}

export class TeamTransferClient {
  readonly #fetch: typeof fetch;
  readonly #temporaryRoot: string;
  readonly #sourceCache: Pick<TeamSourceCache, 'place' | 'keep'> | null;
  readonly #space: SpaceR2Transfer;

  constructor(options: TeamTransferClientOptions = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#temporaryRoot = options.temporaryRoot ?? os.tmpdir();
    this.#sourceCache = options.sourceCache ?? null;
    const cache = options.sourceCache;
    this.#space =
      options.space ??
      new SpaceR2Transfer({
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.rangeFetchImpl ? { rangeFetchImpl: options.rangeFetchImpl } : {}),
        temporaryRoot: this.#temporaryRoot,
        sourceCache:
          cache?.placeContent && cache.keepContent
            ? {
                placeContent: cache.placeContent.bind(cache),
                keepContent: cache.keepContent.bind(cache)
              }
            : null
      });
  }

  async downloadSource(
    request: TeamSourceDownloadRequest,
    signal: AbortSignal
  ): Promise<DownloadedTeamSource> {
    request = { ...request, grant: { ...request.grant } };
    validateOperationId(request.operationId);
    validateTransferGrant(request.grant, ['process_input', 'download_range']);
    // 057: a source in an R2 space is named by space-storage, never by drive-transfer.
    if (isSpaceAgentSourceUrl(request.transferUrl))
      return this.#space.downloadSource(request, signal);
    const maximumBytes = request.maxTotalBytes ?? MAX_TRANSFER_BYTES;
    const maximumRetries = request.maxRetries ?? 4;
    if (
      !Number.isSafeInteger(maximumBytes) ||
      maximumBytes < 1 ||
      maximumBytes > MAX_TRANSFER_BYTES ||
      !Number.isSafeInteger(maximumRetries) ||
      maximumRetries < 0 ||
      maximumRetries > 4
    )
      throw new Error('INVALID_INPUT');
    const endpoint = transferUrl(request.transferUrl);
    await mkdir(this.#temporaryRoot, { recursive: true });
    const workspace = await mkdtemp(path.join(this.#temporaryRoot, 'soty-team-process-'));
    await request.onWorkspace?.(workspace);
    const file = path.join(workspace, 'source.bin');
    const handle = await open(file, 'wx', 0o600);
    let offset = 0;
    let totalBytes: number | null = null;
    let sourceVersion: string | null = null;
    let sourceChecksum: string | null = null;
    let uses = 0;
    let retries = 0;
    let identityKnown = false;
    // Drive's binary identity is MD5. Commit only complete ranges to this hash:
    // an interrupted prefix is truncated and must not be counted twice on retry.
    let sourceDigest = createHash('md5');
    let heldFile: string | null = null;
    let heldLookedUp = false;
    try {
      while (totalBytes === null || offset < totalBytes) {
        throwIfAborted(signal);
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let body: ReadableStream<Uint8Array> | null = null;
        try {
          uses += 1;
          if (uses > request.grant.maxUses) throw new Error('PERMISSION_DENIED');
          const end = Math.min(offset + request.grant.maxRangeBytes - 1, maximumBytes - 1);
          if (end < offset) throw new Error('TOO_LARGE');
          const response = await this.#fetch(endpoint, {
            method: 'GET',
            headers: {
              range: `bytes=${offset}-${end}`,
              'x-wishly-transfer-grant': request.grant.ticket
            },
            cache: 'no-store',
            redirect: 'error',
            signal
          });
          body = response.body;
          if (response.status !== 200 && response.status !== 206) {
            const payload: unknown = await response.json().catch(() => null);
            const retryable =
              isRecord(payload) &&
              isRecord(payload.error) &&
              typeof payload.error.retryable === 'boolean'
                ? payload.error.retryable
                : undefined;
            throw Object.assign(new Error(edgePayloadError(payload, response.status)), {
              retryable
            });
          }
          const responseVersion = response.headers.get('x-wishly-source-version');
          const responseChecksum = response.headers.get('x-wishly-source-checksum');
          if (responseChecksum !== null && !/^[a-f0-9]{32}$/iu.test(responseChecksum))
            throw new TeamSourceIntegrityError('checksum_invalid');
          if (!identityKnown) {
            identityKnown = true;
            sourceVersion = responseVersion;
            sourceChecksum = responseChecksum;
          } else if (sourceVersion !== responseVersion || sourceChecksum !== responseChecksum) {
            throw new Error('SOURCE_CHANGED');
          }
          const length = numericHeader(response.headers.get('content-length'));
          const range = response.headers.get('content-range');
          const rangeMatch = range ? /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(range) : null;
          if (response.status === 206) {
            if (!rangeMatch || Number(rangeMatch[1]) !== offset)
              throw new Error('INVALID_RESPONSE');
            const responseEnd = Number(rangeMatch[2]);
            const declaredTotal = Number(rangeMatch[3]);
            if (
              !Number.isSafeInteger(responseEnd) ||
              !Number.isSafeInteger(declaredTotal) ||
              responseEnd < offset ||
              responseEnd > end ||
              declaredTotal <= responseEnd ||
              declaredTotal > maximumBytes ||
              length !== responseEnd - offset + 1
            ) {
              throw new Error(declaredTotal > maximumBytes ? 'TOO_LARGE' : 'INVALID_RESPONSE');
            }
            if (totalBytes !== null && totalBytes !== declaredTotal)
              throw new Error('SOURCE_CHANGED');
            totalBytes = declaredTotal;
            const requiredUses = Math.ceil(totalBytes / request.grant.maxRangeBytes);
            if (requiredUses > request.grant.maxUses) throw new Error('PERMISSION_DENIED');
          } else {
            if (length !== null && length > maximumBytes) throw new Error('TOO_LARGE');
            if (offset !== 0 || length === null || length > request.grant.maxRangeBytes) {
              throw new Error('INVALID_RESPONSE');
            }
            if (totalBytes !== null && totalBytes !== length) throw new Error('SOURCE_CHANGED');
            totalBytes = length;
          }
          // The first answer names the bytes. If this computer already holds them, place the
          // held copy (re-verified) and stop reading the network.
          if (
            this.#sourceCache &&
            !heldLookedUp &&
            offset === 0 &&
            sourceChecksum !== null &&
            totalBytes !== null
          ) {
            heldLookedUp = true;
            const candidate = path.join(workspace, 'source-held.bin');
            if (await this.#sourceCache.place(sourceChecksum, totalBytes, candidate, signal)) {
              heldFile = candidate;
              break;
            }
          }
          reader = response.body?.getReader();
          if (!reader || length === null || length < 1) throw new Error('INVALID_RESPONSE');
          let responseBytes = 0;
          const rangeDigest = sourceDigest.copy();
          while (true) {
            throwIfAborted(signal);
            const { done, value } = await reader.read();
            if (done) break;
            responseBytes += value.byteLength;
            if (
              responseBytes > request.grant.maxRangeBytes ||
              responseBytes > length ||
              offset + responseBytes > maximumBytes
            ) {
              await reader.cancel();
              throw new Error('TOO_LARGE');
            }
            let written = 0;
            while (written < value.byteLength) {
              throwIfAborted(signal);
              const result = await handle.write(
                value,
                written,
                value.byteLength - written,
                offset + responseBytes - value.byteLength + written
              );
              if (result.bytesWritten < 1 || result.bytesWritten > value.byteLength - written)
                throw new Error('INVALID_RESPONSE');
              written += result.bytesWritten;
            }
            rangeDigest.update(value);
          }
          if (responseBytes !== length) throw new Error('INVALID_RESPONSE');
          sourceDigest = rangeDigest;
          offset += responseBytes;
          request.onProgress?.(offset, totalBytes);
        } catch (error) {
          throwIfAborted(signal);
          // A failed stream may already have written a prefix. Remove it before replaying this range.
          await handle.truncate(offset);
          const remainingUses =
            totalBytes === null
              ? 1
              : Math.ceil((totalBytes - offset) / request.grant.maxRangeBytes);
          if (
            uses + remainingUses > request.grant.maxUses ||
            !transientTransferError(error) ||
            retries >= maximumRetries ||
            uses >= request.grant.maxUses
          ) {
            throw error instanceof TypeError ? new Error('DRIVE_UNAVAILABLE') : error;
          }
          retries += 1;
          await transferRetryDelay(Math.min(retries, 2) * 1000, signal);
        } finally {
          if (reader) {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
          } else await body?.cancel().catch(() => undefined);
        }
      }
      if (heldFile !== null && totalBytes !== null) {
        throwIfAborted(signal);
        request.onProgress?.(totalBytes, totalBytes);
        let cleanedHeld = false;
        return {
          workspace,
          file: heldFile,
          sizeBytes: totalBytes,
          sourceVersion,
          sourceChecksum,
          cleanup: async () => {
            if (cleanedHeld) return;
            cleanedHeld = true;
            await rm(workspace, { recursive: true, force: true });
          }
        };
      }
      if (totalBytes === null || totalBytes < 1 || offset !== totalBytes) {
        throw new Error('INVALID_RESPONSE');
      }
      throwIfAborted(signal);
      if (sourceChecksum !== null && sourceDigest.digest('hex') !== sourceChecksum.toLowerCase())
        throw new TeamSourceIntegrityError('checksum_mismatch');
      if ((await handle.stat()).size !== totalBytes)
        throw new TeamSourceIntegrityError('size_mismatch');
      if (this.#sourceCache && sourceChecksum !== null) {
        // Closed first: Windows will not link or copy a file another handle still writes.
        await handle.close().catch(() => undefined);
        await this.#sourceCache.keep(sourceChecksum, totalBytes, file);
      }
      let cleaned = false;
      return {
        workspace,
        file,
        sizeBytes: totalBytes,
        sourceVersion,
        sourceChecksum,
        cleanup: async () => {
          if (cleaned) return;
          cleaned = true;
          await rm(workspace, { recursive: true, force: true });
        }
      };
    } catch (error) {
      // Windows cannot remove an open source file. Close before failed-download cleanup.
      await handle.close().catch(() => undefined);
      await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  async uploadResult(
    request: TeamResultUploadRequest,
    signal: AbortSignal
  ): Promise<TeamFileOperationResult> {
    validateOperationId(request.operationId);
    validateTransferGrant(request.finalizeGrant, ['finalize']);
    // 057: the output of a run in an R2 space goes to R2 through space-storage (protocol 3).
    if (isSpaceStorageBase(request.cloudBaseUrl)) return this.#space.uploadResult(request, signal);
    const baseUrl = cloudBaseUrl(request.cloudBaseUrl);
    throwIfAborted(signal);
    const { source, checksum } = await fingerprintUpload(request.file, request.sizeBytes, signal);
    if (
      !source.isFile() ||
      source.size !== request.sizeBytes ||
      source.size < 1 ||
      source.size > MAX_TRANSFER_BYTES
    ) {
      throw new Error(source.size > MAX_TRANSFER_BYTES ? 'TOO_LARGE' : 'SOURCE_CHANGED');
    }
    const start = await this.#edgeJson(
      `${baseUrl}/process/output/start`,
      {
        operationId: request.operationId,
        ticket: request.finalizeGrant.ticket,
        sizeBytes: request.sizeBytes,
        mimeType: request.mimeType,
        outputUploadProtocolVersion: 2,
        checksum
      },
      signal
    );
    const sessionUri = recordString(start, 'sessionUri');
    const chunkMultiple = recordInteger(start, 'chunkMultiple');
    const providerFileId = recordString(start, 'providerFileId');
    if (
      isRecord(start) &&
      Object.hasOwn(start, 'providerFileId') &&
      (providerFileId === null || !/^[A-Za-z0-9_-]{1,200}$/u.test(providerFileId))
    )
      throw new Error('INVALID_RESPONSE');
    if (!sessionUri || chunkMultiple !== UPLOAD_CHUNK_MULTIPLE) throw new Error('INVALID_RESPONSE');
    validateGoogleSession(sessionUri);

    const handle = await open(request.file, 'r');
    let offset = 0;
    let driveFileId: string | null = null;
    try {
      if (!sameUploadFile(source, await handle.stat())) throw new Error('SOURCE_CHANGED');
      while (offset < request.sizeBytes && !driveFileId) {
        throwIfAborted(signal);
        const length = Math.min(UPLOAD_CHUNK_BYTES, request.sizeBytes - offset);
        const bytes = Buffer.allocUnsafe(length);
        const read = await handle.read(bytes, 0, length, offset);
        if (read.bytesRead !== length) throw new Error('SOURCE_CHANGED');
        const end = offset + length - 1;
        const response = await this.#fetch(sessionUri, {
          method: 'PUT',
          headers: {
            'content-length': String(length),
            'content-range': `bytes ${offset}-${end}/${request.sizeBytes}`
          },
          body: bytes,
          cache: 'no-store',
          // Google's resumable protocol answers 308 (Resume Incomplete) for
          // every intermediate chunk; undici treats 308 as a redirect, so
          // 'error' aborted the upload of anything larger than one chunk
          // ("fetch failed <= unexpected redirect"). 'manual' hands the 308
          // back to the loop below, which already understands it.
          redirect: 'manual',
          signal
        });
        if (response.status === 308) {
          const next = resumableOffset(response.headers, request.sizeBytes);
          if (next <= offset || next > end + 1) throw new Error('INVALID_RESPONSE');
          offset = next;
          request.onProgress?.(offset, request.sizeBytes);
          continue;
        }
        if (response.status !== 200 && response.status !== 201) {
          throw new Error(await googleUploadError(response));
        }
        const payload: unknown = await response.json().catch(() => null);
        driveFileId = isRecord(payload) && typeof payload.id === 'string' ? payload.id : null;
        if (!driveFileId) throw new Error('INVALID_RESPONSE');
        if (providerFileId !== null && driveFileId !== providerFileId)
          throw new Error('SOURCE_CHANGED');
        if (!sameUploadFile(source, await handle.stat())) throw new Error('SOURCE_CHANGED');
        offset = request.sizeBytes;
        request.onProgress?.(offset, request.sizeBytes);
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
    if (!driveFileId) throw new Error('INVALID_RESPONSE');
    const finalized = await this.#finalizeJson(
      `${baseUrl}/process/output/finalize`,
      {
        operationId: request.operationId,
        ticket: request.finalizeGrant.ticket,
        driveFileId,
        // A server that predates it ignores the field; one that knows it records it.
        ...(request.audioFingerprint && /^[a-f0-9]{64}$/u.test(request.audioFingerprint)
          ? { audioFingerprint: request.audioFingerprint }
          : {}),
        // Same rule: a server that predates 071 ignores it and the video is simply read again.
        ...(request.restitchPrep ? { restitchPrep: request.restitchPrep } : {})
      },
      signal
    );
    if (
      !isRecord(finalized) ||
      finalized.operationId !== request.operationId ||
      !['succeeded', 'failed', 'canceled'].includes(String(finalized.state)) ||
      (finalized.materialId !== null && typeof finalized.materialId !== 'string') ||
      typeof finalized.reused !== 'boolean'
    ) {
      throw new Error('INVALID_RESPONSE');
    }
    return finalized as unknown as TeamFileOperationResult;
  }

  async ackUploadQuiescence(request: {
    operationId: string;
    cloudBaseUrl: string;
    finalizeGrant: TeamTransferGrant;
  }): Promise<void> {
    validateOperationId(request.operationId);
    if (isSpaceStorageBase(request.cloudBaseUrl)) return this.#space.ackUploadQuiescence(request);
    const baseUrl = cloudBaseUrl(request.cloudBaseUrl);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      await this.#edgeJson(
        `${baseUrl}/process/output/quiesced`,
        { operationId: request.operationId, ticket: request.finalizeGrant.ticket },
        controller.signal
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Finalization is idempotent for this uploaded file; retries never restart its upload. */
  async #finalizeJson(url: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      throwIfAborted(signal);
      try {
        return await this.#edgeJson(url, body, signal);
      } catch (error) {
        throwIfAborted(signal);
        const code = error instanceof Error ? error.message : '';
        const retryable = !(
          error &&
          typeof error === 'object' &&
          'retryable' in error &&
          error.retryable === false
        );
        const transportFailure = error instanceof TypeError;
        if (
          attempt >= 2 ||
          !retryable ||
          (!transportFailure && code !== 'DRIVE_UNAVAILABLE' && code !== 'RATE_LIMITED')
        )
          throw error instanceof TypeError ? new Error('DRIVE_UNAVAILABLE') : error;
        try {
          await delay((attempt + 1) * 1000, undefined, { signal });
        } catch (delayError) {
          throwIfAborted(signal);
          throw delayError;
        }
      }
    }
  }

  async #edgeJson(url: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const response = await this.#fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const retryable =
        isRecord(payload) && isRecord(payload.error) && typeof payload.error.retryable === 'boolean'
          ? payload.error.retryable
          : undefined;
      throw Object.assign(new Error(edgePayloadError(payload, response.status)), { retryable });
    }
    if (!isRecord(payload) || payload.ok !== true || !('value' in payload)) {
      throw new Error('INVALID_RESPONSE');
    }
    return payload.value;
  }
}

function validateOperationId(value: string) {
  if (!/^[A-Za-z0-9._:-]{1,160}$/u.test(value)) throw new Error('INVALID_INPUT');
}

function validateTransferGrant(
  grant: TeamTransferGrant,
  purposes: ReadonlyArray<TeamTransferGrant['purpose']>
) {
  if (
    !purposes.includes(grant.purpose) ||
    grant.ticket.length < 32 ||
    grant.ticket.length > 2048 ||
    Date.parse(grant.expiresAt) <= Date.now() ||
    !Number.isInteger(grant.maxRangeBytes) ||
    grant.maxRangeBytes < 1 ||
    grant.maxRangeBytes > MAX_RANGE_BYTES ||
    !Number.isInteger(grant.maxUses) ||
    grant.maxUses < 1 ||
    grant.maxUses > 10_000
  ) {
    throw new Error('PERMISSION_DENIED');
  }
}

function safeUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('INVALID_INPUT');
  }
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('INVALID_INPUT');
  }
  return url;
}

function transferUrl(value: string): string {
  const url = safeUrl(value);
  if (!url.pathname.endsWith('/functions/v1/drive-transfer/range')) {
    throw new Error('INVALID_INPUT');
  }
  url.search = '';
  return url.toString();
}

function cloudBaseUrl(value: string): string {
  const url = safeUrl(value);
  if (!url.pathname.endsWith('/functions/v1/drive-ops')) throw new Error('INVALID_INPUT');
  url.search = '';
  return url.toString().replace(/\/$/u, '');
}

function validateGoogleSession(value: string) {
  const url = safeUrl(value);
  if (!['www.googleapis.com', 'content.googleapis.com'].includes(url.hostname)) {
    throw new Error('INVALID_RESPONSE');
  }
}

function numericHeader(value: string | null): number | null {
  if (!value || !/^\d+$/u.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function resumableOffset(headers: Headers, totalBytes: number) {
  const match = /^bytes=0-(\d+)$/u.exec(headers.get('range') ?? '');
  if (!match) throw new Error('INVALID_RESPONSE');
  const offset = Number(match[1]) + 1;
  if (
    !Number.isSafeInteger(offset) ||
    offset <= 0 ||
    offset > totalBytes ||
    (offset < totalBytes && offset % UPLOAD_CHUNK_MULTIPLE !== 0)
  ) {
    throw new Error('INVALID_RESPONSE');
  }
  return offset;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordString(value: unknown, key: string): string | null {
  return isRecord(value) && typeof value[key] === 'string' ? value[key] : null;
}

function recordInteger(value: unknown, key: string): number | null {
  const entry = isRecord(value) ? value[key] : null;
  return typeof entry === 'number' && Number.isInteger(entry) ? entry : null;
}

function edgePayloadError(payload: unknown, status: number) {
  if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.code === 'string') {
    return payload.error.code;
  }
  return status === 403 ? 'PERMISSION_DENIED' : 'DRIVE_UNAVAILABLE';
}

/** Drive's 403 reasons for a full storage, as the server reads them (`_shared/drive.ts`). */
const DRIVE_STORAGE_FULL_REASONS: ReadonlySet<string> = new Set([
  'storageQuotaExceeded',
  'teamDriveFileLimitExceeded'
]);

/**
 * A chunk PUT is answered by Google itself, not by our edge: its error body carries a numeric
 * `code` and the reason in `errors[].reason`. A full storage answered 403 storageQuotaExceeded
 * and read as PERMISSION_DENIED («У вас немає дозволу»), so a round that could never finish was
 * told the wrong thing. A full storage is its own answer; everything else is classified as before.
 */
async function googleUploadError(response: Response) {
  const payload: unknown = await response.json().catch(() => null);
  if (
    response.status === 403 &&
    isRecord(payload) &&
    isRecord(payload.error) &&
    Array.isArray(payload.error.errors) &&
    payload.error.errors.some(
      entry =>
        isRecord(entry) &&
        typeof entry.reason === 'string' &&
        DRIVE_STORAGE_FULL_REASONS.has(entry.reason)
    )
  )
    return 'DRIVE_STORAGE_FULL';
  return edgePayloadError(payload, response.status);
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new Error('PROCESS_CANCELED');
}

function transientTransferError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'retryable' in error && error.retryable === false)
    return false;
  return (
    error instanceof TypeError ||
    (error instanceof Error &&
      (error.message === 'DRIVE_UNAVAILABLE' || error.message === 'RATE_LIMITED'))
  );
}

async function transferRetryDelay(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  }
}

// A bounded read, never a whole-file buffer: outputs may be up to 100 GiB.
// MD5 is Drive's binary-file identity checksum, not an authentication primitive.
async function fingerprintUpload(file: string, expectedSize: number, signal: AbortSignal) {
  throwIfAborted(signal);
  const handle = await open(file, 'r');
  try {
    const source = await handle.stat();
    if (!source.isFile() || source.size !== expectedSize || source.size < 1) {
      throw new Error('SOURCE_CHANGED');
    }
    if (source.size > MAX_TRANSFER_BYTES) throw new Error('TOO_LARGE');
    const digest = createHash('md5');
    const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, source.size));
    let offset = 0;
    while (offset < source.size) {
      throwIfAborted(signal);
      const length = Math.min(buffer.length, source.size - offset);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error('SOURCE_CHANGED');
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    throwIfAborted(signal);
    if (!sameUploadFile(source, await handle.stat())) throw new Error('SOURCE_CHANGED');
    return { source, checksum: digest.digest('hex') };
  } finally {
    await handle.close();
  }
}

function sameUploadFile(before: Stats, after: Stats): boolean {
  return (
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}
