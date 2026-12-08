// @deno-types="../../../packages/shared/dist/team/catalog-video-r2.d.ts"
import {
  CATALOG_VIDEO_R2_LIMITS,
  isCatalogVideoR2PartVerification
} from '../../../packages/shared/dist/team/catalog-video-r2.js';
import {
  createByteBudget,
  createCatalogVideoR2Permit,
  videoR2Id,
  videoR2Integer,
  videoR2Object,
  videoR2Rpc,
  videoR2String,
  type CatalogVideoR2Rpc
} from '../_shared/catalog-video-r2.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { keepLease } from '../_shared/lease-keeper.ts';
import { Md5, md5Hex } from '../_shared/md5.ts';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import { spaceContentId } from '../../../packages/shared/dist/team/space-storage.js';
import type { CatalogVideoSpaceProof } from './space-reader.ts';
// @deno-types="../../../packages/shared/dist/team/catalog-publication-source.d.ts"
import { catalogPublicationSourceIdentity } from '../../../packages/shared/dist/team/catalog-publication-source.js';
import type { DriveFileMetadata } from '../_shared/drive.ts';
// @deno-types="../../../packages/shared/dist/media-metadata.d.ts"
import {
  applyMediaMetadataPatchesToWindow,
  detectMediaMetadataFormat,
  mediaMetadataPatchesInWindow,
  planIsoBmffMetadataPatchesRemote,
  type MediaMetadataPatch
} from '../../../packages/shared/dist/media-metadata.js';
import {
  CATALOG_VIDEO_MIME,
  CATALOG_VIDEO_OBJECT_KEY,
  sha256Hex,
  type CatalogVideoR2
} from '../_shared/r2-catalog-video.ts';
import { catalogFeedKey, CATALOG_FEED_ID } from '../_shared/catalog-feed.ts';

/*
 * perf/catalog-big: one copy per isolate. Two copies in one isolate (e67e83cc) ran past the
 * Edge runtime's CPU limit (1 s soft, 2 s hard per worker, beta and prod alike): the worker was
 * killed before it could yield and the copy waited out its 90 s lease. Copies run side by side
 * across isolates instead (the kick starts them, at most four in flight).
 */
const PERMIT = createCatalogVideoR2Permit(1);
const PART_MEMORY = createByteBudget(2 * CATALOG_VIDEO_R2_LIMITS.defaultPartBytes);
/**
 * perf/r2-copy-cpu (2026-12-07): bytes one invocation may move (read from the source, upload,
 * read back) before it stops taking parts and yields to the next invocation.
 *
 * The Edge runtime counts CPU per worker over its life, retires it at 1 s (soft) and kills it at
 * 2 s (hard), beta and prod alike. The CPU of a copy is mostly moving bytes (TLS, bodies,
 * buffers), not hashing: a copy hashing for ~0.3 s was still killed (beta 2026-12-07, 3 of 5
 * copies), always in a worker that had served copies before — past the soft limit an invocation
 * went on with a whole copy. Bounding each invocation's bytes bounds what it can add after the
 * soft limit: 48 MiB, about half a second. A killed copy cannot yield and waits out its 90 s
 * lease; a yielded one is taken again at once (beta c78a288f: no kills, launch 290.8 -> 148.4 s).
 *
 * perf/catalog-big: a part's bytes are taken from the budget when its lane takes the part, so
 * lanes side by side cannot overshoot it together.
 */
const MOVE_BUDGET_BYTES = 48 * 1024 * 1024;
export function moveMeter(limitBytes = MOVE_BUDGET_BYTES) {
  let moved = 0;
  return {
    /** Never refused before the first part: an invocation always moves its copy forward. */
    take(bytes: number): boolean {
      if (moved > 0 && moved + bytes > limitBytes) return false;
      moved += bytes;
      return true;
    }
  };
}
/** Stop taking new parts this far before the invocation deadline. */
const PART_MARGIN_MS = 12_000;
const PROBE_BYTES = 64 * 1024;

export interface CatalogVideoDriveReader {
  getFile(
    fileId: string,
    resourceKey?: string | null
  ): Promise<
    Pick<DriveFileMetadata, 'id' | 'checksum' | 'mimeType' | 'size' | 'version' | 'trashed'>
  >;
  fetchFileRange(input: {
    fileId: string;
    resourceKey?: string | null;
    start: number;
    end: number;
    signal?: AbortSignal;
  }): Promise<Response>;
}

/** 057: the source of a copy in an R2 space — the space's bucket (`space-reader.ts`). */
export interface CatalogVideoSpaceSource extends CatalogVideoDriveReader {
  describe(contentId: string): Promise<{ sizeBytes: number; proof: CatalogVideoSpaceProof }>;
}

export interface CatalogVideoR2WorkerDeps {
  service: CatalogVideoR2Rpc;
  r2: CatalogVideoR2;
  enabled: boolean;
  route: 'claim' | 'sweep';
  driveFor(credentialId: string, signal: AbortSignal): Promise<CatalogVideoDriveReader>;
  /** 057: absent until the space bucket is configured; a space claim then retries later. */
  spaceFor?(teamId: string, signal: AbortSignal): Promise<CatalogVideoSpaceSource>;
  /** Overridable for tests; the real budget is the edge invocation limit. */
  budgetMs?: number;
  /** perf/r2-copy-cpu: bytes one invocation may move before it yields; tests only. */
  moveBudgetBytes?: number;
  /**
   * 079 US6: start the next claim as soon as this one is done. Without it the next
   * planned copy waited for the 30-second cron, so a launch with several new videos
   * got them one per half-minute (beta 2026-11-29: 3 MB copies ready after 20-50 s).
   */
  chainNext?: () => Promise<unknown>;
  random?: () => number;
  now?: () => number;
}

