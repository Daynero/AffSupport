import type { TranslationKey } from '../i18n';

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
  /** Whether the plan is offered on the showcase. */
  public: boolean;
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
    public: false
  },
  start: {
    code: 'start',
    nameKey: 'tariffPlanNameStart',
    priceMonthUsd: 5,
    seatsIncluded: 1,
    extraSeatUsd: 0,
    storageGbPerSeat: 5,
    cellsPerSeat: 30,
    public: true
  },
  solo: {
    code: 'solo',
    nameKey: 'tariffPlanNameSolo',
    priceMonthUsd: 20,
    seatsIncluded: 1,
    extraSeatUsd: 0,
    storageGbPerSeat: 30,
    cellsPerSeat: 60,
    public: true
  },
  lead: {
    code: 'lead',
    nameKey: 'tariffPlanNameLead',
    priceMonthUsd: 30,
    seatsIncluded: 2,
    extraSeatUsd: 10,
    storageGbPerSeat: 30,
    cellsPerSeat: 60,
    public: true
  }
};

export function tariffPlanSpec(code: string | null | undefined): TariffPlanSpec | null {
  return code && Object.prototype.hasOwnProperty.call(TARIFF_PLANS, code)
    ? TARIFF_PLANS[code as TariffPlanCode]
    : null;
}
