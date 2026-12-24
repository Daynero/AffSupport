import { useI18n, type Language } from '../../i18n';
import { pluralRules } from '../../lib/plural-rules';
import { addedText, storageText } from '../format';

/**
 * The words of growing by itself. They live in this chunk and not in the site's dictionary: the
 * owner of a «Команда» alone reads them, and the first screen does not carry them for the rest.
 */
const uk = {
  title: 'Авторозширення',
  settings: 'Налаштування',
  decision: 'Потрібне ваше рішення',
  due: 'Чекає на оплату',
  ofMonth: 'із {sum} на місяць',
  aMonth: '{sum} на місяць',
  ofSize: 'із {size}',
  left: 'залишилося {sum}',
  free: 'вільно {size}',
  reserved: 'зарезервовано {what}',
  over: '{sum} понад межу',
  seats: '{used} із {total}',
  seatsReserved: '{n} зарезервовано',
  seatsAskOne: '{n} чекає рішення',
  seatsAskMany: '{n} чекають рішення',
  seatBuyer: 'місце баєра',
  seatHelper: 'місце помічника',
  upload: 'завантаження {size}',
  planLimit: 'Тариф більше не розширюється',
  freeUp: 'Звільнити місце',
  change: '{before} → {after} на місяць',
  pay: 'Оплатити {sum} до {date}',
  raise: 'Підняти межу до {budget} і оплатити {sum}',
  raiseOnly: 'Підняти межу до {budget}',
  conflict: 'Налаштування вже змінено. Перевірте ще раз.',
  renewal: 'При продовженні',
  renewAsIs: 'Продовжити без змін',
  people: 'Хто скільки займає',
  period: 'за {days}',
  own: 'Власні',
  helper: 'помічник',
  gone: 'поза командою',
  noName: 'Без імені',
  shared: 'Спільне',
  group: 'Група',
  groupOf: 'Група: {name}',
  noGroup: 'Без групи',
  limit: 'Межа групи',
  limitOf: 'Межа групи: {name}',
  noLimit: 'Без межі',
  gb: 'ГБ',
  save: 'Зберегти',
  enable: 'Увімкнути',
  budget: 'Місячний бюджет',
  budgetNeeded: 'Вкажіть бюджет',
  below: 'Нижче за чинну ціну на {sum}',
  addSeats: 'Додавати місця',
  addStorage: 'Розширювати сховище',
  shrink: 'Зменшувати при продовженні',
  now: 'Зараз',
  oneBuyer: 'Ще один баєр',
  oneHelper: 'Ще один помічник',
  oneStorage: 'Ще {size}',
  payment: 'Оплата',
  paymentHow: 'рахунок вам, до {date}',
  log: 'Журнал',
  more: 'Показати ще',
  logUpload: 'Завантаження',
  logReserved: 'зарезервовано',
  logOver: 'понад межу',
  logPlanLimit: 'межа тарифу',
  logGroupLimit: 'межа групи',
  logUsed: 'використано',
  logUnused: 'файл не надійшов',
  logGone: 'скасовано',
  logPaid: 'оплачено',
  logFree: 'вільне місце',
  logAllowed: 'дозволено',
  logDue: 'чекає на оплату',
  logGrown: 'Тариф розширено',
  logReduced: 'Тариф зменшено',
  logJoined: 'Помічника додано до групи',
  logLeft: 'Помічника прибрано з групи',
  logLimit: 'Межа групи {size}',
  logNoLimit: 'Межу групи знято',
  logBudget: 'Бюджет {before} → {after}',
  logOn: 'Налаштування збережено',
  logOff: 'Авторозширення вимкнено'
};

export type ExpansionWord = keyof typeof uk;

