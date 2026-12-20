/**
 * What the burned-in captions are made of, learned from the video itself.
 *
 * Three things are learned: the colours of the text (inks), how dark the surroundings of a letter
 * are drawn (the shadow, opacity by distance from the fill) and whether the captions are a bar
 * outside the picture (kept whole, nothing to learn).
 *
 * Inks: the colours that stand in the band in most frames whatever the picture behind is. Only
 * frames inside old inserts are used: there the picture changes all the time, while the
 * presenter's coat would look like a steady colour too. Colours that stayed put across hard cuts
 * (the palette from `band.ts`) are the surest sign.
 *
 * Shadow: in frames where the background around the text is light, the ratio of its brightness at
 * each distance to its brightness far away says how dark the outline and shadow are there.
 *
 * The learner is fed in two passes, because the second needs the result of the first:
 * first `pushInkSample` for `inkSampleFrames`, then `finishInks`, then `pushShadowSample`
 * for `shadowSampleFrames`, then `finish`. The caller reads rows [bandTop, bandBottom) of each
 * frame as an RGB strip of the full width.
 */
import type { BandRows, PaletteColor } from './band.js';
import {
  bandMargin,
  captionScale,
  createInkMasker,
  distance,
  LETTER,
  MIN_STYLE_FRAMES,
  PLATE,
  shadowReach,
  type InkMasker
} from './transplant.js';
import { MAX_BURNED_INKS, type BurnedCaptions, type FoundSlot } from './types.js';

/** The ring brightness used while the real one is not known: darker than this is "dark". */
export const RING_LUMA = 110;
/** A strip that persists this much over cuts and touches the frame's edge is a bar. */
export const BAR_MIN_PERSISTENCE = 0.6;
/** "Touches the edge": within this many rows of it. */
export const BAR_EDGE_ROWS = 2;
/** Frames used to learn the ink colours, at most about this many. */
export const INK_SAMPLE_FRAMES = 160;
/** Frames spread over the video to learn the shadow, at most about this many. */
export const SHADOW_SAMPLE_FRAMES = 90;
/** Frames at the start and the end of a place that are not used for inks: a dissolve may still show. */
export const INK_SAMPLE_EDGE = 2;
/** A colour counts in a frame when it fills at least this many pixels (reference width, squared). */
export const INK_MIN_PIXELS = 40;
/** A colour must be in this share of the sampled frames to be a candidate. */
export const INK_MIN_PRESENCE = 0.35;
/** Colours closer than this (sum of channel differences) are one colour. */
export const INK_MERGE_DISTANCE = 80;
/** A colour that stayed over cuts counts when it is at least this share of the band's steady pixels. */
export const INK_HELD_SHARE = 0.04;
/** A steady colour with no cut evidence must be in this share of the frames. */
export const INK_STEADY_PRESENCE = 0.6;
/** An ink is at least this bright (its brightest channel). */
export const INK_MIN_BRIGHT = 170;
/** A steady ink without cut evidence must be this vivid (channel spread). */
export const INK_MIN_VIVID = 120;
/** A frame is used for the shadow when it has at least this many letter pixels (reference width, squared). */
export const SHADOW_MIN_INK = 400;
/** The far background must be at least this bright to show a shadow. */
export const SHADOW_MIN_FAR_LUMA = 110;
/** The far background is read at these distances beyond the reach. */
const FAR_FROM = 4;
const FAR_TO = 10;
/** A shadow weaker than this at the far end of the reach is cut off. */
export const SHADOW_FLOOR = 0.04;

const KEY_SIZE = 4096;

/** Frame numbers to read for `pushInkSample`: inside old inserts, spread evenly. */
export function inkSampleFrames(slots: readonly FoundSlot[]): number[] {
  const inside: number[] = [];
  for (const s of slots)
    for (let n = s.start + INK_SAMPLE_EDGE; n < s.end - INK_SAMPLE_EDGE; n++) inside.push(n);
  const step = Math.max(1, Math.floor(inside.length / INK_SAMPLE_FRAMES));
  const out: number[] = [];
  for (let i = 0; i < inside.length; i += step) out.push(inside[i]);
  return out;
}

