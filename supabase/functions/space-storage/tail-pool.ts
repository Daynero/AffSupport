/**
 * `/tail-pool/begin`, `/tail-pool/parts`, `/tail-pool/complete`, `/tail-pool/abort` (086, the
 * admin page's «Відео зашивки»): a platform administrator adds a video to Soty's shared tail pool.
 *
 * What `scripts/restitch-global-videos.mjs add` does, split between the page and this module:
 * the page makes the mezzanine (H.264, ≤1080, no sound, `moov` first) and uploads it in parts
 * straight to R2 on URLs signed here with each part's `Content-MD5`, exactly as a space upload
 * (`uploads.ts`), so no byte passes through the function. This module only signs, completes, and
 * then proves the stored object: the parts R2 lists must be the ones the size calls for, and the
 * head of the object must be an MP4 with an H.264 video in it (`inspectTailMp4`). The facts it
 * registers — duration, size, frame rate — are read from the stored file, never taken from the
 * page. A file that fails the check is deleted and refused.
 *
 * Every call first asks the database, as the caller, whether they operate the pool
 * (`admin_tail_pool('authorize')`, the image pool's `catalog_global_operator`); a refusal there
 * is PERMISSION_DENIED before the bucket is touched. Listing and retiring need no bytes and go
 * straight from the page to `admin_tail_pool`.
 */
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import {
  SPACE_STORAGE_LIMITS,
  spacePartBytes,
  spacePartCount,
  spacePartRange
} from '../../../packages/shared/dist/team/space-storage.js';
// @deno-types="../../../packages/shared/dist/team/tail-copies.d.ts"
import {
  parseRestitchTailCopies,
  parseTailCopyShapeKey,
  tailCopyKey,
  tailCopyTimescale,
  TAIL_COPY_MAX_COVER_SECONDS
} from '../../../packages/shared/dist/team/tail-copies.js';
// @deno-types="../../../packages/shared/dist/team/tail-pool.d.ts"
import {
  inspectTailCopyMp4,
  inspectTailMp4,
  tailPoolKey,
  tailPoolName,
  TAIL_POOL_LIMITS,
  TAIL_POOL_POSTER_PATTERN
} from '../../../packages/shared/dist/team/tail-pool.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import type { SpaceListedPart, SpaceSignedPart } from '../_shared/r2-space.ts';
import { isRecord } from '../_shared/validation.ts';
import type { Rpc } from './handler.ts';

export const TAIL_POOL_ROUTES = [
  '/tail-pool/begin',
  '/tail-pool/parts',
  '/tail-pool/complete',
  '/tail-pool/abort',
  '/tail-pool/copy-list',
  '/tail-pool/copy-source',
  '/tail-pool/copy-begin',
  '/tail-pool/copy-parts',
  '/tail-pool/copy-complete',
  '/tail-pool/copy-abort'
] as const;
export type TailPoolRoute = (typeof TAIL_POOL_ROUTES)[number];

/** The calls on the bucket this module makes; `TailPoolR2` accepts only `tail/v1/<id>` keys. */
export interface TailPoolBucket {
  createMultipart(key: string, contentType: string, signal: AbortSignal): Promise<string>;
  signPart(
    key: string,
    uploadId: string,
    partNumber: number,
    md5Hex: string
  ): Promise<SpaceSignedPart>;
  listParts(key: string, uploadId: string, signal: AbortSignal): Promise<SpaceListedPart[]>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: ReadonlyArray<{ partNumber: number; etag: string }>,
    signal: AbortSignal
  ): Promise<{ etag: string }>;
  abortMultipart(key: string, uploadId: string, signal: AbortSignal): Promise<void>;
  head(
    key: string,
    signal: AbortSignal
  ): Promise<{ bytes: number; etag: string; contentType: string | null } | null>;
  rangeGetTail(key: string, start: number, end: number, signal: AbortSignal): Promise<Uint8Array>;
  deleteTail(key: string, signal: AbortSignal): Promise<void>;
}

