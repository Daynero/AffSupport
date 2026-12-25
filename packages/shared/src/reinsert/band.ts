/**
 * Where the burned-in captions are: the pixels that stay put when the picture changes.
 *
 * At a hard cut the whole picture is replaced in one frame, but captions, a logo or a bar keep
 * their pixels. Over many cuts, a pixel that stays the same nearly every time is part of such an
 * overlay. Rows where many pixels stay make the caption band; the colours of those pixels are the
 * first guess at the ink.
 *
 * The caller reads, for each hard cut, the full frames before and after it (RGB, `width × height`)
 * and pushes the pair; nothing here reads a file. The cuts worth reading are `persistenceCuts`.
 */
import type { CutSegment } from './cuts.js';
import type { FoundSlot } from './types.js';

/** Only a cut where the picture changes completely says anything: the jump between frames is at least this. */
export const HARD_CUT_JUMP = 30;
/** A pixel "stayed" when every channel moved by at most this much. */
export const PERSIST_TOLERANCE = 10;
/** A row belongs to a band when this share of its pixels persisted... */
export const BAND_ROW_SHARE = 0.04;
/** ...and a band is taller than this many rows. */
export const BAND_MIN_ROWS = 8;
/** A pixel persisting in more than this share of the cuts is "chrome" (a logo, a frame, a bar). */
export const CHROME_SHARE = 0.9;
/** Two pixels of a bar are one colour when every channel is within this much (a flat bar is not quite flat after encoding). */
export const BAR_TOLERANCE = 12;
/** A flat run of rows (columns) is a bar of the picture, not a part of a caption plate, from this share of the height (width) up. */
export const BAR_MIN_SHARE = 0.08;
/** Colours kept in the palette. */
export const PALETTE_SIZE = 10;
/** The palette counts colours at this many bits per channel dropped. */
const PALETTE_SHIFT = 4;
/** One palette step in 8-bit: 255 / 15. */
const PALETTE_STEP = 17;

export interface BandRows {
  /** Rows [top, bottom). */
  top: number;
  bottom: number;
  /** Mean share of persisting pixels per row, three decimals. */
  persistence: number;
}

export interface PaletteColor {
  rgb: [number, number, number];
  /** Share of the persisting pixels inside the main band. */
  share: number;
}

export interface BandResult {
  width: number;
  height: number;
  /** Cuts that were used. */
  used: number;
  /** Share of the frame's pixels that persisted in more than 90 % of the cuts. */
  chromeShare: number;
  bands: BandRows[];
  /** The band with the most persisting pixels, or null when nothing stayed. */
  main: BandRows | null;
  palette: PaletteColor[];
}

export interface BandFinder {
  /** The frame before a hard cut and the first frame after it, both full RGB frames. */
  push(before: Uint8Array | Uint8ClampedArray, after: Uint8Array | Uint8ClampedArray): void;
  finish(): BandResult;
}

/**
 * The frame numbers n whose pair (n - 1, n) to read: the starts of shots whose picture changed
 * completely, that are also the edge of a place.
 */
export function persistenceCuts(
  slots: readonly FoundSlot[],
  segments: readonly Pick<CutSegment, 'start' | 'jump'>[],
  frames: number
): number[] {
  const hard = new Set(segments.filter(s => s.jump >= HARD_CUT_JUMP).map(s => s.start));
  const edges = new Set<number>();
  for (const s of slots) {
    edges.add(s.start);
    edges.add(s.end);
  }
  return [...edges].filter(n => n > 0 && n < frames && hard.has(n)).sort((a, b) => a - b);
}

/** A growable list of unsigned numbers, so a long video does not build an array of objects. */
function growable<T extends Uint16Array | Uint32Array>(make: (n: number) => T) {
  let data = make(1024);
  let length = 0;
  return {
    push(v: number) {
      if (length === data.length) {
        const bigger = make(data.length * 2);
        bigger.set(data);
        data = bigger;
      }
      data[length++] = v;
    },
    get length() {
      return length;
    },
    at: (i: number) => data[i]
  };
}

