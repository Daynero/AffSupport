import type { Language, TranslationKey } from '../i18n';

/**
 * The plan grid, in one place (093, FR-003).
 *
 * The name a person reads for a plan and the price shown beside it come from here, never from
 * a string typed into a component. The server keeps its own rows; this file is what the
 * screens print. Pure data: nothing from `team/**` is imported, so a public page may use it.
 */

export type TariffPlanCode = 'student' | 'start' | 'solo' | 'lead';

export interface TariffPlanSpec {
  code: TariffPlanCode;
  /** The locale key of the plan's name. */
  nameKey: TranslationKey;
  /** Dollars a month for the seats the plan includes. */
  priceMonthUsd: number;
  /** Seats in that price. */
  seatsIncluded: number;
  /** Dollars a month for each seat beyond the included ones. */
  extraSeatUsd: number;
  /** Storage per seat, in GB. */
  storageGbPerSeat: number;
  /** Cells per seat. */
  cellsPerSeat: number;
  /** How often the cells come back; the one place the unit lives (an assumption until the owner confirms it). */
  cellsPeriod: 'day';
  /** Whether the plan is offered on the showcase. */
  public: boolean;
  /**
   * Whether storage and cells can be bought on top of the plan. A seat can be added only where
   * `extraSeatUsd` is above zero — that is the Team plan alone.
   */
  addonsAllowed: boolean;
  /** The plan the page recommends (one at most). */
  recommended: boolean;
}

export const TARIFF_PLANS: Readonly<Record<TariffPlanCode, TariffPlanSpec>> = {
  student: {
    code: 'student',
    nameKey: 'tariffPlanNameStudent',
    priceMonthUsd: 0,
    seatsIncluded: 1,
    extraSeatUsd: 0,
    storageGbPerSeat: 2,
    cellsPerSeat: 15,
    cellsPeriod: 'day',
    public: false,
    addonsAllowed: false,
    recommended: false
  },
  start: {
    code: 'start',
    nameKey: 'tariffPlanNameStart',
    priceMonthUsd: 5,
    seatsIncluded: 1,
    extraSeatUsd: 0,
    storageGbPerSeat: 5,
    cellsPerSeat: 30,
    cellsPeriod: 'day',
    public: true,
    addonsAllowed: false,
    recommended: false
  },
  solo: {
    code: 'solo',
    nameKey: 'tariffPlanNameSolo',
    priceMonthUsd: 20,
    seatsIncluded: 1,
    // Solo is one person: storage and cells can be added, a seat cannot (the server refuses
    // it too, `private.checked_tariff_terms`). A second person is the Team plan.
    extraSeatUsd: 0,
    storageGbPerSeat: 30,
    cellsPerSeat: 60,
    cellsPeriod: 'day',
    public: true,
    addonsAllowed: true,
    recommended: true
  },
  lead: {
    code: 'lead',
    nameKey: 'tariffPlanNameLead',
    priceMonthUsd: 30,
    seatsIncluded: 2,
    extraSeatUsd: 10,
    storageGbPerSeat: 30,
    cellsPerSeat: 60,
    cellsPeriod: 'day',
    public: true,
    addonsAllowed: true,
    recommended: false
  }
};

export function tariffPlanSpec(code: string | null | undefined): TariffPlanSpec | null {
  return code && Object.prototype.hasOwnProperty.call(TARIFF_PLANS, code)
    ? TARIFF_PLANS[code as TariffPlanCode]
    : null;
}

/** The plans a public page offers, in the order they are shown. */
export function publicTariffPlans(): TariffPlanSpec[] {
  return Object.values(TARIFF_PLANS).filter(plan => plan.public);
}

/**
 * What a plan costs and holds for a number of people: the included seats cost the plan's price,
 * every seat beyond them its extra-seat price; storage and cells are per seat.
 */
