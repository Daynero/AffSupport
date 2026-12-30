import { compareNames } from '../team/explorer/sort';

/**
 * How the Studio's home is laid out: what is changed last, what is made last, or by name. The two
 * orders by time are told in parts («Today», «Yesterday», «This week», «Earlier», then months), so
 * hundreds of cards read as a few short lists. Pure: the home draws what comes out of here.
 */
export const HOME_ORDERS = ['recent', 'new', 'name'] as const;
export type HomeOrder = (typeof HOME_ORDERS)[number];

export interface HomeItem {
  id: string;
  /** The tool it was made with, or the landing editor. */
  kind: string;
  name: string;
  changedAt: number;
  createdAt: number;
}

/** The moment a card stands by, and says, in this order. */
export const momentOf = (item: HomeItem, order: HomeOrder): number =>
  order === 'new' ? item.createdAt : item.changedAt;

/** Cards of one name or one moment keep a place of their own, or a redraw would shuffle them. */
export function inOrder<T extends HomeItem>(items: readonly T[], order: HomeOrder): T[] {
  const later = (one: T, other: T) => momentOf(other, order) - momentOf(one, order);
  const named = (one: T, other: T) => compareNames(one.name, other.name);
  const [first, second] = order === 'name' ? [named, later] : [later, named];
  return [...items].sort(
    (one, other) =>
      first(one, other) ||
      second(one, other) ||
      (one.id < other.id ? -1 : one.id > other.id ? 1 : 0)
  );
}

/** A part of the home: a word for the near ones, a month (its first day) for the rest. */
export type TimeGroup = 'today' | 'yesterday' | 'week' | 'earlier' | { month: Date };

/** Days are the person's own, and a week starts on Monday. «Earlier» is the rest of this month. */
export function timeGroup(at: number, now: Date): TimeGroup {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const since = (date: Date) => at >= date.getTime();
  if (since(new Date(year, month, day))) return 'today';
  if (since(new Date(year, month, day - 1))) return 'yesterday';
  if (since(new Date(year, month, day - ((now.getDay() + 6) % 7)))) return 'week';
  if (since(new Date(year, month, 1))) return 'earlier';
  const date = new Date(at);
  return { month: new Date(date.getFullYear(), date.getMonth(), 1) };
}

export const groupKey = (group: TimeGroup): string =>
  typeof group === 'string' ? group : `${group.month.getFullYear()}-${group.month.getMonth() + 1}`;

/** «Листопад», with the year when it is not this one. */
export function monthTitle(month: Date, now: Date, locale: string): string {
  const name = new Intl.DateTimeFormat(locale, { month: 'long' }).format(month);
  const title = name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  return month.getFullYear() === now.getFullYear() ? title : `${title} ${month.getFullYear()}`;
}
