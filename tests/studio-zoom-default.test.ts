// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import { comboZoomScale } from '@video-compressor/shared';
import { openDraft, withComboZoomRestored, type StudioDraft } from '../apps/web/src/inserts/draft';
import {
  INITIAL_SETUP,
  loadSetup,
  withComboZoomDefault,
  ZOOM_SCHEMA
} from '../apps/web/src/inserts/job';
import { overlayFrameAt } from '../apps/web/src/studio/montage/document';
import type { PreviewOverlay } from '../apps/web/src/studio/montage/types';

/*
 * «Нема зуму як я описував на вставках» (owner, 2026-12-15). Combo zoom is the default since
 * 127527ad, but a setup and an edit saved under the old default, «alternate» (a 12% push in or
 * pull out, in turn), kept it: the space showed «По черзі» and every insert moved hardly at all.
 */

afterEach(() => localStorage.clear());

const placement = (zoom: InsertPlacement['zoom'], index = 0): InsertPlacement => ({
  slotIndex: index,
  startMs: index * 5000,
  endMs: index * 5000 + 4000,
  folder: 'f',
  kind: 'theme',
  clipKey: `c${index}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom
});

describe('combo zoom is the default', () => {
  it('is what a new form has', () => {
    expect(INITIAL_SETUP.zoom).toBe('combo');
    expect(INITIAL_SETUP.zoomSchema).toBe(ZOOM_SCHEMA);
    expect(loadSetup('space').zoom).toBe('combo');
  });

  it('replaces the old default «alternate» in a setup saved before, once', () => {
    localStorage.setItem(
      'soty.inserts.setup.space',
      JSON.stringify({ ...INITIAL_SETUP, zoom: 'alternate', zoomSchema: undefined })
    );
    expect(loadSetup('space').zoom).toBe('combo');
    expect(loadSetup('space').zoomSchema).toBe(ZOOM_SCHEMA);
  });

  it('keeps a zoom chosen since, «alternate» too, and a setup without a zoom', () => {
    expect(withComboZoomDefault({ zoom: 'alternate' as const, zoomSchema: ZOOM_SCHEMA }).zoom).toBe(
      'alternate'
    );
    expect(withComboZoomDefault({ zoom: 'none' as const }).zoom).toBe('none');
    expect(withComboZoomDefault({ zoom: 'in' as const }).zoom).toBe('in');
    expect(withComboZoomDefault<{ zoom?: 'combo' }>({}).zoom).toBeUndefined();
  });
});

describe('a saved edit made under «alternate»', () => {
  const legacy = (): StudioDraft => ({
    setup: {
      ...INITIAL_SETUP,
      voice: { id: 'voice', name: 'voice.mp4' },
      zoom: 'alternate',
      zoomSchema: undefined
    },
    versions: {},
    plans: [
      { placements: [placement('in', 0), placement('out', 1), placement('none', 2)] } as never
    ],
    edits: {
      '0': {
        zoom: 1,
        playhead: 0,
        captions: 'karaoke',
        cut: {
          placements: [placement('in', 0), placement('out', 1)],
          hook: null,
          voiceVolume: 1,
          musicVolume: 1
        }
      } as never
    },
    variation: '0',
    planKey: 'k'
  });

  it('is restored with combo zoom on every insert that moved, in its plan and in its cut', () => {
    const restored = withComboZoomRestored(legacy());
    expect(restored.setup.zoom).toBe('combo');
    expect(restored.plans[0].placements.map(entry => entry.zoom)).toEqual([
      'combo',
      'combo',
      'none'
    ]);
    expect(restored.edits['0'].cut.placements.map(entry => entry.zoom)).toEqual(['combo', 'combo']);
  });

  it('is read that way from the saved draft', () => {
    localStorage.setItem('soty.studio.v1.scope', JSON.stringify(legacy()));
    const { initial } = openDraft('scope');
    expect(initial?.setup.zoom).toBe('combo');
    expect(initial?.plans[0].placements[0].zoom).toBe('combo');
  });

  it('is left alone when its zoom was chosen after the change', () => {
    const chosen: StudioDraft = {
      ...legacy(),
      setup: { ...INITIAL_SETUP, zoom: 'in' }
    };
    expect(withComboZoomRestored(chosen)).toBe(chosen);
    const alternate: StudioDraft = {
      ...legacy(),
      setup: { ...INITIAL_SETUP, zoom: 'alternate', zoomSchema: ZOOM_SCHEMA }
    };
    expect(withComboZoomRestored(alternate)).toBe(alternate);
  });
});

describe('the preview of a combo insert', () => {
  it('moves from a close start, fast out, to 1.0 in the middle, and back in at the end', () => {
    const overlay = (zoom: PreviewOverlay['zoom']): PreviewOverlay => ({
      id: 'slot-0',
      key: 'c0',
      startMs: 0,
      endMs: 4000,
      offsetMs: 0,
      zoom,
      volume: 0
    });
    const at = (share: number) => overlayFrameAt(overlay('combo'), 4000 * share).scale;
    expect(at(0)).toBeCloseTo(1.7, 3);
    expect(at(0.1)).toBeLessThan(1.06);
    expect(at(0.1)).toBeGreaterThan(1.03);
    expect(at(0.5)).toBeCloseTo(1, 3);
    expect(at(0.9)).toBeCloseTo(at(0.1), 6);
    expect(at(1)).toBeCloseTo(1.7, 3);
    expect(at(0)).toBe(comboZoomScale(0));
    // The old default's whole motion, for comparison: 12%.
    const old = (share: number) => overlayFrameAt(overlay('in'), 4000 * share).scale;
    expect(Math.max(old(0), old(1)) - Math.min(old(0), old(1))).toBeLessThan(0.13);
  });
});