export function tariffTotals(
  plan: TariffPlanSpec,
  people: number
): { priceMonthUsd: number; storageGb: number; cells: number; seats: number } {
  const seats = Math.max(plan.seatsIncluded, Math.floor(people));
  return {
    seats,
    priceMonthUsd: plan.priceMonthUsd + (seats - plan.seatsIncluded) * plan.extraSeatUsd,
    storageGb: seats * plan.storageGbPerSeat,
    cells: seats * plan.cellsPerSeat
  };
}

/**
 * What an action costs in cells, for the «≈ how much work is that» line beside a plan's cells.
 * These are the real prices (packages/shared/src/team/ai-credits.ts, price table v1), copied
 * here so an open page does not pull the space's code; `tests/public-pages.test.tsx` fails when
 * a copy and its price function disagree.
 *
 * - auto-inserts for one video with a voice-over of up to a minute, one variation: 1 + 1;
 * - a minute of transcript translated (900 characters): 1.
 */
export const CELLS_EXAMPLE = { insertsVideo: 2, translationMinute: 1 } as const;

/** How many of each a number of cells buys, rounded down. */
export function cellsExample(cells: number): { videos: number; minutes: number } {
  return {
    videos: Math.floor(cells / CELLS_EXAMPLE.insertsVideo),
    minutes: Math.floor(cells / CELLS_EXAMPLE.translationMinute)
  };
}

/** A year is billed as this many months. */
export const YEAR_MONTHS_CHARGED = 10;

/** What a plan costs for a year for a monthly price: the monthly price times the months charged. */
export function yearlyUsd(monthlyUsd: number): number {
  return monthlyUsd * YEAR_MONTHS_CHARGED;
}

/** What a plan costs for a year for a number of people (the base and each extra seat are both yearly). */
export function tariffYearTotals(plan: TariffPlanSpec, people: number) {
  const totals = tariffTotals(plan, people);
  return { ...totals, priceYearUsd: yearlyUsd(totals.priceMonthUsd) };
}

/** The plan shown as recommended, if any. */
export function recommendedTariffPlan(): TariffPlanSpec | null {
  return Object.values(TARIFF_PLANS).find(plan => plan.recommended) ?? null;
}

export interface TariffAddon {
  /** What one pack adds: GB for storage, cells for cells. */
  amount: number;
  priceUsd: number;
}

/** Packs bought on top of a plan that allows it. The seat price is the plan's `extraSeatUsd`. */
export const TARIFF_ADDONS = {
  /** Storage, per month. */
  storage: [
    { amount: 10, priceUsd: 1.5 },
    { amount: 50, priceUsd: 6 },
    { amount: 200, priceUsd: 20 }
  ],
  /** Cells, one time; they do not expire. */
  cells: [
    { amount: 100, priceUsd: 1.5 },
    { amount: 500, priceUsd: 5 },
    { amount: 2000, priceUsd: 15 }
  ]
} as const satisfies Record<string, readonly TariffAddon[]>;

/** The referral bonus for someone who comes with a friend's code. */
export const REFERRAL = {
  percent: 15,
  months: 12,
  bonusDays: 60,
  cellsMultiplier: 2,
  /** Days an accrual waits before it reaches the bonus account. */
  holdDays: 30,
  /** The least that can be withdrawn in USDT, in dollars. */
  minPayoutUsd: 20
} as const;

/** What a team of this size costs a month. */
export function teamPriceMonthUsd(people: number): number {
  return tariffTotals(TARIFF_PLANS.lead, people).priceMonthUsd;
}

/** What one person of a team of this size costs a month. */
export function teamPricePerPersonUsd(people: number): number {
  const totals = tariffTotals(TARIFF_PLANS.lead, people);
  return totals.priceMonthUsd / totals.seats;
}

/** «$1,5» in Ukrainian, «$1.5» in English: the number is written by the platform, per language. */
export function formatUsd(language: Language, amount: number): string {
  return `$${new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-US', { maximumFractionDigits: 2 }).format(amount)}`;
}
