import type { HolidayId } from '../lib/holiday-gate';

/**
 * What each holiday looks like: its sheet, fetched when the season starts, and
 * whether it lets snow fall. A holiday in the calendar (lib/holiday-gate.ts)
 * without an entry here draws nothing.
 *
 * Next ones go here the same way: `easter`, `independence`, `halloween` — a
 * sheet of their own in styles/holiday-<id>.lazy.css, keyed by the attribute
 * the layer sets on <html> (`data-holiday="<id>"`), and their window in the
 * calendar.
 */
export interface HolidayTheme {
  load: () => Promise<unknown>;
  snow: boolean;
}

export const HOLIDAY_THEMES: Partial<Record<HolidayId, HolidayTheme>> = {
  winter: { load: () => import('../styles/holiday-winter.lazy.css'), snow: true }
};
