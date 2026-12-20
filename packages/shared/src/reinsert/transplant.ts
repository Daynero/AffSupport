/**
 * Carrying a burned-in caption from the old picture onto a new one.
 *
 * Captions keep their own pixels whatever is behind them, so the fill of the letters is copied
 * from the old frame as it is. What surrounds the fill (outline, shadow) is not copied: it is
 * blended with the old background and would drag it along. It is drawn again from a profile
 * learned from the video itself (`BurnedCaptions.shadow`): black, with the opacity of that
 * distance from the fill.
 *
 * `createCaptionLayerer` is what the preview and the render run for every frame of every old
 * place, 30–60 times a second on a strip of about 1080×100. All its buffers are made once;
 * a frame costs a few passes over typed arrays and no allocations. No recursion either: the
 * connected pieces are walked with an explicit stack.
 */
import { MAX_BURNED_SHADOW, type BurnedCaptions } from './types.js';

/** Sizes below are written for a 1080-wide frame and scaled by `width / 1080`. */
export const CAPTION_REFERENCE_WIDTH = 1080;
/** Extra rows kept above and below the caption rows, at the reference width. */
export const BAND_MARGIN = 18;
/** How far the shadow reaches from the fill, at the reference width. */
export const SHADOW_REACH = 14;
/** A pixel this close (sum of channel differences) to an ink colour surely belongs to the text. */
export const INK_STRONG = 55;
/** ...and up to this close it may belong to the text, when it touches a sure pixel. */
export const INK_WEAK = 110;
/** A piece smaller than this many pixels (at the reference width, squared) is noise. */
export const MIN_PIECE_AREA = 6;
/**
 * A piece that comes this close to the top or the bottom of the band (reference width, at least 2 px)
 * counts as touching it. The band's edge is only a few rows past the caption lines, and one row more
 * or less of band must not turn a big shape of the old picture from "left out" into "a plate".
 */
export const EDGE_SLACK = 4;
/** A piece at least this large (reference width, squared) that fills its box is a plate. */
export const PLATE_MIN_AREA = 2500;
/** The share of its bounding box a plate fills. */
export const PLATE_MIN_FILL = 0.6;
/** Rows a plate must leave free at the top and the bottom of the band. */
export const PLATE_MARGIN_ROWS = 4;
/** A letter taller than the caption rows plus this (reference width) is something else. */
export const LETTER_EXTRA_HEIGHT = 6;
/** Distances (reference width) at which the ring around a piece is looked at. */
export const RING_OFFSETS = [2, 3] as const;
/** A piece is a letter when this share of its ring is darker than `ringLuma`. */
export const RING_DARK_SHARE = 0.6;
/** A piece below that share, but at least this one, is kept only when it stands in a line of letters. */
export const RING_MAYBE_SHARE = 0.3;
/** How far from a line of letters (reference width) a doubtful piece may be vertically. */
export const LINE_SLACK = 4;
/** How far from a line of letters (in line heights) a doubtful piece may be sideways. */
export const LINE_SIDE_REACH = 1.2;
/** When the shadow at distance 2 is at least this opaque, the ring at distance 1 is part of the fill. */
export const SOLID_OUTLINE = 0.85;
/** More than this share of unsure pieces (of kept + unsure) in a place makes it doubtful. */
export const DOUBTFUL_UNSURE_SHARE = 0.15;
/** A style learned from fewer frames than this is not trusted. */
export const MIN_STYLE_FRAMES = 5;
/** A pixel this close (sum of channel differences) to a box colour belongs to the box of the active word. */
export const BOX_DISTANCE = 70;
/** A box is at least this large (reference width, squared)... */
export const BOX_MIN_AREA = 2500;
/** ...fills at least this share of its bounding box... */
export const BOX_MIN_FILL = 0.4;
/** ...its outline row by row covers at least this share of the box... */
export const BOX_MIN_SPAN = 0.85;
/** ...with at least this many ink pixels (reference width, squared) inside, and no more than this share of its area. */
export const BOX_MIN_INK = 30;
export const BOX_MAX_INK_SHARE = 0.7;

