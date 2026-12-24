import { isRecord, type SeatKind } from '@video-compressor/shared';

/**
 * What the server says about a team that grows by itself (20270324120000). Read here and not in the
 * shared package: only this chunk shows it. A reply that cannot be read is no reply — the screen
 * then shows nothing, and never a price it guessed.
 */

export const NEED_REASONS = ['over_budget', 'plan_limit', 'group_limit'] as const;
export type NeedReason = (typeof NEED_REASONS)[number];

/** What the plan would become, in the terms of an order: the whole, and beside it what is new. */
export interface ExpansionOrder {
  buyers: number;
  helpers: number;
  storageGb: number;
  addBuyers: number;
  addHelpers: number;
  addStorageGb: number;
  /** A month of the plan it becomes. */
  monthCents: number | null;
  /** The budget this needs, together with everybody it already let through. */
  budgetCents: number | null;
  /** What is paid now, until the end of the plan. */
  amountCents: number | null;
  /** Why it cannot be bought at all. */
  reason: string | null;
  /** The budget has to be raised first, or the plan sells no more. */
  over: 'over_budget' | 'plan_limit' | null;
}

export interface ExpansionNeed {
  id: string;
  resource: 'seat' | 'storage';
  state: 'waiting' | 'refused' | 'ready';
  reason: NeedReason | null;
  /** To be paid now: not an invitation nobody came by yet. */
  due: boolean;
  seatKind: SeatKind | null;
  bytes: number;
  who: string | null;
}

export interface ExpansionEntry {
  id: number;
  at: string;
  kind: string;
  outcome: string;
  resource: 'seat' | 'storage' | null;
  seatKind: SeatKind | null;
  amount: number | null;
  beforeCents: number | null;
  afterCents: number | null;
  who: string | null;
}

export interface SeatCount {
  total: number;
  used: number;
  held: number;
}

/** A buyer whose files their limit stopped, and what letting them in takes. */
export interface ExpansionLift {
  id: string;
  name: string | null;
  limitGb: number;
  bytes: number;
  files: number;
  /** The limit these files fit into. */
  toGb: number;
  /** The space has room for them as it is. */
  room: boolean;
  /** Everything that waits, these files among it. */
  order: ExpansionOrder | null;
}

export interface TeamExpansion {
  enabled: boolean;
  budgetCents: number;
  seats: boolean;
  storage: boolean;
  storageSold: boolean;
  shrink: boolean;
  revision: number;
  endsOn: string;
  /** Paid by the year: a month costs less than the price list says. */
  yearly: boolean;
  monthCents: number | null;
  /** The same month with what is reserved inside the budget. */
  heldMonthCents: number | null;
  /** What one more of each adds to a month. */
  next: { buyerCents: number | null; helperCents: number | null; storageCents: number | null };
  buyers: SeatCount;
  helpers: SeatCount;
  space: { capacityBytes: number; usedBytes: number; heldBytes: number };
  /** A payment for this plan is on its way: nothing more is paid for until it is settled. */
  paying: boolean;
  /** Inside the budget and waiting for money. */
  due: ExpansionOrder | null;
  /** The same with what only the owner can let through. */
  asked: ExpansionOrder | null;
  needs: ExpansionNeed[];
  lifts: ExpansionLift[];
  log: ExpansionEntry[];
}

export interface ExpansionPerson {
  id: string;
  name: string | null;
  member: boolean;
  bytes: number;
}

/** A buyer with their helpers, or a person who is in nobody's group. */
export interface ExpansionGroup extends ExpansionPerson {
  buyer: boolean;
  ownBytes: number;
  changeBytes: number;
  limitGb: number | null;
  helpers: ExpansionPerson[];
}

export interface ExpansionPeople {
  days: number;
  sharedBytes: number;
  groups: ExpansionGroup[];
}

/** The plan without what was added by itself and stands unused. */
export interface ExpansionRenewal {
  buyers: number;
  helpers: number;
  storageGb: number;
  fewerBuyers: number;
  fewerHelpers: number;
  fewerStorageGb: number;
  monthCents: number;
  beforeCents: number;
}

type Row = Record<string, unknown>;

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const textOrNull = (value: unknown) => (text(value) ? value : null);
const whole = (value: unknown): value is number => Number.isSafeInteger(value);
const count = (value: unknown): value is number => whole(value) && value >= 0;
const countOrNull = (value: unknown) => (count(value) ? value : null);
const within = <T extends string>(list: readonly T[], value: unknown): T | null =>
  (list as readonly unknown[]).includes(value) ? (value as T) : null;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const SEATS = ['buyer', 'helper'] as const;
const RESOURCES = ['seat', 'storage'] as const;

