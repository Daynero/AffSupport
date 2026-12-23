import { isRecord } from './contract.js';

/**
 * Payments (099): the price list as the server gives it, the same arithmetic the server does, and
 * the parsers of its replies.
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
export const BILLING_STATUSES = [
  'open',
  'processing',
  'paid',
  'review',
  'failed',
  'expired',
  'canceled',
  'refunded'
] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];
export const BILLING_STARTS = ['new', 'now', 'extend', 'later'] as const;
export type BillingStarts = (typeof BILLING_STARTS)[number];

/** Why the server does not sell something. An unknown word becomes `UNKNOWN`. */
export const BILLING_REFUSALS = [
  'BILLING_OFF',
  'CHOOSE_SPACE',
  'SPACE_LIMIT',
  'SPACE_NOT_YOURS',
  'PLAN_UNAVAILABLE',
  'SEATS_INVALID',
  'SEATS_IN_USE',
  'STORAGE_INVALID',
  'PERIOD_INVALID',
  'CHANGE_SCHEDULED',
  'TERM_TOO_LONG',
  'NO_ACTIVE_PLAN',
  'CELLS_INVALID',
  'NOTHING_TO_BUY',
  'KIND_INVALID',
  'METHOD_UNAVAILABLE',
  // The page to pay on could not be opened; the invoice stands and the same press goes on.
  'PROVIDER_UNAVAILABLE',
  'TOO_MANY_INVOICES',
  'PRICE_CHANGED',
  'BONUS_TOO_SMALL',
  'AMOUNT_TOO_SMALL',
  'UNKNOWN'
] as const;
export type BillingRefusal = (typeof BILLING_REFUSALS)[number];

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

// ---------------------------------------------------------------------------------------------
// Replies

export interface BillingSubscription extends BillingTerms {
  source: string;
  monthCents: number | null;
  endsOn: string;
  daysLeft: number;
  active: boolean;
  /** A cheaper plan bought ahead: it takes this one's place on `startsOn`. */
  next: (BillingTerms & { startsOn: string; endsOn: string }) | null;
}
export interface BillingSpace {
  id: string;
  name: string;
  subscription: BillingSubscription | null;
}
export interface BillingInvoice {
  id: string;
  teamId: string | null;
  kind: BillingKind;
  planCode: string | null;
  buyers: number;
  helpers: number;
  storageGb: number;
  months: number | null;
  cells: number | null;
  priceCents: number;
  creditCents: number;
  amountCents: number;
  bonusCents: number;
  dueCents: number;
  receivedCents: number;
  method: BillingMethod;
  status: BillingStatus;
  underpaid: boolean;
  checkoutUrl: string | null;
  startsOn: string | null;
  endsOn: string | null;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  refundedAt: string | null;
}
export type BillingOverview =
  | { enabled: false }
  | {
      enabled: true;
      catalog: BillingCatalog;
      methods: { kind: BillingMethod; minCents: number }[];
      bonusCents: number;
      maxSpaces: number;
      spaces: BillingSpace[];
      waiting: BillingSubscription | null;
      invoices: BillingInvoice[];
    };
export type BillingQuote =
  | { ok: false; code: BillingRefusal }
  | {
      ok: true;
      priceCents: number;
      creditCents: number;
      creditDays: number;
      amountCents: number;
      /** Null for people, storage and cells added to a plan that runs. */
      starts: BillingStarts | null;
      startsOn: string;
      endsOn: string;
      lostDays: number;
      bonusCents: number;
    };
export type BillingCreated =
  | { ok: false; code: BillingRefusal; amountCents: number | null }
  | { ok: true; replay: boolean; invoice: BillingInvoice };

