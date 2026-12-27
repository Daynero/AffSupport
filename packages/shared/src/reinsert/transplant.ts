/**
 * Carrying a burned-in caption from the old picture onto a new one.
 *
 * Captions keep their own pixels whatever is behind them, so the fill of the letters is copied
 * from the old frame as it is. What surrounds the fill (outline, shadow) is not copied: it is
 * blended with the old background and would drag it along. It is drawn again from a profile
 * learned from the video itself (`BurnedCaptions.shadow`): black, with the opacity of that
 * distance from the fill.
 *
 * Between the two lies the edge of a letter: a pixel or two that are part ink, part of what
 * surrounds it. A mask that only says "letter" or "not" would cut that edge off and leave a
 * staircase, so the edge is carried as what it is: as much of the ink as the old pixel holds
 * (measured between the fill beside it and the ring just past the edge), laid over the shadow
 * of that distance.
 * Distances are measured in thirds of a pixel and nearly round (`distance`), and the shadow is
 * read between its steps, so its outline follows the letters and not a grid.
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
/**
 * How far from the fill (reference width) a pixel may still hold a part of the ink: the edge a
 * renderer smooths, spread a little more by the codec.
 */
export const EDGE_REACH = 2;
/**
 * What surrounds a letter is read in the first ring past its edge, this wide (reference width):
 * close enough to be the outline itself where there is one, and not the old picture behind it.
 */
