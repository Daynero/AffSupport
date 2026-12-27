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
import type { CutSegment } from './cuts.js';
import type { CaptionLook, LookInk } from './look.js';
import {
  BOX_DISTANCE,
  bandMargin,
  captionScale,
  createInkMasker,
  distance,
  distancePixels,
  LETTER,
  MIN_STYLE_FRAMES,
  negative,
  PLATE,
  PLATE_MIN_AREA,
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
/** Frames spread over the old inserts to learn the shadow, at most about this many. */
export const SHADOW_SAMPLE_FRAMES = 120;
/** A box colour (the box behind the active word) stays over cuts with at least this share, is not bright... */
export const BOX_MAX_BRIGHT = 170;
/** ...is at least this bright, so not black... */
export const BOX_MIN_BRIGHT = 70;
/** ...and is not grey: its channels spread by at least this. */
export const BOX_MIN_SPREAD = 50;
/** The cuts under a caption speak when the brightness way saw fewer frames than this... */
export const SHADOW_CUT_BELOW = 8;
/** ...and there are at least this many usable cuts. */
export const SHADOW_CUT_MIN = 8;
/** A cut says nothing when the two pictures around the text differ less than this (sum over channels). */
export const SHADOW_CUT_MIN_FAR = 60;
/** The picture must change completely at a cut for it to count: the jump is at least this. */
export const SHADOW_CUT_JUMP = 30;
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
/** The surround is still this opaque at the end of its reach: not an outline, a plate... */
export const PLATE_SHADOW = 0.85;
/** ...and from here up to that, a plate one can see through, which cannot be drawn again. */
export const SOFT_PLATE_SHADOW = 0.35;
/** A plate is read with this many rows of the picture above and below it (reference width). */
export const PLATE_ROOM = 6;
/** Letters whose surround is nowhere this opaque have nothing to be told from the picture by. */
export const EDGE_MIN_SHADOW = 0.3;
/** Letters of both kinds, dark-edged and light-edged: the rarer is at least this common. */
export const MIXED_RIM_SHARE = 0.25;
/** The far background is read at these distances beyond the reach. */
const FAR_FROM = 4;
const FAR_TO = 10;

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

/**
 * Frame numbers to read for `pushShadowSample`: inside the old inserts only. Behind the captions
 * the presenter wears the same dark clothes in every frame, and that would read as a shadow;
 * an insert puts something else there each time.
 */
export function shadowSampleFrames(slots: readonly FoundSlot[]): number[] {
  const inside: number[] = [];
  for (const s of slots)
    for (let n = s.start + INK_SAMPLE_EDGE; n < s.end - INK_SAMPLE_EDGE; n++) inside.push(n);
  const step = Math.max(1, Math.floor(inside.length / SHADOW_SAMPLE_FRAMES));
  const out: number[] = [];
  for (let i = 0; i < inside.length; i += step) out.push(inside[i]);
  return out;
}

/**
 * First frames of the hard cuts, for `pushCutPair` (read frames n - 1 and n of each): the picture
 * changes completely there, and a caption that stands across it is the surest way to see its shadow.
 */
export function captionCutFrames(
  segments: readonly Pick<CutSegment, 'start' | 'jump'>[],
  frames: number
): number[] {
  return segments
    .slice(1)
    .filter(s => s.jump >= SHADOW_CUT_JUMP && s.start > 0 && s.start < frames)
    .map(s => s.start);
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
  /** What the letters looked like (`look.ts`); left out: only what stayed over cuts is known. */
  look?: Pick<CaptionLook, 'inks'> & Partial<Pick<CaptionLook, 'plate'>>;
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
  /** An RGB strip of the caption rows from a frame inside an old insert (`shadowSampleFrames`). */
  pushShadowSample(band: Uint8Array | Uint8ClampedArray): void;
  /** Strips of frames n - 1 and n at a cut from `captionCutFrames`: the fallback when the first way saw too little. */
  pushCutPair(before: Uint8Array | Uint8ClampedArray, after: Uint8Array | Uint8ClampedArray): void;
  /** null: no captions to carry over (no ink colour found). */
  finish(): BurnedCaptions | null;
  /** The style was learned and can be drawn again on another picture. */
  readonly sure: boolean;
  /** The letters stand on a plate of one colour, which is carried whole with them. */
  readonly plate: boolean;
  /** Frames the shadow was learned from. */
  readonly shadowFrames: number;
  /** A bar needs no learning; captions on plates need none either (a plate is seen in `MIN_STYLE_FRAMES` frames); otherwise the shadow needs at least `MIN_STYLE_FRAMES` frames. */
  readonly learned: boolean;
}

const shareOf = (inks: readonly LookInk[], rim: LookInk['rim']) =>
  Math.max(0, ...inks.filter(ink => ink.rim === rim).map(ink => ink.share));

export function createStyleLearner(options: StyleLearnerOptions): StyleLearner {
  const inks = options.look?.inks ?? [];
  const light = shareOf(inks, 'light');
  const dark = shareOf(inks, 'dark');
  const mixed = Math.min(light, dark) >= MIXED_RIM_SHARE;
  if (light <= dark) return createDarkRimLearner(options, mixed);
  // Dark letters with a light edge: all of it is learned in the negative of the picture. What
  // stayed over the cuts is left out: the brightest of it is the outline, not the letters.
  const inner = createDarkRimLearner(
    {
      ...options,
      palette: [],
      look: {
        plate: options.look?.plate && {
          ...options.look.plate,
          rgb: negative(options.look.plate.rgb)
        },
        inks: inks
          .filter(ink => ink.rim === 'light')
          .map(ink => ({
            ...ink,
            rim: 'dark' as const,
            rgb: negative(ink.rgb)
          }))
      }
    },
    mixed
  );
  if (inner.kind === 'bar') return inner;
  const turned = [0, 1].map(
    () => new Uint8Array(options.width * 3 * (inner.bandBottom - inner.bandTop))
  );
  const turn = (band: Uint8Array | Uint8ClampedArray, into = turned[0]) => {
    for (let i = 0; i < into.length; i++) into[i] = 255 - band[i];
    return into;
  };
  return {
    kind: inner.kind,
    bandTop: inner.bandTop,
    bandBottom: inner.bandBottom,
    pushInkSample: band => inner.pushInkSample(turn(band)),
    finishInks: () => inner.finishInks().map(negative),
    pushShadowSample: band => inner.pushShadowSample(turn(band)),
    pushCutPair: (before, after) => inner.pushCutPair(turn(before), turn(after, turned[1])),
    finish() {
      const style = inner.finish();
      return (
        style && {
          ...style,
          inks: style.inks.map(negative),
          boxes: style.boxes.map(negative),
          rim: 'light'
        }
      );
    },
    get sure() {
      return inner.sure;
    },
    get plate() {
      return inner.plate;
    },
    get shadowFrames() {
      return inner.shadowFrames;
    },
    get learned() {
      return inner.learned;
    }
  };
}

/** Rows that stayed put nearly whole along an edge of the frame: a bar, carried with all on it. */
export const isBarRows = (rows: BandRows, height: number): boolean =>
  rows.persistence >= BAR_MIN_PERSISTENCE &&
  (rows.bottom >= height - BAR_EDGE_ROWS || rows.top <= BAR_EDGE_ROWS);

function createDarkRimLearner(options: StyleLearnerOptions, mixed: boolean): StyleLearner {
  const { width, height, main, palette } = options;
  const seen = (options.look?.inks ?? []).filter(ink => ink.rim === 'dark');
  const k = captionScale(width);
  const isBar = isBarRows(main, height);
  const margin = bandMargin(width);
  const reach = shadowReach(width);
  // A plate that touches the edge of the strip is not taken for one: it is read with room around.
  const seenPlate = options.look?.plate ?? null;
  const room = Math.ceil(PLATE_ROOM * k);
  const bandTop = isBar
    ? main.top
    : Math.max(0, Math.min(main.top - margin, seenPlate ? seenPlate.top - room : height));
  const bandBottom = isBar
    ? main.bottom
    : Math.min(height, Math.max(main.bottom + margin, seenPlate ? seenPlate.bottom + room : 0));
  const bandHeight = bandBottom - bandTop;
  const n = width * bandHeight;
  // Colours of the box behind the active word: stay over cuts, not bright, not black, not grey.
  const boxes: [number, number, number][] = palette
    .filter(
      c =>
        c.share >= INK_HELD_SHARE &&
        Math.max(...c.rgb) < BOX_MAX_BRIGHT &&
        Math.max(...c.rgb) >= BOX_MIN_BRIGHT &&
        Math.max(...c.rgb) - Math.min(...c.rgb) >= BOX_MIN_SPREAD
    )
    .map((c): [number, number, number] => [c.rgb[0], c.rgb[1], c.rgb[2]])
    .slice(0, MAX_BURNED_INKS);
  const isBoxColor = (r: number, g: number, b: number) => {
    for (const c of boxes)
      if (Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) <= BOX_DISTANCE) return true;
    return false;
  };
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
  // The cuts way.
  const cutSum = new Float64Array(reach + FAR_TO);
  const cutCnt = new Float64Array(reach + FAR_TO);
  let cutsUsed = 0;
  let plateFrames = 0;
  const merged = new Uint8Array(isBar ? 0 : n);

  /** The opacity of what surrounds the letters, by distance from 1 px on. */
  const profile = (): number[] => {
    const viaCuts = cnt[1] < SHADOW_CUT_BELOW && cutsUsed >= SHADOW_CUT_MIN;
    const [total, count] = viaCuts ? [cutSum, cutCnt] : [sum, cnt];
    const alpha: number[] = [];
    for (let d = 1; d <= reach; d++)
      alpha.push(count[d] ? +Math.max(0, Math.min(1, 1 - total[d] / count[d])).toFixed(3) : 0);
    return alpha;
  };
  /** Around the letters is something that ends within its reach: an outline, a soft shadow. */
  const outlined = (): boolean => {
    if (cnt[1] + cutsUsed < MIN_STYLE_FRAMES) return false;
    const alpha = profile();
    return Math.max(...alpha) >= EDGE_MIN_SHADOW && alpha[reach - 1] < PLATE_SHADOW;
  };
  /**
   * The plate the letters were seen on, unless they have an outline of their own: a plate hides
   * the picture on all of that way, and one of a bright colour is no shadow at all.
   */
  const plateBox = (): [number, number, number] | null =>
    seenPlate && !boxes.length && !outlined() ? seenPlate.rgb : null;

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
      // What was seen to be written there comes first: white needs no more proof than that.
      for (const rgb of [...seen.map(ink => ink.rgb), ...held, ...steady])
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
      // Captions on plates have no shadow to learn: a plate is carried whole with its own edge.
      let plate = 0;
      for (let i = 0; i < n; i++) if (mask[i] === PLATE) plate++;
      if (plate >= PLATE_MIN_AREA * k * k) plateFrames++;
      let ink = 0;
      for (let i = 0; i < n; i++) if (mask[i] === LETTER) ink++;
      if (ink < SHADOW_MIN_INK * k * k) return;
      distance(mask, width, bandHeight, dist);
      // Only where the background around the text is light enough to show a shadow.
      lum.fill(0);
      lumN.fill(0);
      for (let i = 0, q = 0; i < n; i++, q += 3) {
        const d = distancePixels(dist[i]);
        if (d === 0 || d >= reach + FAR_TO || mask[i] === PLATE) continue;
        if (boxes.length && isBoxColor(band[q], band[q + 1], band[q + 2])) continue;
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
    pushCutPair(before, after) {
      if (isBar || !masker) return;
      const m1 = Uint8Array.from(masker.run(before, 3, RING_LUMA) && masker.mask);
      const m2 = masker.mask;
      masker.run(after, 3, RING_LUMA);
      let both = 0;
      let either = 0;
      for (let i = 0; i < n; i++) {
        const p = m1[i] === LETTER;
        const q = m2[i] === LETTER;
        if (p || q) either++;
        if (p && q) both++;
      }
      if (either < SHADOW_MIN_INK * k * k || both / either < 0.85) return;
      for (let i = 0; i < n; i++)
        merged[i] =
          m1[i] === PLATE || m2[i] === PLATE
            ? PLATE
            : m1[i] === LETTER || m2[i] === LETTER
              ? LETTER
              : 0;
      distance(merged, width, bandHeight, dist);
      lum.fill(0);
      lumN.fill(0);
      for (let i = 0, q = 0; i < n; i++, q += 3) {
        const d = distancePixels(dist[i]);
        if (d === 0 || d >= reach + FAR_TO || merged[i] === PLATE) continue;
        lum[d] +=
          Math.abs(before[q] - after[q]) +
          Math.abs(before[q + 1] - after[q + 1]) +
          Math.abs(before[q + 2] - after[q + 2]);
        lumN[d]++;
      }
      let far = 0;
      let farN = 0;
      for (let d = reach + FAR_FROM; d < reach + FAR_TO; d++) {
        far += lum[d];
        farN += lumN[d];
      }
      far /= Math.max(1, farN);
      // The two pictures are too alike around the text to tell.
      if (far < SHADOW_CUT_MIN_FAR) return;
      for (let d = 1; d < reach + FAR_TO; d++) {
        if (lumN[d]) {
          cutSum[d] += lum[d] / lumN[d] / far;
          cutCnt[d]++;
        }
      }
      cutsUsed++;
    },
    finish() {
      if (isBar) {
        return {
          top: main.top,
          bottom: main.bottom,
          lineTop: main.top,
          lineBottom: main.bottom,
          kind: 'bar',
          inks: [],
          boxes: [],
          shadow: [],
          ringLuma: RING_LUMA
        };
      }
      if (!inks.length) return null;
      const plate = plateBox();
      return {
        top: bandTop,
        bottom: bandBottom,
        lineTop: main.top,
        lineBottom: main.bottom,
        kind: 'over',
        inks,
        boxes: plate ? [plate] : boxes,
        // What is on a plate has no shadow past it.
        shadow: plate ? new Array<number>(reach).fill(0) : profile(),
        ringLuma: RING_LUMA
      };
    },
    get sure() {
      if (isBar) return true;
      if (!inks.length) return false;
      if (plateBox()) return true;
      if (mixed || !learner.learned) return false;
      if (plateFrames >= MIN_STYLE_FRAMES) return true;
      const alpha = profile();
      return Math.max(...alpha) >= EDGE_MIN_SHADOW && alpha[reach - 1] < SOFT_PLATE_SHADOW;
    },
    get plate() {
      return !isBar && plateBox() !== null;
    },
    get shadowFrames() {
      if (isBar) return 0;
      return cnt[1] < SHADOW_CUT_BELOW && cutsUsed >= SHADOW_CUT_MIN ? cutsUsed : cnt[1];
    },
    get learned() {
      return isBar || learner.shadowFrames >= MIN_STYLE_FRAMES || plateFrames >= MIN_STYLE_FRAMES;
    }
  };
  return learner;
}
