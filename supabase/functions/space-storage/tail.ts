/**
 * The video tail of a re-stitched video (086): the candidates a claim carries and the route that
 * reads Soty's shared pool.
 *
 * A re-stitched video may end with a clip cut from a video, not a held picture. A claim of an
 * agent that said `tailVideo` (RESTITCH_TAIL_VIDEO_CAPABILITY), for a variation whose settings say
 * `endKind: 'video'`, carries up to nine candidates in `options.tailVideos`:
 *
 * - up to six of the space's own (the end pool's videos): a `download_range` ticket each, traded
 *   at `/agent/source` like a picture, read from the files host like any file of the space;
 * - up to three of Soty's shared pool: a `tail_range` ticket each, read at `/agent/tail`. Those
 *   videos sit in the space bucket under `tail/v1/<id>`, outside every `t/<team>/` prefix, so no
 *   member's read grant opens them and no space's sweeper or quota sees them; the function reads
 *   them for the agent.
 *
 * Anything that goes wrong here leaves candidates out and is counted, never fails the claim: the
 * agent then makes the picture tail, as an agent that never asked would.
 */
// @deno-types="../../../packages/shared/dist/team/contract.d.ts"
import {
  OPERATION_GRANT_TTL_SECONDS,
  RANGE_REQUEST_MAX_BYTES
} from '../../../packages/shared/dist/team/contract.js';
// @deno-types="../../../packages/shared/dist/team/restitch.d.ts"
import { RESTITCH_TAIL_VIDEO_MAX_CANDIDATES } from '../../../packages/shared/dist/team/restitch.js';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import { isSpaceContentId, isSpaceUuid } from '../../../packages/shared/dist/team/space-storage.js';
// @deno-types="../../../packages/shared/dist/team/tail-copies.d.ts"
import {
  parseRestitchTailCopies,
  TAIL_COPY_SHAPE_KEY_PATTERN,
  type RestitchTailCopy
} from '../../../packages/shared/dist/team/tail-copies.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { call } from './catalog-variants.ts';
import { issueAgentDownloadGrant, randomTicket, ticketHash, type ProcessDeps } from './process.ts';

/**
 * Reads one ticket may make. ffmpeg opens a file with a handful of range requests and reads a
 * long clip in blocks of a few MiB; a ticket lives as long as a run's, so the budget is generous
 * and the clock (OPERATION_GRANT_TTL_SECONDS) is what ends it.
 */
export const TAIL_TICKET_USES = 4096;
/** The purpose a shared-pool grant carries; the agent reads `/agent/tail` with it. */
export const TAIL_GRANT_PURPOSE = 'tail_range';

/** The most of the space's own and of the shared pool one claim carries (6 + 3). */
const OWN_LIMIT = 6;
const GLOBAL_LIMIT = RESTITCH_TAIL_VIDEO_MAX_CANDIDATES - OWN_LIMIT;

export interface TailDeps extends ProcessDeps {
  actorId: string;
  /** The public `space-storage/agent/source` address an own video's ticket is traded at. */
  sourceUrl: string;
  /** The public `space-storage/agent/tail` address; without it the shared pool is left out. */
  tailUrl?: string;
}

export interface TailVideoCandidate {
  source: 'space' | 'global';
  id: string;
  contentId: string;
  sizeBytes: number;
  durationSeconds: number | null;
  transfer: {
    transferUrl: string;
    grant: {
      ticket: string;
      purpose: string;
      expiresAt: string;
      maxRangeBytes: number;
      maxUses: number;
    };
  };
  /** A shared video's ready copies (19.12): the same ticket reads them. */
  copies?: RestitchTailCopy[];
}

export interface TailDraw {
  videos: TailVideoCandidate[];
  /** What was left out: a draw or a ticket that failed. Counted, never raised. */
  failures: number;
}

/** A ticket to read one shared video; `teamId` is null for the compressor, which has no space. */
export async function issueTailTicket(
  deps: Pick<TailDeps, 'rpc' | 'actorId' | 'ticket'>,
  teamId: string | null,
  videoId: string
) {
  const ticket = (deps.ticket ?? randomTicket)();
  const expiresAt = new Date(Date.now() + OPERATION_GRANT_TTL_SECONDS * 1000).toISOString();
  await call(deps as ProcessDeps, 'service_issue_restitch_tail_ticket', {
    p_actor: deps.actorId,
    p_team: teamId,
    p_video: videoId,
    p_token_hash: await ticketHash(ticket),
    p_expires_at: expiresAt,
    p_max_uses: TAIL_TICKET_USES,
    p_max_range_bytes: RANGE_REQUEST_MAX_BYTES
  });
  return {
    ticket,
    purpose: TAIL_GRANT_PURPOSE,
    expiresAt,
    maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
    maxUses: TAIL_TICKET_USES
  };
}

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Whose files a draw is of: the person a set of variations, or a catalog, is made for; without it,
 * whoever's computer does the work.
 */