export const EDGE_SURROUND = 1;
/** A fill this close (sum of channel differences) to what surrounds the letter leaves no edge to measure. */
export const EDGE_MIN_CONTRAST = 90;
/** A shadow that is still there at its last step fades out over at most this many pixels more (reference width). */
export const SHADOW_TAIL = 6;
/** `distance` counts in this many parts of a pixel. */
export const DISTANCE_UNIT = 3;
/** More than this share of unsure pieces (of kept + unsure) in a place makes it doubtful. */
export const DOUBTFUL_UNSURE_SHARE = 0.15;
/** A style learned from fewer frames than this is not trusted. */
export const MIN_STYLE_FRAMES = 5;
/** A pixel this close (sum of channel differences) to a box colour belongs to the box of the active word. */
export const BOX_DISTANCE = 70;
/** ...and this close it is the box beyond doubt: what is lighter or darker may be the picture. */
export const BOX_SURE_DISTANCE = 32;
/** A picture of the box's colour that runs into it is cut off where a row is this much of the widest... */
export const BOX_LEAK_SHARE = 0.5;
/** ...if the box itself starts at once: this share of the widest within `BOX_LEAK_ROWS` rows. */
export const BOX_START_SHARE = 0.85;
export const BOX_LEAK_ROWS = 3;
/** A picture runs into its side where this many columns (in box heights) are not as tall as it. */
export const BOX_SIDE_LEAK = 0.5;
/** One line of a box of two or three is at least this share of its height. */
export const BOX_ONE_LINE = 0.3;
/** Columns begin or end where the box does: within this share of its height. */
export const BOX_SAME_HEIGHT = 0.12;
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
  const colLo = new Int32Array(boxes.length ? width : 0);
  const colHi = new Int32Array(boxes.length ? width : 0);
  const tallness = new Int32Array(height + 1);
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
        const away =
          Math.abs(band[q] - boxR[c]) +
          Math.abs(band[q + 1] - boxG[c]) +
          Math.abs(band[q + 2] - boxB[c]);
        if (away <= BOX_SURE_DISTANCE) {
          isBox[i] = 2;
          break;
        }
        if (away <= BOX_DISTANCE) isBox[i] = 1;
      }
    }
    // First what is a box by its own colour alone: the picture may have the colour of the ink. A
    // small box that its word cuts into pieces is then looked for together with the word.
    const alone = gatherBoxes(true);
    for (let i = 0; i < n; i++) seenBox[i] = mask[i] === PLATE ? 1 : 0;
    return alone + gatherBoxes(false);
  }

  /**
   * The sides of a box in the shape of the first `used` pixels of `order`, that takes columns
   * [x0, x1]: a picture of the same colour beside the box joins it. The box begins or ends at the
   * same height all along (one of two lines may be the longer), the picture does not; and where the box ends under the picture cannot be seen, so that side
   * gets as much room beside the letters as the other one has.
   */
  function boxSides(used: number, x0: number, x1: number): [number, number] {
    colLo.fill(height, x0, x1 + 1);
    colHi.fill(-1, x0, x1 + 1);
    for (let p = 0; p < used; p++) {
      const x = order[p] % width;
      const y = (order[p] - x) / width;
      if (y < colLo[x]) colLo[x] = y;
      if (y > colHi[x]) colHi[x] = y;
    }
    // The top, the bottom and the height most columns have, of those that end inside the band.
    const inside = (x: number) => colLo[x] > 0 && colHi[x] < height - 1;
    const most = (of: (x: number) => number) => {
      tallness.fill(0);
      let best = 0;
      for (let x = x0; x <= x1; x++)
        if (inside(x) && ++tallness[of(x)] > tallness[best]) best = of(x);
      return best;
    };
    const tall = most(x => colHi[x] - colLo[x] + 1);
    if (!tall) return [x0, x1];
    const up = most(x => colLo[x]);
    const down = most(x => colHi[x]);
    const slack = Math.max(2, tall * BOX_SAME_HEIGHT);
    const fits = (x: number) =>
      inside(x) &&
      colHi[x] - colLo[x] + 1 >= tall * BOX_ONE_LINE &&
      (Math.abs(colLo[x] - up) <= slack || Math.abs(colHi[x] - down) <= slack);
    let left = x0;
    let right = x1;
    while (left < right && !fits(left)) left++;
    while (right > left && !fits(right)) right--;
    const least = tall * BOX_SIDE_LEAK;
    const leftLeaks = left - x0 > least;
    const rightLeaks = x1 - right > least;
    if (!leftLeaks && !rightLeaks) return [x0, x1];
    let first = width;
    let last = -1;
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y++)
      for (let x = x0, i = y * width + x0; x <= x1; x++, i++) {
        if (mask[i] !== LETTER) continue;
        if (x < first) first = x;
        if (x > last) last = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    if (last < 0) return [leftLeaks ? left : x0, rightLeaks ? right : x1];
    const room = Math.max(0, (tall - (bottom - top + 1)) >> 1);
    const leftRoom = leftLeaks ? (rightLeaks ? room : x1 - last) : first - x0;
    const rightRoom = rightLeaks ? (leftLeaks ? room : first - x0) : x1 - last;
    return [
      leftLeaks ? Math.max(x0, Math.min(left, first - leftRoom)) : x0,
      rightLeaks ? Math.min(x1, Math.max(right, last + rightRoom)) : x1
    ];
  }

  function gatherBoxes(alone: boolean): number {
    const least = alone ? 2 : 1;
    let found = 0;
    for (let s0 = 0; s0 < n; s0++) {
      if (isBox[s0] < least || seenBox[s0]) continue;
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
          if (isBox[j] >= least || (!alone && weak[j])) {
            seenBox[j] = 1;
            stack[top++] = j;
          }
        }
      }
      if (used < BOX_MIN_AREA * k * k) continue;
      rowLo.fill(width, y0, y1 + 1);
      rowHi.fill(-1, y0, y1 + 1);
      for (let p = 0; p < used; p++) {
        const x = order[p] % width;
        const y = (order[p] - x) / width;
        if (x < rowLo[y]) rowLo[y] = x;
        if (x > rowHi[y]) rowHi[y] = x;
      }
      const [left, right] = boxSides(used, x0, x1);
      const cut = left > x0 || right < x1;
      if (cut)
        for (let y = y0; y <= y1; y++) {
          rowLo[y] = Math.max(rowLo[y], left);
          rowHi[y] = Math.min(rowHi[y], right);
        }
      const trim = alone && (y0 === 0 || y1 === height - 1);
      if (trim) {
        let widest = 0;
        for (let y = y0; y <= y1; y++) widest = Math.max(widest, rowHi[y] - rowLo[y] + 1);
        const wide = (y: number, share: number) => rowHi[y] - rowLo[y] + 1 >= share * widest;
        if (y0 === 0) {
          while (!wide(y0, BOX_LEAK_SHARE)) y0++;
          if (!wide(Math.min(y1, y0 + BOX_LEAK_ROWS), BOX_START_SHARE)) continue;
        }
        if (y1 === height - 1) {
          while (!wide(y1, BOX_LEAK_SHARE)) y1--;
          if (!wide(Math.max(y0, y1 - BOX_LEAK_ROWS), BOX_START_SHARE)) continue;
        }
      }
      if (trim || cut) {
        x0 = width;
        x1 = used = 0;
        for (let y = y0; y <= y1; y++) {
          if (rowLo[y] < x0) x0 = rowLo[y];
          if (rowHi[y] > x1) x1 = rowHi[y];
          for (let x = rowLo[y]; x <= rowHi[y]; x++) if (isBox[y * width + x] >= least) used++;
        }
      }
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      if (used / (w * h) < BOX_MIN_FILL || y0 === 0 || y1 === height - 1) continue;
      // The letters and their outlines are holes in it; its outline is a box all the same.
      let span = 0;
      let ink = 0;
      for (let y = y0; y <= y1; y++) {
        span += rowHi[y] - rowLo[y] + 1;
        for (let x = rowLo[y]; x <= rowHi[y]; x++) if (weak[y * width + x]) ink++;
      }
      if (
        span / (w * h) < BOX_MIN_SPAN ||
        ink < BOX_MIN_INK * k * k ||
        ink / span > BOX_MAX_INK_SHARE
      )
        continue;
      for (let y = y0; y <= y1; y++)
        mask.fill(PLATE, y * width + rowLo[y], y * width + rowHi[y] + 1);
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
 * Distance from every pixel to the nearest letter pixel (mask 1) into `out`, in thirds of a
 * pixel (`DISTANCE_UNIT`): 0 on a letter, 3 beside it, 4 across a corner, 255 where there is no
 * letter within 85 pixels. A step costs 3 and a diagonal step 4, which is within a few percent of
 * the straight distance, so a shadow drawn by it is round and not a diamond. Two passes, no allocation.
 */