interface Claim {
  copyId: string;
  teamId: string;
  fence: number;
  state: string;
  objectKey: string;
  sizeBytes: number;
  partBytes: number;
  sourceMd5: string | null;
  sourceVersion: string;
  sourceMaterialId: string;
  /** 057: `space` — a file of an R2 space; `fileId` is then its content id, with no Drive fields. */
  sourceKind: 'drive' | 'space';
  connectionId: string | null;
  uploadId: string | null;
  fileId: string;
  resourceKey: string | null;
  credentialId: string | null;
  parts: Map<
    number,
    {
      sizeBytes: number;
      sha256: string;
      etag: string;
      verifiedBy: 'provider_checksum' | 'readback';
    }
  >;
}

function claimOf(raw: unknown): Claim {
  const value = videoR2Object(raw);
  const objectKey = videoR2String(value.objectKey, 64);
  if (!CATALOG_VIDEO_OBJECT_KEY.test(objectKey)) throw new TeamFunctionError('INVALID_RESPONSE');
  const parts = new Map<
    number,
    {
      sizeBytes: number;
      sha256: string;
      etag: string;
      verifiedBy: 'provider_checksum' | 'readback';
    }
  >();
  if (!Array.isArray(value.parts)) throw new TeamFunctionError('INVALID_RESPONSE');
  for (const raw of value.parts) {
    const part = videoR2Object(raw);
    const sha256 = videoR2String(part.sha256, 64);
    if (!/^[0-9a-f]{64}$/u.test(sha256) || !isCatalogVideoR2PartVerification(part.verifiedBy))
      throw new TeamFunctionError('INVALID_RESPONSE');
    parts.set(videoR2Integer(part.partNumber, CATALOG_VIDEO_R2_LIMITS.maxParts), {
      sizeBytes: videoR2Integer(part.sizeBytes, CATALOG_VIDEO_R2_LIMITS.maxPartBytes),
      sha256,
      etag: videoR2String(part.etag, 255),
      verifiedBy: part.verifiedBy
    });
  }
  const sourceMd5 = typeof value.sourceMd5 === 'string' ? value.sourceMd5 : null;
  if (sourceMd5 !== null && !/^[0-9a-f]{32}$/u.test(sourceMd5))
    throw new TeamFunctionError('INVALID_RESPONSE');
  if (value.sourceKind !== undefined && value.sourceKind !== 'space')
    throw new TeamFunctionError('INVALID_RESPONSE');
  if (value.sourceKind === 'space') {
    const fileId = videoR2String(value.fileId, 64);
    if (
      !/^[0-9a-f]{64}$/u.test(fileId) ||
      value.connectionId !== null ||
      value.credentialId !== null ||
      value.resourceKey !== null
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    return {
      copyId: videoR2Id(value.copyId),
      teamId: videoR2Id(value.teamId),
      fence: videoR2Integer(value.fence),
      state: videoR2String(value.state, 32),
      objectKey,
      sizeBytes: videoR2Integer(value.sizeBytes, CATALOG_VIDEO_R2_LIMITS.maxObjectBytes),
      partBytes: videoR2Integer(value.partBytes, CATALOG_VIDEO_R2_LIMITS.maxPartBytes),
      sourceMd5,
      sourceVersion: videoR2String(value.sourceVersion, 256),
      sourceMaterialId: videoR2Id(value.sourceMaterialId),
      sourceKind: 'space',
      connectionId: null,
      uploadId:
        typeof value.uploadId === 'string' && value.uploadId.length > 0 ? value.uploadId : null,
      fileId,
      resourceKey: null,
      credentialId: null,
      parts
    };
  }
  return {
    copyId: videoR2Id(value.copyId),
    teamId: videoR2Id(value.teamId),
    fence: videoR2Integer(value.fence),
    state: videoR2String(value.state, 32),
    objectKey,
    sizeBytes: videoR2Integer(value.sizeBytes, CATALOG_VIDEO_R2_LIMITS.maxObjectBytes),
    partBytes: videoR2Integer(value.partBytes, CATALOG_VIDEO_R2_LIMITS.maxPartBytes),
    sourceMd5,
    sourceVersion: videoR2String(value.sourceVersion, 256),
    sourceMaterialId: videoR2Id(value.sourceMaterialId),
    sourceKind: 'drive',
    connectionId: videoR2Id(value.connectionId),
    uploadId:
      typeof value.uploadId === 'string' && value.uploadId.length > 0 ? value.uploadId : null,
    fileId: videoR2String(value.fileId, 256),
    resourceKey: typeof value.resourceKey === 'string' ? value.resourceKey : null,
    credentialId: videoR2Id(value.credentialId),
    parts
  };
}

/** Codes after which another attempt cannot succeed without a new plan. */
const TERMINAL = new Set([
  'SOURCE_CHANGED',
  'VIDEO_R2_CHECKSUM_MISMATCH',
  'VIDEO_R2_UNSUPPORTED_FORMAT',
  'VIDEO_R2_SOURCE_UNAVAILABLE',
  'TOO_LARGE',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'SHARE_NOT_ALLOWED',
  'INVALID_INPUT',
  'INVALID_RESPONSE'
]);

function failureCode(error: unknown, aborted: boolean): { code: string; terminal: boolean } {
  if (aborted) return { code: 'VIDEO_R2_TIMEOUT', terminal: false };
  if (error instanceof TeamFunctionError) {
    if (error.code === 'NOT_FOUND') return { code: 'VIDEO_R2_SOURCE_UNAVAILABLE', terminal: true };
    if (
      error.code === 'DRIVE_UNAVAILABLE' ||
      error.code === 'RATE_LIMITED' ||
      error.code === 'NEEDS_REAUTH'
    )
      return { code: 'VIDEO_R2_SOURCE_UNAVAILABLE', terminal: false };
    return { code: error.code, terminal: TERMINAL.has(error.code) };
  }
  return { code: 'VIDEO_R2_PROVIDER_UNAVAILABLE', terminal: false };
}

async function readRange(
  drive: CatalogVideoDriveReader,
  claim: Claim,
  start: number,
  end: number,
  signal: AbortSignal
): Promise<Uint8Array> {
  const response = await drive.fetchFileRange({
    fileId: claim.fileId,
    resourceKey: claim.resourceKey,
    start,
    end,
    signal
  });
  const expected = end - start + 1;
  if (
    response.status !== 206 &&
    !(
      response.status === 200 &&
      Number(response.headers.get('content-length')) === expected &&
      start === 0 &&
      expected === claim.sizeBytes
    )
  ) {
    await response.body?.cancel();
    if (response.status === 404 || response.status === 403)
      throw new TeamFunctionError('VIDEO_R2_SOURCE_UNAVAILABLE');
    if (response.status === 416) throw new TeamFunctionError('SOURCE_CHANGED');
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
  }
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
  const length = response.headers.get('content-length');
  if (
    (response.status === 206 &&
      (!range ||
        Number(range[1]) !== start ||
        Number(range[2]) !== end ||
        Number(range[3]) !== claim.sizeBytes)) ||
    (length !== null && (!/^\d+$/u.test(length) || Number(length) !== expected))
  ) {
    void response.body?.cancel().catch(() => undefined);
    throw new TeamFunctionError('SOURCE_CHANGED');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
  const out = new Uint8Array(expected);
  let offset = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (offset + part.value.byteLength > expected) throw new TeamFunctionError('SOURCE_CHANGED');
      out.set(part.value, offset);
      offset += part.value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (offset !== expected) throw new TeamFunctionError('SOURCE_CHANGED');
  return out;
}

/**
 * The source's bytes for one staged part: where the plan blanked something and the staged part
 * holds exactly that blank, the Drive bytes are put back; anything else is the staged byte. A part
 * uploaded before 073 (raw) therefore verifies too, and a part that is neither raw nor the planned
 * blank fails the final MD5.
 */
async function sourceView(
  staged: Uint8Array,
  start: number,
  patches: readonly MediaMetadataPatch[],
  readSource: (start: number, end: number) => Promise<Uint8Array>
): Promise<Uint8Array> {
  const inside = mediaMetadataPatchesInWindow(start, start + staged.byteLength, patches);
  if (inside.length === 0) return staged;
  const blanked = inside.filter(patch => {
    const local = staged.subarray(patch.offset - start, patch.offset - start + patch.length);
    return patch.data ? sameBytes(local, patch.data) : local.every(byte => byte === 0);
  });
  if (blanked.length === 0) return staged;
  // One Drive read across the blanked span of this part rather than one per region.
  const from = Math.min(...blanked.map(patch => patch.offset));
  const to = Math.max(...blanked.map(patch => patch.offset + patch.length));
  const original = await readSource(from, to - 1);
  const view = new Uint8Array(staged);
  for (const patch of blanked) {
    view.set(
      original.subarray(patch.offset - from, patch.offset - from + patch.length),
      patch.offset - start
    );
  }
  return view;
}

/*
 * 057 `parts` proof state: the verified parts' MD5s, concatenated and base64-encoded, under the
 * byte count the database checks (`service_catalog_video_r2_verification_advance`, space-1).
 */
function partDigestState(digests: readonly string[], bytes: number) {
  const raw = new Uint8Array(digests.length * 16);
  digests.forEach((hex, index) => {
    for (let i = 0; i < 16; i += 1) raw[index * 16 + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  });
  let binary = '';
  for (const byte of raw) binary += String.fromCharCode(byte);
  return { version: 'space-1', bytes, digests: btoa(binary) };
}

function restorePartDigests(raw: unknown, bytes: number, parts: number): string[] {
  const value = videoR2Object(raw);
  if (value.version !== 'space-1' || value.bytes !== bytes || typeof value.digests !== 'string')
    throw new TeamFunctionError('INVALID_RESPONSE');
  const binary = atob(value.digests);
  if (binary.length !== parts * 16) throw new TeamFunctionError('INVALID_RESPONSE');
  const digests: string[] = [];
  for (let n = 0; n < parts; n += 1) {
    let hex = '';
    for (let i = 0; i < 16; i += 1)
      hex += binary
        .charCodeAt(n * 16 + i)
        .toString(16)
        .padStart(2, '0');
    digests.push(hex);
  }
  return digests;
}

/**
 * The whole proof of a copy of a multipart space object: the part MD5s must give back both the
 * object's content id (the key it was committed under) and R2's ETag, MD5 over the binary part
 * MD5s. Returns that ETag MD5, which the database compares with the copy's `source_md5`.
 */
async function partsDigest(
  digests: readonly string[],
  sizeBytes: number,
  contentId: string
): Promise<string> {
  const content = await spaceContentId(sizeBytes, digests);
  if (!content.ok || content.contentId !== contentId)
    throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
  const raw = new Uint8Array(digests.length * 16);
  digests.forEach((hex, index) => {
    for (let i = 0; i < 16; i += 1) raw[index * 16 + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  });
  return md5Hex(raw);
}

/**
 * perf/catalog-big: parts copied side by side in one invocation. Two 16 MiB parts in flight
 * overlap one part's network wait with the other's hashing; a 64 MiB part goes alone.
 */
const PART_CONCURRENCY = 2;
function partConcurrency(partBytes: number): number {
  return partBytes <= CATALOG_VIDEO_R2_LIMITS.defaultPartBytes ? PART_CONCURRENCY : 1;
}

/**
 * Runs `run` over `items`, at most `lanes` at once, in order of start. A lane takes no new item
 * once `outOfTime` says so; the first failure stops every lane from taking more and is thrown
 * once all running items have settled. Returns true when items were left for lack of time.
 */
export async function inParallel<T>(
  items: readonly T[],
  lanes: number,
  outOfTime: () => boolean,
  run: (item: T) => Promise<void>
): Promise<boolean> {
  let next = 0;
  let failed = false;
  let failure: unknown = null;
  const lane = async () => {
    while (!failed && next < items.length) {
      if (outOfTime()) return;
      const item = items[next]!;
      next += 1;
      try {
        await run(item);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(lanes, items.length)) }, lane));
  if (failed) throw failure;
  return next < items.length;
}

/** A part's ETag as R2 gives it for a part it received whole: the hex MD5, or null. */
function partEtagHex(etag: string | undefined): string | null {
  return /^"?([0-9a-f]{32})"?$/iu.exec(etag ?? '')?.[1]?.toLowerCase() ?? null;
}

/** R2's ETag of a completed multipart upload: MD5 over the binary part MD5s, then the count. */
function multipartEtag(partMd5s: readonly string[]): string {
  const raw = new Uint8Array(partMd5s.length * 16);
  partMd5s.forEach((hex, index) => {
    for (let i = 0; i < 16; i += 1) raw[index * 16 + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  });
  return `"${md5Hex(raw)}-${partMd5s.length}"`;
}

/**
 * perf/catalog-big: what one invocation learned of the parts it uploaded, enough to prove the
 * copy without reading it back (`proof`). A part's ETag is R2's MD5 of the bytes it received
 * (`provider_checksum` is refused by R2, docs/CATALOG_VIDEO_R2.md), so a part whose ETag is the
 * MD5 of what was sent arrived whole. Disabled for a copy resumed from an earlier invocation and
 * poisoned by any part whose ETag says otherwise: the readback then proves the copy, as before.
 */
export function uploadDigests(totalParts: number, enabled: boolean, byParts: boolean) {
  let usable = enabled;
  const partEtags = new Map<number, string>();
  const partDigests: string[] = new Array<string>(totalParts);
  const md5 = new Md5();
  const snapshots: unknown[] = [];
  const waiting = new Map<number, Uint8Array>();
  let hashedThrough = 0;
  return {
    add(part: number, source: Uint8Array, sent: Uint8Array, partEtag: string) {
      if (!usable) return;
      const etag = partEtagHex(partEtag);
      // A part without metadata is sent as read: one MD5 serves both proofs.
      const sentMd5 = md5Hex(sent);
      if (!etag || etag !== sentMd5) {
        usable = false;
        waiting.clear();
        return;
      }
      partEtags.set(part, etag);
      if (byParts) {
        partDigests[part - 1] = sent === source ? sentMd5 : md5Hex(source);
        return;
      }
      // A whole-file MD5 is fed in order: a part that finished early waits for the one before.
      waiting.set(part, source);
      while (waiting.has(hashedThrough + 1)) {
        hashedThrough += 1;
        md5.update(waiting.get(hashedThrough)!);
        waiting.delete(hashedThrough);
        snapshots.push(md5.snapshot());
      }
    },
    /** The upload's proof, or null when the readback must prove the copy instead. */
    proof(
      stagedEtag: string
    ): { partDigests: string[]; md5: string | null; snapshots: unknown[] } | null {
      if (!usable || partEtags.size !== totalParts) return null;
      if (!byParts && hashedThrough !== totalParts) return null;
      const hexes: string[] = [];
      for (let n = 1; n <= totalParts; n += 1) {
        const hex = partEtags.get(n);
        if (!hex) return null;
        hexes.push(hex);
      }
      if (stagedEtag.toLowerCase() !== multipartEtag(hexes)) return null;
      return {
        partDigests: byParts ? [...partDigests] : [],
        md5: byParts ? null : md5.digest(),
        snapshots: byParts ? [] : [...snapshots]
      };
    }
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export async function runCatalogVideoR2Worker(deps: CatalogVideoR2WorkerDeps): Promise<unknown> {
  const release = PERMIT.acquire();
  if (!release) return { busy: true, retryAfterSeconds: 5 };
  const abort = new AbortController();
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const budget = deps.budgetMs ?? CATALOG_VIDEO_R2_LIMITS.invocationBudgetMs;
  const deadline = setTimeout(() => abort.abort(), budget);
  const worker = `catalog-video-r2:${crypto.randomUUID()}`;
  const rpc = (name: string, parameters: Record<string, unknown>) =>
    videoR2Rpc(deps.service, name, parameters);
  let chained = false;
  try {
    if (deps.route === 'sweep') return await sweep(deps, rpc, worker, abort.signal);
    if (!deps.enabled) return { disabled: true };
    const result = await copyOne(deps, rpc, worker, abort, startedAt, budget, now);
    chained = !(isRecord(result) && result.idle === true);
    return result;
  } finally {
    clearTimeout(deadline);
    abort.abort();
    release();
    // After the permit is free, so the next invocation is not turned away as busy.
    // Best effort: the cron still claims anything a lost chain leaves behind.
    if (chained && deps.chainNext) void deps.chainNext().catch(() => undefined);
  }
}

async function copyOne(
  deps: CatalogVideoR2WorkerDeps,
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<unknown>,
  worker: string,
  abort: AbortController,
  startedAt: number,
  budget: number,
  now: () => number
): Promise<unknown> {
  // The lease is timed by the wall clock the renewal timers run on.
  const claimedAt = Date.now();
  const raw = await rpc('service_catalog_video_r2_claim', { p_worker: worker });
  if (raw === null) return { idle: true };
  // Copies side by side are started by the kick itself (perf/catalog-many 20261230370000: up to
  // four invocations for the free copies); this invocation chains only at its end, as before.
  const claim = claimOf(raw);
  const params = { p_copy: claim.copyId, p_worker: worker, p_fence: claim.fence };
  const work = moveMeter(deps.moveBudgetBytes);
  const lease = keepLease({
    renew: () => rpc('service_catalog_video_r2_renew', params),
    onLost: () => abort.abort(),
    since: claimedAt
  });
  const signal = abort.signal;
  const key = claim.objectKey;
  const totalParts = Math.ceil(claim.sizeBytes / claim.partBytes);
  let uploadId = claim.uploadId;
  try {
    // A complete staging proof no longer depends on Drive being online.
    let drive: CatalogVideoDriveReader | undefined;
    let space: CatalogVideoSpaceSource | undefined;
    const getSpace = async (): Promise<CatalogVideoSpaceSource> => {
      if (!deps.spaceFor)
        throw new TeamFunctionError('VIDEO_R2_PROVIDER_UNAVAILABLE', { retryable: true });
      return (space ??= await deps.spaceFor(claim.teamId, signal));
    };
    const getDrive = async (): Promise<CatalogVideoDriveReader> =>
      (drive ??=
        claim.sourceKind === 'space'
          ? await getSpace()
          : await deps.driveFor(claim.credentialId!, signal));
    /*
     * 073: the public copy carries no metadata. The plan says which bytes of the Drive file are
     * tags, dates, names or non-media tracks; each part is uploaded with those bytes blanked in
     * place, so sizes and offsets — and the multipart layout — stay exactly the source's. The
     * plan depends only on the source's bytes, so every invocation of a resumed copy computes
     * the same one, and the final MD5 below still proves the copy came from this source.
     */
    let patches: readonly MediaMetadataPatch[] | null = null;
    const metadataPatches = async (): Promise<readonly MediaMetadataPatch[]> => {
      if (patches) return patches;
      const reader = await getDrive();
      const plan = await planIsoBmffMetadataPatchesRemote(claim.sizeBytes, (offset, length) =>
        readRange(reader, claim, offset, offset + length - 1, signal)
      );
      // Not an MP4/MOV the stripper walks: copied as it is, as before.
      patches = plan.supported ? plan.patches : [];
      return patches;
    };
    let sourceMd5 = claim.sourceMd5;
    /*
     * 057: a space file's identity is its content id, and the object at its key is what the
     * server committed under that id. How the copy is proven depends on the object's ETag
     * (`catalogVideoSpaceProof`); a multipart object is proven part by part, which needs the
     * copy's parts to be the space's parts.
     */
    let spaceProof: CatalogVideoSpaceProof | null = null;
    if (claim.sourceKind === 'space') {
      if (claim.sourceVersion !== claim.fileId) throw new TeamFunctionError('SOURCE_CHANGED');
      const described = await (await getSpace()).describe(claim.fileId);
      if (described.sizeBytes !== claim.sizeBytes) throw new TeamFunctionError('SOURCE_CHANGED');
      spaceProof = described.proof;
      if (
        spaceProof.mode === 'parts' &&
        (spaceProof.partBytes !== claim.partBytes || spaceProof.parts !== totalParts)
      )
        throw new TeamFunctionError('VIDEO_R2_UNSUPPORTED_FORMAT');
      const expected = spaceProof.mode === 'bytes' ? spaceProof.md5 : spaceProof.md5OfParts;
      if (sourceMd5 !== null && sourceMd5 !== expected)
        throw new TeamFunctionError('SOURCE_CHANGED');
      sourceMd5 = expected;
    }
    const byParts = spaceProof?.mode === 'parts';
    const seen = uploadDigests(
      totalParts,
      claim.parts.size === 0 && claim.state !== 'verifying',
      byParts
    );
    if (sourceMd5 === null) {
      const metadata = await (await getDrive()).getFile(claim.fileId, claim.resourceKey);
      if (metadata.trashed || metadata.id !== claim.fileId || metadata.size !== claim.sizeBytes)
        throw new TeamFunctionError('SOURCE_CHANGED');
      const identity = await catalogPublicationSourceIdentity(
        {
          materialId: claim.sourceMaterialId,
          // Only a Drive claim reaches here: a space claim has its source MD5 by now.
          connectionId: claim.connectionId!,
          fileId: claim.fileId,
          checksum: metadata.checksum,
          mimeType: metadata.mimeType,
          sizeBytes: metadata.size,
          driveVersion: metadata.version
        },
        claim.sourceVersion.startsWith('strict-v1:')
      ).catch(() => {
        throw new TeamFunctionError('SOURCE_CHANGED');
      });
      if (identity !== claim.sourceVersion) throw new TeamFunctionError('SOURCE_CHANGED');
      if (!metadata.checksum || !/^[0-9a-f]{32}$/iu.test(metadata.checksum))
        throw new TeamFunctionError('VIDEO_R2_SOURCE_UNAVAILABLE');
      sourceMd5 = metadata.checksum.toLowerCase();
    }
    if (claim.state !== 'verifying') {
      // An unknown completion from a previous attempt: the staging object exists already.
      const staged =
        claim.parts.size === totalParts ? await deps.r2.headStaging(key, signal) : null;
      if (!staged) {
        if (!uploadId) {
          uploadId = await deps.r2.createMultipart(key, signal);
          await rpc('service_catalog_video_r2_begin_upload', { ...params, p_upload_id: uploadId });
        }
        // The plan is read once, before parts run side by side.
        if (claim.parts.size < totalParts) await metadataPatches();
        const todo: number[] = [];
        for (let n = 1; n <= totalParts; n += 1) if (!claim.parts.has(n)) todo.push(n);
        const uploadOne = (n: number) => PART_MEMORY.run(claim.partBytes, () => uploadPart(n));
        const uploadPart = async (n: number) => {
          const start = (n - 1) * claim.partBytes;
          const end = Math.min(claim.sizeBytes, n * claim.partBytes) - 1;
          const partStarted = now();
          const raw = await readRange(await getDrive(), claim, start, end, signal);
          const bytes = applyMediaMetadataPatchesToWindow(raw, start, await metadataPatches());
          const sha256 = await sha256Hex(bytes);
          const uploaded = await deps.r2.uploadPart(key, uploadId!, n, bytes, sha256, signal);
          const verifiedBy = uploaded.verifiedBy ?? 'readback';
          // perf/catalog-big: the source bytes are in hand now; hashing them here is what lets
          // the proof below skip reading the whole staged object back.
          seen.add(n, raw, bytes, uploaded.etag);
          await rpc('service_catalog_video_r2_part', {
            ...params,
            p_part: n,
            p_size: bytes.byteLength,
            p_sha256: sha256,
            p_etag: uploaded.etag,
            p_verified_by: verifiedBy,
            p_duration_ms: now() - partStarted
          });
          claim.parts.set(n, {
            sizeBytes: bytes.byteLength,
            sha256,
            etag: uploaded.etag,
            verifiedBy
          });
        };
        const outOfTime = await inParallel(
          todo,
          partConcurrency(claim.partBytes),
          // A part is read from the source and uploaded: its bytes move twice.
          () => now() - startedAt > budget - PART_MARGIN_MS || !work.take(2 * claim.partBytes),
          uploadOne
        );
        if (outOfTime) {
          await rpc('service_catalog_video_r2_yield', params);
          return { outcome: 'yielded', partsDone: claim.parts.size, totalParts };
        }
        if (uploadId)
          await deps.r2.completeMultipart(
            key,
            uploadId,
            [...claim.parts.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([partNumber, part]) => ({ partNumber, etag: part.etag })),
            signal
          );
      }
      await rpc('service_catalog_video_r2_verifying', params);
    }
    // Full staged readback is durable. Provider part checksums alone cannot
    // establish that all invocations copied the same source revision.
    const staged = await deps.r2.headStaging(key, signal);
    if (!staged || staged.sizeBytes !== claim.sizeBytes)
      throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
    const manifest = [...claim.parts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([partNumber, part]) => ({ partNumber, ...part }));
    const proofParams = { ...params, p_etag: staged.etag, p_manifest: manifest };
    const openProof = async () =>
      videoR2Object(
        await rpc('service_catalog_video_r2_verification_open', {
          ...proofParams,
          p_source_md5: sourceMd5
        })
      );
    const proof = await openProof();
    const checked = Number(proof.partsChecked);
    let offset = Number(proof.bytesChecked);
    if (
      !Number.isSafeInteger(checked) ||
      checked < 0 ||
      checked > totalParts ||
      !Number.isSafeInteger(offset) ||
      offset !== Math.min(checked * claim.partBytes, claim.sizeBytes)
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    let md5: Md5 = new Md5();
    /** `parts` proof: the MD5 of each source part verified so far, in order. */
    let partDigests: string[] = [];
    try {
      if (byParts)
        partDigests = checked === 0 ? [] : restorePartDigests(proof.hashState, offset, checked);
      else md5 = checked === 0 ? new Md5() : Md5.restore(proof.hashState, offset);
    } catch {
      throw new TeamFunctionError('INVALID_RESPONSE');
    }
    /*
     * 073: the staged object differs from the source exactly where the plan blanked it. The MD5
     * is still the source's: each blanked region is checked to hold what the plan wrote and is
     * fed to the hash as the source's own bytes, read back from Drive. Only an MP4/MOV needs
     * this; anything else was copied untouched and verifies without Drive, as before.
     */
    /*
     * perf/catalog-big: every part was uploaded by this invocation and R2's ETag for each one is
     * the MD5 of the bytes sent, so the staged parts are exactly the bytes hashed here — and the
     * ETag of the completed upload, MD5 over the parts' MD5s, proves it holds them in order. The
     * source's MD5 was taken from the very bytes read for the upload. Nothing is read back; the
     * database receives the same per-part proof it receives after a readback.
     */
    const fromUpload = checked === 0 ? seen.proof(staged.etag) : null;
    if (fromUpload) {
      let bytesSoFar = 0;
      for (let n = 1; n <= totalParts; n += 1) {
        bytesSoFar += claim.parts.get(n)!.sizeBytes;
        const last = n === totalParts;
        const digest = !last
          ? null
          : byParts
            ? await partsDigest(fromUpload.partDigests, claim.sizeBytes, claim.fileId)
            : fromUpload.md5;
        if (last && digest !== sourceMd5) throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
        await rpc('service_catalog_video_r2_verification_advance', {
          ...proofParams,
          p_previous_parts: n - 1,
          p_hash_state: byParts
            ? partDigestState(fromUpload.partDigests.slice(0, n), bytesSoFar)
            : fromUpload.snapshots[n - 1],
          p_final_md5: digest
        });
      }
      offset = bytesSoFar;
      if (byParts) partDigests = [...fromUpload.partDigests];
    }
    let verifyPatches: readonly MediaMetadataPatch[] | null = null;
    const patchesFor = async (firstPart: Uint8Array | null) => {
      if (verifyPatches) return verifyPatches;
      // From the first part when this invocation reads it; a resumed one reads the head alone.
      const head =
        firstPart ??
        (await deps.r2.readStagingRange(key, 0, Math.min(claim.sizeBytes, 64) - 1, signal, staged));
      const format = detectMediaMetadataFormat(head);
      verifyPatches = format === 'isobmff' || format === 'heif' ? await metadataPatches() : [];
      return verifyPatches;
    };
    /*
     * perf/catalog-big: the same proof across invocations, for a copy of a multipart space object.
     * The ETag R2 gave each staged part (recorded by whichever invocation uploaded it) is the MD5
     * of the bytes it holds, and the staged object's ETag, read just now, must be the MD5 of those
     * recorded ETags with their count: the recorded ETags are the staged parts. A part no metadata
     * patch touches holds the source's bytes as they are, so its ETag is the source part's MD5;
     * only a part a patch touches is read back, to restore the blanked bytes from the source. The
     * part MD5s must give back the source's content id and part-MD5 ETag before anything is
     * recorded; when they do not, the readback below proves the copy as before.
     */
    const storeProof = async (): Promise<string[] | null> => {
      const etags: string[] = [];
      for (let n = 1; n <= totalParts; n += 1) {
        const hex = partEtagHex(claim.parts.get(n)?.etag);
        if (!hex) return null;
        etags.push(hex);
      }
      if (staged.etag.toLowerCase() !== multipartEtag(etags)) return null;
      const patches = await patchesFor(null);
      const digests = [...partDigests];
      let start = offset;
      for (let n = checked + 1; n <= totalParts; n += 1) {
        const part = claim.parts.get(n)!;
        const end = start + part.sizeBytes;
        if (mediaMetadataPatchesInWindow(start, end, patches).length === 0) {
          digests.push(etags[n - 1]!);
        } else {
          // Out of budget: the readback below yields at its first part; the next invocation
          // starts over here.
          if (!work.take(part.sizeBytes)) return null;
          const from = start;
          digests.push(
            await PART_MEMORY.run(part.sizeBytes, async () => {
              const bytes = await deps.r2.readStagingRange(key, from, end - 1, signal, staged);
              if ((await sha256Hex(bytes)) !== part.sha256)
                throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
              const view = await sourceView(bytes, from, patches, (a, b) =>
                getDrive().then(reader => readRange(reader, claim, a, b, signal))
              );
              return md5Hex(view);
            })
          );
        }
        start = end;
      }
      try {
        if ((await partsDigest(digests, claim.sizeBytes, claim.fileId)) !== sourceMd5) return null;
      } catch {
        return null;
      }
      return digests;
    };
    const fromStore = fromUpload || !byParts || checked >= totalParts ? null : await storeProof();
    if (fromStore) {
      let bytesSoFar = offset;
      for (let n = checked + 1; n <= totalParts; n += 1) {
        bytesSoFar += claim.parts.get(n)!.sizeBytes;
        const last = n === totalParts;
        await rpc('service_catalog_video_r2_verification_advance', {
          ...proofParams,
          p_previous_parts: n - 1,
          p_hash_state: partDigestState(fromStore.slice(0, n), bytesSoFar),
          p_final_md5: last ? sourceMd5 : null
        });
      }
      offset = bytesSoFar;
      partDigests = [...fromStore];
    }
    for (let n = fromUpload || fromStore ? totalParts + 1 : checked + 1; n <= totalParts; n += 1) {
      const part = claim.parts.get(n);
      if (!part) throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
      if (now() - startedAt > budget - PART_MARGIN_MS || !work.take(part.sizeBytes)) {
        await rpc('service_catalog_video_r2_yield', params);
        return { outcome: 'yielded', stage: 'verifying', partsChecked: n - 1, totalParts };
      }
      await PART_MEMORY.run(part.sizeBytes, async () => {
        const bytes = await deps.r2.readStagingRange(
          key,
          offset,
          offset + part.sizeBytes - 1,
          signal,
          staged
        );
        if ((await sha256Hex(bytes)) !== part.sha256)
          throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
        const view = await sourceView(
          bytes,
          offset,
          await patchesFor(n === 1 ? bytes : null),
          (start, end) => getDrive().then(reader => readRange(reader, claim, start, end, signal))
        );
        if (byParts) partDigests.push(md5Hex(view));
        else md5.update(view);
      });
      offset += part.sizeBytes;
      const digest =
        n !== totalParts
          ? null
          : byParts
            ? await partsDigest(partDigests, claim.sizeBytes, claim.fileId)
            : md5.digest();
      if (digest !== null && digest !== sourceMd5)
        throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
      const snapshot: unknown = byParts ? partDigestState(partDigests, offset) : md5.snapshot();
      try {
        await rpc('service_catalog_video_r2_verification_advance', {
          ...proofParams,
          p_previous_parts: n - 1,
          p_hash_state: snapshot,
          p_final_md5: digest
        });
      } catch (error) {
        // Unknown acknowledgement: accept ONLY the exact saved advancement.
        // Otherwise yield through the ordinary retry path; never feed bytes twice.
        const saved = await openProof();
        if (
          saved.partsChecked !== n ||
          saved.bytesChecked !== offset ||
          saved.finalMd5 !== digest ||
          (byParts
            ? JSON.stringify(restorePartDigests(saved.hashState, offset, n)) !==
              JSON.stringify(partDigests)
            : JSON.stringify(Md5.restore(saved.hashState, offset).snapshot()) !==
              JSON.stringify(snapshot))
        )
          throw error;
      }
    }
    if (
      offset !== claim.sizeBytes ||
      (byParts
        ? partDigests.length !== totalParts ||
          (await partsDigest(partDigests, claim.sizeBytes, claim.fileId)) !== sourceMd5
        : (fromUpload ? fromUpload.md5 : md5.digest()) !== sourceMd5)
    )
      throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
    if (now() - startedAt > budget - PART_MARGIN_MS) {
      await rpc('service_catalog_video_r2_yield', params);
      return { outcome: 'yielded', stage: 'finalizing', partsChecked: totalParts, totalParts };
    }
    const fullHashVerified = true;
    await deps.r2.promote(key, signal, staged.etag);
    const head = await deps.r2.publicHead(key, signal);
    if (
      head.sizeBytes !== claim.sizeBytes ||
      head.contentType !== CATALOG_VIDEO_MIME ||
      !head.nosniff ||
      !head.acceptRanges
    )
      throw new TeamFunctionError('VIDEO_R2_PUBLIC_UNREACHABLE', { retryable: true });
    const random = deps.random ?? Math.random;
    const probes = new Set<number>([0, Math.max(0, claim.sizeBytes - PROBE_BYTES)]);
    for (let i = 0; i < 2 && totalParts > 1; i += 1)
      probes.add(Math.floor(random() * (totalParts - 1) + 1) * claim.partBytes);
    for (const start of probes) {
      const end = Math.min(claim.sizeBytes, start + PROBE_BYTES) - 1;
      if (end < start) continue;
      const [ours, theirs] = await Promise.all([
        deps.r2.publicRange(key, start, end, signal),
        deps.r2.readStagingRange(key, start, end, signal, staged)
      ]);
      if (!sameBytes(ours, theirs)) throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
    }
    await rpc('service_catalog_video_r2_ready', {
      ...params,
      p_full_hash_verified: fullHashVerified,
      p_duration_ms: now() - startedAt
    });
    // A lost ready acknowledgement can mean either committed or not committed.
    // Retain the verified staging object until the database confirms readiness,
    // so a later verifying claim can reconcile without uploading the video again.
    await cleanStaging(deps, rpc, worker, signal, claim.copyId).catch(() => undefined);
    return { outcome: 'ready', fullHashVerified, parts: totalParts };
  } catch (error) {
    const { code, terminal } = failureCode(error, abort.signal.aborted);
    if (terminal && uploadId)
      await deps.r2
        .abortMultipart(key, uploadId, AbortSignal.timeout(5_000))
        .catch(() => undefined);
    await rpc('service_catalog_video_r2_release', {
      ...params,
      p_code: code,
      p_terminal: terminal
    }).catch(() => undefined);
    return { outcome: terminal ? 'failed' : 'retry', code };
  } finally {
    await lease.stop();
  }
}

/** Staging keys belong to one copy for their entire lifetime and are never reused.
 * This is generation-scoped cleanup, not an atomic conditional DELETE (R2 does
 * not document one). Public output is never touched by this obligation. */
async function cleanStaging(
  deps: CatalogVideoR2WorkerDeps,
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<unknown>,
  worker: string,
  signal: AbortSignal,
  copyId: string | null = null
): Promise<boolean> {
  const raw = await rpc('service_catalog_video_r2_claim_staging_cleanup', {
    p_worker: worker,
    p_copy: copyId
  });
  if (raw === null) return false;
  const cleanup = videoR2Object(raw);
  const params = { p_copy: videoR2Id(cleanup.copyId), p_fence: videoR2Integer(cleanup.fence) };
  const key = videoR2String(cleanup.objectKey, 64);
  try {
    const staged = await deps.r2.headStaging(key, signal);
    if (staged && staged.etag !== cleanup.etag)
      throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
    if (staged) await deps.r2.removeStaging(key, signal);
    await rpc('service_catalog_video_r2_finish_staging_cleanup', {
      ...params,
      p_success: true,
      p_code: null
    });
  } catch (error) {
    await rpc('service_catalog_video_r2_finish_staging_cleanup', {
      ...params,
      p_success: false,
      p_code: error instanceof TeamFunctionError ? error.code : 'VIDEO_R2_CLEANUP_PARTIAL'
    }).catch(() => undefined);
  }
  return true;
}

async function sweep(
  deps: CatalogVideoR2WorkerDeps,
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<unknown>,
  worker: string,
  signal: AbortSignal
): Promise<unknown> {
  const summary = { retired: 0, deleted: 0, purged: 0, feeds: 0, failed: 0 };
  for (let i = 0; i < 5 && !signal.aborted; i += 1) {
    if (!(await cleanStaging(deps, rpc, worker, signal))) break;
  }
  summary.retired = Number(await rpc('service_catalog_video_r2_retire_orphans', {})) || 0;
  for (let i = 0; i < 5 && !signal.aborted; i += 1) {
    const raw = await rpc('service_catalog_video_r2_claim_retire', { p_worker: worker });
    if (raw === null) break;
    const retire = videoR2Object(raw);
    const copyId = videoR2Id(retire.copyId);
    const fence = videoR2Integer(retire.fence);
    const key = videoR2String(retire.objectKey, 64);
    try {
      await deps.r2.removePublic(key, signal);
      await deps.r2.removeStaging(key, signal).catch(() => undefined);
      await rpc('service_catalog_video_r2_mark_deleted', {
        p_copy: copyId,
        p_worker: worker,
        p_fence: fence,
        p_success: true,
        p_code: null
      });
      summary.deleted += 1;
    } catch (error) {
      const code = error instanceof TeamFunctionError ? error.code : 'VIDEO_R2_CLEANUP_PARTIAL';
      await rpc('service_catalog_video_r2_mark_deleted', {
        p_copy: copyId,
        p_worker: worker,
        p_fence: fence,
        p_success: false,
        p_code: code
      }).catch(() => undefined);
      summary.failed += 1;
    }
  }
  for (let i = 0; i < 5 && !signal.aborted; i += 1) {
    const raw = await rpc('service_catalog_video_r2_claim_purge', { p_worker: worker });
    if (raw === null) break;
    const purge = videoR2Object(raw);
    const id = videoR2Id(purge.id);
    const fence = videoR2Integer(purge.fence);
    const key = videoR2String(purge.objectKey, 64);
    try {
      if (typeof purge.uploadId === 'string' && purge.uploadId.length > 0)
        await deps.r2.abortMultipart(key, purge.uploadId, signal);
      await deps.r2.removeStaging(key, signal);
      await deps.r2.removePublic(key, signal);
      await rpc('service_catalog_video_r2_mark_purged', {
        p_id: id,
        p_fence: fence,
        p_success: true,
        p_code: null
      });
      summary.purged += 1;
    } catch (error) {
      const code = error instanceof TeamFunctionError ? error.code : 'VIDEO_R2_CLEANUP_PARTIAL';
      await rpc('service_catalog_video_r2_mark_purged', {
        p_id: id,
        p_fence: fence,
        p_success: false,
        p_code: code
      }).catch(() => undefined);
      summary.failed += 1;
    }
  }
  // 057: the feeds of catalogs deleted for good (`private.catalog_feed_removals`).
  for (let i = 0; i < 5 && !signal.aborted; i += 1) {
    const raw = await rpc('service_catalog_feed_claim_removal', { p_worker: worker });
    if (raw === null) break;
    const removal = videoR2Object(raw);
    const feedId = videoR2String(removal.feedId, 32);
    if (!CATALOG_FEED_ID.test(feedId)) throw new TeamFunctionError('INVALID_RESPONSE');
    const fence = videoR2Integer(removal.fence);
    try {
      await deps.r2.removeFeed(catalogFeedKey(feedId), signal);
      await rpc('service_catalog_feed_finish_removal', {
        p_feed_id: feedId,
        p_fence: fence,
        p_success: true,
        p_code: null
      });
      summary.feeds += 1;
    } catch (error) {
      await rpc('service_catalog_feed_finish_removal', {
        p_feed_id: feedId,
        p_fence: fence,
        p_success: false,
        p_code: error instanceof TeamFunctionError ? error.code : 'VIDEO_R2_CLEANUP_PARTIAL'
      }).catch(() => undefined);
      summary.failed += 1;
    }
  }
  return summary;
}
