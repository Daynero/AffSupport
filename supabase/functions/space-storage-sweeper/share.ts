/**
 * The clean copies public links give (route `share`, 20270314100000). One file at a time: look at
 * its bytes, and only when there is metadata to remove store a copy at `d/<content>/9001/clean`.
 *
 * The database leases each file, holds the order and the pace, and decides at the end whether a
 * copy is still wanted. A large video is copied in parts: R2 copies the untouched ones by itself,
 * and only the changed ones pass through here, a limited number per call (the edge runtime has
 * 2 s of CPU); the upload is kept in the queue and the next call goes on with it.
 */
// @deno-types="../../../packages/shared/dist/media-metadata.d.ts"
import {
  applyMediaMetadataPatchesToWindow,
  mediaMetadataPatchesInWindow,
  type MediaMetadataPatch
} from '../../../packages/shared/dist/media-metadata.js';
// @deno-types="../../../packages/shared/dist/team/space-share-clean.d.ts"
import {
  planShare,
  type ShareVerdict
} from '../../../packages/shared/dist/team/space-share-clean.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import type { SpaceR2 } from '../_shared/r2-space.ts';

export type ShareCopyBucket = Pick<
  SpaceR2,
  | 'rangeGet'
  | 'head'
  | 'put'
  | 'createMultipart'
  | 'copyPart'
  | 'putPart'
  | 'listParts'
  | 'completeMultipart'
  | 'abortMultipart'
>;

export interface ShareCopyDeps {
  rpc(name: string, parameters: Record<string, unknown>): Promise<unknown>;
  space: ShareCopyBucket;
  /** No new part after this long, but for the first ones of a file whose reading took it all. */
  budgetMs?: number;
  now?: () => number;
}

export interface ShareCopySummary {
  /** Files with a verdict; `copied` of them needed a copy. */
  ready: number;
  copied: number;
  /** Large files whose rest is left to the next call. */
  continued: number;
  /** Closed, replaced or deleted while they were worked on. */
  dropped: number;
  failed: number;
}

const MiB = 1024 * 1024;
export const SHARE_PART_BYTES = 8 * MiB;
const MAX_PARTS = 10_000;
/** What passes through one call, in parts; the ones R2 copies by itself are not counted. */
export const SHARE_CHANGED_PARTS_PER_CALL = 24;
const PARALLEL_PARTS = 3;
const DEFAULT_BUDGET_MS = 50_000;
/** A new file is begun only in this part of the time: the rest is for finishing it. */
const NEW_FILE_SHARE = 0.4;
const ORIGINAL_KEY = /^t\/([0-9a-f-]{36})\/o\/([0-9a-f]{64})$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

interface Claim {
  objectId: string;
  claimId: string;
  key: string;
  cleanKey: string;
  bytes: number;
  contentType: string;
  uploadId: string | null;
}

function parseClaim(value: unknown): Claim {
  const claim = value as Record<string, unknown>;
  const bytes = Number(claim.bytes);
  const key = typeof claim.key === 'string' ? ORIGINAL_KEY.exec(claim.key) : null;
  if (
    typeof claim.objectId !== 'string' ||
    !UUID.test(claim.objectId) ||
    typeof claim.claimId !== 'string' ||
    !UUID.test(claim.claimId) ||
    !key ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    objectId: claim.objectId,
    claimId: claim.claimId,
    key: key[0],
    cleanKey: `t/${key[1]}/d/${key[2]}/9001/clean`,
    bytes,
    contentType:
      typeof claim.contentType === 'string' &&
      /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/u.test(claim.contentType)
        ? claim.contentType
        : 'application/octet-stream',
    uploadId: typeof claim.uploadId === 'string' && claim.uploadId ? claim.uploadId : null
  };
}

const codeOf = (error: unknown): string =>
  error instanceof TeamFunctionError ? error.code : 'STORAGE_UNAVAILABLE';

export async function runShareCopies(
  deps: ShareCopyDeps,
  signal: AbortSignal
): Promise<ShareCopySummary> {
  const now = deps.now ?? Date.now;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const started = now();
  const open = () => !signal.aborted && now() - started < budgetMs;
  const early = () => !signal.aborted && now() - started < budgetMs * NEW_FILE_SHARE;
  const summary: ShareCopySummary = { ready: 0, copied: 0, continued: 0, dropped: 0, failed: 0 };
  const budget = { changedParts: SHARE_CHANGED_PARTS_PER_CALL };
  while (early() && budget.changedParts > 0) {
    const row = await deps.rpc('service_claim_space_share_file', {});
    if (row === null || row === undefined) break;
    const claim = parseClaim(row);
    const finish = (verdict: ShareVerdict | null, bytes: number | null, error: string | null) =>
      deps.rpc('service_finish_space_share_file', {
        p_object: claim.objectId,
        p_claim: claim.claimId,
        p_verdict: verdict,
        p_bytes: bytes,
        p_error: error
      });
    try {
      const outcome = await prepare(deps, claim, open, budget, signal);
      if (outcome === 'dropped') summary.dropped += 1;
      else if (outcome === 'continued') summary.continued += 1;
      else if ((await finish(outcome.verdict, outcome.bytes, null)) === true) {
        summary.ready += 1;
        if (outcome.verdict === 'copy') summary.copied += 1;
      } else summary.dropped += 1;
    } catch (error) {
      summary.failed += 1;
      // The lease runs out by itself when this is lost too.
      await finish(null, null, codeOf(error)).catch(() => undefined);
    }
  }
  return summary;
}

type Outcome = 'dropped' | 'continued' | { verdict: ShareVerdict; bytes: number | null };