export function distance(
  mask: Uint8Array,
  width: number,
  height: number,
  out: Uint8Array
): Uint8Array {
  const n = width * height;
  for (let i = 0; i < n; i++) out[i] = mask[i] === LETTER ? 0 : 255;
  const last = width - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let m = out[i];
      if (m === 0) continue;
      if (x > 0 && out[i - 1] + 3 < m) m = out[i - 1] + 3;
      if (y > 0) {
        const up = i - width;
        if (out[up] + 3 < m) m = out[up] + 3;
        if (x > 0 && out[up - 1] + 4 < m) m = out[up - 1] + 4;
        if (x < last && out[up + 1] + 4 < m) m = out[up + 1] + 4;
      }
      out[i] = m;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = last; x >= 0; x--) {
      const i = y * width + x;
      let m = out[i];
      if (m === 0) continue;
      if (x < last && out[i + 1] + 3 < m) m = out[i + 1] + 3;
      if (y < height - 1) {
        const down = i + width;
        if (out[down] + 3 < m) m = out[down] + 3;
        if (x < last && out[down + 1] + 4 < m) m = out[down + 1] + 4;
        if (x > 0 && out[down - 1] + 4 < m) m = out[down - 1] + 4;
      }
      out[i] = m;
    }
  }
  return out;
}

/** Whole pixels of a `distance`: 3 and 4 are 1, 5 to 7 are 2. */
export const distancePixels = (thirds: number): number => ((thirds + 1) / DISTANCE_UNIT) | 0;

export interface CaptionLayerer {
  /** Rows of the strip this layerer works on. */
  readonly height: number;
  /**
   * The caption layer of one strip: RGBA into `out` (`width × height × 4`, set whole).
   * `band` is the strip of the old frame, RGB or RGBA. Fill and plates are opaque pixels of the
   * band; at the edge of the fill, the ink with the share of it the old pixel holds; around it,
   * black with the opacity of the learned shadow; the rest is clear.
   * For a bar the whole strip is opaque. `kept`, `unsure` and `dropped`: see `InkMasker.run`.
   */
  layer(
    band: Uint8Array | Uint8ClampedArray,
    channels: 3 | 4,
    out: Uint8ClampedArray
  ): { kept: number; dropped: number; unsure: number };
}

