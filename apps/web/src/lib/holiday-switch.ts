import { useCallback } from 'react';
import { analytics } from '../analytics/service';
import {
  HOLIDAY_CHANGE_EVENT,
  HOLIDAY_STORAGE_KEY,
  holidayOn,
  useHolidayWanted
} from './holiday-gate';
import { repaint } from './repaint';

let switchedOnAt = 0;
/** Whether the look is arriving because it was just asked for, rather than with the page. */
export function holidayJustSwitchedOn(): boolean {
  return Date.now() - switchedOnAt < 5_000;
}

/**
 * The decorations' switch, for the screens that show it (the account's
 * appearance, the profile menu). `holiday` is the season — null outside every
 * window, and the switch is then not shown; `enabled` is this browser's choice.
 * Kept out of lib/holiday-gate.ts so the entry chunk carries only the check.
 */
export function useHolidayEnabled() {
  const enabled = useHolidayWanted();
  const setEnabled = useCallback((next: boolean) => {
    try {
      if (next) localStorage.removeItem(HOLIDAY_STORAGE_KEY);
      else localStorage.setItem(HOLIDAY_STORAGE_KEY, 'off');
    } catch {
      /* A browser that keeps nothing cannot remember the choice. */
    }
    analytics.track('setting_changed', {
      setting_name: 'holiday_theme',
      setting_value: next ? 'on' : 'off',
      flow_step: 'holiday_theme'
    });
    // Off, the look goes with the event; on, it arrives with its sheet and the layer repaints then.
    if (next) switchedOnAt = Date.now();
    const announce = () => window.dispatchEvent(new Event(HOLIDAY_CHANGE_EVENT));
    if (next) announce();
    else repaint(announce);
  }, []);
  const holiday = holidayOn();
  return { holiday, enabled, active: enabled ? holiday : null, setEnabled };
}
