import type { TeamPoolPerson, TeamPoolView } from '@video-compressor/shared';

/** The numbers of the pool, apart from how they are drawn. Gigabytes are whole, 1 GB = 10^9 bytes. */

const GB = 1_000_000_000;
const SCALE_STEP = 50;
/** Storage is sold by tens of gigabytes. */
export const BUY_STEP = 10;
const NEARLY_FULL = 0.9;

export const takenGb = (bytes: bigint): number => Number(bytes) / GB;
/** Rounded up, as the server counts the least a share can be. */
export const takenWhole = (bytes: bigint): number => Math.ceil(takenGb(bytes));

export const nearlyFull = ({ takenBytes, gb }: Pick<TeamPoolPerson, 'takenBytes' | 'gb'>) =>
  takenBytes > 0n && takenGb(takenBytes) >= gb * NEARLY_FULL;

/**
 * One track for everybody, so the shares compare: the shortest of 50, 100, 150… that holds the
 * share with all that is free and not yet paid for, and what is asked.
 */
export function poolScale(view: TeamPoolView, unpaidGb = 0): number {
  const most = view.people.map(person =>
    Math.max(person.gb + view.freeGb + unpaidGb, person.gb + person.wantsGb)
  );
  return SCALE_STEP * Math.max(1, Math.ceil(Math.max(0, ...most) / SCALE_STEP));
}

export interface PoolSegment {
  id: string;
  place: number;
  /** Parts of the bar, 0…1. */
  from: number;
  taken: number;
  to: number;
}

export interface PoolBar {
  totalGb: number;
  people: PoolSegment[];
  unpaid: { from: number; to: number };
  common: { from: number; to: number };
}

/** Shares from the left in the order of places, then what is left, unpaid and common on the right. */
export function poolBar(view: TeamPoolView, unpaidGb = 0): PoolBar {
  const totalGb = view.paidGb + view.overGb + unpaidGb;
  const part = (gb: number) => (totalGb > 0 ? Math.min(1, Math.max(0, gb / totalGb)) : 0);
  let at = 0;
  const people = view.people.map(person => {
    const from = at;
    at += person.gb;
    return {
      id: person.id,
      place: person.place,
      from: part(from),
      taken: part(from + Math.min(person.gb, takenGb(person.takenBytes))),
      to: part(at)
    };
  });
  const common = part(totalGb - view.commonGb);
  return {
    totalGb,
    people,
    unpaid: { from: part(totalGb - view.commonGb - unpaidGb), to: common },
    common: { from: common, to: 1 }
  };
}

/**
 * How much storage to buy so that `askedGb` can be given, in what storage is sold by. With nothing
 * asked the empty pool offers one step more.
 */
export function toBuyGb(view: TeamPoolView, askedGb: number, unpaidGb = 0): number {
  const need = askedGb + view.overGb - view.freeGb;
  const short = (askedGb > 0 || need > 0 ? need : view.freeGb > 0 ? 0 : BUY_STEP) - unpaidGb;
  return Math.max(0, Math.ceil(short / BUY_STEP) * BUY_STEP);
}

export const asks = (person: TeamPoolPerson): boolean =>
  person.wantsGb > 0 || person.wantsSeats > 0;

/** Whoever asks stands first. Only for the opening: after it the rows keep their places. */
export function openingOrder(people: TeamPoolPerson[]): string[] {
  return [...people].sort((a, b) => Number(asks(b)) - Number(asks(a))).map(person => person.id);
}

/** The order on screen with those who left dropped and those who came put last. */
export function keptOrder(order: string[], people: TeamPoolPerson[]): string[] {
  const here = new Set(people.map(person => person.id));
  const kept = order.filter(id => here.has(id));
  const known = new Set(kept);
  const next = [...kept, ...people.map(person => person.id).filter(id => !known.has(id))];
  return next.length === order.length && next.every((id, index) => id === order[index])
    ? order
    : next;
}

/** What was done here and the server has not said yet. Over a view that already has it, nothing. */
export type PoolChange =
  | { kind: 'gb'; id: string; value: number; wants?: number }
  | { kind: 'seats'; id: string; value: number }
  | { kind: 'decline'; id: string }
  | { kind: 'manager'; id: string | null }
  | { kind: 'buy'; buy: TeamPoolView['buy'] };

export function withChange(view: TeamPoolView, change: PoolChange): TeamPoolView {
  if (change.kind === 'manager')
    return {
      ...view,
      managerId: change.id,
      ...(change.id === view.managerId ? {} : { buy: null })
    };
  if (change.kind === 'buy') return { ...view, buy: change.buy };
  const person = view.people.find(item => item.id === change.id);
  if (!person) return view;
  const put = (next: Partial<TeamPoolPerson>, rest: Partial<TeamPoolView> = {}): TeamPoolView => ({
    ...view,
    ...rest,
    people: view.people.map(item => (item === person ? { ...item, ...next } : item))
  });
  if (change.kind === 'decline') return put({ wantsGb: 0, wantsSeats: 0 });
  if (change.kind === 'seats') {
    const more = change.value - person.seats;
    return put(
      { seats: change.value, wantsSeats: Math.max(0, person.wantsSeats - Math.max(0, more)) },
      { freeSeats: Math.max(0, view.freeSeats - more) }
    );
  }
  const more = change.value - person.gb;
  const left = view.freeGb - view.overGb - more;
  // What is asked is a goal: giving comes closer to it, taking away leaves the request as it was.
  const wantsGb = change.wants ?? Math.max(0, person.wantsGb - Math.max(0, more));
  return put(
    { gb: change.value, wantsGb },
    { freeGb: Math.max(0, left), overGb: Math.max(0, -left) }
  );
}

export const withChanges = (view: TeamPoolView, changes: readonly PoolChange[]): TeamPoolView =>
  changes.reduce(withChange, view);
