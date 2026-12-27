// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtinLaunchDraft } from '../packages/shared/src/team/launches';
import {
  catalogPreferenceKey as keyOf,
  clearCatalogPreferences,
  effectiveCatalogTemplate,
  initialProductCount,
  personalCatalogTemplateFor,
  publicationToRemember,
  readPersonalCatalogTemplate,
  readRememberedProductCount,
  readRememberedPublication,
  rememberedPublicationDay,
  rememberedPublicationDraft,
  savePersonalCatalogTemplate,
  saveRememberedProductCount,
  saveRememberedPublication,
  withRememberedCatalog,
  type PersonalCatalogTemplate
} from '../apps/web/src/team/product-catalog/catalogPreferences';
import {
  catalogDurationPreferenceKey,
  saveCatalogDurationPreference
} from '../apps/web/src/team/product-catalog/duration-preference';
import { PRODUCT_COUNT_DEFAULT } from '../apps/web/src/team/product-catalog/limits';

/*
 * 1.8.2 feedback: in a team the catalog settings overwrote one another. The name template, the
 * product count and the «add video later» time are now each person's own in a space, laid over
 * the space's shared ones.
 */

const template = [
  { kind: 'text' as const, text: 'BD_' },
  { kind: 'field' as const, field: 'creative' as const },
  { kind: 'text' as const, text: '_v' },
  { kind: 'field' as const, field: 'variant' as const }
];
const KYIV = 'Europe/Kyiv';
/** 2026-12-10 14:00 in Kyiv (UTC+2). */
const AFTERNOON = Date.parse('2026-12-10T12:00:00Z');

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('keys', () => {
  it('are one per kind, user and space, and none without a user', () => {
    expect(keyOf('name', 'u1', 't1')).toBe('soty.catalog-preference.v1:name:u1:t1');
    expect(keyOf('count', 'u1', 't1')).toBe('soty.catalog-preference.v1:count:u1:t1');
    expect(keyOf('publication', 'u1', 't1')).toBe('soty.catalog-preference.v1:publication:u1:t1');
    expect(keyOf('count', null, 't1')).toBeNull();
    saveRememberedProductCount(keyOf('count', 'u1', 't1'), 40);
    expect(readRememberedProductCount(keyOf('count', 'u1', 't1'))).toBe(40);
    // Another member of the same space, and the same member in another space, keep their own.
    expect(readRememberedProductCount(keyOf('count', 'u2', 't1'))).toBeNull();
    expect(readRememberedProductCount(keyOf('count', 'u1', 't2'))).toBeNull();
    saveRememberedProductCount(keyOf('count', null, 't1'), 40);
    expect(localStorage.length).toBe(1);
  });

  it('are forgotten on sign-out with the remembered duration, and nothing else', () => {
    saveRememberedProductCount(keyOf('count', 'u1', 't1'), 40);
    savePersonalCatalogTemplate(keyOf('name', 'u2', 't1'), template);
    saveRememberedPublication(keyOf('publication', 'u2', 't1'), {
      delayed: true,
      time: '23:30',
      zone: KYIV
    });
    saveCatalogDurationPreference(catalogDurationPreferenceKey('u1', 't1'), {
      finalDurationMode: 'custom',
      customFinalDurationSeconds: 120
    });
    localStorage.setItem('language', 'en');
    clearCatalogPreferences();
    expect(Object.keys(localStorage)).toEqual(['language']);
  });

  it('never stop a form when storage is refused', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const key = keyOf('name', 'u1', 't1');
    expect(readPersonalCatalogTemplate(key)).toBeNull();
    expect(readRememberedProductCount(key)).toBeNull();
    expect(readRememberedPublication(key)).toBeNull();
    expect(() => savePersonalCatalogTemplate(key, template)).not.toThrow();
    expect(() => savePersonalCatalogTemplate(key, null)).not.toThrow();
    expect(() => saveRememberedProductCount(key, 5)).not.toThrow();
    expect(() =>
      saveRememberedPublication(keyOf('publication', 'u1', 't1'), {
        delayed: true,
        time: '23:30',
        zone: KYIV
      })
    ).not.toThrow();
    expect(() => clearCatalogPreferences()).not.toThrow();
  });
});