export interface TailPoolDeps {
  /** `admin_tail_pool('authorize')` as the caller: throws PERMISSION_DENIED for anyone else. */
  authorize: () => Promise<void>;
  /** The service role's rpc: `admin_restitch_global_videos('add', …)`. */
  rpc: Rpc;
  bucket: TailPoolBucket | null;
  signal: AbortSignal;
  newId?: () => string;
  /** The caller, recorded as the maker of a copy. */
  actorId?: string;
  /** A read ticket for one pool video: the administrator's agent reads it as any agent does. */
  sourceGrant?: (videoId: string) => Promise<Record<string, unknown>>;
  /** The public `/agent/tail` address the ticket is traded at. */
  tailUrl?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const MD5 = /^[0-9a-f]{32}$/u;

function refuse(reason?: string): never {
  throw new TeamFunctionError('INVALID_INPUT', {
    retryable: false,
    ...(reason ? { details: { reason } } : {})
  });
}

function size(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) refuse();
  if (value > TAIL_POOL_LIMITS.maxBytes) throw new TeamFunctionError('TOO_LARGE');
  return value;
}

function upload(body: Record<string, unknown>): { videoId: string; uploadId: string; key: string } {
  const { videoId, uploadId } = body;
  if (typeof videoId !== 'string' || !UUID.test(videoId)) refuse();
  if (typeof uploadId !== 'string' || uploadId.length < 1 || uploadId.length > 1024) refuse();
  return { videoId, uploadId, key: tailPoolKey(videoId) };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function tailPoolRoute(
  route: TailPoolRoute,
  body: unknown,
  deps: TailPoolDeps
): Promise<Record<string, unknown>> {
  if (!isRecord(body)) refuse();
  await deps.authorize();
  if (route.startsWith('/tail-pool/copy-')) return await copyRoute(route, body, deps);
  const bucket = deps.bucket;
  if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');

  if (route === '/tail-pool/begin') {
    const total = size(body.sizeBytes);
    const videoId = deps.newId?.() ?? crypto.randomUUID();
    const uploadId = await bucket.createMultipart(tailPoolKey(videoId), 'video/mp4', deps.signal);
    return {
      videoId,
      uploadId,
      partBytes: spacePartBytes(total),
      partCount: spacePartCount(total)
    };
  }

  if (route === '/tail-pool/parts') {
    const { uploadId, key } = upload(body);
    const total = size(body.sizeBytes);
    const parts = body.parts;
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > TAIL_POOL_LIMITS.partUrlBatch)
      refuse();
    const count = spacePartCount(total);
    const signed: SpaceSignedPart[] = [];
    for (const part of parts) {
      if (!isRecord(part)) refuse();
      const { partNumber, md5 } = part;
      if (
        typeof partNumber !== 'number' ||
        !Number.isSafeInteger(partNumber) ||
        partNumber < 1 ||
        partNumber > count ||
        typeof md5 !== 'string' ||
        !MD5.test(md5)
      )
        refuse();
      signed.push(await bucket.signPart(key, uploadId, partNumber, md5));
    }
    return { parts: signed };
  }

  if (route === '/tail-pool/abort') {
    const { uploadId, key } = upload(body);
    await bucket.abortMultipart(key, uploadId, deps.signal);
    return { aborted: true };
  }

  // /tail-pool/complete
  const { videoId, uploadId, key } = upload(body);
  const total = size(body.sizeBytes);
  const name = tailPoolName(typeof body.name === 'string' ? body.name : '');
  const poster =
    typeof body.poster === 'string' &&
    body.poster.length <= TAIL_POOL_LIMITS.maxPosterLength &&
    TAIL_POOL_POSTER_PATTERN.test(body.poster)
      ? body.poster
      : null;

  let listed: SpaceListedPart[] | null;
  try {
    listed = await bucket.listParts(key, uploadId, deps.signal);
  } catch (error) {
    // NoSuchUpload: a completion whose answer was lost. The object then says whether it was.
    if (!(error instanceof TeamFunctionError) || error.code !== 'NOT_FOUND') throw error;
    listed = null;
  }
  if (listed) {
    const count = spacePartCount(total);
    if (
      listed.length !== count ||
      listed.some(
        (part, index) =>
          part.partNumber !== index + 1 || part.bytes !== spacePartRange(total, index + 1).bytes
      )
    )
      throw new TeamFunctionError('WRONG_STATE', {
        retryable: false,
        details: { uploaded: listed.length, expected: count }
      });
    await bucket.completeMultipart(key, uploadId, listed, deps.signal);
  }
  const stored = await bucket.head(key, deps.signal);
  if (!stored) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  if (stored.bytes !== total) {
    await bucket.deleteTail(key, deps.signal);
    refuse('SIZE_MISMATCH');
  }

  const head = await bucket.rangeGetTail(
    key,
    0,
    Math.min(total, TAIL_POOL_LIMITS.headBytes, SPACE_STORAGE_LIMITS.maxObjectBytes) - 1,
    deps.signal
  );
  const inspected = inspectTailMp4(head);
  if (!inspected.ok) {
    await bucket.deleteTail(key, deps.signal);
    throw new TeamFunctionError('UNSUPPORTED_MEDIA', {
      retryable: false,
      details: { reason: inspected.problem }
    });
  }
  const { facts } = inspected;
  // The pool's content id is the agent's cache key: R2's own ETag of the completed object, so a
  // retry after a lost answer registers the same id, and nothing the page said goes into it.
  const checksum = await sha256Hex(`soty-tail-pool/1\n${total}\n${stored.etag}`);
  await deps.rpc('admin_restitch_global_videos', {
    p_action: 'add',
    p_payload: {
      id: videoId,
      durationSeconds: facts.durationSeconds,
      width: facts.width,
      height: facts.height,
      frameRate: facts.frameRate,
      sizeBytes: total,
      checksum,
      name,
      ...(poster ? { poster } : {})
    }
  });
  return {
    video: {
      id: videoId,
      name,
      poster,
      durationSeconds: facts.durationSeconds,
      width: facts.width,
      height: facts.height,
      sizeBytes: total,
      issuedCount: 0,
      addedAt: new Date().toISOString()
    }
  };
}

