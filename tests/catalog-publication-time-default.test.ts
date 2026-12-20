// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NO_PUBLICATION_TIME,
  publicationDayAfterTimeChange,
  publicationDayFor,
  publicationHourFromNow,
  publicationStart,
  publicationTimeHasPassed
} from '../apps/web/src/team/product-catalog/publicationTime';

const rpc = vi.fn();
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: (run: () => unknown) => run()
}));

const {
  legacyPublicationTime,
  loadPublicationTime,
  readPublicationTime,
  resetPublicationTimeStore
} = await import('../apps/web/src/team/product-catalog/publicationTimeStore');

/*
 * Owner, 2026-12-20: switching «add the video link later» on never offers a day that has passed.
 * «Запам'ятати час» off → an hour from now; on → that time today, or tomorrow once it has come.
 * A time typed follows the same rule. Only the time of day is kept.
 */

const KYIV = 'Europe/Kyiv';
/** Kyiv local wall clock → epoch, for a winter date (UTC+2). */
const kyivWinter = (local: string) => Date.parse(`${local}:00+02:00`);
const REMEMBER_2300 = { remember: true, time: '23:00' };

describe('switching «later» on', () => {
  it('with «remember» off is an hour from now, today', () => {
    expect(publicationStart(NO_PUBLICATION_TIME, KYIV, kyivWinter('2026-12-20T14:37'))).toEqual({
      date: '2026-12-20',
      time: '15:37'
    });
  });

  it('with «remember» off rolls past midnight into tomorrow', () => {
    expect(publicationStart(NO_PUBLICATION_TIME, KYIV, kyivWinter('2026-12-20T23:30'))).toEqual({
      date: '2026-12-21',
      time: '00:30'
    });
  });

  it('with «remember» off keeps an hour from now even when a time is stored', () => {
    expect(
      publicationStart({ remember: false, time: '09:00' }, KYIV, kyivWinter('2026-12-20T14:00'))
    ).toEqual({ date: '2026-12-20', time: '15:00' });
  });

  it('with «remember» on is that time today while it is still ahead', () => {
    expect(publicationStart(REMEMBER_2300, KYIV, kyivWinter('2026-12-20T22:10'))).toEqual({
      date: '2026-12-20',
      time: '23:00'
    });
  });

  it('with «remember» on is tomorrow once that time has come (23:10, kept 23:00)', () => {
    expect(publicationStart(REMEMBER_2300, KYIV, kyivWinter('2026-12-20T23:10'))).toEqual({
      date: '2026-12-21',
      time: '23:00'
    });
  });

  it('treats the very minute, and the minute before, as passed', () => {
    expect(publicationDayFor('23:00', KYIV, kyivWinter('2026-12-20T23:00'))).toBe('2026-12-21');
    expect(publicationDayFor('23:00', KYIV, kyivWinter('2026-12-20T22:59'))).toBe('2026-12-21');
    expect(publicationDayFor('23:00', KYIV, kyivWinter('2026-12-20T22:58'))).toBe('2026-12-20');
  });

  it('crosses midnight within the server’s minute', () => {
    // At 23:59:30 the soonest allowed instant is 00:00:30 of the 21st: 00:00 that day is gone.
    expect(publicationDayFor('00:00', KYIV, kyivWinter('2026-12-20T23:59') + 30_000)).toBe(
      '2026-12-22'
    );
    expect(publicationDayFor('00:05', KYIV, kyivWinter('2026-12-20T23:59') + 30_000)).toBe(
      '2026-12-21'
    );
  });

  it('rolls the last day of a month and of a year', () => {
    expect(publicationDayFor('08:00', KYIV, kyivWinter('2026-11-30T09:00'))).toBe('2026-12-01');
    expect(publicationDayFor('08:00', KYIV, kyivWinter('2026-12-31T09:00'))).toBe('2027-01-01');
    expect(publicationHourFromNow(KYIV, kyivWinter('2026-12-31T23:20'))).toEqual({
      date: '2027-01-01',
      time: '00:20'
    });
  });

  it('counts the day in the form’s zone, not in UTC', () => {
    // 00:30 on the 21st in Kyiv is still the 20th in UTC.
    expect(publicationDayFor('09:00', KYIV, Date.parse('2026-12-20T22:30:00Z'))).toBe('2026-12-21');
    expect(publicationDayFor('09:00', 'UTC', Date.parse('2026-12-20T22:30:00Z'))).toBe(
      '2026-12-21'
    );
    expect(publicationDayFor('23:00', 'UTC', Date.parse('2026-12-20T22:30:00Z'))).toBe(
      '2026-12-20'
    );
  });

  it('holds across the change to summer time', () => {
    // Kyiv moves 03:00 → 04:00 on 2027-03-28. At 02:30 (UTC+2) the next hour is 04:30 summer time.
    const beforeJump = Date.parse('2027-03-28T00:30:00Z');
    expect(publicationHourFromNow(KYIV, beforeJump)).toEqual({ date: '2027-03-28', time: '04:30' });
    expect(publicationStart({ remember: true, time: '10:00' }, KYIV, beforeJump)).toEqual({
      date: '2027-03-28',
      time: '10:00'
    });
    // The evening of the change: 10:00 has passed, tomorrow.
    expect(
      publicationStart({ remember: true, time: '10:00' }, KYIV, Date.parse('2027-03-28T17:00:00Z'))
    ).toEqual({ date: '2027-03-29', time: '10:00' });
    // And back to winter time on 2027-10-31.
    expect(
      publicationStart({ remember: true, time: '03:30' }, KYIV, Date.parse('2027-10-31T02:00:00Z'))
    ).toEqual({ date: '2027-11-01', time: '03:30' });
  });
});