export type DrawnFor = { set: string } | { catalog: string };

/** The space a drawn file lies in: the head's, for one of the team's (20270424120000). */
export const spaceOf = (entry: Record<string, unknown>, teamId: string): string =>
  isSpaceUuid(entry.teamId) ? entry.teamId : teamId;

/**
 * The candidates of one claim: the person's own files first, then Soty's pool, each with a ticket.
 * An exception never leaves here: what could not be drawn or granted is counted in `failures`.
 */
export async function drawTailVideos(
  deps: TailDeps,
  teamId: string,
  from?: DrawnFor
): Promise<TailDraw> {
  const videos: TailVideoCandidate[] = [];
  let failures = 0;
  let drawn: unknown;
  try {
    const draw = { p_team: teamId, p_exclude: [] };
    drawn = !from
      ? await call(deps, 'service_draw_restitch_tail_videos', { ...draw, p_actor: deps.actorId })
      : 'set' in from
        ? await call(deps, 'service_draw_space_variant_tails', { ...draw, p_set: from.set })
        : await call(deps, 'service_draw_catalog_tails', { ...draw, p_catalog: from.catalog });
  } catch {
    return { videos, failures: 1 };
  }
  if (!isRecord(drawn)) return { videos, failures: 1 };
  const own = Array.isArray(drawn.own) ? drawn.own : [];
  for (const entry of own.slice(0, OWN_LIMIT)) {
    const size = isRecord(entry) ? finiteNumber(entry.sizeBytes) : null;
    if (
      !isRecord(entry) ||
      !isSpaceUuid(entry.materialId) ||
      !isSpaceContentId(entry.contentId) ||
      size === null ||
      size <= 0
    ) {
      failures++;
      continue;
    }
    try {
      const granted = await issueAgentDownloadGrant(
        { teamId: spaceOf(entry, teamId), materialId: entry.materialId },
        deps
      );
      videos.push({
        source: 'space',
        id: entry.materialId,
        contentId: entry.contentId,
        sizeBytes: size,
        durationSeconds: null,
        transfer: { transferUrl: deps.sourceUrl, grant: granted.grant }
      });
    } catch {
      failures++;
    }
  }
  const shared = Array.isArray(drawn.global) ? drawn.global : [];
  if (deps.tailUrl) {
    for (const entry of shared.slice(0, GLOBAL_LIMIT)) {
      const size = isRecord(entry) ? finiteNumber(entry.sizeBytes) : null;
      if (
        !isRecord(entry) ||
        !isSpaceUuid(entry.videoId) ||
        !isSpaceContentId(entry.contentId) ||
        size === null ||
        size <= 0
      ) {
        failures++;
        continue;
      }
      const duration = finiteNumber(entry.durationSeconds);
      try {
        const grant = await issueTailTicket(deps, teamId, entry.videoId);
        videos.push({
          source: 'global',
          id: entry.videoId,
          contentId: entry.contentId,
          sizeBytes: size,
          durationSeconds: duration !== null && duration > 0 ? duration : null,
          transfer: { transferUrl: deps.tailUrl, grant },
          copies: parseRestitchTailCopies(entry.copies)
        });
      } catch {
        failures++;
      }
    }
  }
  return { videos, failures };
}

// /agent/tail ---------------------------------------------------------------------------------
//
// The protocol is `/agent/source`'s. The agent POSTs its ticket and gets an address back
// ({ url, bytes, contentId, expiresAt }); it reads ranges from that address and, on a 401, trades
// the ticket again. The one difference is where the bytes sit: no member's read grant opens
// `tail/v1/<id>`, so the address is this route itself, read with `GET` and a `Range` header, and
// the function reads the bucket for the agent. Every call spends one use of the ticket (the
// budget is TAIL_TICKET_USES, the clock is OPERATION_GRANT_TTL_SECONDS).