/** Frame numbers to read for `pushShadowSample`: spread over the whole video. */
export function shadowSampleFrames(frames: number): number[] {
  const step = Math.max(1, Math.floor(frames / SHADOW_SAMPLE_FRAMES));
  const out: number[] = [];
  for (let n = step; n < frames; n += step) out.push(n);
  return out;
}

const bright = (rgb: readonly number[]) => Math.max(...rgb) >= INK_MIN_BRIGHT;
const vivid = (rgb: readonly number[]) => Math.max(...rgb) - Math.min(...rgb) >= INK_MIN_VIVID;
const apart = (p: readonly number[], q: readonly number[]) =>
  Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);

export interface StyleLearnerOptions {
  width: number;
  height: number;
  /** The caption band found over cuts. */
  main: BandRows;
  /** The colours that stayed over cuts. */
  palette: readonly PaletteColor[];
}

export interface StyleLearner {
  kind: 'over' | 'bar';
  /** Rows [bandTop, bandBottom) of each frame are what to push. */
  bandTop: number;
  bandBottom: number;
  /** An RGB strip of the caption rows, the full width, from a frame inside an old insert. */
  pushInkSample(band: Uint8Array | Uint8ClampedArray): void;
  /** Settles the inks; returns them. Call once, between the two passes. */
  finishInks(): [number, number, number][];
  /** An RGB strip of the caption rows from a frame anywhere in the video. */
  pushShadowSample(band: Uint8Array | Uint8ClampedArray): void;
  /** null: no captions to carry over (no ink colour found). */
  finish(): BurnedCaptions | null;
  /** Frames the shadow was learned from. */
  readonly shadowFrames: number;
  /** A bar needs no learning; otherwise the shadow needs at least `MIN_STYLE_FRAMES` frames. */
  readonly learned: boolean;
}

