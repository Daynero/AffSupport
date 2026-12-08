// @deno-types="../../../packages/shared/dist/team/catalog-video-r2.d.ts"
import {
  CATALOG_VIDEO_R2_LIMITS,
  isCatalogVideoR2PartVerification
} from '../../../packages/shared/dist/team/catalog-video-r2.js';
import {
  CATALOG_VIDEO_R2_STEPS_PER_ISOLATE_DEFAULT,
  createCatalogVideoR2Lane,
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
 * perf/r2-copy-permit (2026-12-08): steps side by side in one isolate. The runtime (per_worker)
 * hands every call to its one live isolate, and with one step per isolate the copies of a launch
 * waited for each other's steps (beta: 81-85 % of a copy's waiting). An upload step moves at most
 * 48 MiB (one 16 MiB part read and sent: ~0.17 s of CPU, six of them reached the 1 s soft limit),
 * so three at once add at most ~0.5 s past the soft limit, well inside the 2 s hard one. The
 * readback of a copy (verify) runs one at a time per isolate (VERIFY_LANE) until it is measured.
 */
/*
 * hotfix/1.8.1-r2-copy-parallel: the slot count comes from `CATALOG_VIDEOS_R2_STEPS_PER_ISOLATE`
 * (index.ts, 1-3, default 3), read when the isolate takes its first call, so it can be lowered by
 * setting the secret, without a new build.
 */
let permit: ReturnType<typeof createCatalogVideoR2Permit> | null = null;
const permitFor = (slots: number) => (permit ??= createCatalogVideoR2Permit(slots));
const VERIFY_LANE = createCatalogVideoR2Lane();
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
 * lease; a yielded one is taken again at once.
 */
const MOVE_BUDGET_BYTES = 48 * 1024 * 1024;
export function moveMeter(limitBytes = MOVE_BUDGET_BYTES) {
  let moved = 0;
  return {
    add(bytes: number) {
      moved += bytes;
    },
    /** Never before the first part: an invocation always moves its copy forward. */
    full(next: number) {
      return moved > 0 && moved + next > limitBytes;
    }
  };
}
/**
 * perf/r2-copy-soft-stop (2026-12-08): the runtime dispatches `beforeunload` when a worker reaches
 * its soft CPU limit; the hard limit follows 1 s of CPU later and kills whatever still runs, and a
 * killed copy waits out its 90 s lease. From then on a step takes no new part: the part in flight
 * finishes and the copy yields, so the next invocation (in a fresh worker) takes it at once.
 * Upload and readback stop alike; finalizing is a few requests and goes on.
 */
let softLimitReached = false;
try {
  (
    globalThis as { addEventListener?: (type: string, listener: () => void) => void }
  ).addEventListener?.('beforeunload', () => {
    softLimitReached = true;
  });
} catch {
  /* A runtime without the event keeps the byte budget alone. */
}
/** Stop taking new parts this far before the invocation deadline. */
const PART_MARGIN_MS = 12_000;
/** feat/r2-server-copy: bytes read to tell whether planned writes change a part, at most. */
const PATCH_CHECK_BYTES = 1024 * 1024;
/**
 * feat/r2-server-copy: once R2 refuses to copy a part (a token without read on the space bucket,
 * a copy it does not take), this isolate moves bytes again for a while instead of asking per part.
 */
const SERVER_COPY_PAUSE_MS = 10 * 60 * 1000;
const SERVER_COPY_PAUSE = { until: 0 };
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
  describe(
    contentId: string
  ): Promise<{ sizeBytes: number; proof: CatalogVideoSpaceProof; etag?: string }>;
  /** feat/r2-server-copy: the object's bucket and key, for a copy made inside R2. */
  copySource?(contentId: string): { bucket: string; key: string };
}

/** A staged part as the database holds it. A part copied inside R2 has no SHA-256. */
interface StagedPart {
  sizeBytes: number;
  sha256: string | null;
  etag: string;
  verifiedBy: 'provider_checksum' | 'readback' | 'server_copy';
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
  /** perf/r2-copy-soft-stop: the worker reached its soft CPU limit; tests only. */
  retiring?: () => boolean;
  /**
   * 079 US6: start the next claim as soon as this one is done. Without it the next
   * planned copy waited for the 30-second cron, so a launch with several new videos
   * got them one per half-minute (beta 2026-11-29: 3 MB copies ready after 20-50 s).
   */
  chainNext?: () => Promise<unknown>;
  /** Steps this isolate runs side by side (`catalogVideoR2StepsPerIsolate`); fixed at its first call. */
  stepsPerIsolate?: number;
  /**
   * feat/r2-server-copy: the space bucket and the catalog staging bucket are on one account under
   * one token (index.ts), so a part whose bytes need no cleaning is copied inside R2.
   */
  serverCopy?: boolean;
  /** When this isolate asks R2 to copy again after a refusal; tests pass their own. */
  serverCopyPause?: { until: number };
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
  parts: Map<number, StagedPart>;
}

