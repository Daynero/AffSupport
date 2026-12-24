import { isRecord } from './contract.js';
import {
  isSpaceStorageCategory,
  isSpaceUuid,
  parseByteCount,
  type SpaceParsed,
  type SpaceStorageCategory,
  type SpaceStorageSegment
} from './space-storage.js';

/**
 * The pool of a team (`get_team_pool` and every action on it, 20270328110000): whoever runs the
 * pool gets all of it, everybody else their own share, and `pool: false` where there is none.
 * Gigabytes are whole (1 GB = 10^9 bytes); bytes cross JSON as decimal strings, read as `bigint`.
 */

/** What can be moved and declined; `buy` is a bigger plan asked of the owner. */
export type TeamPoolShareKind = 'storage' | 'seats';
export type TeamPoolAskKind = TeamPoolShareKind | 'buy';

export interface TeamPoolHelper {
  id: string;
  name: string | null;
  takenBytes: bigint;
}

export interface TeamPoolPerson {
  id: string;
  /** The buyer's stable place, from 0: it says their colour. */
  place: number;
  name: string | null;
  takenBytes: bigint;
  gb: number;
  seatsTaken: number;
  seats: number;
  /** How much more is asked for; 0 when nothing is. */
  wantsGb: number;
  wantsSeats: number;
  helpers: TeamPoolHelper[];
  invited: { id: string; email: string }[];
}

export interface TeamPoolView {
  pool: true;
  scope: 'pool';
  teamId: string;
  ownerId: string;
  managerId: string | null;
  /** The reader is the one who pays. */
  pays: boolean;
  paidGb: number;
  commonGb: number;
  commonBytes: bigint;
  freeGb: number;
  overGb: number;
  seats: number;
  freeSeats: number;
  buy: { gb: number; by: string } | null;
  /** Ordered by `place`. */
  people: TeamPoolPerson[];
}

export interface TeamPoolFile {
  id: string;
  name: string;
  bytes: bigint;
  category: SpaceStorageCategory;
}

export interface TeamPoolShare {
  pool: true;
  scope: 'share';
  teamId: string;
  buyerId: string;
  place: number;
  gb: number;
  usedBytes: bigint;
  reservedBytes: bigint;
  freeBytes: bigint;
  segments: SpaceStorageSegment[];
  largest: TeamPoolFile[];
  seatsTaken: number;
  seats: number;
  helpers: { id: string; name: string | null }[];
  wantsGb: number;
  wantsSeats: number;
}

export type TeamPool = { pool: false } | TeamPoolView | TeamPoolShare;

const fail = { ok: false } as const;

const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const name = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= 1024);

