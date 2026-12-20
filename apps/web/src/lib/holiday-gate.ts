import { useCallback, useEffect, useState } from 'react';
import { analytics } from '../analytics/service';

/**
 * Holiday decorations: the only part that ships in the starting chunks.
 *
 * It answers one question — "is a holiday on, and does this person want it?" —
 * and nothing else. Everything that draws (the hat, the snow, their sheet) lives
 * in the lazy `holiday/HolidayLayer` chunk and is fetched only when the answer
 * is yes, so outside a holiday's window, or once switched off, nothing of it
 * is downloaded.
 *
 * Adding a holiday: put its window here and its look in `holiday/themes.ts`.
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

const STORAGE_KEY = 'holiday-decorations';
const CHANGE_EVENT = 'soty-holiday-changed';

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
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * The season and the reader's choice, kept in step with the account page's
 * switch, the profile menu's and other tabs.
 *
 * `holiday` is the season (null outside every window, and the switch is then
 * not shown); `active` is the season this browser draws.
 */
export function useHolidayEnabled() {
  const [holiday] = useState(holidayOn);
  const [enabled, setEnabledState] = useState(holidayWanted);

  useEffect(() => {
    const sync = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== STORAGE_KEY) return;
      setEnabledState(holidayWanted());
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    try {
      if (next) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, 'off');
    } catch {
      /* A browser that keeps nothing still switches for this visit. */
    }
    setEnabledState(next);
    analytics.track('setting_changed', {
      setting_name: 'holiday_theme',
      setting_value: next ? 'on' : 'off',
      flow_step: 'holiday_theme'
    });
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);

  return { holiday, enabled, active: enabled ? holiday : null, setEnabled };
}
