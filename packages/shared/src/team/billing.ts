import { isRecord } from './contract.js';
import { int, text } from './billing-values.js';

/**
 * Payments (099): the price list as the server gives it, and the same arithmetic the server does.
 * What the server answers to a payer is `billing-replies.ts`: the first screen reads prices only.
 *
 * No price is written here. The list lives in the database (`private.billing_catalog()`); a screen
 * computes from it so that a slider answers at once, and `billing_quote` always names the sum that
 * is paid. `tests/billing-sql.test.ts` holds the two to the same number at every point.
 *
 * Money is integer cents, dates are Kyiv days (`YYYY-MM-DD`).
 */

export const BILLING_PERIODS = ['month', 'year'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];
export const BILLING_METHODS = ['card', 'crypto'] as const;
export type BillingMethod = (typeof BILLING_METHODS)[number];
export const BILLING_KINDS = ['plan', 'adjust', 'cells'] as const;
export type BillingKind = (typeof BILLING_KINDS)[number];
interface PriceStep {
  first: number;
  step: number;
  floor: number;
}
export interface BillingPlanPrice {
  code: string;
  /** What a month starts from: the plan's one buyer, or the cabinet when buyers are counted. */
  cents: number;
  perBuyer: boolean;
  buyersMin: number;
  buyersMax: number;
  helpersMax: number;
  storageGb: number;
  cells: number;
  addons: boolean;
}
export interface BillingCatalog {
  plans: BillingPlanPrice[];
  buyer: PriceStep;
  helper: PriceStep & { storageGb: number; cells: number };
  /** `[gigabytes, cents a month]`, growing. */
  storage: [number, number][];
  storageFullCentsPerGb: number;
  cellPacks: [number, number][];
  roundCents: number;
  yearMonths: number;
}

export interface BillingTerms {
  planCode: string;
  buyers: number;
  helpers: number;
  storageGb: number;
}

export const billingPlan = (catalog: BillingCatalog, code: string) =>
  catalog.plans.find(plan => plan.code === code) ?? null;

export const billingStorageMax = (catalog: BillingCatalog) => catalog.storage.at(-1)?.[0] ?? 0;

/** Bought storage a month; null above what can be bought. */
export function billingStorageCents(catalog: BillingCatalog, gb: number): number | null {
  if (!Number.isInteger(gb) || gb < 0) return null;
  let below: [number, number] = [0, 0];
  for (const point of catalog.storage) {
    if (point[0] < gb) {
      below = point;
      continue;
    }
    if (point[0] === gb) return point[1];
    return below[1] + Math.ceil(((point[1] - below[1]) * (gb - below[0])) / (point[0] - below[0]));
  }
  return gb === 0 ? 0 : null;
}

/** How much less than the plain price per gigabyte, in whole percent. */
export function billingStorageSaving(catalog: BillingCatalog, gb: number): number {
  const cents = billingStorageCents(catalog, gb);
  if (!cents) return 0;
  return Math.max(0, Math.round(100 - (100 * cents) / (gb * catalog.storageFullCentsPerGb)));
}

/** The price of the k-th person, and of everybody up to them. */
export const billingSeatCents = (step: PriceStep, k: number) =>
  Math.max(step.floor, step.first - step.step * (k - 1));
const seatsCents = (step: PriceStep, count: number) => {
  let sum = 0;
  for (let k = 1; k <= count; k += 1) sum += billingSeatCents(step, k);
  return sum;
};

export function billingTermsValid(catalog: BillingCatalog, terms: BillingTerms): boolean {
  const plan = billingPlan(catalog, terms.planCode);
  return (
    plan !== null &&
    Number.isInteger(terms.buyers) &&
    terms.buyers >= plan.buyersMin &&
    terms.buyers <= plan.buyersMax &&
    Number.isInteger(terms.helpers) &&
    terms.helpers >= 0 &&
    terms.helpers <= plan.helpersMax &&
    terms.storageGb % 10 === 0 &&
    (terms.storageGb === 0 || plan.addons) &&
    billingStorageCents(catalog, terms.storageGb) !== null
  );
}