export const PLATE = 2;
export const LETTER = 1;

/** Scale of the caption sizes for a frame of this width. */
export const captionScale = (width: number): number => width / CAPTION_REFERENCE_WIDTH;
export const bandMargin = (width: number): number => Math.round(BAND_MARGIN * captionScale(width));
export const shadowReach = (width: number): number =>
  Math.min(MAX_BURNED_SHADOW, Math.round(SHADOW_REACH * captionScale(width)));

export interface InkMasker {
  /** 0 nothing, 1 letter fill, 2 plate: filled by the last `run`. */
  readonly mask: Uint8Array;
  /**
   * Finds the fill of the letters and plates in a band (`width × height`, RGB or RGBA).
   * `kept` counts pieces taken, `unsure` pieces that are probably letters (a dark ring on at least
   * 30 %) but stand outside any line of accepted letters, `dropped` all other pieces refused.
   */
  run(
    band: Uint8Array | Uint8ClampedArray,
    channels: 3 | 4,
    ringLuma: number
  ): { kept: number; dropped: number; unsure: number };
}

/**
 * `coreHeight` is the height of the caption rows themselves, without the margins: a piece taller
 * than that (plus a little) is not a letter.
 */
export function createInkMasker(
  width: number,
  height: number,
  inks: readonly (readonly [number, number, number])[],
  coreHeight: number,
  boxes: readonly (readonly [number, number, number])[] = []
): InkMasker {
  const n = width * height;
  const k = captionScale(width);
  const strong = new Uint8Array(n);
  const weak = new Uint8Array(n);
  const label = new Int32Array(n);
  const order = new Int32Array(n);
  const stack = new Int32Array(n);
  const mask = new Uint8Array(n);
  const rowLo = new Int32Array(height);
  const rowHi = new Int32Array(height);
  const ringOffsets = RING_OFFSETS.map(o => Math.max(2, Math.round(o * k)));
  const inkCount = inks.length;
  const inkR = Int32Array.from(inks, c => c[0]);
  const inkG = Int32Array.from(inks, c => c[1]);
  const inkB = Int32Array.from(inks, c => c[2]);
  const maxLetterHeight = coreHeight + 2 * Math.round(LETTER_EXTRA_HEIGHT * k);
  const edge = Math.max(2, Math.round(EDGE_SLACK * k));
  const minArea = MIN_PIECE_AREA * k * k;
  const plateArea = PLATE_MIN_AREA * k * k;
  const lineSlack = LINE_SLACK * k;
  // Pieces: where each starts in `order`, how many pixels, and the box.
  const pStart: number[] = [];
  const pLen: number[] = [];
  const pX0: number[] = [];
  const pX1: number[] = [];
  const pY0: number[] = [];
  const pY1: number[] = [];
  const lines: number[] = [];
  const maybe: number[] = [];
  const isBox = new Uint8Array(boxes.length ? n : 0);
  const seenBox = new Uint8Array(boxes.length ? n : 0);
  const boxR = Int32Array.from(boxes, c => c[0]);
  const boxG = Int32Array.from(boxes, c => c[1]);
  const boxB = Int32Array.from(boxes, c => c[2]);

  /** The box of the active word: a large filled shape of a box colour with ink inside it. */
  function findBoxes(band: Uint8Array | Uint8ClampedArray, channels: 3 | 4): number {
    isBox.fill(0);
    seenBox.fill(0);
    for (let i = 0, q = 0; i < n; i++, q += channels) {
      if (weak[i]) continue;
      for (let c = 0; c < boxes.length; c++) {
        if (
          Math.abs(band[q] - boxR[c]) +
            Math.abs(band[q + 1] - boxG[c]) +
            Math.abs(band[q + 2] - boxB[c]) <=
          BOX_DISTANCE
        ) {
          isBox[i] = 1;
          break;
        }
      }
    }
    let found = 0;
    for (let s0 = 0; s0 < n; s0++) {
      if (!isBox[s0] || seenBox[s0]) continue;
      let x0 = width;
      let x1 = 0;
      let y0 = height;
      let y1 = 0;
      let used = 0;
      let top = 0;
      seenBox[s0] = 1;
      stack[top++] = s0;
      while (top > 0) {
        const i = stack[--top];
        const x = i % width;
        const y = (i - x) / width;
        order[used++] = i;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        // Ink inside the box joins it, so the word does not cut the box into pieces.
        for (let side = 0; side < 4; side++) {
          const j = side === 0 ? i - 1 : side === 1 ? i + 1 : side === 2 ? i - width : i + width;
          if (j < 0 || j >= n || seenBox[j]) continue;
          if (Math.abs((j % width) - x) > 1) continue;
          if (isBox[j] || weak[j]) {
            seenBox[j] = 1;
            stack[top++] = j;
          }
        }
      }
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      if (
        used < BOX_MIN_AREA * k * k ||
        used / (w * h) < BOX_MIN_FILL ||
        y0 === 0 ||
        y1 === height - 1
      )
        continue;
      rowLo.fill(width, 0, h);
      rowHi.fill(-1, 0, h);
      for (let p = 0; p < used; p++) {
        const i = order[p];
        const x = i % width;
        const y = (i - x) / width - y0;
        if (x < rowLo[y]) rowLo[y] = x;
        if (x > rowHi[y]) rowHi[y] = x;
      }
      // The letters and their outlines are holes in it; its outline is a box all the same.
      let span = 0;
      let ink = 0;
      for (let y = 0; y < h; y++) {
        span += rowHi[y] - rowLo[y] + 1;
        for (let x = rowLo[y]; x <= rowHi[y]; x++) if (weak[(y + y0) * width + x]) ink++;
      }
      if (
        span / (w * h) < BOX_MIN_SPAN ||
        ink < BOX_MIN_INK * k * k ||
        ink / span > BOX_MAX_INK_SHARE
      )
        continue;
      for (let y = 0; y < h; y++)
        mask.fill(PLATE, (y + y0) * width + rowLo[y], (y + y0) * width + rowHi[y] + 1);
      found++;
    }
    return found;
  }

  function run(band: Uint8Array | Uint8ClampedArray, channels: 3 | 4, ringLuma: number) {
    strong.fill(0);
    weak.fill(0);
    label.fill(-1);
    mask.fill(0);
    for (let i = 0, q = 0; i < n; i++, q += channels) {
      let best = 1e9;
      for (let c = 0; c < inkCount; c++) {
        const x =
          Math.abs(band[q] - inkR[c]) +
          Math.abs(band[q + 1] - inkG[c]) +
          Math.abs(band[q + 2] - inkB[c]);
        if (x < best) best = x;
      }
      if (best <= INK_WEAK) {
        weak[i] = 1;
        if (best <= INK_STRONG) strong[i] = 1;
      }
    }
    // Pieces of weak pixels that hold a sure one (hysteresis), 8-connected.
    pStart.length = pLen.length = pX0.length = pX1.length = pY0.length = pY1.length = 0;
    let used = 0;
    for (let s = 0; s < n; s++) {
      if (!strong[s] || label[s] >= 0) continue;
      const id = pStart.length;
      let x0 = width;
      let x1 = 0;
      let y0 = height;
      let y1 = 0;
      const start = used;
      let top = 0;
      label[s] = id;
      stack[top++] = s;
      while (top > 0) {
        const i = stack[--top];
        const x = i % width;
        const y = (i - x) / width;
        order[used++] = i;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            const j = yy * width + xx;
            if (weak[j] && label[j] < 0) {
              label[j] = id;
              stack[top++] = j;
            }
          }
        }
      }
      pStart.push(start);
      pLen.push(used - start);
      pX0.push(x0);
      pX1.push(x1);
      pY0.push(y0);
      pY1.push(y1);
    }
    let kept = 0;
    let dropped = 0;
    let unsure = 0;
    lines.length = maybe.length = 0;
    for (let id = 0; id < pStart.length; id++) {
      const area = pLen[id];
      const w = pX1[id] - pX0[id] + 1;
      const h = pY1[id] - pY0[id] + 1;
      if (area < minArea) continue;
      const touchesEdge = pY0[id] <= edge || pY1[id] >= height - 1 - edge;
      const first = pStart[id];
      const stop = first + area;
      const plate =
        area >= plateArea &&
        area / (w * h) >= PLATE_MIN_FILL &&
        h <= height - PLATE_MARGIN_ROWS &&
        !touchesEdge;
      if (plate) {
        // A plate carries whatever is written on it: fill it row by row.
        rowLo.fill(width, 0, h);
        rowHi.fill(-1, 0, h);
        for (let p = first; p < stop; p++) {
          const i = order[p];
          const x = i % width;
          const y = (i - x) / width - pY0[id];
          if (x < rowLo[y]) rowLo[y] = x;
          if (x > rowHi[y]) rowHi[y] = x;
        }
        for (let y = 0; y < h; y++) {
          const base = (y + pY0[id]) * width;
          for (let x = rowLo[y]; x <= rowHi[y]; x++) mask[base + x] = PLATE;
        }
        kept++;
        continue;
      }
      // A letter does not leave the band, and what surrounds it is darker than the ink.
      if (touchesEdge || h > maxLetterHeight) {
        dropped++;
        continue;
      }
      let best = 0;
      let ok = false;
      for (const ro of ringOffsets) {
        let ring = 0;
        let dark = 0;
        for (let p = first; p < stop; p++) {
          const i = order[p];
          const x = i % width;
          const y = (i - x) / width;
          for (let side = 0; side < 4; side++) {
            const xx = x + (side === 0 ? ro : side === 1 ? -ro : 0);
            const yy = y + (side === 2 ? ro : side === 3 ? -ro : 0);
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
            const j = yy * width + xx;
            if (label[j] === id || weak[j]) continue;
            ring++;
            const q = j * channels;
            if (0.299 * band[q] + 0.587 * band[q + 1] + 0.114 * band[q + 2] < ringLuma) dark++;
          }
        }
        if (ring > 0 && dark / ring > best) best = dark / ring;
        if (best >= RING_DARK_SHARE) {
          ok = true;
          break;
        }
      }
      if (!ok) {
        if (best >= RING_MAYBE_SHARE) maybe.push(id);
        else dropped++;
        continue;
      }
      lines.push(id);
      for (let p = first; p < stop; p++) mask[order[p]] = LETTER;
      kept++;
    }
    // A piece that failed alone but sits in a line of accepted letters is part of that line:
    // an accent, a thin stroke, a letter over a bright spot of the old picture.
    for (const id of maybe) {
      let near = false;
      for (const l of lines) {
        const reach = (pY1[l] - pY0[l]) * LINE_SIDE_REACH;
        if (
          pY1[id] >= pY0[l] - lineSlack &&
          pY0[id] <= pY1[l] + lineSlack &&
          pX0[id] <= pX1[l] + reach &&
          pX1[id] >= pX0[l] - reach
        ) {
          near = true;
          break;
        }
      }
      if (near) {
        const first = pStart[id];
        for (let p = first; p < first + pLen[id]; p++) mask[order[p]] = LETTER;
        kept++;
      } else unsure++;
    }
    if (boxes.length) kept += findBoxes(band, channels);
    return { kept, dropped, unsure };
  }
  return { mask, run };
}

