import { useEffect, useState } from 'react';
import type { HolidayId } from '../lib/holiday-gate';
import { holidayJustSwitchedOn } from '../lib/holiday-switch';
import { repaint } from '../lib/repaint';
import { HOLIDAY_THEMES } from './themes';

/** Which blocks catch the settled snow, drawn once a visit so the page is not the same every day. */
const SEED = String(Math.floor(Math.random() * 4));

/**
 * The holiday's look, mounted by Root only inside the season and only while the
 * decorations are on (lib/holiday-gate.ts).
 *
 * It fetches the holiday's sheet, then marks <html> with the holiday and the
 * seed; every rule of the sheet waits for that mark, so unmounting (the switch
 * turned off, another tab turning it off) takes the look away at once. The fall
 * of snow is one fixed element whose motion is CSS on the compositor; the only
 * script is the pause while the tab is hidden.
 */
export default function HolidayLayer({ holiday }: { holiday: HolidayId }) {
  const theme = HOLIDAY_THEMES[holiday];
  const [loaded, setLoaded] = useState<HolidayId | null>(null);

  useEffect(() => {
    let live = true;
    theme
      ?.load()
      .then(() => {
        if (!live) return;
        if (holidayJustSwitchedOn()) repaint(() => setLoaded(holiday));
        else setLoaded(holiday);
      })
      .catch(() => {
        /* Decoration only: a sheet that does not arrive leaves the page as it is. */
      });
    return () => {
      live = false;
    };
  }, [holiday, theme]);

  const ready = loaded === holiday;

  useEffect(() => {
    if (!ready) return;
    const root = document.documentElement;
    root.dataset.holiday = holiday;
    root.dataset.holidaySeed = SEED;
    const pause = () => root.classList.toggle('holiday-paused', document.hidden);
    pause();
    document.addEventListener('visibilitychange', pause);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      root.classList.remove('holiday-paused');
      delete root.dataset.holiday;
      delete root.dataset.holidaySeed;
    };
  }, [ready, holiday]);

  return ready && theme?.snow ? <div className="holiday-snow" aria-hidden="true" /> : null;
}