describe('the catalog name template', () => {
  it('is the person’s own over the space’s, until they go back to the space’s', () => {
    const key = keyOf('name', 'u1', 't1');
    const space: PersonalCatalogTemplate = [{ kind: 'field', field: 'creative' }];
    expect(effectiveCatalogTemplate(space, readPersonalCatalogTemplate(key))).toBe(space);
    savePersonalCatalogTemplate(key, template);
    expect(effectiveCatalogTemplate(space, readPersonalCatalogTemplate(key))).toEqual(template);
    savePersonalCatalogTemplate(key, null);
    expect(localStorage.getItem(key!)).toBeNull();
    expect(effectiveCatalogTemplate(space, readPersonalCatalogTemplate(key))).toBe(space);
    expect(effectiveCatalogTemplate(null, null)).toBeNull();
  });

  it.each(['{broken', '[]', '"text"', '[{"kind":"field","field":"campaignOnly"}]'])(
    'ignores what is not a catalog template: %s',
    raw => {
      const key = keyOf('name', 'u1', 't1')!;
      localStorage.setItem(key, raw);
      expect(readPersonalCatalogTemplate(key)).toBeNull();
    }
  );

  it('goes with a launch or a batch only when the person keeps one (1.8.2)', () => {
    expect(personalCatalogTemplateFor('u1', 't1')).toEqual({});
    expect(personalCatalogTemplateFor(null, 't1')).toEqual({});
    savePersonalCatalogTemplate(keyOf('name', 'u1', 't1'), template);
    expect(personalCatalogTemplateFor('u1', 't1')).toEqual({ catalogNameTemplate: template });
    expect(personalCatalogTemplateFor('u2', 't1')).toEqual({});
    expect(personalCatalogTemplateFor('u1', 't2')).toEqual({});
  });
});

describe('the product count', () => {
  it('starts from the catalog being made again, the video’s last, the person’s last, the default', () => {
    expect(initialProductCount({ replaces: 10, lastOfVideo: 20, remembered: 30 })).toBe(10);
    expect(initialProductCount({ lastOfVideo: 20, remembered: 30 })).toBe(20);
    expect(initialProductCount({ remembered: 30 })).toBe(30);
    expect(initialProductCount({})).toBe(PRODUCT_COUNT_DEFAULT);
    expect(initialProductCount({ replaces: 0, lastOfVideo: null, remembered: 30 })).toBe(30);
  });

  it.each(['0', '-4', '2.5', '"40"', '{'])('ignores a stored %s', raw => {
    const key = keyOf('count', 'u1', 't1')!;
    localStorage.setItem(key, raw);
    expect(readRememberedProductCount(key)).toBeNull();
  });

  it('does not remember an empty or broken field', () => {
    const key = keyOf('count', 'u1', 't1');
    saveRememberedProductCount(key, 0);
    saveRememberedProductCount(key, Number.NaN);
    expect(readRememberedProductCount(key)).toBeNull();
  });
});