// Ready copies (19.12) ---------------------------------------------------------------------------
//
// Only the administrator's agent uploads a copy: it lists what the pool lacks (`copy-list`), reads
// the pool video with a ticket like any agent (`copy-source`), encodes the copy with the same
// recipe every agent uses, and uploads it in parts on URLs signed here (`copy-begin`,
// `copy-parts`). `copy-complete` proves the stored object before any agent is handed it: one
// H.264 picture track of the shape's size and bit depth, as many frames as were declared, evenly
// spaced, none reordered. A file that fails is deleted and refused.

const SHA256 = /^[0-9a-f]{64}$/u;
/** A copy is capped at 280 kbit/s (TAIL_VIDEO_MAXRATE_KBPS); a quarter more plus 2 MB is not a copy. */
const COPY_MAX_BITS_PER_SECOND = 280_000 * 1.25;
const COPY_SLACK_BYTES = 2 * 1000 * 1000;

function uuidOf(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) refuse();
  return value;
}

function positive(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max)
    refuse();
  return value;
}

async function copyRoute(
  route: TailPoolRoute,
  body: Record<string, unknown>,
  deps: TailPoolDeps
): Promise<Record<string, unknown>> {
  if (route === '/tail-pool/copy-list') {
    const [videos, copies] = await Promise.all([
      deps.rpc('admin_restitch_global_videos', { p_action: 'list', p_payload: {} }),
      deps.rpc('admin_restitch_tail_copies', { p_action: 'list', p_payload: {} })
    ]);
    const ready = (Array.isArray(videos) ? videos : []).filter(
      video => isRecord(video) && video.state === 'ready'
    );
    return {
      videos: ready.map(video => ({
        id: video.id,
        durationSeconds: video.durationSeconds,
        width: video.width,
        height: video.height
      })),
      ...(isRecord(copies) ? copies : {})
    };
  }

  if (route === '/tail-pool/copy-source') {
    const videoId = uuidOf(body.videoId);
    if (!deps.sourceGrant || !deps.tailUrl) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const videos = await deps.rpc('admin_restitch_global_videos', {
      p_action: 'list',
      p_payload: {}
    });
    const video = (Array.isArray(videos) ? videos : []).find(
      entry => isRecord(entry) && entry.id === videoId && entry.state === 'ready'
    );
    if (!isRecord(video)) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
    const grant = await deps.sourceGrant(videoId);
    return {
      video: {
        source: 'global',
        id: videoId,
        contentId: video.checksum,
        sizeBytes: video.sizeBytes,
        durationSeconds: video.durationSeconds,
        transfer: { transferUrl: deps.tailUrl, grant },
        copies: []
      }
    };
  }

  const bucket = deps.bucket;
  if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');

  if (route === '/tail-pool/copy-begin') {
    const videoId = uuidOf(body.videoId);
    const shape = parseTailCopyShapeKey(body.shapeKey);
    if (!shape) refuse('SHAPE_INVALID');
    const kind = body.kind === 'base' || body.kind === 'demand' ? body.kind : refuse();
    const coverMs = positive(body.coverMs, TAIL_COPY_MAX_COVER_SECONDS * 1000 + 1000);
    const frames = positive(body.frames);
    const total = size(body.sizeBytes);
    if (total > (coverMs / 1000) * (COPY_MAX_BITS_PER_SECOND / 8) + COPY_SLACK_BYTES)
      throw new TeamFunctionError('TOO_LARGE');
    // The frames a cover of this length holds at this rate: never more, and at most a second
    // fewer (a picture track may end a little before the length the pool recorded).
    const expected = Math.round(((coverMs / 1000) * shape.fpsNum) / shape.fpsDen);
    const second = Math.ceil(shape.fpsNum / shape.fpsDen);
    if (frames > expected + 2 || frames < expected - second) refuse('FRAMES_MISMATCH');
    if (typeof body.sha256 !== 'string' || !SHA256.test(body.sha256)) refuse();
    const copyId = deps.newId?.() ?? crypto.randomUUID();
    const begun = await deps.rpc('admin_restitch_tail_copies', {
      p_action: 'begin',
      p_payload: {
        id: copyId,
        videoId,
        shapeKey: body.shapeKey,
        kind,
        coverMs,
        frames,
        sizeBytes: total,
        sha256: body.sha256,
        madeBy: deps.actorId ?? ''
      }
    });
    // Copies the database retired (evicted, older recipe, retired video): their bytes go now.
    const doomed = isRecord(begun) && Array.isArray(begun.delete) ? begun.delete : [];
    for (const key of doomed)
      if (typeof key === 'string') await bucket.deleteTail(key, deps.signal).catch(() => undefined);
    const uploadId = await bucket.createMultipart(
      tailCopyKey(videoId, copyId),
      'video/mp4',
      deps.signal
    );
    return {
      copyId,
      uploadId,
      partBytes: spacePartBytes(total),
      partCount: spacePartCount(total)
    };
  }

  const videoId = uuidOf(body.videoId);
  const copyId = uuidOf(body.copyId);
  const key = tailCopyKey(videoId, copyId);
  if (typeof body.uploadId !== 'string' || body.uploadId.length < 1 || body.uploadId.length > 1024)
    refuse();
  const uploadId = body.uploadId;

  if (route === '/tail-pool/copy-abort') {
    await bucket.abortMultipart(key, uploadId, deps.signal).catch(() => undefined);
    await deps.rpc('admin_restitch_tail_copies', { p_action: 'abort', p_payload: { id: copyId } });
    return { aborted: true };
  }

  const total = size(body.sizeBytes);
  if (route === '/tail-pool/copy-parts') {
    const parts = body.parts;
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > TAIL_POOL_LIMITS.partUrlBatch)
      refuse();
    const count = spacePartCount(total);
    const signed: SpaceSignedPart[] = [];
    for (const part of parts) {
      if (!isRecord(part)) refuse();
      const { partNumber, md5 } = part;
      if (
        typeof partNumber !== 'number' ||
        !Number.isSafeInteger(partNumber) ||
        partNumber < 1 ||
        partNumber > count ||
        typeof md5 !== 'string' ||
        !MD5.test(md5)
      )
        refuse();
      signed.push(await bucket.signPart(key, uploadId, partNumber, md5));
    }
    return { parts: signed };
  }

  // /tail-pool/copy-complete
  const row = await deps.rpc('admin_restitch_tail_copies', {
    p_action: 'get',
    p_payload: { id: copyId }
  });
  if (!isRecord(row) || row.videoId !== videoId || row.sizeBytes !== total)
    throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  if (row.state === 'ready') return { copy: copyView(row) };
  if (row.state !== 'uploading') throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  const shape = parseTailCopyShapeKey(row.shapeKey);
  if (!shape) refuse('SHAPE_INVALID');

  let listed: SpaceListedPart[] | null;
  try {
    listed = await bucket.listParts(key, uploadId, deps.signal);
  } catch (error) {
    if (!(error instanceof TeamFunctionError) || error.code !== 'NOT_FOUND') throw error;
    listed = null;
  }
  if (listed) {
    const count = spacePartCount(total);
    if (
      listed.length !== count ||
      listed.some(
        (part, index) =>
          part.partNumber !== index + 1 || part.bytes !== spacePartRange(total, index + 1).bytes
      )
    )
      throw new TeamFunctionError('WRONG_STATE', {
        retryable: false,
        details: { uploaded: listed.length, expected: count }
      });
    await bucket.completeMultipart(key, uploadId, listed, deps.signal);
  }
  const stored = await bucket.head(key, deps.signal);
  if (!stored) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  const reject = async (reason: string): Promise<never> => {
    await bucket.deleteTail(key, deps.signal).catch(() => undefined);
    await deps
      .rpc('admin_restitch_tail_copies', { p_action: 'abort', p_payload: { id: copyId } })
      .catch(() => undefined);
    throw new TeamFunctionError('UNSUPPORTED_MEDIA', { retryable: false, details: { reason } });
  };
  if (stored.bytes !== total) return reject('SIZE_MISMATCH');
  const head = await bucket.rangeGetTail(
    key,
    0,
    Math.min(total, TAIL_POOL_LIMITS.headBytes, SPACE_STORAGE_LIMITS.maxObjectBytes) - 1,
    deps.signal
  );
  const inspected = inspectTailCopyMp4(head);
  if (!inspected.ok) return reject(inspected.problem);
  const facts = inspected.facts;
  const timescale = tailCopyTimescale(shape);
  if (facts.tracks !== 1) return reject('TRACKS');
  if (facts.width !== shape.width || facts.height !== shape.height) return reject('SIZE');
  if (facts.bitDepth !== shape.bitDepth) return reject('BIT_DEPTH');
  if (facts.frames !== row.frames) return reject('FRAMES');
  if (facts.reordered) return reject('REORDERED');
  if (
    facts.frameDelta === null ||
    facts.frameDelta * shape.fpsNum !== facts.timescale * shape.fpsDen ||
    facts.timescale !== timescale
  )
    return reject('FRAME_RATE');
  await deps.rpc('admin_restitch_tail_copies', { p_action: 'ready', p_payload: { id: copyId } });
  return { copy: copyView({ ...row, state: 'ready' }) };
}

function copyView(row: Record<string, unknown>) {
  return {
    ...(parseRestitchTailCopies([row])[0] ?? {}),
    videoId: row.videoId,
    kind: row.kind,
    state: row.state
  };
}
