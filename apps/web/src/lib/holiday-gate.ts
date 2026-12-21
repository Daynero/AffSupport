import { useSyncExternalStore } from 'react';

/**
 * Holiday decorations: the only part that ships in the starting chunks.
 *
 * It answers one question — "is a holiday on, and does this person want it?" —
 * and nothing else. Everything that draws (the hat, the snow, their sheet) lives
 * in the lazy `holiday/HolidayLayer` chunk and is fetched only when the answer
 * is yes, so outside a holiday's window, or once switched off, nothing of it
 * is downloaded.
 *
 * The switch itself (with its analytics) is lib/holiday-switch.ts, read only by the
 * screens that show it. Adding a holiday: put its window here and its look in `holiday/themes.ts`.
 * The choice is this browser's, like the colour theme (one storage key, kept
 * in step across tabs), so it needs no account column and no migration.
 */

/** Every holiday the product can wear. Only those with a look in `holiday/themes.ts` draw. */
export type HolidayId = 'winter' | 'easter' | 'independence' | 'halloween';

/** A window in month-day form, inclusive; one that crosses the new year wraps. */
interface HolidayWindow {
  id: HolidayId;
  from: string;
  to: string;
}

/**
 * The calendar. Christmas and the New Year share one season: St Nicholas'
 * day (6 December) through the old New Year (14 January). The others are
 * placeholders for the frame — no look is drawn for them yet, so listing them
 * here would load nothing; they stay out until their theme exists.
 */
export const HOLIDAY_CALENDAR: readonly HolidayWindow[] = [
  { id: 'winter', from: '12-06', to: '01-14' }
];

export const HOLIDAY_STORAGE_KEY = 'holiday-decorations';
export const HOLIDAY_CHANGE_EVENT = 'soty-holiday-changed';

function monthDay(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The holiday whose window holds `now`, by the reader's own calendar day. */
export function holidayOn(now: Date = new Date()): HolidayId | null {
  const today = monthDay(now);
  for (const window of HOLIDAY_CALENDAR) {
    const inside =
      window.from <= window.to
        ? today >= window.from && today <= window.to
        : today >= window.from || today <= window.to;
    if (inside) return window.id;
  }
  return null;
}

/** False only when this browser has switched the decorations off. */
export function holidayWanted(): boolean {
  try {
    return localStorage.getItem(HOLIDAY_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Follows the switch wherever it is flipped: this tab's controls or another tab. */
function subscribe(onChange: () => void) {
  const sync = (event: Event) => {
    if (event instanceof StorageEvent && event.key !== HOLIDAY_STORAGE_KEY) return;
    onChange();
  };
  window.addEventListener(HOLIDAY_CHANGE_EVENT, sync);
  window.addEventListener('storage', sync);
  return () => {
    window.removeEventListener(HOLIDAY_CHANGE_EVENT, sync);
    window.removeEventListener('storage', sync);
  };
}

/** Whether this browser wants the decorations, kept in step with the switch. */
export function useHolidayWanted() {
  return useSyncExternalStore(subscribe, holidayWanted, () => true);
}

/** The holiday to draw now, or null: in its season and not switched off. */
export function useActiveHoliday(): HolidayId | null {
  const wanted = useHolidayWanted();
  return wanted ? holidayOn() : null;
}