export function createStyleLearner(options: StyleLearnerOptions): StyleLearner {
  const { width, height, main, palette } = options;
  const k = captionScale(width);
  const isBar =
    main.persistence >= BAR_MIN_PERSISTENCE &&
    (main.bottom >= height - BAR_EDGE_ROWS || main.top <= BAR_EDGE_ROWS);
  const margin = bandMargin(width);
  const reach = shadowReach(width);
  const bandTop = isBar ? main.top : Math.max(0, main.top - margin);
  const bandBottom = isBar ? main.bottom : Math.min(height, main.bottom + margin);
  const bandHeight = bandBottom - bandTop;
  const n = width * bandHeight;
  const core0 = main.top - bandTop;
  const core1 = main.bottom - bandTop;

  // Ink learning state: per 12-bit colour, in how many frames it filled enough pixels, and how many pixels.
  const seenFrames = new Float64Array(KEY_SIZE);
  const seenPx = new Float64Array(KEY_SIZE);
  const count = new Uint32Array(KEY_SIZE);
  const touched: number[] = [];
  let inkFrames = 0;
  let inks: [number, number, number][] = [];
  let masker: InkMasker | null = null;
  const dist = new Uint8Array(isBar ? 0 : n);
  // Shadow learning state.
  const sum = new Float64Array(reach + FAR_TO);
  const cnt = new Float64Array(reach + FAR_TO);
  const lum = new Float64Array(reach + FAR_TO);
  const lumN = new Float64Array(reach + FAR_TO);

  const learner: StyleLearner = {
    kind: isBar ? 'bar' : 'over',
    bandTop,
    bandBottom,
    pushInkSample(band) {
      if (isBar) return;
      inkFrames++;
      touched.length = 0;
      for (let y = core0; y < core1; y++) {
        for (let x = 0, q = y * width * 3; x < width; x++, q += 3) {
          const key = ((band[q] >> 4) << 8) | ((band[q + 1] >> 4) << 4) | (band[q + 2] >> 4);
          if (count[key]++ === 0) touched.push(key);
        }
      }
      for (const key of touched) {
        if (count[key] >= INK_MIN_PIXELS * k * k) {
          seenFrames[key]++;
          seenPx[key] += count[key];
        }
        count[key] = 0;
      }
    },
    finishInks() {
      if (isBar) return [];
      const cand: { rgb: [number, number, number]; presence: number; px: number }[] = [];
      for (let key = 0; key < KEY_SIZE; key++) {
        if (!seenFrames[key]) continue;
        const presence = seenFrames[key] / inkFrames;
        if (presence < INK_MIN_PRESENCE) continue;
        cand.push({
          rgb: [(key >> 8) * 17, ((key >> 4) & 15) * 17, (key & 15) * 17],
          presence,
          px: seenPx[key] / seenFrames[key]
        });
      }
      cand.sort((x, y) => y.presence * y.px - x.presence * x.px);
      const groups: typeof cand = [];
      for (const c of cand) {
        const near = groups.find(g => apart(g.rgb, c.rgb) < INK_MERGE_DISTANCE);
        if (near) near.presence = Math.max(near.presence, c.presence);
        else groups.push({ ...c });
      }
      // An ink is bright, and either it stayed put across cuts (the surest sign), or it is a
      // strong colour that is there in most frames (a highlighted word is rarely on a cut).
      const held = palette.filter(c => c.share >= INK_HELD_SHARE && bright(c.rgb)).map(c => c.rgb);
      const steady = groups
        .filter(g => g.presence >= INK_STEADY_PRESENCE && bright(g.rgb) && vivid(g.rgb))
        .map(g => g.rgb);
      inks = [];
      for (const rgb of [...held, ...steady])
        if (!inks.some(c => apart(c, rgb) < INK_MERGE_DISTANCE))
          inks.push([rgb[0], rgb[1], rgb[2]]);
      inks = inks.slice(0, MAX_BURNED_INKS);
      masker = inks.length
        ? createInkMasker(width, bandHeight, inks, main.bottom - main.top)
        : null;
      return inks;
    },
    pushShadowSample(band) {
      if (isBar || !masker) return;
      masker.run(band, 3, RING_LUMA);
      const mask = masker.mask;
      let ink = 0;
      for (let i = 0; i < n; i++) if (mask[i] === LETTER) ink++;
      if (ink < SHADOW_MIN_INK * k * k) return;
      distance(mask, width, bandHeight, dist);
      // Only where the background around the text is light enough to show a shadow.
      lum.fill(0);
      lumN.fill(0);
      for (let i = 0, q = 0; i < n; i++, q += 3) {
        const d = dist[i];
        if (d === 0 || d >= reach + FAR_TO || mask[i] === PLATE) continue;
        lum[d] += 0.299 * band[q] + 0.587 * band[q + 1] + 0.114 * band[q + 2];
        lumN[d]++;
      }
      let far = 0;
      let farN = 0;
      for (let d = reach + FAR_FROM; d < reach + FAR_TO; d++) {
        far += lum[d];
        farN += lumN[d];
      }
      far /= Math.max(1, farN);
      if (far < SHADOW_MIN_FAR_LUMA) return;
      for (let d = 1; d < reach + FAR_TO; d++) {
        if (lumN[d]) {
          sum[d] += lum[d] / lumN[d] / far;
          cnt[d]++;
        }
      }
    },
    finish() {
      if (isBar)
        return {
          top: main.top,
          bottom: main.bottom,
          kind: 'bar',
          inks: [],
          shadow: [],
          ringLuma: RING_LUMA
        };
      if (!inks.length) return null;
      const alpha: number[] = [];
      for (let d = 1; d <= reach; d++)
        alpha.push(cnt[d] ? +Math.max(0, Math.min(1, 1 - sum[d] / cnt[d])).toFixed(3) : 0);
      for (let d = reach; d >= 1; d--) {
        if (alpha[d - 1] < SHADOW_FLOOR) alpha[d - 1] = 0;
        else break;
      }
      return {
        top: bandTop,
        bottom: bandBottom,
        kind: 'over',
        inks,
        shadow: alpha,
        ringLuma: RING_LUMA
      };
    },
    get shadowFrames() {
      return isBar ? 0 : cnt[1];
    },
    get learned() {
      return isBar || cnt[1] >= MIN_STYLE_FRAMES;
    }
  };
  return learner;
}