/** A ticket, as `/agent/source` takes it: 16 to 128 URL-safe characters. */
const TICKET = /^[A-Za-z0-9_-]{16,128}$/u;
/** The most one answer carries: R2's own cap for a server read (`SpaceR2.rangeGet`). */
export const TAIL_RANGE_LIMIT_BYTES = 16 * 1024 * 1024;

export interface TailBucket {
  rangeGetTail(key: string, start: number, end: number, signal: AbortSignal): Promise<Uint8Array>;
}

export interface TailRead {
  bytes: Uint8Array;
  start: number;
  end: number;
  total: number;
}

const refuse = (code: ConstructorParameters<typeof TeamFunctionError>[0]): never => {
  throw new TeamFunctionError(code, { retryable: false });
};

interface TakenTicket {
  objectKey: string;
  sizeBytes: number;
  maxRangeBytes: number;
  contentId: string;
  expiresAt: string;
}

/**
 * Spends one use of a ticket. `EXPIRED` when the clock or the budget ran out, `NOT_FOUND` for a
 * ticket the database never issued or a video that was retired.
 */
async function takeTicket(
  rpc: ProcessDeps['rpc'],
  ticket: unknown,
  copy: { id: string; count: boolean } | null = null
): Promise<TakenTicket> {
  if (typeof ticket !== 'string' || !TICKET.test(ticket)) return refuse('INVALID_INPUT');
  const taken = copy
    ? await call({ rpc } as ProcessDeps, 'service_take_restitch_tail_copy_ticket', {
        p_token_hash: await ticketHash(ticket),
        p_copy: copy.id,
        p_count: copy.count
      })
    : await call({ rpc } as ProcessDeps, 'service_take_restitch_tail_ticket', {
        p_token_hash: await ticketHash(ticket)
      });
  const size = isRecord(taken) ? finiteNumber(taken.sizeBytes) : null;
  const limit = isRecord(taken) ? finiteNumber(taken.maxRangeBytes) : null;
  if (
    !isRecord(taken) ||
    typeof taken.objectKey !== 'string' ||
    typeof taken.contentId !== 'string' ||
    typeof taken.expiresAt !== 'string' ||
    size === null ||
    size < 1 ||
    limit === null ||
    limit < 1
  )
    return refuse('INVALID_RESPONSE');
  return {
    objectKey: taken.objectKey,
    sizeBytes: size,
    maxRangeBytes: limit,
    contentId: taken.contentId,
    expiresAt: taken.expiresAt
  };
}

/** A copy named by the agent: one of the ticket's video's copies, or nothing. */
function copyOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isSpaceUuid(value)) return refuse('INVALID_INPUT');
  return value;
}

/**
 * `POST /agent/tail`: trades a ticket for the address its video is read at, as
 * `/agent/source` does. With `copy`, the address reads that copy of the video instead (19.12);
 * that trade counts as one take of the copy.
 */
export async function agentTail(
  body: unknown,
  deps: { rpc: ProcessDeps['rpc'] },
  tailUrl: string
): Promise<{ url: string; bytes: number; contentId: string; expiresAt: string }> {
  if (!isRecord(body)) return refuse('INVALID_INPUT');
  if (body.purpose !== undefined && body.purpose !== TAIL_GRANT_PURPOSE)
    return refuse('INVALID_INPUT');
  const copy = copyOf(body.copy);
  const taken = await takeTicket(deps.rpc, body.ticket, copy ? { id: copy, count: true } : null);
  const url = new URL(tailUrl);
  url.searchParams.set('ticket', body.ticket as string);
  if (copy) url.searchParams.set('copy', copy);
  return {
    url: url.toString(),
    bytes: taken.sizeBytes,
    contentId: taken.contentId,
    expiresAt: taken.expiresAt
  };
}

/** `bytes=a-b` (or `bytes=a-`, which asks for as much as one answer carries). */
function parseRange(value: string | null): { start: number; end: number | null } {
  const match = /^bytes=(\d{1,15})-(\d{0,15})$/u.exec(value ?? '');
  if (!match) return refuse('INVALID_INPUT');
  const start = Number(match[1]);
  const end = match[2] === '' ? null : Number(match[2]);
  if (end !== null && end < start) return refuse('INVALID_INPUT');
  return { start, end };
}

