/** Numbers and counts as the folder's window and the Finder mock write them. */

export function plural(count: number, one: string, few: string, many: string): string {
  const ten = count % 10;
  const hundred = count % 100;
  if (ten === 1 && hundred !== 11) return one;
  return ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14) ? few : many;
}

export const countFiles = (count: number) => `${count} ${plural(count, 'файл', 'файли', 'файлів')}`;

/** Why nothing goes up for now. */
export const STOPPED = { offline: 'Немає мережі', plan: 'Тариф скінчився' } as const;
/** What stands in the way, and how many files wait for it. */
export const andWaiting = (why: string, count: number) =>
  count ? `${why}, ${countFiles(count)} ${plural(count, 'чекає', 'чекають', 'чекають')}` : why;

const tenths = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
const round = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 });

/** Gigabytes: tenths matter while the number is small. */
export const gb = (value: number) => (value >= 20 ? round : tenths).format(value);
export const whole = (value: number) => round.format(value);

export function fileSize(megabytes: number): string {
  if (megabytes >= 1024) return `${tenths.format(megabytes / 1024)} ГБ`;
  return megabytes >= 1 ? `${round.format(megabytes)} МБ` : `${round.format(megabytes * 1024)} КБ`;
}
