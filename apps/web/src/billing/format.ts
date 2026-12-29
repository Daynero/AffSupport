import type { BillingInvoice, BillingRefusal, BillingTerms } from '@video-compressor/shared';
import { translate, type Language, type TranslationKey } from '../i18n';
import { pluralRules } from '../lib/plural-rules';
import { tariffPlanSpec } from '../lib/tariff-plans';

const LOCALE = { uk: 'uk-UA', en: 'en-US' } as const;

export const numberText = (language: Language, value: number) =>
  new Intl.NumberFormat(LOCALE[language], { maximumFractionDigits: 2 }).format(value);

/** «$69,50», «$70»: cents only where there are any. */
export function money(language: Language, cents: number): string {
  const digits = cents % 100 ? 2 : 0;
  return `$${new Intl.NumberFormat(LOCALE[language], {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(cents / 100)}`;
}

/** «130 ГБ», «1,5 ТБ». */
export const storageText = (language: Language, gb: number) =>
  gb < 1000
    ? translate(language, 'billingGb', { n: numberText(language, gb) })
    : translate(language, 'billingTb', { n: numberText(language, Math.round(gb / 10) / 100) });

const COUNTED = {
  buyer: ['billingBuyersOne', 'billingBuyersFew', 'billingBuyersMany'],
  helper: ['billingHelpersOne', 'billingHelpersFew', 'billingHelpersMany'],
  day: ['billingDaysOne', 'billingDaysFew', 'billingDaysMany'],
  month: ['billingMonthsOne', 'billingMonthsFew', 'billingMonthsMany'],
  cell: ['billingCellsOne', 'billingCellsFew', 'billingCellsMany'],
  minute: ['billingMinutesOne', 'billingMinutesFew', 'billingMinutesMany']
} as const satisfies Record<string, readonly [TranslationKey, TranslationKey, TranslationKey]>;

export function counted(language: Language, what: keyof typeof COUNTED, n: number): string {
  const category = pluralRules(language).select(n);
  const key = COUNTED[what][category === 'one' ? 0 : category === 'few' ? 1 : 2];
  return translate(language, key, { n: numberText(language, n) });
}

export function planTitle(language: Language, code: string | null): string {
  const spec = tariffPlanSpec(code);
  return spec ? translate(language, spec.nameKey) : (code ?? '');
}

/** «3 баєри, 2 помічники», and one buyer alone is not worth saying. */
const peopleText = (language: Language, buyers: number, helpers: number) =>
  [
    buyers > 1 ? counted(language, 'buyer', buyers) : '',
    helpers > 0 ? counted(language, 'helper', helpers) : ''
  ].filter(Boolean);

/** «Команда, 3 баєри, 2 помічники, +50 ГБ». */
export const termsText = (language: Language, terms: BillingTerms) =>
  [
    planTitle(language, terms.planCode),
    ...peopleText(language, terms.buyers, terms.helpers),
    terms.storageGb > 0 ? `+${storageText(language, terms.storageGb)}` : ''
  ]
    .filter(Boolean)
    .join(', ');

/** What was added to a plan that runs: «+1 баєр, +50 ГБ». */
export const addedText = (
  language: Language,
  added: { buyers: number; helpers: number; storageGb: number }
) =>
  [
    added.buyers > 0 ? `+${counted(language, 'buyer', added.buyers)}` : '',
    added.helpers > 0 ? `+${counted(language, 'helper', added.helpers)}` : '',
    added.storageGb > 0 ? `+${storageText(language, added.storageGb)}` : ''
  ]
    .filter(Boolean)
    .join(', ');

export function invoiceText(language: Language, invoice: BillingInvoice): string {
  if (invoice.kind === 'cells') return counted(language, 'cell', invoice.cells ?? 0);
  if (invoice.kind === 'adjust') return addedText(language, invoice);
  return termsText(language, { ...invoice, planCode: invoice.planCode ?? '' });
}

const REFUSALS: Partial<Record<BillingRefusal, TranslationKey>> = {
  BILLING_OFF: 'billingRefusedOff',
  CHOOSE_SPACE: 'billingRefusedSpace',
  SPACE_LIMIT: 'billingRefusedSpaceLimit',
  SPACE_NOT_YOURS: 'billingRefusedSpace',
  SPACE_ON_TEAM: 'billingRefusedOnTeam',
  SEATS_IN_USE: 'billingRefusedSeatsInUse',
  CHANGE_SCHEDULED: 'billingRefusedScheduled',
  TERM_TOO_LONG: 'billingRefusedTerm',
  NO_ACTIVE_PLAN: 'billingRefusedNoPlan',
  METHOD_UNAVAILABLE: 'billingRefusedMethod',
  AMOUNT_TOO_SMALL: 'billingRefusedMethod',
  PROVIDER_UNAVAILABLE: 'billingRefusedProvider',
  TOO_MANY_INVOICES: 'billingRefusedTooMany',
  PRICE_CHANGED: 'billingRefusedPrice',
  BONUS_TOO_SMALL: 'billingRefusedBonus',
  PROMO_NOT_FOUND: 'promoCodeNotFound',
  // Paying now would leave the code out for good, so it says more than the field of the showcase.
  PROMO_RATE_LIMITED: 'billingCodeLater',
  REFERRAL_SELF: 'referralSelf',
  REFERRAL_MUTUAL: 'referralMutual',
  REFERRAL_ALREADY_BOUND: 'referralAlreadyBound',
  REFERRAL_NOT_FIRST: 'referralNotFirst'
};
export const refusalKey = (code: BillingRefusal): TranslationKey =>
  REFUSALS[code] ?? 'billingRefusedOther';
