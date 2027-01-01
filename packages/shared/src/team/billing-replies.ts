import { isRecord } from './contract.js';
import { int, text } from './billing-values.js';
import {
  BILLING_KINDS,
  BILLING_METHODS,
  parseBillingCatalog,
  type BillingCatalog,
  type BillingKind,
  type BillingMethod,
  type BillingTerms
} from './billing.js';

/** What the server answers to a payer (099), and the parsers of it. */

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
  // The space stands on the plan of its team (101): its own days wait.
  'SPACE_ON_TEAM',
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
  // The code of the person who brought the payer: it is taken with the first payment for a plan.
  'PROMO_NOT_FOUND',
  'PROMO_RATE_LIMITED',
  // These two are activated on their own: a code with a plan in it, any code while the program is off.
  'CODE_IS_PLAN',
  'REFERRAL_OFF',
  'REFERRAL_SELF',
  'REFERRAL_MUTUAL',
  'REFERRAL_ALREADY_BOUND',
  'REFERRAL_NOT_FIRST',
  'UNKNOWN'
] as const;
export type BillingRefusal = (typeof BILLING_REFUSALS)[number];

/** Where a plan came from: `paid` is a payment, `manual` an administrator, `trial` the first days. */
export const BILLING_SOURCES = ['manual', 'trial', 'paid'] as const;
export type BillingSource = (typeof BILLING_SOURCES)[number];

export interface BillingSubscription extends BillingTerms {
  source: BillingSource;
  monthCents: number | null;
  endsOn: string;
  daysLeft: number;
  active: boolean;
  /** It has no last day, and more of it is taken with no payment. */
  stays?: true;
  /** A cheaper plan bought ahead: it takes this one's place on `startsOn`. */
  next: (BillingTerms & { startsOn: string; endsOn: string }) | null;
}
export interface BillingSpace {
  id: string;
  name: string;
  /** Storage is sold for it: its files are on Soty's side, not in Google Drive. */
  storage: boolean;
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
  /** The head tries the plan out (101): no money moves, and the payer says what became of it. */
  trial?: true;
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
      /** Paying is open for this person alone, without money (101). */
      trial?: true;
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
      /** The server's word for what this quote is: a purchase names it back. */
      seen: string;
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
const day = (value: unknown): value is string => typeof value === 'string' && DAY.test(value);
const textOrNull = (value: unknown) => (text(value) ? value : null);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

/** The items that can be read. */
const some = <T>(value: unknown, parse: (item: unknown) => T | null): T[] =>
  Array.isArray(value) ? value.map(parse).filter((item): item is T => item !== null) : [];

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
    source: BILLING_SOURCES.find(known => known === value.source) ?? 'manual',
    monthCents: int(value.monthCents) ? value.monthCents : null,
    endsOn: value.endsOn,
    daysLeft: int(value.daysLeft) ? value.daysLeft : 0,
    active: value.active === true,
    ...(value.stays === true ? { stays: true as const } : {}),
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
    refundedAt: textOrNull(value.refundedAt),
    ...(value.trial === true ? { trial: true as const } : {})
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
            storage: item.storage === true,
            subscription: parseSubscription(item.subscription)
          }
        : null
    ),
    waiting: parseSubscription(value.waiting),
    invoices: some(value.invoices, parseBillingInvoice),
    ...(value.trial === true ? { trial: true as const } : {})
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
    !day(value.endsOn) ||
    typeof value.seen !== 'string'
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
    bonusCents: int(value.bonusCents) ? value.bonusCents : 0,
    seen: value.seen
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
