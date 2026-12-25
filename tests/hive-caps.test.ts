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

const release = vi.hoisted(() => ({ endVideo: null as string | null }));

vi.mock('../apps/web/src/updates/end-video-since', () => ({
  get END_VIDEO_SINCE() {
    return release.endVideo;
  }
}));

vi.mock('../apps/web/src/lib/feature-flags', () => ({
  isLocked: (feature: string) => feature === 'studio' && flags.studioLocked,
  isInBuild: (feature: string) => feature === 'landingEditor' && flags.landingEditor,
  useFeatureLock: () => flags.studioLocked
}));

const ALL: HiveGates = { studio: true, landingEditor: true, endVideo: true, pilot: true };
const NONE: HiveGates = { studio: false, landingEditor: false, endVideo: false, pilot: false };

const ids = (caps: readonly HiveCap[]) => caps.map(cap => cap.id);
const hiddenBy = (gate: keyof HiveGates) => {
  const shown = new Set(ids(visibleCaps({ ...ALL, [gate]: false })));
  return ids(HIVE_CAPS).filter(id => !shown.has(id));
};

afterEach(() => {
  flags.studioLocked = true;
  flags.landingEditor = false;
  release.endVideo = null;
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

  it('says in both languages what is for a Mac only, and of nothing else', () => {
    const names = HIVE_CAPS.filter(cap => /Mac/u.test(cap.uk + cap.en)).map(cap => [
      cap.uk,
      cap.en
    ]);
    expect(names).toEqual([
      ['Меню у Finder (Mac)', 'Finder menu (Mac)'],
      ['Віджет прогресу (Mac)', 'Progress widget (Mac)']
    ]);
  });

  it('hides behind each gate exactly what belongs to it', () => {
    expect(hiddenBy('studio').sort()).toEqual(['inserts', 'montage', 'reinsert']);
    expect(hiddenBy('landingEditor')).toEqual(['landedit']);
    expect(hiddenBy('endVideo')).toEqual(['ending']);
    expect(hiddenBy('pilot')).toEqual(['meta']);
    expect(visibleCaps(ALL)).toEqual([...HIVE_CAPS]);
  });

  it('shows the video ending only once a published version of the app can make it', () => {
    expect(gateOpen('endVideo')).toBe(false);
    expect(ids(visibleCaps())).not.toContain('ending');
    release.endVideo = '1.9.0';
    expect(gateOpen('endVideo')).toBe(true);
    expect(ids(visibleCaps())).toContain('ending');
  });

  it('reads the gates where the product reads them', () => {
    expect(readGates()).toEqual(NONE);
    flags.studioLocked = false;
    expect(gateOpen('studio')).toBe(true);
    expect(gateOpen('landingEditor')).toBe(false);
    flags.landingEditor = true;
    expect(gateOpen('landingEditor')).toBe(true);
    expect(ids(visibleCaps())).not.toContain('meta');
    expect(ids(visibleCaps())).not.toContain('ending');
    expect(visibleCaps()).toHaveLength(HIVE_CAPS.length - 2);
  });

  it('counts what is shown', () => {
    expect(countCaps(visibleCaps(ALL))).toEqual({ open: 14, space: 25 });
    expect(countCaps(visibleCaps(NONE))).toEqual({ open: 13, space: 20 });
    expect(countCaps([])).toEqual({ open: 0, space: 0 });
  });

  it('gates a tool that needs no payment only when the app cannot do it yet', () => {
    const gated = HIVE_CAPS.filter(cap => cap.open && cap.gate);
    expect(gated.map(cap => [cap.id, cap.gate])).toEqual([['ending', 'endVideo']]);
  });
});