export type SeatKind = 'buyer' | 'helper';
export interface TeamSeats {
  buyers: { total: number; used: number };
  helpers: { total: number; used: number };
  members: Record<string, SeatKind>;
  invitations: Record<string, SeatKind>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const int = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const day = (value: unknown): value is string => typeof value === 'string' && DAY.test(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const textOrNull = (value: unknown) => (text(value) ? value : null);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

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
/** The items that can be read. */
const some = <T>(value: unknown, parse: (item: unknown) => T | null): T[] =>
  Array.isArray(value) ? value.map(parse).filter((item): item is T => item !== null) : [];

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

function parseTerms(value: Record<string, unknown>): BillingTerms | null {
  if (!text(value.planCode) || !int(value.buyers)) return null;
  return {
    planCode: value.planCode,
    buyers: value.buyers,
    helpers: int(value.helpers) ? value.helpers : 0,
    storageGb: int(value.storageGb) ? value.storageGb : 0
  };
}

function parseSubscription(value: unknown): BillingSubscription | null {
  if (!isRecord(value) || !day(value.endsOn)) return null;
  const terms = parseTerms(value);
  if (!terms) return null;
  const later = isRecord(value.next) ? value.next : null;
  const laterTerms = later && parseTerms(later);
  return {
    ...terms,
    source: textOrNull(value.source) ?? 'manual',
    monthCents: int(value.monthCents) ? value.monthCents : null,
    endsOn: value.endsOn,
    daysLeft: int(value.daysLeft) ? value.daysLeft : 0,
    active: value.active === true,
    next:
      later && laterTerms && day(later.startsOn) && day(later.endsOn)
        ? { ...laterTerms, startsOn: later.startsOn, endsOn: later.endsOn }
        : null
  };
}

export function parseBillingInvoice(value: unknown): BillingInvoice | null {
  if (
    !isRecord(value) ||
    !text(value.id) ||
    !oneOf(BILLING_KINDS, value.kind) ||
    !oneOf(BILLING_STATUSES, value.status) ||
    !oneOf(BILLING_METHODS, value.method) ||
    !int(value.amountCents) ||
    !int(value.dueCents) ||
    !text(value.createdAt) ||
    !text(value.expiresAt)
  )
    return null;
  return {
    id: value.id,
    teamId: textOrNull(value.teamId),
    kind: value.kind,
    planCode: textOrNull(value.planCode),
    buyers: int(value.buyers) ? value.buyers : 0,
    helpers: int(value.helpers) ? value.helpers : 0,
    storageGb: int(value.storageGb) ? value.storageGb : 0,
    months: int(value.months) ? value.months : null,
    cells: int(value.cells) ? value.cells : null,
    priceCents: int(value.priceCents) ? value.priceCents : value.amountCents,
    creditCents: int(value.creditCents) ? value.creditCents : 0,
    amountCents: value.amountCents,
    bonusCents: int(value.bonusCents) ? value.bonusCents : 0,
    dueCents: value.dueCents,
    receivedCents: int(value.receivedCents) ? value.receivedCents : 0,
    method: value.method,
    status: value.status,
    underpaid: value.reason === 'UNDERPAID',
    checkoutUrl:
      text(value.checkoutUrl) && /^https?:\/\//u.test(value.checkoutUrl) ? value.checkoutUrl : null,
    startsOn: day(value.startsOn) ? value.startsOn : null,
    endsOn: day(value.endsOn) ? value.endsOn : null,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    paidAt: textOrNull(value.paidAt),
    refundedAt: textOrNull(value.refundedAt)
  };
}

/** Anything that is not a whole, open reply is «paying is closed»: no entry, no screen. */
export function parseBillingOverview(value: unknown): BillingOverview {
  if (!isRecord(value) || value.enabled !== true) return { enabled: false };
  const catalog = parseBillingCatalog(value.catalog);
  const methods = some(value.methods, item =>
    isRecord(item) && oneOf(BILLING_METHODS, item.kind)
      ? { kind: item.kind, minCents: int(item.minCents) ? item.minCents : 0 }
      : null
  );
  if (!catalog || methods.length === 0) return { enabled: false };
  return {
    enabled: true,
    catalog,
    methods,
    bonusCents: int(value.bonusCents) ? value.bonusCents : 0,
    maxSpaces: int(value.maxSpaces) ? value.maxSpaces : 1,
    spaces: some(value.spaces, item =>
      isRecord(item) && text(item.id)
        ? {
            id: item.id,
            name: textOrNull(item.name) ?? '',
            subscription: parseSubscription(item.subscription)
          }
        : null
    ),
    waiting: parseSubscription(value.waiting),
    invoices: some(value.invoices, parseBillingInvoice)
  };
}

const refusal = (value: unknown): BillingRefusal =>
  oneOf(BILLING_REFUSALS, value) ? value : 'UNKNOWN';

export function parseBillingQuote(value: unknown): BillingQuote {
  if (!isRecord(value) || value.ok !== true)
    return { ok: false, code: refusal(isRecord(value) ? value.code : null) };
  if (
    !int(value.priceCents) ||
    !int(value.amountCents) ||
    !day(value.startsOn) ||
    !day(value.endsOn)
  )
    return { ok: false, code: 'UNKNOWN' };
  return {
    ok: true,
    priceCents: value.priceCents,
    creditCents: int(value.creditCents) ? value.creditCents : 0,
    creditDays: int(value.creditDays) ? value.creditDays : 0,
    amountCents: value.amountCents,
    starts: oneOf(BILLING_STARTS, value.starts) ? value.starts : null,
    startsOn: value.startsOn,
    endsOn: value.endsOn,
    lostDays: int(value.lostDays) ? value.lostDays : 0,
    bonusCents: int(value.bonusCents) ? value.bonusCents : 0
  };
}

export function parseBillingCreated(value: unknown): BillingCreated {
  const invoice = isRecord(value) && value.ok === true ? parseBillingInvoice(value.invoice) : null;
  if (invoice) return { ok: true, replay: isRecord(value) && value.replay === true, invoice };
  return {
    ok: false,
    code: refusal(isRecord(value) ? value.code : null),
    amountCents: isRecord(value) && int(value.amountCents) ? value.amountCents : null
  };
}

/** Null while the plan has no helpers' seats: then there is nothing to show. */
export function parseTeamSeats(value: unknown): TeamSeats | null {
  if (!isRecord(value) || value.split !== true) return null;
  const side = (item: unknown) =>
    isRecord(item) && int(item.total) && int(item.used)
      ? { total: item.total, used: item.used }
      : null;
  const kinds = (item: unknown): Record<string, SeatKind> =>
    isRecord(item)
      ? Object.fromEntries(
          Object.entries(item).filter(
            (entry): entry is [string, SeatKind] => entry[1] === 'buyer' || entry[1] === 'helper'
          )
        )
      : {};
  const buyers = side(value.buyers);
  const helpers = side(value.helpers);
  if (!buyers || !helpers) return null;
  return { buyers, helpers, members: kinds(value.members), invitations: kinds(value.invitations) };
}

/** The price list while paying is open; null while it is closed. */
export const parseBillingOpen = (value: unknown): BillingCatalog | null =>
  isRecord(value) && value.enabled === true ? parseBillingCatalog(value.catalog) : null;