/**
 * `GET /agent/tail?ticket=…` with a `Range`: one range of a shared video. One use of the ticket a
 * request. An open range is cut at what one answer carries and at the ticket's own limit; a range
 * asked past either limit is refused, as the files host refuses one past a grant's
 * `maxRangeBytes`.
 */
export async function readTailRange(
  input: { ticket: unknown; range: string | null; copy?: unknown },
  deps: { rpc: ProcessDeps['rpc']; bucket: TailBucket; signal: AbortSignal }
): Promise<TailRead> {
  // The range is judged before the ticket is spent: a request that cannot be answered costs nothing.
  const asked = parseRange(input.range);
  const copy = copyOf(input.copy);
  const taken = await takeTicket(deps.rpc, input.ticket, copy ? { id: copy, count: false } : null);
  if (asked.start >= taken.sizeBytes) return refuse('INVALID_INPUT');
  const cap = Math.min(taken.maxRangeBytes, TAIL_RANGE_LIMIT_BYTES);
  const end = Math.min(asked.end ?? asked.start + cap - 1, taken.sizeBytes - 1);
  if (end - asked.start + 1 > cap) return refuse('INVALID_INPUT');
  const bytes = await deps.bucket.rangeGetTail(taken.objectKey, asked.start, end, deps.signal);
  return { bytes, start: asked.start, end, total: taken.sizeBytes };
}

/** The answer of the read: a 206 with the range's bytes, as the files host answers one. */
export function tailRangeResponse(read: TailRead, headers: Record<string, string> = {}): Response {
  return new Response(read.bytes as Uint8Array<ArrayBuffer>, {
    status: 206,
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'content-range': `bytes ${read.start}-${read.end}/${read.total}`,
      'content-length': String(read.bytes.byteLength),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store'
    }
  });
}

// /agent/tail-global --------------------------------------------------------------------------

/**
 * One random video of the shared pool with a ticket, for the compressor (no space, no claim). Null
 * when the pool has no ready video or nothing could be granted.
 */
export async function drawGlobalTailVideo(
  deps: Pick<TailDeps, 'rpc' | 'actorId' | 'ticket'> & { tailUrl: string }
): Promise<{ video: TailVideoCandidate | null }> {
  let drawn: unknown;
  try {
    drawn = await call(
      deps as unknown as ProcessDeps,
      'service_draw_global_restitch_tail_video',
      {}
    );
  } catch {
    return { video: null };
  }
  const entry = isRecord(drawn) ? drawn : null;
  const size = entry ? finiteNumber(entry.sizeBytes) : null;
  if (
    !entry ||
    !isSpaceUuid(entry.videoId) ||
    !isSpaceContentId(entry.contentId) ||
    size === null ||
    size <= 0
  )
    return { video: null };
  try {
    const grant = await issueTailTicket(deps, null, entry.videoId);
    const duration = finiteNumber(entry.durationSeconds);
    return {
      video: {
        source: 'global',
        id: entry.videoId,
        contentId: entry.contentId,
        sizeBytes: size,
        durationSeconds: duration !== null && duration > 0 ? duration : null,
        transfer: { transferUrl: deps.tailUrl, grant },
        copies: parseRestitchTailCopies(entry.copies)
      }
    };
  } catch {
    return { video: null };
  }
}

// /agent/tail-demand --------------------------------------------------------------------------

/**
 * `POST /agent/tail-demand` (19.12): the agent had to encode a shared video to a shape no copy
 * exists for. The ticket it read the video with says who and which video; the database keeps one
 * report a person, shape and hour, and the administrator's page shows the shapes enough people
 * need. The ticket's uses are not spent: the report comes after a long encode.
 */
export async function agentTailDemand(
  body: unknown,
  deps: { rpc: ProcessDeps['rpc'] }
): Promise<{ recorded: boolean }> {
  if (!isRecord(body)) return refuse('INVALID_INPUT');
  const { ticket, shapeKey } = body;
  if (typeof ticket !== 'string' || !TICKET.test(ticket)) return refuse('INVALID_INPUT');
  if (typeof shapeKey !== 'string' || !TAIL_COPY_SHAPE_KEY_PATTERN.test(shapeKey))
    return refuse('INVALID_INPUT');
  const answer = await call({ rpc: deps.rpc } as ProcessDeps, 'service_report_tail_copy_demand', {
    p_token_hash: await ticketHash(ticket),
    p_shape: shapeKey
  });
  return { recorded: isRecord(answer) && answer.recorded === true };
}