const en: Record<ExpansionWord, string> = {
  title: 'Auto-expansion',
  settings: 'Settings',
  decision: 'Your decision is needed',
  due: 'Waiting for payment',
  ofMonth: 'of {sum} a month',
  aMonth: '{sum} a month',
  ofSize: 'of {size}',
  left: '{sum} left',
  free: '{size} free',
  reserved: '{what} reserved',
  over: '{sum} over the limit',
  seats: '{used} of {total}',
  seatsReserved: '{n} reserved',
  seatsAskOne: '{n} needs a decision',
  seatsAskMany: '{n} need a decision',
  seatBuyer: 'buyer seat',
  seatHelper: 'helper seat',
  upload: 'upload of {size}',
  planLimit: 'The plan cannot grow any further',
  freeUp: 'Free up space',
  change: '{before} → {after} a month',
  pay: 'Pay {sum} until {date}',
  raise: 'Raise the limit to {budget} and pay {sum}',
  raiseOnly: 'Raise the limit to {budget}',
  conflict: 'The settings have changed. Check them again.',
  renewal: 'At renewal',
  renewAsIs: 'Renew unchanged',
  people: 'Who takes how much',
  period: 'in {days}',
  own: 'Own',
  helper: 'helper',
  gone: 'not in the team',
  noName: 'No name',
  shared: 'Shared',
  group: 'Group',
  groupOf: 'Group: {name}',
  noGroup: 'No group',
  limit: 'Group limit',
  limitOf: 'Group limit: {name}',
  noLimit: 'No limit',
  gb: 'GB',
  save: 'Save',
  enable: 'Turn on',
  budget: 'Monthly budget',
  budgetNeeded: 'Enter a budget',
  below: 'Below the current price by {sum}',
  addSeats: 'Add seats',
  addStorage: 'Expand storage',
  shrink: 'Reduce at renewal',
  now: 'Now',
  oneBuyer: 'One more buyer',
  oneHelper: 'One more helper',
  oneStorage: '{size} more',
  payment: 'Payment',
  paymentHow: 'an invoice to you, until {date}',
  log: 'Journal',
  more: 'Show more',
  logUpload: 'Upload',
  logReserved: 'reserved',
  logOver: 'over the limit',
  logPlanLimit: 'plan limit',
  logGroupLimit: 'group limit',
  logUsed: 'used',
  logUnused: 'the file never came',
  logGone: 'canceled',
  logPaid: 'paid',
  logFree: 'free room',
  logAllowed: 'allowed',
  logDue: 'waiting for payment',
  logGrown: 'Plan expanded',
  logReduced: 'Plan reduced',
  logJoined: 'Helper added to a group',
  logLeft: 'Helper removed from a group',
  logLimit: 'Group limit {size}',
  logNoLimit: 'Group limit removed',
  logBudget: 'Budget {before} → {after}',
  logOn: 'Settings saved',
  logOff: 'Auto-expansion turned off'
};

export const expansionWords = { uk, en };

type Values = Record<string, string | number>;

export function useExpansionWords() {
  const { language } = useI18n();
  return (key: ExpansionWord, values: Values = {}) =>
    expansionWords[language][key].replace(/\{(\w+)\}/gu, (_, name: string) =>
      String(values[name] ?? '')
    );
}

/** «1 чекає», «2 чекають». */
export const askWord = (language: Language, n: number): ExpansionWord =>
  pluralRules(language).select(n) === 'one' ? 'seatsAskOne' : 'seatsAskMany';

/** The gigabytes a plan is sold in; a file too small for them is not «0 ГБ». */
export function sizeText(language: Language, bytes: number): string {
  const gb = bytes / 1e9;
  if (gb > 0 && gb < 0.1) return `<${storageText(language, 0.1)}`;
  return storageText(language, gb < 10 ? Math.round(gb * 10) / 10 : Math.round(gb));
}

/** «+12 ГБ», «−40 ГБ»; nothing when nothing changed. */
export const changeText = (language: Language, bytes: number): string =>
  bytes === 0 ? '' : `${bytes > 0 ? '+' : '−'}${sizeText(language, Math.abs(bytes))}`;

/** What a renewal leaves out: «−2 баєри, −50 ГБ». */
export const fewerText = (
  language: Language,
  fewer: { buyers: number; helpers: number; storageGb: number }
): string => addedText(language, fewer).replaceAll('+', '−');