/**
 * Dark letters with a light outline are, in a picture turned to its negative, light letters with
 * a dark one: everything about them is learned and drawn there, and turned back.
 */
export const negative = (rgb: readonly number[]): [number, number, number] => [
  255 - rgb[0],
  255 - rgb[1],
  255 - rgb[2]
];

function createNegativeLayerer(width: number, captions: BurnedCaptions): CaptionLayerer {
  const inner = createCaptionLayerer(width, {
    ...captions,
    rim: undefined,
    inks: captions.inks.map(negative),
    boxes: captions.boxes.map(negative)
  });
  const n = width * inner.height;
  const turned = new Uint8Array(n * 4);
  return {
    height: inner.height,
    layer(band, channels, out) {
      const bytes = n * channels;
      if (band.length < bytes) throw new Error('caption band is smaller than the strip');
      for (let i = 0; i < bytes; i++) turned[i] = 255 - band[i];
      const found = inner.layer(turned, channels, out);
      for (let o = 0; o < n * 4; o += 4) {
        if (!out[o + 3]) continue;
        out[o] = 255 - out[o];
        out[o + 1] = 255 - out[o + 1];
        out[o + 2] = 255 - out[o + 2];
      }
      return found;
    }
  };
}

export function createCaptionLayerer(width: number, captions: BurnedCaptions): CaptionLayerer {
  if (captions.rim === 'light') return createNegativeLayerer(width, captions);
  const height = captions.bottom - captions.top;
  const n = width * height;
  const reach = Math.min(captions.shadow.length, MAX_BURNED_SHADOW);
  const k = captionScale(width);
  const steps = captions.shadow.slice(0, reach).map(a => Math.max(0, Math.min(1, a)));
  // A profile is cut at `MAX_BURNED_SHADOW` steps. Where the shadow is still there at the cut it
  // goes on falling as it fell, so that it ends in nothing and not in a line around the text.
  const tailFrom = reach ? steps[reach - 1] : 0;
  const tailFall = Math.max(
    reach >= 4 ? (steps[reach - 4] - tailFrom) / 3 : 0,
    tailFrom / Math.max(1, SHADOW_TAIL * k)
  );
  const tail = tailFrom > 0 ? Math.ceil(tailFrom / tailFall) : 0;
  /** The shadow at a distance in pixels, read between the steps of the profile. */
  const shadowAt = (d: number): number => {
    if (!reach) return 0;
    if (d <= 1) return steps[0];
    if (d >= reach) return Math.max(0, tailFrom - tailFall * (d - reach));
    const lo = Math.floor(d);
    return steps[lo - 1] + (steps[lo] - steps[lo - 1]) * (d - lo);
  };
  // Opacity by distance, 0..255, index = distance in thirds of a pixel.
  const far = Math.min(254, (reach + tail) * DISTANCE_UNIT);
  const opacity = new Uint8Array(256);
  for (let t = DISTANCE_UNIT; t <= far; t++)
    opacity[t] = Math.round(shadowAt(t / DISTANCE_UNIT) * 255);
  const solid =
    captions.shadow.length > 1 && captions.shadow[1] >= SOLID_OUTLINE ? DISTANCE_UNIT : 0;
  // The edge of the letters: up to `edge` pixels from the fill, corners of the last ring left out.
  const edgePixels = reach ? Math.max(1, Math.round(EDGE_REACH * k)) : 0;
  const edge = edgePixels ? edgePixels * DISTANCE_UNIT + 1 : 0;
  const surroundPixels = Math.max(1, Math.round(EDGE_SURROUND * k));
  const surround = edgePixels + surroundPixels;
  const surroundEnd = edge + surroundPixels * DISTANCE_UNIT;
  // The profile was learned from brightness, and next to the fill the ink itself is what is
  // bright: those steps say "no shadow" where the outline is at its darkest. A shadow does not
  // get weaker towards the letter, so under the edge lies its strongest step from there to just
  // past the edge.
  const under = new Float32Array(edge + 1);
  for (let t = edge, most = shadowAt(edgePixels + 1); t >= DISTANCE_UNIT; t--) {
    most = Math.max(most, shadowAt(t / DISTANCE_UNIT));
    under[t] = most;
  }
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
        } else if (d <= edge) {
          // Part ink, part what surrounds the letter. Both are read near this pixel: the ink
          // from the fill beside it, the surround from the ring just past the edge.
          const x = i % width;
          const y = (i - x) / width;
          let fr = 0;
          let fg = 0;
          let fb = 0;
          let fill = 0;
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let seen = 0;
          const y1 = Math.min(height - 1, y + surround);
          const x0 = Math.max(0, x - surround);
          const x1 = Math.min(width - 1, x + surround);
          for (let yy = Math.max(0, y - surround); yy <= y1; yy++) {
            for (let j = yy * width + x0, stop = yy * width + x1; j <= stop; j++) {
              const far = dist[j];
              if (far === 0) {
                const p = j * channels;
                fr += band[p];
                fg += band[p + 1];
                fb += band[p + 2];
                fill++;
              } else if (far > edge && far <= surroundEnd && mask[j] === 0) {
                const p = j * channels;
                sr += band[p];
                sg += band[p + 1];
                sb += band[p + 2];
                seen++;
              }
            }
          }
          // No ring in sight (a letter's narrow counter): the surround is the outline, black.
          if (seen) {
            sr /= seen;
            sg /= seen;
            sb /= seen;
          }
          let share = 0;
          if (fill) {
            fr /= fill;
            fg /= fill;
            fb /= fill;
            // The share of the ink in the pixel: how far it is on the way from the surround to the ink.
            const vr = fr - sr;
            const vg = fg - sg;
            const vb = fb - sb;
            if (Math.abs(vr) + Math.abs(vg) + Math.abs(vb) >= EDGE_MIN_CONTRAST) {
              const r = band[q] - sr;
              const g = band[q + 1] - sg;
              const b = band[q + 2] - sb;
              share = Math.max(
                0,
                Math.min(1, (r * vr + g * vg + b * vb) / (vr * vr + vg * vg + vb * vb))
              );
              // A pixel far off that way is the old picture, not the letter. A little off it is
              // still the letter: a video keeps colour at half the sharpness of light, so the
              // edge of a coloured ink is off by that much.
              const off =
                Math.abs(r - share * vr) + Math.abs(g - share * vg) + Math.abs(b - share * vb);
              if (off > INK_WEAK) share *= Math.max(0, 2 - off / INK_WEAK);
            }
          }
          const alpha = 1 - (1 - share) * (1 - under[d]);
          if (share > 0) {
            const lit = share / alpha;
            out[o] = fr * lit;
            out[o + 1] = fg * lit;
            out[o + 2] = fb * lit;
          }
          out[o + 3] = Math.round(alpha * 255);
        } else out[o + 3] = opacity[d];
      }
      return found;
    }
  };
}

