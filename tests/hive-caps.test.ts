import { afterEach, describe, expect, it, vi } from 'vitest';
import { HIVE_CAPS, type HiveCap } from '../apps/web/src/hive/caps';
import {
  countCaps,
  gateOpen,
  readGates,
  visibleCaps,
  type HiveGates
} from '../apps/web/src/hive/gates';

const flags = vi.hoisted(() => ({ studioLocked: true, landingEditor: false }));

vi.mock('../apps/web/src/lib/feature-flags', () => ({
  isLocked: (feature: string) => feature === 'studio' && flags.studioLocked,
  isInBuild: (feature: string) => feature === 'landingEditor' && flags.landingEditor,
  useFeatureLock: () => flags.studioLocked
}));

const ALL: HiveGates = { studio: true, landingEditor: true, pilot: true };
const NONE: HiveGates = { studio: false, landingEditor: false, pilot: false };

const ids = (caps: readonly HiveCap[]) => caps.map(cap => cap.id);
const hiddenBy = (gate: keyof HiveGates) => {
  const shown = new Set(ids(visibleCaps({ ...ALL, [gate]: false })));
  return ids(HIVE_CAPS).filter(id => !shown.has(id));
};

afterEach(() => {
  flags.studioLocked = true;
  flags.landingEditor = false;
});

describe('the features the home page shows', () => {
  it('names every feature once, in both languages', () => {
    expect(new Set(ids(HIVE_CAPS)).size).toBe(HIVE_CAPS.length);
    for (const lang of ['uk', 'en'] as const) {
      const names = HIVE_CAPS.map(cap => cap[lang]);
      expect(names.filter(name => !name.trim())).toEqual([]);
      expect(new Set(names).size).toBe(names.length);
    }
    expect(HIVE_CAPS.filter(cap => /[а-яіїєґ]/i.test(cap.en))).toEqual([]);
  });

  it('hides behind each gate exactly what belongs to it', () => {
    expect(hiddenBy('studio').sort()).toEqual(['inserts', 'montage', 'reinsert']);
    expect(hiddenBy('landingEditor')).toEqual(['landedit']);
    expect(hiddenBy('pilot')).toEqual(['meta']);
    expect(visibleCaps(ALL)).toEqual([...HIVE_CAPS]);
  });

  it('reads the gates where the product reads them', () => {
    expect(readGates()).toEqual(NONE);
    flags.studioLocked = false;
    expect(gateOpen('studio')).toBe(true);
    expect(gateOpen('landingEditor')).toBe(false);
    flags.landingEditor = true;
    expect(gateOpen('landingEditor')).toBe(true);
    expect(ids(visibleCaps())).not.toContain('meta');
    expect(visibleCaps()).toHaveLength(HIVE_CAPS.length - 1);
  });

  it('counts what is shown', () => {
    expect(countCaps(visibleCaps(ALL))).toEqual({ open: 14, space: 25 });
    expect(countCaps(visibleCaps(NONE))).toEqual({ open: 14, space: 20 });
    expect(countCaps([])).toEqual({ open: 0, space: 0 });
  });

  it('keeps the tools that need no payment out of every gate', () => {
    expect(HIVE_CAPS.filter(cap => cap.open && cap.gate)).toEqual([]);
  });
});
