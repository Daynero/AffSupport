import { translate, type Language, type TranslationKey } from '../i18n';
import { pluralRules } from '../lib/plural-rules';

/*
 * Apart from the rest of `format.ts` on purpose: the space's history is on its first screen and says
 * «3 баєри», and that alone must not bring the prices and the refusals there.
 */
export const LOCALE = { uk: 'uk-UA', en: 'en-US' } as const;

export const numberText = (language: Language, value: number) =>
  new Intl.NumberFormat(LOCALE[language], { maximumFractionDigits: 2 }).format(value);

const COUNTED = {
  person: ['billingPeopleOne', 'billingPeopleFew', 'billingPeopleMany'],
  buyer: ['billingBuyersOne', 'billingBuyersFew', 'billingBuyersMany'],
  helper: ['billingHelpersOne', 'billingHelpersFew', 'billingHelpersMany'],
  day: ['billingDaysOne', 'billingDaysFew', 'billingDaysMany'],
  month: ['billingMonthsOne', 'billingMonthsFew', 'billingMonthsMany'],
  cell: ['billingCellsOne', 'billingCellsFew', 'billingCellsMany'],
  space: ['billingSpacesOne', 'billingSpacesFew', 'billingSpacesMany'],
  minute: ['billingMinutesOne', 'billingMinutesFew', 'billingMinutesMany']
} as const satisfies Record<string, readonly [TranslationKey, TranslationKey, TranslationKey]>;

export function counted(language: Language, what: keyof typeof COUNTED, n: number): string {
  const category = pluralRules(language).select(n);
  const key = COUNTED[what][category === 'one' ? 0 : category === 'few' ? 1 : 2];
  return translate(language, key, { n: numberText(language, n) });
}