/**
 * City-block distance from every pixel to the nearest letter pixel (mask 1) into `out`:
 * 0 on a letter, 255 where there is no letter at all. Two passes, no allocation.
 */
export function distance(
  mask: Uint8Array,
  width: number,
  height: number,
  out: Uint8Array
): Uint8Array {
  const n = width * height;
  for (let i = 0; i < n; i++) out[i] = mask[i] === LETTER ? 0 : 255;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let m = out[i];
      if (x > 0 && out[i - 1] + 1 < m) m = out[i - 1] + 1;
      if (y > 0 && out[i - width] + 1 < m) m = out[i - width] + 1;
      out[i] = m;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let m = out[i];
      if (x < width - 1 && out[i + 1] + 1 < m) m = out[i + 1] + 1;
      if (y < height - 1 && out[i + width] + 1 < m) m = out[i + width] + 1;
      out[i] = m;
    }
  }
  return out;
}

export interface CaptionLayerer {
  /** Rows of the strip this layerer works on. */
  readonly height: number;
  /**
   * The caption layer of one strip: RGBA into `out` (`width × height × 4`, set whole).
   * `band` is the strip of the old frame, RGB or RGBA. Fill and plates are opaque pixels of the
   * band; around the fill, black with the opacity of the learned shadow; the rest is clear.
   * For a bar the whole strip is opaque. `kept`, `unsure` and `dropped`: see `InkMasker.run`.
   */
  layer(
    band: Uint8Array | Uint8ClampedArray,
    channels: 3 | 4,
    out: Uint8ClampedArray
  ): { kept: number; dropped: number; unsure: number };
}