export function createBandFinder(width: number, height: number): BandFinder {
  const pixels = width * height;
  const count = new Uint16Array(pixels);
  const at = growable(n => new Uint32Array(n));
  const key = growable(n => new Uint16Array(n));
  // A bar of one flat colour (the black of a letterbox, the side of a pillarbox) stays put at every
  // cut, so it would outweigh any caption. A row (a column) that is one colour in every frame read
  // is such a bar: it is no caption band, and does not count in the width the share is taken of.
  const rowVaries = new Uint8Array(height);
  const colVaries = new Uint8Array(width);
  const markBars = (frame: Uint8Array | Uint8ClampedArray) => {
    for (let y = 0; y < height; y++) {
      if (rowVaries[y]) continue;
      const row = y * width * 3;
      for (let x = 1; x < width; x++) {
        const q = row + x * 3;
        if (
          Math.abs(frame[q] - frame[row]) > BAR_TOLERANCE ||
          Math.abs(frame[q + 1] - frame[row + 1]) > BAR_TOLERANCE ||
          Math.abs(frame[q + 2] - frame[row + 2]) > BAR_TOLERANCE
        ) {
          rowVaries[y] = 1;
          break;
        }
      }
    }
    for (let x = 0; x < width; x++) {
      if (colVaries[x]) continue;
      const top = x * 3;
      for (let y = 1; y < height; y++) {
        const q = (y * width + x) * 3;
        if (
          Math.abs(frame[q] - frame[top]) > BAR_TOLERANCE ||
          Math.abs(frame[q + 1] - frame[top + 1]) > BAR_TOLERANCE ||
          Math.abs(frame[q + 2] - frame[top + 2]) > BAR_TOLERANCE
        ) {
          colVaries[x] = 1;
          break;
        }
      }
    }
  };
  let used = 0;
  return {
    push(before, after) {
      used++;
      markBars(before);
      markBars(after);
      for (let i = 0, q = 0; i < pixels; i++, q += 3) {
        const dr = Math.abs(after[q] - before[q]);
        const dg = Math.abs(after[q + 1] - before[q + 1]);
        const db = Math.abs(after[q + 2] - before[q + 2]);
        if (dr <= PERSIST_TOLERANCE && dg <= PERSIST_TOLERANCE && db <= PERSIST_TOLERANCE) {
          count[i]++;
          at.push(i);
          key.push(
            ((after[q] >> PALETTE_SHIFT) << 8) |
              ((after[q + 1] >> PALETTE_SHIFT) << 4) |
              (after[q + 2] >> PALETTE_SHIFT)
          );
        }
      }
    },
    finish() {
      if (used === 0)
        return { width, height, used, chromeShare: 0, bands: [], main: null, palette: [] };
      // Only a long flat run counts as a bar: a thin flat edge may well be a plate of the captions.
      const flatRuns = (varies: Uint8Array, minLength: number) => {
        const bar = new Uint8Array(varies.length);
        for (let a = 0; a < varies.length;) {
          if (varies[a]) {
            a++;
            continue;
          }
          let b = a;
          while (b < varies.length && !varies[b]) b++;
          if (b - a >= minLength) bar.fill(1, a, b);
          a = b;
        }
        return bar;
      };
      const barRow = flatRuns(rowVaries, Math.ceil(height * BAR_MIN_SHARE));
      const barCol = flatRuns(colVaries, Math.ceil(width * BAR_MIN_SHARE));
      const rows = new Float64Array(height);
      let chrome = 0;
      let live = 0;
      for (let x = 0; x < width; x++) if (!barCol[x]) live++;
      for (let i = 0; i < pixels; i++) {
        const share = count[i] / used;
        const y = Math.floor(i / width);
        if (share > CHROME_SHARE) chrome++;
        if (!barRow[y] && !barCol[i - y * width]) rows[y] += share;
      }
      // A picture with no varying column at all has no bars to tell from it: count the whole width.
      const across = live || width;
      const rowShare = Array.from(rows, (x, y) => (barRow[y] ? 0 : x / across));
      const bands: BandRows[] = [];
      let s = -1;
      for (let y = 0; y <= height; y++) {
        const on = y < height && rowShare[y] > BAND_ROW_SHARE;
        if (on && s < 0) s = y;
        if (!on && s >= 0) {
          if (y - s > BAND_MIN_ROWS) {
            let sum = 0;
            for (let r = s; r < y; r++) sum += rowShare[r];
            bands.push({ top: s, bottom: y, persistence: +(sum / (y - s)).toFixed(3) });
          }
          s = -1;
        }
      }
      let main: BandRows | null = null;
      for (const b of bands) {
        if (
          !main ||
          (b.bottom - b.top) * b.persistence > (main.bottom - main.top) * main.persistence
        )
          main = b;
      }
      const bins = new Map<number, number>();
      let total = 0;
      if (main) {
        for (let k = 0; k < at.length; k++) {
          const y = Math.floor(at.at(k) / width);
          if (y < main.top || y >= main.bottom || barCol[at.at(k) - y * width]) continue;
          const c = key.at(k);
          bins.set(c, (bins.get(c) ?? 0) + 1);
          total++;
        }
      }
      const palette = [...bins]
        .sort((x, y) => y[1] - x[1])
        .slice(0, PALETTE_SIZE)
        .map(([c, n]) => ({
          rgb: [
            (c >> 8) * PALETTE_STEP,
            ((c >> 4) & 15) * PALETTE_STEP,
            (c & 15) * PALETTE_STEP
          ] as [number, number, number],
          share: +(n / total).toFixed(3)
        }));
      return { width, height, used, chromeShare: chrome / pixels, bands, main, palette };
    }
  };
}