async function prepare(
  deps: ShareCopyDeps,
  claim: Claim,
  open: () => boolean,
  budget: { changedParts: number },
  signal: AbortSignal
): Promise<Outcome> {
  const { space } = deps;
  const read = async (offset: number, length: number): Promise<Uint8Array> => {
    // Whatever is read is also worked through: a picture costs the call as much as a part does.
    budget.changedParts -= length / SHARE_PART_BYTES;
    if (length <= SHARE_PART_BYTES)
      return space.rangeGet(claim.key, offset, offset + length - 1, signal);
    const out = new Uint8Array(length);
    for (let at = 0; at < length; at += SHARE_PART_BYTES)
      out.set(
        await space.rangeGet(
          claim.key,
          offset + at,
          offset + Math.min(length, at + SHARE_PART_BYTES) - 1,
          signal
        ),
        at
      );
    return out;
  };
  const plan = await planShare(read, claim.bytes);
  if (plan.verdict !== 'copy') return { verdict: plan.verdict, bytes: null };
  if ('bytes' in plan) {
    await space.put(claim.cleanKey, plan.bytes, claim.contentType, signal);
    return { verdict: 'copy', bytes: plan.bytes.length };
  }
  if (claim.bytes <= SHARE_PART_BYTES) {
    const clean = applyMediaMetadataPatchesToWindow(await read(0, claim.bytes), 0, plan.patches);
    await space.put(claim.cleanKey, clean, claim.contentType, signal);
    return { verdict: 'copy', bytes: claim.bytes };
  }
  return copyInParts(deps, claim, plan.patches, read, open, budget, signal);
}

async function copyInParts(
  deps: ShareCopyDeps,
  claim: Claim,
  patches: readonly MediaMetadataPatch[],
  read: (offset: number, length: number) => Promise<Uint8Array>,
  open: () => boolean,
  budget: { changedParts: number },
  signal: AbortSignal
): Promise<Outcome> {
  const { space } = deps;
  const whole: Outcome = { verdict: 'copy', bytes: claim.bytes };
  const stored = async () => (await space.head(claim.cleanKey, signal))?.bytes === claim.bytes;
  const progress = async (upload: string, more: boolean) =>
    (await deps.rpc('service_space_share_file_progress', {
      p_object: claim.objectId,
      p_claim: claim.claimId,
      p_upload: upload,
      p_more: more
    })) === true;
  const abort = (upload: string) =>
    space.abortMultipart(claim.cleanKey, upload, signal).catch(() => undefined);

  let partBytes = SHARE_PART_BYTES;
  while (claim.bytes / partBytes > MAX_PARTS) partBytes *= 2;
  const parts = Array.from({ length: Math.ceil(claim.bytes / partBytes) }, (_, index) => {
    const offset = index * partBytes;
    const bytes = Math.min(partBytes, claim.bytes - offset);
    return {
      partNumber: index + 1,
      offset,
      bytes,
      changed: mediaMetadataPatchesInWindow(offset, offset + bytes, patches).length > 0
    };
  });

  const etags = new Map<number, string>();
  let uploadId = claim.uploadId;
  if (uploadId !== null) {
    try {
      for (const part of await space.listParts(claim.cleanKey, uploadId, signal))
        if (parts[part.partNumber - 1]?.bytes === part.bytes) etags.set(part.partNumber, part.etag);
    } catch (error) {
      if (codeOf(error) !== 'NOT_FOUND') throw error;
      // Closed by a call whose answer was lost, or aborted by the bucket after a day.
      if (await stored()) return whole;
      uploadId = null;
    }
  }
  if (uploadId === null) {
    uploadId = await space.createMultipart(claim.cleanKey, claim.contentType, signal);
    if (!(await progress(uploadId, false))) {
      await abort(uploadId);
      return 'dropped';
    }
  }

  const upload = uploadId;
  const waiting = parts.filter(part => !etags.has(part.partNumber));
  let made = 0;
  let failure: unknown = null;
  const lane = async () => {
    // One part each whatever is left: a file that is slow to look through would never get anywhere.
    for (
      let first = true;
      failure === null && !signal.aborted && (first || open());
      first = false
    ) {
      // Past the budget of changed parts the ones R2 copies by itself still go.
      const index = waiting.findIndex(part => !part.changed || first || budget.changedParts > 0);
      if (index < 0) return;
      const [part] = waiting.splice(index, 1);
      try {
        etags.set(part!.partNumber, await onePart(part!));
        made += 1;
      } catch (error) {
        failure ??= error;
      }
    }
  };
  const onePart = async (part: (typeof parts)[number]): Promise<string> => {
    if (part.changed) {
      const bytes = await read(part.offset, part.bytes);
      const clean = applyMediaMetadataPatchesToWindow(bytes, part.offset, patches);
      return (await space.putPart(claim.cleanKey, upload, part.partNumber, clean, signal)).etag;
    }
    const copied = await space.copyPart(
      claim.cleanKey,
      upload,
      part.partNumber,
      { key: claim.key, offset: part.offset, bytes: part.bytes },
      signal
    );
    if (!copied) throw new TeamFunctionError('NOT_FOUND');
    return copied.etag;
  };
  await Promise.all(Array.from({ length: PARALLEL_PARTS }, lane));
  if (failure !== null) {
    // The original was deleted while it was being copied: nothing will go on with this upload.
    if (codeOf(failure) === 'NOT_FOUND') await abort(upload);
    throw failure;
  }

  if (etags.size < parts.length) {
    if (made === 0) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    if (await progress(upload, true)) return 'continued';
    await abort(upload);
    return 'dropped';
  }
  await space.completeMultipart(
    claim.cleanKey,
    upload,
    parts.map(part => ({ partNumber: part.partNumber, etag: etags.get(part.partNumber)! })),
    signal
  );
  if (!(await stored())) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
  return whole;
}
