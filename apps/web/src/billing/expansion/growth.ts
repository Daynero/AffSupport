import {
  billingMonthCents,
  billingPlan,
  billingSeatCents,
  billingStorageMax,
  type BillingCatalog,
  type BillingSubscription
} from '@video-compressor/shared';

/** The most a month may be set to: what the server takes as a budget. */
export const TOP_CENTS = 10_000_000;

/** The largest whole number up to `high` that still passes. */
function most(passes: (n: number) => boolean, high: number): number {
  let low = 0;
  let above = high;
  while (low < above) {
    const middle = Math.ceil((low + above) / 2);
    if (passes(middle)) low = middle;
    else above = middle - 1;
  }
  return low;
}

export interface Growth {
  /** Buyers, or gigabytes, that a month of this price has room for beyond the plan. */
  buyers: number;
  storageGb: number;
  nextBuyerCents: number;
  lastBuyerCents: number;
  nextStorageCents: number;
  lastStorageCents: number;
}

/**
 * What a month at `cents` would hold. The page's own arithmetic, with the price list the server
 * gave: it only pictures the slider — what is paid is the server's sum alone.
 */
export function growthAt(
  catalog: BillingCatalog,
  plan: Pick<BillingSubscription, 'planCode' | 'buyers' | 'helpers' | 'storageGb'>,
  yearly: boolean,
  cents: number
): Growth | null {
  const month = (buyers: number, storageGb: number) => {
    const sum = billingMonthCents(catalog, {
      planCode: plan.planCode,
      buyers: plan.buyers + buyers,
      helpers: plan.helpers,
      storageGb: plan.storageGb + storageGb
    });
    return sum === null ? Infinity : yearly ? Math.ceil((sum * catalog.yearMonths) / 12) : sum;
  };
  const now = month(0, 0);
  if (!Number.isFinite(now)) return null;
  const buyersLeft = (billingPlan(catalog, plan.planCode)?.buyersMax ?? 0) - plan.buyers;
  const packsLeft = Math.floor((billingStorageMax(catalog) - plan.storageGb) / 10);
  const buyers = most(n => month(n, 0) <= cents, Math.max(0, buyersLeft));
  const packs = most(n => month(0, n * 10) <= cents, Math.max(0, packsLeft));
  return {
    buyers,
    storageGb: packs * 10,
    nextBuyerCents: month(1, 0) - now,
    // Seats are rounded together, so one alone is named by its own price, in whole dollars.
    lastBuyerCents:
      buyers > 1
        ? Math.ceil(
            (billingSeatCents(catalog.buyer, plan.buyers + buyers) *
              (yearly ? catalog.yearMonths / 12 : 1)) /
              100
          ) * 100
        : 0,
    nextStorageCents: month(0, 10) - now,
    lastStorageCents: packs > 1 ? month(0, packs * 10) - month(0, packs * 10 - 10) : 0
  };
}
