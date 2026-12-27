import { billingMonthCents } from '../../packages/shared/src/team/billing';
import {
  parseTeamPool,
  type TeamPool,
  type TeamPoolView
} from '../../packages/shared/src/team/team-pool';
import type { TeamTariff } from '../../packages/shared/src/team/tariffs';
import type { BillingClient } from '../../apps/web/src/api/billing';
import { TeamApiError } from '../../apps/web/src/api/team';
import type { TeamPoolClient } from '../../apps/web/src/api/team-pool';
import { BILLING_CATALOG, billingOverview, billingSubscription, fakeBilling } from './billing';

/**
 * The team of the accepted mockup (four buyers, 192 GB) and a server of its pool that lives in
 * memory. The real rules are the database's (`supabase/tests`): here is what the screen leans on.
 */
export const POOL_SPACE = '05791360-0000-4000-8000-0000000000aa';
const id = (n: number) => `05791360-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ROMA = id(1);
export const OLENA = id(2);
export const ZHEKA = id(3);
export const MAKSYM = id(4);
export const KATIA = id(11);

const GB = 1_000_000_000;

export interface FakeBuyer {
  id: string;
  place: number;
  name: string | null;
  used: number;
  gb: number;
  seats: number;
  helpers: { id: string; name: string | null }[];
  invited: { id: string; email: string }[];
  wantsGb: number;
  wantsSeats: number;
}
export interface FakePoolState {
  ownerId: string;
  managerId: string | null;
  pays: boolean;
  paidGb: number;
  commonGb: number;
  seats: number;
  buy: { gb: number; by: string } | null;
  people: FakeBuyer[];
}

export const buyer = (n: number, rest: Partial<FakeBuyer> = {}): FakeBuyer => ({
  id: id(n),
  place: n - 1,
  name: `Баєр ${n}`,
  used: 5,
  gb: 20,
  seats: 0,
  helpers: [],
  invited: [],
  wantsGb: 0,
  wantsSeats: 0,
  ...rest
});
const helper = (n: number, name: string) => ({ id: id(n), name });

/** Roma owns the space, everybody has what they have on the mockup's «calm» frame. */
export const calmPool = (rest: Partial<FakePoolState> = {}): FakePoolState => ({
  ownerId: ROMA,
  managerId: null,
  pays: true,
  paidGb: 192,
  commonGb: 9,
  seats: 6,
  buy: null,
  people: [
    buyer(1, { name: 'Рома', used: 12, gb: 24 }),
    buyer(2, {
      name: 'Олена',
      used: 31,
      gb: 45,
      seats: 2,
      helpers: [helper(11, 'Катя'), helper(12, 'Ігор')]
    }),
    buyer(3, { name: 'Жека', used: 46, gb: 60, seats: 2, helpers: [helper(13, 'Назар')] }),
    buyer(4, { name: 'Максим', used: 17, gb: 30, seats: 1, helpers: [helper(14, 'Юля')] })
  ],
  ...rest
});

/** The same team with some of its people changed: `{ [ZHEKA]: { used: 57 } }`. */
export function poolWith(
  people: Record<string, Partial<FakeBuyer>>,
  rest: Partial<FakePoolState> = {}
): FakePoolState {
  const calm = calmPool(rest);
  return {
    ...calm,
    people: calm.people.map(person => ({ ...person, ...people[person.id] }))
  };
}

const freeOf = (state: FakePoolState) =>
  state.paidGb - state.commonGb - state.people.reduce((sum, person) => sum + person.gb, 0);
const freeSeatsOf = (state: FakePoolState) =>
  state.seats - state.people.reduce((sum, person) => sum + person.seats, 0);

export function poolView(state: FakePoolState): TeamPoolView {
  const free = freeOf(state);
  const parsed = parseTeamPool({
    pool: true,
    scope: 'pool',
    teamId: POOL_SPACE,
    ownerId: state.ownerId,
    managerId: state.managerId,
    pays: state.pays,
    paidGb: state.paidGb,
    commonGb: state.commonGb,
    commonBytes: String(state.commonGb * GB),
    freeGb: Math.max(0, free),
    overGb: Math.max(0, -free),
    seats: state.seats,
    freeSeats: Math.max(0, freeSeatsOf(state)),
    buy: state.buy,
    people: state.people.map(({ used, helpers, invited, ...person }) => ({
      ...person,
      takenBytes: String(Math.round(used * GB)),
      seatsTaken: helpers.length + invited.length,
      helpers: helpers.map(item => ({ ...item, takenBytes: '0' })),
      invited
    }))
  });
  if (!parsed.ok || !parsed.value.pool || parsed.value.scope !== 'pool')
    throw new Error('the fake pool answers in a shape the screen does not read');
  return parsed.value;
}

export interface FakePool extends TeamPoolClient {
  state: FakePoolState;
  /** Every action that reached the server: its name and what came after the space. */
  calls: [string, ...unknown[]][];
  /** The next action is refused with this code. */
  refuse: string | null;
  /** The next answers wait for it. */
  gate: Promise<unknown> | null;
}

export function fakePool(state: FakePoolState = calmPool(), me: string = OLENA): FakePool {
  const act = async (
    name: string,
    args: unknown[],
    change: (state: FakePoolState) => FakePoolState
  ): Promise<TeamPool> => {
    pool.calls.push([name, ...args]);
    if (pool.gate) await pool.gate;
    if (pool.refuse) {
      const code = pool.refuse;
      pool.refuse = null;
      throw new TeamApiError(code as never, false);
    }
    pool.state = change(pool.state);
    return poolView(pool.state);
  };
  const refused = (code: string) => new TeamApiError(code as never, false);
  const person = (key: string, next: (person: FakeBuyer) => FakeBuyer) => (now: FakePoolState) => ({
    ...now,
    people: now.people.map(item => (item.id === key ? next(item) : item))
  });
  const raised = new Map<string, number>();
  const pool: FakePool = {
    state,
    calls: [],
    refuse: null,
    gate: null,
    read: async () => {
      if (pool.gate) await pool.gate;
      return poolView(pool.state);
    },
    move: (_team, key, kind, value, from, undo = false) =>
      act('move', [key, kind, value, from, undo], now => {
        const found = now.people.find(item => item.id === key);
        if (!found) throw refused('POOL_CHANGED');
        if (kind === 'seats') {
          if (found.seats !== from) throw refused('POOL_CHANGED');
          if (value < found.helpers.length + found.invited.length) throw refused('SHARE_IN_USE');
          if (value - from > freeSeatsOf(now)) throw refused('POOL_EMPTY');
          return person(key, item => ({
            ...item,
            seats: value,
            wantsSeats: Math.max(0, item.wantsSeats - Math.max(0, value - from))
          }))(now);
        }
        if (found.gb !== from) throw refused('POOL_CHANGED');
        if (value < from && value < Math.ceil(found.used)) throw refused('SHARE_IN_USE');
        if (value - from > Math.max(0, freeOf(now))) throw refused('POOL_EMPTY');
        const wantsGb = undo
          ? (raised.get(key) ?? found.wantsGb)
          : Math.max(0, found.wantsGb - Math.max(0, value - from));
        raised.set(key, found.wantsGb);
        return person(key, item => ({ ...item, gb: value, wantsGb }))(now);
      }),
    setManager: (_team, key) =>
      act('setManager', [key], now => ({ ...now, managerId: key, buy: null })),
    moveHelper: () => Promise.reject(refused('INVALID_RESPONSE')),
    ask: (_team, kind, amount) =>
      act('ask', [kind, amount], now =>
        kind === 'buy' ? { ...now, buy: amount > 0 ? { gb: amount, by: me } : null } : now
      ),
    decline: (_team, key, kind) =>
      act('decline', [key, kind], now =>
        kind === 'buy'
          ? { ...now, buy: null }
          : person(key, item => ({
              ...item,
              ...(kind === 'storage' ? { wantsGb: 0 } : { wantsSeats: 0 })
            }))(now)
      )
  };
  return pool;
}

const TERMS = { planCode: 'lead', buyers: 4, helpers: 6, storageGb: 60 };
/** Paid till 14 January, 21 days from today. */
export const DAYS_LEFT = 21;

/** The team's plan and what is added to it, priced as the server does it: for the days left. */
export function poolBilling(terms: Partial<typeof TERMS> = {}, daysLeft = DAYS_LEFT) {
  const plan = { ...TERMS, ...terms };
  const subscription = billingSubscription({
    ...plan,
    monthCents: billingMonthCents(BILLING_CATALOG, plan),
    endsOn: '2027-01-14',
    daysLeft
  });
  const billing = fakeBilling(
    billingOverview({
      spaces: [{ id: POOL_SPACE, name: 'Rara', storage: true, subscription }]
    })
  );
  const { quote } = billing;
  billing.quote = async (space, order) => {
    const answer = await quote(space, order);
    if (!answer.ok || order.kind !== 'adjust') return answer;
    const month = billingMonthCents(BILLING_CATALOG, { ...order, planCode: plan.planCode }) ?? 0;
    const amountCents = Math.round(((month - (subscription.monthCents ?? 0)) * daysLeft) / 30);
    return { ...answer, priceCents: amountCents, amountCents };
  };
  return billing satisfies BillingClient;
}

export const poolTariff = (rest: Partial<TeamTariff> = {}): TeamTariff => ({
  tariffToday: '2026-12-24',
  state: 'active',
  planCode: 'lead',
  planNameUk: 'Команда',
  planNameEn: 'Team',
  seatsTotal: 10,
  seatsUsed: 8,
  pendingInvites: 0,
  canInvite: true,
  endsOn: '2027-01-14',
  endsAt: null,
  graceUntil: null,
  daysLeft: DAYS_LEFT,
  isOwner: true,
  updaterPausedByTariff: false,
  current: true,
  ...rest
});