export function createCaptionLayerer(width: number, captions: BurnedCaptions): CaptionLayerer {
  const height = captions.bottom - captions.top;
  const n = width * height;
  const reach = Math.min(captions.shadow.length, MAX_BURNED_SHADOW);
  // Opacity by distance, 0..255, index = distance in pixels.
  const opacity = new Uint8Array(reach + 1);
  for (let d = 1; d <= reach; d++) opacity[d] = Math.round(captions.shadow[d - 1] * 255);
  const solid = captions.shadow.length > 1 && captions.shadow[1] >= SOLID_OUTLINE ? 1 : 0;
  const masker = createInkMasker(
    width,
    height,
    captions.inks,
    captions.lineBottom - captions.lineTop,
    captions.boxes
  );
  const dist = new Uint8Array(n);
  return {
    height,
    layer(band, channels, out) {
      if (band.length < n * channels) throw new Error('caption band is smaller than the strip');
      if (out.length < n * 4) throw new Error('caption layer buffer is smaller than the strip');
      if (captions.kind === 'bar') {
        for (let i = 0, q = 0, o = 0; i < n; i++, q += channels, o += 4) {
          out[o] = band[q];
          out[o + 1] = band[q + 1];
          out[o + 2] = band[q + 2];
          out[o + 3] = 255;
        }
        return { kept: 0, dropped: 0, unsure: 0 };
      }
      const found = masker.run(band, channels, captions.ringLuma);
      const mask = masker.mask;
      distance(mask, width, height, dist);
      out.fill(0, 0, n * 4);
      for (let i = 0, q = 0, o = 0; i < n; i++, q += channels, o += 4) {
        const d = dist[i];
        if (mask[i] === PLATE || d <= solid) {
          out[o] = band[q];
          out[o + 1] = band[q + 1];
          out[o + 2] = band[q + 2];
          out[o + 3] = 255;
        } else if (d <= reach) out[o + 3] = opacity[d];
      }
      return found;
    }
  };
}

export interface SlotLetterStats {
  kept: number;
  unsure: number;
}

/**
 * Places where the captions may not carry over whole: many pieces look like letters but stand
 * outside any line of letters, or the style was not learned from enough frames.
 * `stats[i]` is the sum over the frames looked at in place i.
 */
export function doubtfulSlots(stats: readonly SlotLetterStats[], styleLearned: boolean): number[] {
  const out: number[] = [];
  stats.forEach((s, i) => {
    const total = s.kept + s.unsure;
    if (!styleLearned || (total > 0 && s.unsure / total > DOUBTFUL_UNSURE_SHARE)) out.push(i);
  });
  return out;
}