function claimOf(raw: unknown): Claim {
  const value = videoR2Object(raw);
  const objectKey = videoR2String(value.objectKey, 64);
  if (!CATALOG_VIDEO_OBJECT_KEY.test(objectKey)) throw new TeamFunctionError('INVALID_RESPONSE');
  const parts = new Map<number, StagedPart>();
  if (!Array.isArray(value.parts)) throw new TeamFunctionError('INVALID_RESPONSE');
  for (const raw of value.parts) {
    const part = videoR2Object(raw);
    if (!isCatalogVideoR2PartVerification(part.verifiedBy))
      throw new TeamFunctionError('INVALID_RESPONSE');
    // A part copied inside R2 carries its MD5 in its ETag and no SHA-256.
    const copied = part.verifiedBy === 'server_copy';
    const sha256 = copied && part.sha256 === null ? null : videoR2String(part.sha256, 64);
    if (
      copied
        ? sha256 !== null || !/^"[0-9a-f]{32}"$/u.test(String(part.etag))
        : sha256 === null || !/^[0-9a-f]{64}$/u.test(sha256)
    )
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

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export async function runCatalogVideoR2Worker(deps: CatalogVideoR2WorkerDeps): Promise<unknown> {
  const release = permitFor(
    deps.stepsPerIsolate ?? CATALOG_VIDEO_R2_STEPS_PER_ISOLATE_DEFAULT
  ).acquire();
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
  const claim = claimOf(raw);
  const params = { p_copy: claim.copyId, p_worker: worker, p_fence: claim.fence };
  const work = moveMeter(deps.moveBudgetBytes);
  let leaveVerify: (() => void) | null = null;
  const retiring = deps.retiring ?? (() => softLimitReached);
  /** Whether this step takes no further part of `bytes` moved. */
  const stepDone = (bytes: number) =>
    now() - startedAt > budget - PART_MARGIN_MS || retiring() || work.full(bytes);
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
    /** What planning read, kept to tell which planned writes would change a byte. */
    const planned: { offset: number; bytes: Uint8Array }[] = [];
    const metadataPatches = async (): Promise<readonly MediaMetadataPatch[]> => {
      if (patches) return patches;
      const reader = await getDrive();
      const plan = await planIsoBmffMetadataPatchesRemote(
        claim.sizeBytes,
        async (offset, length) => {
          const bytes = await readRange(reader, claim, offset, offset + length - 1, signal);
          planned.push({ offset, bytes });
          return bytes;
        }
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
    let spaceEtag: string | null = null;
    if (claim.sourceKind === 'space') {
      if (claim.sourceVersion !== claim.fileId) throw new TeamFunctionError('SOURCE_CHANGED');
      const described = await (await getSpace()).describe(claim.fileId);
      if (described.sizeBytes !== claim.sizeBytes) throw new TeamFunctionError('SOURCE_CHANGED');
      spaceProof = described.proof;
      spaceEtag = described.etag ?? null;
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
    /*
     * feat/r2-server-copy: the parts that can be copied inside R2 — a multipart space source (its
     * parts are the copy's parts, proven by their MD5s) whose part needs no cleaning: every write
     * the 073 plan puts in it leaves its bytes as they are, as in a file Soty already cleaned. The
     * other parts move through here as before.
     */
    let copyable: Set<number> | null | undefined;
    const serverCopyParts = async (): Promise<Set<number> | null> => {
      if (copyable !== undefined) return copyable;
      copyable = null;
      const space = claim.sourceKind === 'space' ? await getSpace() : null;
      if (
        !deps.serverCopy ||
        (deps.serverCopyPause ?? SERVER_COPY_PAUSE).until > Date.now() ||
        !space?.copySource ||
        spaceProof?.mode !== 'parts' ||
        spaceEtag === null
      )
        return copyable;
      const changing = await changingPatches(await metadataPatches());
      if (changing === null) return copyable;
      const parts = new Set<number>();
      for (let n = 1; n <= totalParts; n += 1) {
        const start = (n - 1) * claim.partBytes;
        const end = Math.min(claim.sizeBytes, n * claim.partBytes);
        if (mediaMetadataPatchesInWindow(start, end, changing).length === 0) parts.add(n);
      }
      copyable = parts;
      return copyable;
    };
    /** The planned writes that change a byte, or null when that cannot be told cheaply. */
    const changingPatches = async (
      all: readonly MediaMetadataPatch[]
    ): Promise<MediaMetadataPatch[] | null> => {
      const out: MediaMetadataPatch[] = [];
      let fetched = 0;
      for (const patch of all) {
        const hit = planned.find(
          range =>
            range.offset <= patch.offset &&
            range.offset + range.bytes.byteLength >= patch.offset + patch.length
        );
        let current: Uint8Array;
        if (hit)
          current = hit.bytes.subarray(
            patch.offset - hit.offset,
            patch.offset - hit.offset + patch.length
          );
        else {
          // A write planning never read (a track's samples): read it when it is small.
          fetched += patch.length;
          if (fetched > PATCH_CHECK_BYTES) return null;
          current = await readRange(
            await getDrive(),
            claim,
            patch.offset,
            patch.offset + patch.length - 1,
            signal
          );
        }
        const unchanged = patch.data
          ? sameBytes(current, patch.data)
          : current.every(byte => byte === 0);
        if (!unchanged) out.push(patch);
      }
      return out;
    };
    if (claim.state !== 'verifying') {
      // An unknown completion from a previous attempt: the staging object exists already.
      const staged =
        claim.parts.size === totalParts ? await deps.r2.headStaging(key, signal) : null;
      if (!staged) {
        if (!uploadId) {
          uploadId = await deps.r2.createMultipart(key, signal);
          await rpc('service_catalog_video_r2_begin_upload', { ...params, p_upload_id: uploadId });
        }
        for (let n = 1; n <= totalParts; n += 1) {
          if (claim.parts.has(n)) continue;
          const inside = (await serverCopyParts())?.has(n) === true;
          // A part is read from the source and uploaded: its bytes move twice. A part copied
          // inside R2 moves none through here.
          if (stepDone(inside ? 0 : 2 * claim.partBytes)) {
            await rpc('service_catalog_video_r2_yield', params);
            return { outcome: 'yielded', partsDone: claim.parts.size, totalParts };
          }
          const start = (n - 1) * claim.partBytes;
          const end = Math.min(claim.sizeBytes, n * claim.partBytes) - 1;
          const partStarted = now();
          if (inside) {
            const source = (await getSpace()).copySource!(claim.fileId);
            const copied = await deps.r2.copyPartFrom(
              key,
              uploadId,
              n,
              { ...source, etag: spaceEtag!, start, end },
              signal
            );
            // A database before 20261231750000 refuses the copied part: the part is then sent
            // again with its bytes, which replaces it in the upload.
            const recorded =
              copied &&
              (await rpc('service_catalog_video_r2_part', {
                ...params,
                p_part: n,
                p_size: end - start + 1,
                p_sha256: null,
                p_etag: copied.etag,
                p_verified_by: 'server_copy',
                p_duration_ms: now() - partStarted
              }).then(
                () => true,
                (error: unknown) => {
                  if (error instanceof TeamFunctionError && error.code === 'INVALID_INPUT')
                    return false;
                  throw error;
                }
              ));
            if (copied && recorded) {
              claim.parts.set(n, {
                sizeBytes: end - start + 1,
                sha256: null,
                etag: copied.etag,
                verifiedBy: 'server_copy'
              });
              continue;
            }
            // Refused: this part, and the rest, move their bytes as before.
            (deps.serverCopyPause ?? SERVER_COPY_PAUSE).until = Date.now() + SERVER_COPY_PAUSE_MS;
            copyable = null;
            n -= 1;
            continue;
          }
          const bytes = applyMediaMetadataPatchesToWindow(
            await readRange(await getDrive(), claim, start, end, signal),
            start,
            await metadataPatches()
          );
          work.add(2 * bytes.byteLength);
          const sha256 = await sha256Hex(bytes);
          const uploaded = await deps.r2.uploadPart(key, uploadId, n, bytes, sha256, signal);
          const verifiedBy = uploaded.verifiedBy ?? 'readback';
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
    // perf/r2-copy-permit: one readback at a time in this isolate.
    leaveVerify = await VERIFY_LANE.enter();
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
    for (let n = checked + 1; n <= totalParts; n += 1) {
      const part = claim.parts.get(n);
      if (!part) throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
      const inside = part.verifiedBy === 'server_copy';
      if (stepDone(inside ? 0 : part.sizeBytes)) {
        await rpc('service_catalog_video_r2_yield', params);
        return { outcome: 'yielded', stage: 'verifying', partsChecked: n - 1, totalParts };
      }
      if (inside) {
        /*
         * feat/r2-server-copy: copied inside R2 from the space object, pinned by its ETag, with
         * no write planned in it: its bytes are the source part's, and its ETag is the MD5 R2
         * computed from them. Only a part-by-part proof can take that MD5 as it is.
         */
        const copiedMd5 = /^"([0-9a-f]{32})"$/u.exec(part.etag)?.[1];
        if (!byParts || !copiedMd5) throw new TeamFunctionError('VIDEO_R2_CHECKSUM_MISMATCH');
        partDigests.push(copiedMd5);
      } else {
        const bytes = await deps.r2.readStagingRange(
          key,
          offset,
          offset + part.sizeBytes - 1,
          signal,
          staged
        );
        work.add(bytes.byteLength);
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
      }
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
        : md5.digest() !== sourceMd5)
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
    leaveVerify?.();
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
