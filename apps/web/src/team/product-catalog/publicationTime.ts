import { fromAbsolute, type ZonedDateTime } from '@internationalized/date';

/*
 * Where a deferred video link's day and time start (owner, 2026-12-20). Never in the past:
 *  - «Запам'ятати час» off: an hour from now;
 *  - on: the remembered time today, or tomorrow once that time has come today;
 *  - a time typed or picked: the same, today or tomorrow, unless a later day was chosen.
 * Only the time of day is remembered, never the day. Everything runs in the form's zone, which
 * starts as the person's own.
 */

/** What a person asked Soty to keep. `time` survives «remember» being switched off. */
export interface PublicationTimePreference {
  remember: boolean;
  time: string | null;
}

export const NO_PUBLICATION_TIME: PublicationTimePreference = Object.freeze({
  remember: false,
  time: null
});

export const PUBLICATION_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

/** The server refuses a link due within a minute; a time that close counts as passed. */
const LEAD_MINUTES = 1;

const pad = (value: number) => String(value).padStart(2, '0');
const dayOf = (value: ZonedDateTime) => `${value.year}-${pad(value.month)}-${pad(value.day)}`;
const clockOf = (value: ZonedDateTime) => `${pad(value.hour)}:${pad(value.minute)}`;

function zonedNow(zone: string, now: number): ZonedDateTime {
  try {
    return fromAbsolute(now, zone);
  } catch {
    return fromAbsolute(now, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  }
}

/** Today in the zone, or tomorrow when that time of day has already come there. */
export function publicationDayFor(time: string, zone: string, now = Date.now()): string {
  const soonest = zonedNow(zone, now).add({ minutes: LEAD_MINUTES });
  // The lead may cross midnight: «today» is then already the next day.
  return dayOf(time <= clockOf(soonest) ? soonest.add({ days: 1 }) : soonest);
}

/** An hour from now in the zone. */
export function publicationHourFromNow(
  zone: string,
  now = Date.now()
): { date: string; time: string } {
  const next = zonedNow(zone, now).add({ hours: 1 });
  return { date: dayOf(next), time: clockOf(next) };
}

/** The day and time a schedule starts with when «add later» is switched on. */
export function publicationStart(
  preference: PublicationTimePreference,
  zone: string,
  now = Date.now()
): { date: string; time: string } {
  const time = preference.remember ? preference.time : null;
  if (time && PUBLICATION_TIME.test(time))
    return { date: publicationDayFor(time, zone, now), time };
  return publicationHourFromNow(zone, now);
}

/**
 * The day after the time was changed: today, or tomorrow once it has passed. A later day the
 * person chose stays; only today, tomorrow, a past day or none follow the time.
 */
export function publicationDayAfterTimeChange(
  date: string,
  time: string,
  zone: string,
  now = Date.now()
): string {
  if (!PUBLICATION_TIME.test(time)) return date;
  const tomorrow = dayOf(zonedNow(zone, now).add({ days: 1 }));
  if (/^\d{4}-\d{2}-\d{2}$/u.test(date) && date > tomorrow) return date;
  return publicationDayFor(time, zone, now);
}

/** Whether this day and time are already past (or within the server's minute) in the zone. */
export function publicationTimeHasPassed(
  date: string,
  time: string,
  zone: string,
  now = Date.now()
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !PUBLICATION_TIME.test(time)) return !date;
  const soonest = zonedNow(zone, now).add({ minutes: LEAD_MINUTES });
  const today = dayOf(soonest);
  return date < today || (date === today && time <= clockOf(soonest));
}