/** Every row read, or null: one bad row spoils the answer. */
function rows<T>(value: unknown, read: (row: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const result: T[] = [];
  for (const row of value) {
    const parsed = isRecord(row) ? read(row) : null;
    if (parsed === null) return null;
    result.push(parsed);
  }
  return result;
}

function helper(row: Record<string, unknown>): TeamPoolHelper | null {
  const takenBytes = parseByteCount(row.takenBytes);
  return isSpaceUuid(row.id) && name(row.name) && takenBytes !== null
    ? { id: row.id, name: row.name, takenBytes }
    : null;
}

function person(row: Record<string, unknown>): TeamPoolPerson | null {
  const takenBytes = parseByteCount(row.takenBytes);
  const helpers = rows(row.helpers, helper);
  const invited = rows(row.invited, entry =>
    isSpaceUuid(entry.id) && typeof entry.email === 'string'
      ? { id: entry.id, email: entry.email }
      : null
  );
  const { id, place, gb, seatsTaken, seats, wantsGb, wantsSeats } = row;
  if (!isSpaceUuid(id) || !name(row.name) || takenBytes === null || !helpers || !invited)
    return null;
  if (!count(place) || !count(gb) || !count(seatsTaken) || !count(seats)) return null;
  if (!count(wantsGb) || !count(wantsSeats)) return null;
  return {
    id,
    place,
    name: row.name,
    takenBytes,
    gb,
    seatsTaken,
    seats,
    wantsGb,
    wantsSeats,
    helpers,
    invited
  };
}

function poolView(value: Record<string, unknown>): SpaceParsed<TeamPoolView> {
  const { teamId, ownerId, managerId, pays, paidGb, commonGb, freeGb, overGb, seats, freeSeats } =
    value;
  const commonBytes = parseByteCount(value.commonBytes);
  const people = rows(value.people, person);
  if (!isSpaceUuid(teamId) || !isSpaceUuid(ownerId) || typeof pays !== 'boolean') return fail;
  if (managerId !== null && !isSpaceUuid(managerId)) return fail;
  if (commonBytes === null || !people) return fail;
  if (!count(paidGb) || !count(commonGb) || !count(freeGb) || !count(overGb)) return fail;
  if (!count(seats) || !count(freeSeats)) return fail;
  let buy: TeamPoolView['buy'] = null;
  if (value.buy !== null) {
    if (!isRecord(value.buy) || !count(value.buy.gb) || !isSpaceUuid(value.buy.by)) return fail;
    buy = { gb: value.buy.gb, by: value.buy.by };
  }
  return {
    ok: true,
    value: {
      pool: true,
      scope: 'pool',
      teamId,
      ownerId,
      managerId,
      pays,
      paidGb,
      commonGb,
      commonBytes,
      freeGb,
      overGb,
      seats,
      freeSeats,
      buy,
      people
    }
  };
}

function segment(row: Record<string, unknown>): SpaceStorageSegment | null {
  const bytes = parseByteCount(row.bytes);
  const sharedBytes = parseByteCount(row.sharedBytes);
  if (!isSpaceStorageCategory(row.category) || !count(row.objects)) return null;
  if (bytes === null || sharedBytes === null || sharedBytes > bytes) return null;
  return { category: row.category, bytes, objects: row.objects, sharedBytes };
}

function file(row: Record<string, unknown>): TeamPoolFile | null {
  const bytes = parseByteCount(row.bytes);
  return isSpaceUuid(row.id) &&
    typeof row.name === 'string' &&
    row.name.length <= 1024 &&
    bytes !== null &&
    isSpaceStorageCategory(row.category)
    ? { id: row.id, name: row.name, bytes, category: row.category }
    : null;
}

function shareView(value: Record<string, unknown>): SpaceParsed<TeamPoolShare> {
  const { teamId, buyerId, place, gb, seatsTaken, seats, wantsGb, wantsSeats } = value;
  const usedBytes = parseByteCount(value.usedBytes);
  const reservedBytes = parseByteCount(value.reservedBytes);
  const freeBytes = parseByteCount(value.freeBytes);
  const segments = rows(value.segments, segment);
  const largest = rows(value.largest, file);
  const helpers = rows(value.helpers, row =>
    isSpaceUuid(row.id) && name(row.name) ? { id: row.id, name: row.name } : null
  );
  if (!isSpaceUuid(teamId) || !isSpaceUuid(buyerId)) return fail;
  if (usedBytes === null || reservedBytes === null || freeBytes === null) return fail;
  if (!segments || !largest || !helpers) return fail;
  if (!count(place) || !count(gb) || !count(seatsTaken) || !count(seats)) return fail;
  if (!count(wantsGb) || !count(wantsSeats)) return fail;
  // The same rule as the storage panel: each category once, adding up to what is stored.
  if (new Set(segments.map(entry => entry.category)).size !== segments.length) return fail;
  if (segments.reduce((sum, entry) => sum + entry.bytes, 0n) !== usedBytes) return fail;
  return {
    ok: true,
    value: {
      pool: true,
      scope: 'share',
      teamId,
      buyerId,
      place,
      gb,
      usedBytes,
      reservedBytes,
      freeBytes,
      segments,
      largest,
      seatsTaken,
      seats,
      helpers,
      wantsGb,
      wantsSeats
    }
  };
}

export function parseTeamPool(value: unknown): SpaceParsed<TeamPool> {
  if (!isRecord(value)) return fail;
  if (value.pool === false) return { ok: true, value: { pool: false } };
  if (value.pool !== true) return fail;
  if (value.scope === 'pool') return poolView(value);
  if (value.scope === 'share') return shareView(value);
  return fail;
}
