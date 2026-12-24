import { describe, expect, it } from 'vitest';
import { catalogDates } from '../apps/web/src/start/CatalogsScene';

const next = (now: Date) => Object.fromEntries(catalogDates(now).every);

describe('the dates of the catalogs’ scene', () => {
  it('never shows an update that has not happened yet', () => {
    expect(catalogDates(new Date(2026, 11, 23, 10, 40))).toMatchObject({
      created: '12.12',
      before: '22.12, 09:00',
      justNow: '23.12, 10:00'
    });
  });

  it('counts the next update from now, over midnight and the year’s end', () => {
    expect(next(new Date(2026, 11, 31, 22))).toEqual({
      catalogUpdaterEveryHour: '31.12, 23:00',
      catalogUpdaterEvery3Hours: '01.01, 01:00',
      catalogUpdaterEvery6Hours: '01.01, 04:00',
      catalogUpdaterEveryDay: '01.01, 09:00',
      catalogUpdaterEveryWeek: '04.01, 09:00'
    });
  });

  it('puts the weekly update on the coming Monday', () => {
    // 28.12.2026 is a Monday: the next one is a week away.
    expect(next(new Date(2026, 11, 28, 12)).catalogUpdaterEveryWeek).toBe('04.01, 09:00');
    expect(next(new Date(2026, 11, 27, 12)).catalogUpdaterEveryWeek).toBe('28.12, 09:00');
  });
});