/** Bytes come as text: a number of them may be longer than JSON's readers keep. */
function bytes(value: unknown): number | null {
  if (typeof value !== 'string' || !/^-?\d{1,16}$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
const size = (value: unknown): number | null => {
  const parsed = bytes(value);
  return parsed === null || parsed < 0 ? null : parsed;
};

/** The items that can be read. */
const some = <T>(value: unknown, parse: (item: Row) => T | null): T[] =>
  Array.isArray(value)
    ? value.flatMap(item => {
        const parsed = isRecord(item) ? parse(item) : null;
        return parsed === null ? [] : [parsed];
      })
    : [];

/** An order with a hole in it is not one: a button on it would ask for something else. */
function parseOrder(value: unknown): ExpansionOrder | null {
  if (!isRecord(value)) return null;
  const { buyers, helpers, storageGb, addBuyers, addHelpers, addStorageGb } = value;
  if (
    !count(buyers) ||
    !count(helpers) ||
    !count(storageGb) ||
    !count(addBuyers) ||
    !count(addHelpers) ||
    !count(addStorageGb)
  )
    return null;
  return {
    buyers,
    helpers,
    storageGb,
    addBuyers,
    addHelpers,
    addStorageGb,
    monthCents: countOrNull(value.monthCents),
    budgetCents: countOrNull(value.budgetCents),
    amountCents: countOrNull(value.amountCents),
    reason: textOrNull(value.reason),
    // A word this page does not know still stops the payment.
    over: text(value.over) ? (within(['over_budget'] as const, value.over) ?? 'plan_limit') : null
  };
}

function parseNeed(value: Row): ExpansionNeed | null {
  const resource = within(RESOURCES, value.resource);
  const state = within(['waiting', 'refused', 'ready'] as const, value.state);
  if (!text(value.id) || !resource || !state) return null;
  return {
    id: value.id,
    resource,
    state,
    reason: within(NEED_REASONS, value.reason),
    due: value.due === true,
    seatKind: within(SEATS, value.seatKind),
    bytes: size(value.bytes) ?? 0,
    who: textOrNull(value.who)
  };
}

function parseLift(value: Row): ExpansionLift | null {
  const waiting = size(value.bytes);
  if (!text(value.id) || !count(value.limitGb) || !count(value.toGb) || !waiting) return null;
  return {
    id: value.id,
    name: textOrNull(value.name),
    limitGb: value.limitGb,
    bytes: waiting,
    files: countOrNull(value.files) ?? 1,
    toGb: value.toGb,
    room: value.room === true,
    order: parseOrder(value.order)
  };
}

function parseEntry(value: Row): ExpansionEntry | null {
  if (!whole(value.id) || !text(value.at) || !text(value.kind) || !text(value.outcome)) return null;
  return {
    id: value.id,
    at: value.at,
    kind: value.kind,
    outcome: value.outcome,
    resource: within(RESOURCES, value.resource),
    seatKind: within(SEATS, value.seatKind),
    amount: countOrNull(value.amount),
    beforeCents: countOrNull(value.beforeCents),
    afterCents: countOrNull(value.afterCents),
    who: textOrNull(value.who)
  };
}

function parseSeats(value: unknown): SeatCount | null {
  if (!isRecord(value) || !count(value.total) || !count(value.used)) return null;
  return { total: value.total, used: value.used, held: countOrNull(value.held) ?? 0 };
}

/** Null when it is not for this space, and when the reply cannot be read. */
export function parseTeamExpansion(value: unknown): TeamExpansion | null {
  if (!isRecord(value) || value.available !== true) return null;
  const buyers = parseSeats(value.buyers);
  const helpers = parseSeats(value.helpers);
  const space = isRecord(value.space) ? value.space : {};
  const capacityBytes = size(space.capacityBytes);
  const usedBytes = size(space.usedBytes);
  if (
    !buyers ||
    !helpers ||
    capacityBytes === null ||
    usedBytes === null ||
    !count(value.budgetCents) ||
    !count(value.revision) ||
    !text(value.endsOn) ||
    !DAY.test(value.endsOn)
  )
    return null;
  const next = isRecord(value.next) ? value.next : {};
  return {
    enabled: value.enabled === true,
    budgetCents: value.budgetCents,
    seats: value.seats === true,
    storage: value.storage === true,
    storageSold: value.storageSold === true,
    shrink: value.shrink === true,
    revision: value.revision,
    endsOn: value.endsOn,
    yearly: value.yearly === true,
    monthCents: countOrNull(value.monthCents),
    heldMonthCents: countOrNull(value.heldMonthCents),
    next: {
      buyerCents: countOrNull(next.buyerCents),
      helperCents: countOrNull(next.helperCents),
      storageCents: countOrNull(next.storageCents)
    },
    buyers,
    helpers,
    space: { capacityBytes, usedBytes, heldBytes: size(space.heldBytes) ?? 0 },
    paying: value.paying === true,
    due: parseOrder(value.due),
    asked: parseOrder(value.asked),
    needs: some(value.needs, parseNeed),
    lifts: some(value.lifts, parseLift),
    log: some(value.log, parseEntry)
  };
}

function parsePerson(value: Row): ExpansionPerson | null {
  const used = size(value.bytes);
  if (!text(value.id) || used === null) return null;
  return {
    id: value.id,
    name: textOrNull(value.name),
    member: value.member === true,
    bytes: used
  };
}

export function parseExpansionPeople(value: unknown): ExpansionPeople | null {
  if (!isRecord(value) || !count(value.days) || !Array.isArray(value.groups)) return null;
  return {
    days: value.days,
    sharedBytes: size(value.sharedBytes) ?? 0,
    groups: some(value.groups, item => {
      const person = parsePerson(item);
      return (
        person && {
          ...person,
          buyer: item.buyer === true,
          ownBytes: size(item.ownBytes) ?? 0,
          changeBytes: bytes(item.changeBytes) ?? 0,
          limitGb: countOrNull(item.limitGb),
          helpers: some(item.helpers, parsePerson)
        }
      );
    })
  };
}

export function parseExpansionRenewal(value: unknown): ExpansionRenewal | null {
  if (!isRecord(value)) return null;
  const { buyers, helpers, storageGb, monthCents, beforeCents } = value;
  if (
    !count(buyers) ||
    buyers === 0 ||
    !count(helpers) ||
    !count(storageGb) ||
    !count(monthCents) ||
    !count(beforeCents) ||
    monthCents >= beforeCents
  )
    return null;
  return {
    buyers,
    helpers,
    storageGb,
    fewerBuyers: countOrNull(value.fewerBuyers) ?? 0,
    fewerHelpers: countOrNull(value.fewerHelpers) ?? 0,
    fewerStorageGb: countOrNull(value.fewerStorageGb) ?? 0,
    monthCents,
    beforeCents
  };
}