/** What a month of these terms costs; null for terms that are not sold. */
export function billingMonthCents(catalog: BillingCatalog, terms: BillingTerms): number | null {
  const plan = billingPlan(catalog, terms.planCode);
  const storage = billingStorageCents(catalog, terms.storageGb);
  if (!plan || storage === null || !billingTermsValid(catalog, terms)) return null;
  const people =
    plan.cents +
    (plan.perBuyer ? seatsCents(catalog.buyer, terms.buyers) : 0) +
    seatsCents(catalog.helper, terms.helpers);
  const rounded =
    terms.buyers + terms.helpers > 1
      ? Math.floor(people / catalog.roundCents) * catalog.roundCents
      : people;
  return rounded + storage;
}

export function billingPriceCents(
  catalog: BillingCatalog,
  terms: BillingTerms,
  period: BillingPeriod
): number | null {
  const month = billingMonthCents(catalog, terms);
  return month === null ? null : month * (period === 'year' ? catalog.yearMonths : 1);
}

/** The space's whole storage under these terms, in gigabytes. */
export function billingStorageTotal(catalog: BillingCatalog, terms: BillingTerms): number {
  const plan = billingPlan(catalog, terms.planCode);
  return (
    (plan?.storageGb ?? 0) * terms.buyers +
    catalog.helper.storageGb * terms.helpers +
    terms.storageGb
  );
}

/** Every item, or null when one of them cannot be read: a price list is whole or it is not one. */
function every<T>(value: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

function parseStep(value: unknown): PriceStep | null {
  if (!isRecord(value) || !int(value.first) || !int(value.step) || !int(value.floor)) return null;
  return { first: value.first, step: value.step, floor: value.floor };
}
const parsePair = (value: unknown): [number, number] | null =>
  Array.isArray(value) && value.length === 2 && int(value[0]) && int(value[1])
    ? [value[0], value[1]]
    : null;

function parsePlan(value: unknown): BillingPlanPrice | null {
  if (
    !isRecord(value) ||
    !text(value.code) ||
    !int(value.cents) ||
    !int(value.buyersMin) ||
    !int(value.buyersMax)
  )
    return null;
  return {
    code: value.code,
    cents: value.cents,
    perBuyer: value.perBuyer === true,
    buyersMin: value.buyersMin,
    buyersMax: value.buyersMax,
    helpersMax: int(value.helpersMax) ? value.helpersMax : 0,
    storageGb: int(value.storageGb) ? value.storageGb : 0,
    cells: int(value.cells) ? value.cells : 0,
    addons: value.addons === true
  };
}

export function parseBillingCatalog(value: unknown): BillingCatalog | null {
  if (!isRecord(value) || !isRecord(value.helper)) return null;
  const plans = every(value.plans, parsePlan);
  const buyer = parseStep(value.buyer);
  const helper = parseStep(value.helper);
  const storage = every(value.storage, parsePair);
  const cellPacks = every(value.cellPacks ?? [], parsePair);
  if (
    !plans?.length ||
    !buyer ||
    !helper ||
    !storage ||
    !cellPacks ||
    !int(value.storageFullCentsPerGb) ||
    !int(value.roundCents) ||
    value.roundCents === 0 ||
    !int(value.yearMonths) ||
    value.yearMonths === 0
  )
    return null;
  return {
    plans,
    buyer,
    helper: {
      ...helper,
      storageGb: int(value.helper.storageGb) ? value.helper.storageGb : 0,
      cells: int(value.helper.cells) ? value.helper.cells : 0
    },
    storage: storage.sort((a, b) => a[0] - b[0]),
    storageFullCentsPerGb: value.storageFullCentsPerGb,
    cellPacks,
    roundCents: value.roundCents,
    yearMonths: value.yearMonths
  };
}

/** The price list while paying is open; null while it is closed. */
export const parseBillingOpen = (value: unknown): BillingCatalog | null =>
  isRecord(value) && value.enabled === true ? parseBillingCatalog(value.catalog) : null;