describe('the «add video later» time', () => {
  it('is today while the time is still ahead, tomorrow once it has come', () => {
    expect(rememberedPublicationDay('23:30', KYIV, AFTERNOON)).toBe('2026-12-10');
    expect(rememberedPublicationDay('14:02', KYIV, AFTERNOON)).toBe('2026-12-10');
    // Within the server's one-minute lead counts as passed (it would refuse 14:01 at 14:00).
    expect(rememberedPublicationDay('14:01', KYIV, AFTERNOON)).toBe('2026-12-11');
    expect(rememberedPublicationDay('14:00', KYIV, AFTERNOON)).toBe('2026-12-11');
    expect(rememberedPublicationDay('09:00', KYIV, AFTERNOON)).toBe('2026-12-11');
    // The day is the zone's: past midnight in Kyiv while it is still the 10th in UTC.
    expect(rememberedPublicationDay('23:30', KYIV, Date.parse('2026-12-10T22:30:00Z'))).toBe(
      '2026-12-11'
    );
    // The last day of a month rolls into the next one.
    expect(rememberedPublicationDay('08:00', 'UTC', Date.parse('2026-12-31T09:00:00Z'))).toBe(
      '2027-01-01'
    );
  });

  it('keeps the time, the zone and «later», never the day', () => {
    const key = keyOf('publication', 'u1', 't1');
    saveRememberedPublication(key, { delayed: true, time: '23:30', zone: KYIV });
    expect(JSON.parse(localStorage.getItem(key!)!)).toEqual({
      delayed: true,
      time: '23:30',
      zone: KYIV
    });
    expect(rememberedPublicationDraft(readRememberedPublication(key), AFTERNOON)).toEqual({
      delayed: true,
      date: '2026-12-10',
      time: '23:30',
      zone: KYIV
    });
    // «Later» off still gives the day, so switching it on keeps the remembered time.
    saveRememberedPublication(key, { delayed: false, time: '09:15', zone: KYIV });
    expect(rememberedPublicationDraft(readRememberedPublication(key), AFTERNOON)).toEqual({
      delayed: false,
      date: '2026-12-11',
      time: '09:15',
      zone: KYIV
    });
    expect(rememberedPublicationDraft(null)).toBeNull();
  });

  it.each([
    { delayed: true, time: '24:00', zone: KYIV },
    { delayed: true, time: '9:00', zone: KYIV },
    { delayed: 'yes', time: '09:00', zone: KYIV },
    { delayed: true, time: '09:00', zone: 'Mars/Base' }
  ])('ignores an unusable time: %o', value => {
    const key = keyOf('publication', 'u1', 't1')!;
    localStorage.setItem(key, JSON.stringify(value));
    expect(readRememberedPublication(key)).toBeNull();
    saveRememberedPublication(key, value as never);
    expect(localStorage.getItem(key)).toBe(JSON.stringify(value));
  });

  it('reads what a launch’s publication field says', () => {
    expect(
      publicationToRemember(
        {
          mode: 'scheduled',
          localDateTime: '2026-12-10T23:30',
          timeZone: KYIV,
          resolvedOffset: '+02:00',
          dueAt: '2026-12-10T21:30:00.000Z'
        },
        null,
        'UTC'
      )
    ).toEqual({ delayed: true, time: '23:30', zone: KYIV });
    // Switched off: the time chosen before stays for the next time it is switched on.
    expect(
      publicationToRemember(
        { mode: 'immediate' },
        { delayed: true, time: '23:30', zone: KYIV },
        'UTC'
      )
    ).toEqual({ delayed: false, time: '23:30', zone: KYIV });
    expect(publicationToRemember({ mode: 'immediate' }, null, 'UTC')).toEqual({
      delayed: false,
      time: '12:00',
      zone: 'UTC'
    });
    // A day not chosen yet: the time is still what the field says.
    expect(
      publicationToRemember(
        {
          mode: 'scheduled',
          localDateTime: 'T23:30',
          timeZone: KYIV,
          resolvedOffset: '',
          dueAt: ''
        },
        null,
        'UTC'
      )
    ).toEqual({ delayed: true, time: '23:30', zone: KYIV });
  });
});

describe('a launch draft', () => {
  const draft = builtinLaunchDraft(new Date('2026-12-10T12:00:00Z'), 'UTC');

  it('is unchanged while nothing is remembered', () => {
    expect(withRememberedCatalog(draft, { count: null, publication: null })).toBe(draft);
    const noCatalog = { ...draft, catalog: undefined };
    expect(withRememberedCatalog(noCatalog, { count: 30, publication: null })).toBe(noCatalog);
  });

  it('takes the person’s count and «later» time over the space’s defaults', () => {
    const next = withRememberedCatalog(
      { ...draft, catalog: { ...draft.catalog!, productCount: 100 } },
      { count: 30, publication: { delayed: true, time: '23:30', zone: KYIV } },
      AFTERNOON
    );
    expect(next.catalog).toMatchObject({
      productCount: 30,
      restitchEnabled: draft.catalog!.restitchEnabled,
      catalogVideoProtocolVersion: 1,
      videoVariationCount: 1,
      videoPublication: {
        mode: 'scheduled',
        localDateTime: '2026-12-10T23:30',
        // The zone as the publication parser spells it (Kyiv or its legacy name).
        timeZone: expect.stringMatching(/^Europe\/(?:Kyiv|Kiev)$/u),
        resolvedOffset: '+02:00',
        dueAt: '2026-12-10T21:30:00.000Z'
      }
    });
  });

  it('rolls a time already gone today to tomorrow', () => {
    const next = withRememberedCatalog(
      draft,
      { count: null, publication: { delayed: true, time: '09:00', zone: KYIV } },
      AFTERNOON
    );
    expect(next.catalog!.videoPublication).toMatchObject({
      localDateTime: '2026-12-11T09:00',
      dueAt: '2026-12-11T07:00:00.000Z'
    });
    expect(next.catalog!.productCount).toBe(draft.catalog!.productCount);
  });

  it('publishes at once when «later» was off last time, over a scheduled default', () => {
    const scheduled = withRememberedCatalog(
      draft,
      { count: null, publication: { delayed: true, time: '23:30', zone: KYIV } },
      AFTERNOON
    );
    const next = withRememberedCatalog(
      scheduled,
      { count: null, publication: { delayed: false, time: '23:30', zone: KYIV } },
      AFTERNOON
    );
    expect(next.catalog!.videoPublication).toEqual({ mode: 'immediate' });
  });
});
