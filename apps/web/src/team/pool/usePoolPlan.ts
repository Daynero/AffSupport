import { useEffect, useState } from 'react';
import {
  billingMonthCents,
  billingPlan,
  billingStorageTotal,
  billingTermsValid,
  type BillingCatalog,
  type BillingOverview,
  type BillingSubscription,
  type TeamPoolView,
  type TeamTariff
} from '@video-compressor/shared';
import type { BillingClient } from '../../api/billing';
import type { BillingOrder } from '../../billing/route';
import { registerPrivateCache } from '../private-cache-scope';

export interface PoolPlanClient {
  getTeamTariff?: (teamId: string) => Promise<TeamTariff>;
}

/** What is counted on the plan, each as the whole it will be: the server is asked for the same. */
export interface PlanAmounts {
  buyers: number;
  helpers: number;
  storageGb: number;
}

interface Read {
  overview: BillingOverview | null;
  tariff: TeamTariff | null;
  /** The pool as it was then: what has grown since is paid for, though the plan here is older. */
  paidGb: number;
  seats: number;
}

const reads = new Map<string, Read>();
registerPrivateCache(() => reads.clear());
export const clearPoolPlanReads = () => reads.clear();

const ENDING_DAYS = 5;

export interface PoolPlanState {
  planCode: string | null;
  endsOn: string | null;
  today: string | undefined;
  state: 'expiring' | 'grace' | null;
  /** Null when the server names no price for it. */
  monthCents: number | null;
  extend: BillingOrder | null;
  /** Null while paying is closed or this plan sells nothing more. */
  sells: {
    storage: boolean;
    /** Paid for, and with what has been chosen on top. */
    paid: PlanAmounts;
    chosen: PlanAmounts;
    storageTotalGb: number;
    /** What the chosen plan costs a month; null while nothing is chosen. */
    nextMonthCents: number | null;
    /** Null while nothing is chosen. */
    order: BillingOrder | null;
    allows: (amounts: PlanAmounts) => boolean;
    monthCentsOf: (amounts: PlanAmounts) => number | null;
    choose: (amounts: PlanAmounts) => void;
  } | null;
  unpaidGb: number;
  unpaidHelpers: number;
}

const amountsOf = ({ buyers, helpers, storageGb }: PlanAmounts): PlanAmounts => ({
  buyers,
  helpers,
  storageGb
});

/** The pauses before a plan that could not be read is asked for again. */
const RETRY_MS = [2_000, 8_000, 30_000];

export const adjustOrder = (amounts: PlanAmounts): BillingOrder => ({ kind: 'adjust', ...amounts });

function sellsMore(overview: BillingOverview | null, teamId: string) {
  if (!overview?.enabled) return null;
  const space = overview.spaces.find(item => item.id === teamId);
  const plan = space?.subscription ?? null;
  return space && plan ? { catalog: overview.catalog, storage: space.storage, plan } : null;
}

const more = (catalog: BillingCatalog, plan: BillingSubscription) =>
  plan.active && !plan.next && Boolean(billingPlan(catalog, plan.planCode)?.addons);

/**
 * The plan behind the pool, for the one who pays, and what they have chosen to add to it and not
 * paid for yet. Read again whenever the pool itself has grown: that is a payment arriving.
 */
export function usePoolPlan({
  teamId,
  view,
  client,
  billing
}: {
  teamId: string;
  view: TeamPoolView;
  client: PoolPlanClient;
  billing: BillingClient;
}): PoolPlanState | null {
  const { pays, paidGb, seats } = view;
  const [read, setRead] = useState<Read | null>(() => reads.get(teamId) ?? null);
  const [wanted, setWanted] = useState<PlanAmounts | null>(null);

  useEffect(() => {
    if (!pays) return;
    let active = true;
    let timer = 0;
    const load = (retries: readonly number[]) => {
      const tariff = client.getTeamTariff?.(teamId) ?? Promise.resolve(null);
      void Promise.all([billing.overview().catch(() => null), tariff.catch(() => null)]).then(
        ([overview, terms]) => {
          if (!active) return;
          const before = reads.get(teamId);
          const next: Read = {
            overview: overview ?? before?.overview ?? null,
            tariff: terms ?? before?.tariff ?? null,
            paidGb,
            seats
          };
          reads.set(teamId, next);
          setRead(next);
          // Without it what has just been paid for would stand here as still to pay.
          const [wait, ...rest] = retries;
          if (!overview && wait) timer = window.setTimeout(() => load(rest), wait);
        }
      );
    };
    load(RETRY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [billing, client, paidGb, pays, seats, teamId]);

  const found = sellsMore(read?.overview ?? null, teamId);
  const chosen =
    found && wanted
      ? {
          buyers: Math.max(found.plan.buyers, wanted.buyers),
          helpers: Math.max(found.plan.helpers, wanted.helpers),
          storageGb: Math.max(found.plan.storageGb, wanted.storageGb)
        }
      : null;
  const changed =
    found &&
    chosen &&
    (chosen.buyers > found.plan.buyers ||
      chosen.helpers > found.plan.helpers ||
      chosen.storageGb > found.plan.storageGb)
      ? chosen
      : null;
  // Paid for, or taken back by hand: a plan that shrinks later must not bring it up again.
  if (found && wanted && !changed) setWanted(null);

  if (!pays || !read) return null;
  const { tariff } = read;
  const plan = found?.plan ?? null;
  const ending = plan && !plan.next && plan.daysLeft <= ENDING_DAYS ? 'expiring' : null;
  const base: Omit<PoolPlanState, 'sells' | 'unpaidGb' | 'unpaidHelpers'> = {
    planCode: plan?.planCode ?? tariff?.planCode ?? null,
    endsOn: plan?.endsOn ?? tariff?.endsOn ?? null,
    today: tariff?.tariffToday,
    state: tariff
      ? tariff.state === 'grace' || tariff.state === 'expiring'
        ? tariff.state
        : null
      : plan && !plan.active
        ? 'grace'
        : ending,
    monthCents: plan?.monthCents ?? null,
    extend:
      found && !found.plan.next && billingPlan(found.catalog, found.plan.planCode)
        ? {
            kind: 'plan',
            planCode: found.plan.planCode,
            ...amountsOf(found.plan),
            period: 'month'
          }
        : null
  };
  if (!found || !more(found.catalog, found.plan))
    return { ...base, sells: null, unpaidGb: 0, unpaidHelpers: 0 };

  const { catalog, storage } = found;
  const { planCode } = found.plan;
  const paid = amountsOf(found.plan);
  const total = changed ?? paid;
  const storageOf = (amounts: PlanAmounts) =>
    billingStorageTotal(catalog, { ...amounts, planCode });
  const monthCentsOf = (amounts: PlanAmounts) =>
    billingMonthCents(catalog, { ...amounts, planCode });
  const arrived = Math.max(0, paidGb - read.paidGb);
  const arrivedSeats = Math.max(0, seats - read.seats);
  return {
    ...base,
    sells: {
      storage,
      paid,
      chosen: total,
      storageTotalGb: storageOf(total),
      nextMonthCents: changed ? monthCentsOf(changed) : null,
      order: changed ? adjustOrder(changed) : null,
      allows: amounts => billingTermsValid(catalog, { ...amounts, planCode }),
      monthCentsOf,
      choose: setWanted
    },
    unpaidGb: storage ? Math.max(0, storageOf(total) - storageOf(paid) - arrived) : 0,
    unpaidHelpers: Math.max(0, total.helpers - paid.helpers - arrivedSeats)
  };
}