describe('a time typed or picked', () => {
  const now = kyivWinter('2026-12-20T14:00');
  it('is today while ahead, tomorrow once passed', () => {
    expect(publicationDayAfterTimeChange('2026-12-20', '18:00', KYIV, now)).toBe('2026-12-20');
    expect(publicationDayAfterTimeChange('2026-12-20', '09:00', KYIV, now)).toBe('2026-12-21');
    expect(publicationDayAfterTimeChange('2026-12-21', '18:00', KYIV, now)).toBe('2026-12-20');
  });
  it('never leaves a past or empty day', () => {
    expect(publicationDayAfterTimeChange('2026-12-18', '18:00', KYIV, now)).toBe('2026-12-20');
    expect(publicationDayAfterTimeChange('', '09:00', KYIV, now)).toBe('2026-12-21');
  });
  it('keeps a later day the person chose', () => {
    expect(publicationDayAfterTimeChange('2026-12-25', '09:00', KYIV, now)).toBe('2026-12-25');
  });
  it('leaves the day alone while the time is half typed', () => {
    expect(publicationDayAfterTimeChange('2026-12-18', '9:', KYIV, now)).toBe('2026-12-18');
  });
});

describe('a day already gone', () => {
  const now = kyivWinter('2026-12-20T14:00');
  it('is recognised, also within the server’s minute', () => {
    expect(publicationTimeHasPassed('2026-12-19', '18:00', KYIV, now)).toBe(true);
    expect(publicationTimeHasPassed('2026-12-20', '14:01', KYIV, now)).toBe(true);
    expect(publicationTimeHasPassed('2026-12-20', '14:02', KYIV, now)).toBe(false);
    expect(publicationTimeHasPassed('2026-12-21', '09:00', KYIV, now)).toBe(false);
    expect(publicationTimeHasPassed('', '12:00', KYIV, now)).toBe(true);
  });
});

describe('what was chosen before', () => {
  beforeEach(() => {
    resetPublicationTimeStore();
    rpc.mockReset();
  });
  afterEach(() => localStorage.clear());

  const legacy = (team: string, value: object) =>
    localStorage.setItem(
      `soty.catalog-preference.v1:publication:u1:${team}`,
      JSON.stringify(value)
    );

  it('turns «remember» on with the time someone deferred before', () => {
    legacy('t1', { delayed: false, time: '12:00', zone: KYIV });
    legacy('t2', { delayed: true, time: '21:15', zone: KYIV });
    expect(legacyPublicationTime('u1')).toBe('21:15');
    expect(readPublicationTime('u1')).toEqual({ remember: true, time: '21:15' });
  });

  it('takes a time changed from 12:00 even with «later» off at the end', () => {
    legacy('t1', { delayed: false, time: '19:40', zone: KYIV });
    expect(readPublicationTime('u1')).toEqual({ remember: true, time: '19:40' });
  });

  it('leaves «remember» off for someone who never chose a time', () => {
    legacy('t1', { delayed: false, time: '12:00', zone: KYIV });
    expect(readPublicationTime('u1')).toEqual(NO_PUBLICATION_TIME);
    expect(readPublicationTime('u2')).toEqual(NO_PUBLICATION_TIME);
    expect(readPublicationTime(null)).toEqual(NO_PUBLICATION_TIME);
  });

  it('prefers the database, the same on every computer', async () => {
    legacy('t1', { delayed: true, time: '21:15', zone: KYIV });
    rpc.mockResolvedValueOnce({ data: { remember: false, time: '08:00' }, error: null });
    await loadPublicationTime('u1');
    expect(readPublicationTime('u1')).toEqual({ remember: false, time: '08:00' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('carries this browser’s time into an empty database', async () => {
    legacy('t1', { delayed: true, time: '21:15', zone: KYIV });
    rpc.mockResolvedValueOnce({ data: null, error: null });
    rpc.mockResolvedValueOnce({ data: { remember: true, time: '21:15' }, error: null });
    await loadPublicationTime('u1');
    expect(rpc).toHaveBeenLastCalledWith('set_catalog_publication_time', {
      p_remember: true,
      p_time: '21:15'
    });
  });
});