/** A letter is carried when this share of its own pixels is opaque in the layer. */
export const LETTER_CARRIED_SHARE = 0.6;
/** On a plate, all of its box is: the letter and the plate around it. */
export const PLATE_CARRIED_SHARE = 0.95;

/**
 * How many of the letters seen in a frame (boxes in pixels of the full frame) the layer of that
 * frame does not carry. `top` is the first row of the strip; `onPlate`: the letters stand on a
 * plate, and one without its plate is not carried.
 */
export function lettersMissed(
  layer: Uint8ClampedArray,
  width: number,
  height: number,
  top: number,
  letters: readonly { x0: number; x1: number; y0: number; y1: number; area: number }[],
  onPlate = false
): number {
  let missed = 0;
  for (const letter of letters) {
    let opaque = 0;
    const y1 = Math.min(height, letter.y1 - top);
    const x1 = Math.min(width, letter.x1);
    for (let y = Math.max(0, letter.y0 - top); y < y1; y++)
      for (let x = letter.x0, o = (y * width + x) * 4 + 3; x < x1; x++, o += 4)
        if (layer[o] > 200) opaque++;
    const wanted = onPlate
      ? (letter.x1 - letter.x0) * (letter.y1 - letter.y0) * PLATE_CARRIED_SHARE
      : letter.area * LETTER_CARRIED_SHARE;
    if (opaque < wanted) missed++;
  }
  return missed;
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
