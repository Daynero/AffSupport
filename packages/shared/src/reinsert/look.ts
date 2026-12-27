/**
 * Where the burned-in captions stand and which colours they are written in, told by their form.
 *
 * `band.ts` finds captions by what stays put across a hard cut, and a video that cuts between two
 * phrases has nothing there: the words change with the picture, or are gone for that moment. A
 * colour alone does not help either: white is the letters, but also a shirt, a cloud, a cup. What
 * no picture does is write letters in the same rows in shot after shot. So one frame or a few of
 * every shot are looked at whole: pieces of one plain colour with an outline (a ring that is
 * darker, or lighter, almost all the way round) that stand side by side in a line, like letters
 * do. Rows where such lines stand in most shots are the captions, and the colours of the pieces in
 * those lines are the inks, white and black as well as bright ones. A line of text on a bottle or
 * on a phone is in its own rows of its own few shots, and does not add up.
 *
 * The frames are read at half size (540 px wide): letters are 20 px tall there, and a frame takes
 * a few passes over typed arrays.
 */
import type { CutSegment } from './cuts.js';

/** A frame is looked at when it is made about this wide. */
export const LOOK_WIDTH = 540;
/** About this many frames are looked at in a video... */
export const LOOK_FRAMES = 48;
/** ...and at most this many in one shot. */
export const LOOK_PER_SHOT = 3;
/** Places inside a shot, in the order they are taken. */
const LOOK_AT = [0.5, 0.2, 0.8] as const;
/** Shots shorter than this many frames say nothing. */
export const LOOK_MIN_SHOT = 4;

/** Height of a letter at the reference width of 540, at least and at most. */
export const LETTER_MIN = 9;
export const LETTER_MAX = 70;
/** A joined-up script writes a word as one piece: this many heights wide at most. */
export const LETTER_MAX_ASPECT = 12;
/** The share of its box a letter fills. */
export const LETTER_MIN_FILL = 0.14;
export const LETTER_MAX_FILL = 0.94;
/** A piece has an outline when this share of the ring around it is on one side of these. */
export const RIM_SHARE = 0.7;
export const RIM_DARK_LUMA = 110;
export const RIM_LIGHT_LUMA = 150;
/** An outline holds a letter at least this share of its own height. */
export const OUTLINE_LETTER_SHARE = 0.5;
/** A line of letters has at least this many pieces... */
export const LINE_MIN_PIECES = 3;
/** ...and is at least this many letter heights wide. */
export const LINE_MIN_ASPECT = 1.8;
/** Sideways gap inside a line, in letter heights. */
export const LINE_MAX_GAP = 1.3;
/** Captions stand in the same rows in at least this share of the shots... */
export const ROWS_MIN_SHOTS_SHARE = 0.4;
/** ...and in at least this many shots. */
export const ROWS_MIN_SHOTS = 3;
/** Rows belong to the captions while their share is at least this part of the best row's. */
export const ROWS_EDGE = 0.2;
/** A colour of those lines is an ink when it is in at least this share of the shots with a line. */
export const INK_MIN_SHOTS_SHARE = 0.12;

export type Rim = 'dark' | 'light';

export interface LookInk {
  rgb: [number, number, number];
  /** What stands around its letters. */
  rim: Rim;
  /** The share of the shots with captions it was seen in. */
  share: number;
  /** The colour of what stands right around its letters: an outline, a plate. */
  around: [number, number, number];
}

/** A letter as it was seen, in pixels of the full frame: `area` of them inside the box. */
export interface SeenLetter {
  frame: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  area: number;
}

export interface CaptionLook {
  /** Shots looked at. */
  shots: number;
  /** Rows [top, bottom) of the full frame; null when no lines of letters stand in the same rows. */
  rows: { top: number; bottom: number } | null;
  /** The share of the shots that show a line there. */
  share: number;
  /** Most seen first. */
  inks: LookInk[];
  /** Lines of letters stand in other rows too, in as many shots as captions do: a headline. */
  elsewhere: boolean;
  /** The letters of the captions, for a check that a learned style takes them. */
  letters: SeenLetter[];
}

export interface CaptionLooker {
  /** One full RGB frame of shot `shot`; `n` is its number, given back with its letters. */
  push(frame: Uint8Array | Uint8ClampedArray, shot: number, n?: number): void;
  finish(): CaptionLook;
}

/**
 * The frames to look at: the middle of every shot, then more of each while there is room, so a
 * video of three long shots is read as closely as one of fifty short ones.
 */
export function lookFrames(
  segments: readonly Pick<CutSegment, 'i' | 'start' | 'end' | 'tail'>[],
  most = LOOK_FRAMES
): { frame: number; shot: number }[] {
  let shots = segments.filter(s => !s.tail && s.end - s.start >= LOOK_MIN_SHOT);
  if (shots.length > most) {
    const step = shots.length / most;
    shots = Array.from({ length: most }, (_, k) => shots[Math.floor(k * step)]);
  }
  const out: { frame: number; shot: number }[] = [];
  for (const at of LOOK_AT.slice(0, LOOK_PER_SHOT)) {
    if (out.length && out.length + shots.length > most) break;
    for (const s of shots)
      out.push({ frame: s.start + Math.floor((s.end - s.start) * at), shot: s.i });
  }
  const seen = new Set<number>();
  return out.filter(p => !seen.has(p.frame) && seen.add(p.frame)).sort((x, y) => x.frame - y.frame);
}

const WHITE = 1;
const BLACK = 2;
const VIVID = 3;
/** Where one named colour ends and the next begins, in degrees; a hue past the last is red again. */
const HUES = [15, 38, 75, 165, 200, 260, 335] as const;

/** The plain colour of a pixel: white, black, one of seven bright hues, or 0 for anything else. */
function plain(r: number, g: number, b: number): number {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  if (min >= 195) return WHITE;
  if (max <= 48) return BLACK;
  if (max < 165 || max - min < 100) return 0;
  const d = max - min;
  let hue =
    max === r
      ? ((g - b) / d) * 60
      : max === g
        ? 120 + ((b - r) / d) * 60
        : 240 + ((r - g) / d) * 60;
  if (hue < 0) hue += 360;
  for (let k = 0; k < HUES.length; k++) if (hue < HUES[k]) return VIVID + k;
  return VIVID;
}
const CLASSES = VIVID + HUES.length;

interface Piece {
  cls: number;
  rim: Rim;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  area: number;
  r: number;
  g: number;
  b: number;
  /** The mean colour of the ring around it. */
  ar: number;
  ag: number;
  ab: number;
}
interface Line {
  rim: Rim;
  y0: number;
  y1: number;
  pieces: Piece[];
}

export function createCaptionLooker(width: number, height: number): CaptionLooker {
  const step = Math.max(1, Math.round(width / LOOK_WIDTH));
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const k = w / LOOK_WIDTH;
  const n = w * h;
  const rgb = new Uint8Array(n * 3);
  const cls = new Uint8Array(n);
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  const order = new Int32Array(n);
  const ringAt = Math.max(2, Math.round(2 * k));
  const minH = LETTER_MIN * k;
  const maxH = LETTER_MAX * k;
  const shots = new Set<number>();
  const lines: { shot: number; frame: number; line: Line }[] = [];

  /** Half size: each pixel is the mean of a step × step square. */
  function shrink(frame: Uint8Array | Uint8ClampedArray) {
    const area = step * step;
    for (let y = 0, o = 0; y < h; y++) {
      for (let x = 0; x < w; x++, o += 3) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < step; dy++) {
          let q = ((y * step + dy) * width + x * step) * 3;
          for (let dx = 0; dx < step; dx++, q += 3) {
            r += frame[q];
            g += frame[q + 1];
            b += frame[q + 2];
          }
        }
        rgb[o] = r / area;
        rgb[o + 1] = g / area;
        rgb[o + 2] = b / area;
      }
    }
  }

  function pieces(): Piece[] {
    for (let i = 0, q = 0; i < n; i++, q += 3) cls[i] = plain(rgb[q], rgb[q + 1], rgb[q + 2]);
    label.fill(0);
    const out: Piece[] = [];
    let id = 0;
    for (let s = 0; s < n; s++) {
      const c = cls[s];
      if (!c || label[s]) continue;
      id++;
      let x0 = w;
      let x1 = 0;
      let y0 = h;
      let y1 = 0;
      let used = 0;
      let top = 0;
      label[s] = id;
      stack[top++] = s;
      while (top > 0) {
        const i = stack[--top];
        const x = i % w;
        const y = (i - x) / w;
        order[used++] = i;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x > 0 && cls[i - 1] === c && !label[i - 1]) {
          label[i - 1] = id;
          stack[top++] = i - 1;
        }
        if (x < w - 1 && cls[i + 1] === c && !label[i + 1]) {
          label[i + 1] = id;
          stack[top++] = i + 1;
        }
        if (y > 0 && cls[i - w] === c && !label[i - w]) {
          label[i - w] = id;
          stack[top++] = i - w;
        }
        if (y < h - 1 && cls[i + w] === c && !label[i + w]) {
          label[i + w] = id;
          stack[top++] = i + w;
        }
      }
      const ph = y1 - y0 + 1;
      const pw = x1 - x0 + 1;
      if (ph < minH || ph > maxH || pw > ph * LETTER_MAX_ASPECT) continue;
      const fill = used / (pw * ph);
      if (fill < LETTER_MIN_FILL || fill > LETTER_MAX_FILL) continue;
      if (x0 < ringAt || y0 < ringAt || x1 >= w - ringAt || y1 >= h - ringAt) continue;
      let ring = 0;
      let dark = 0;
      let light = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let p = 0; p < used; p++) {
        const i = order[p];
        r += rgb[i * 3];
        g += rgb[i * 3 + 1];
        b += rgb[i * 3 + 2];
        for (let side = 0; side < 4; side++) {
          const j =
            side === 0
              ? i - ringAt
              : side === 1
                ? i + ringAt
                : side === 2
                  ? i - ringAt * w
                  : i + ringAt * w;
          if (label[j] === id) continue;
          ring++;
          const q = j * 3;
          ar += rgb[q];
          ag += rgb[q + 1];
          ab += rgb[q + 2];
          const luma = 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
          if (luma < RIM_DARK_LUMA) dark++;
          else if (luma > RIM_LIGHT_LUMA) light++;
        }
      }
      if (!ring) continue;
      // Black letters have a light outline and white ones a dark one; a bright hue has either.
      const rim =
        c !== BLACK && dark / ring >= RIM_SHARE
          ? 'dark'
          : c !== WHITE && light / ring >= RIM_SHARE
            ? 'light'
            : null;
      if (rim)
        out.push({
          cls: c,
          rim,
          x0,
          x1,
          y0,
          y1,
          area: used,
          r: r / used,
          g: g / used,
          b: b / used,
          ar: ar / ring,
          ag: ag / ring,
          ab: ab / ring
        });
    }
    return out;
  }

  /**
   * The outline of a letter is a piece of one colour too: the black line around yellow words has
   * light on both sides on a white picture. What tells it is the letter inside it.
   */
  const isOutline = (p: Piece, all: readonly Piece[]) =>
    all.some(
      q =>
        q.rim !== p.rim &&
        q.x0 > p.x0 &&
        q.x1 < p.x1 &&
        q.y0 > p.y0 &&
        q.y1 < p.y1 &&
        q.y1 - q.y0 > (p.y1 - p.y0) * OUTLINE_LETTER_SHARE
    );

  /** Pieces with the same kind of outline, side by side and level with each other. */
  function linesOf(all: Piece[]): Line[] {
    const out: Line[] = [];
    for (const rim of ['dark', 'light'] as const) {
      const row = all.filter(p => p.rim === rim && !isOutline(p, all)).sort((a, b) => a.x0 - b.x0);
      const taken = new Uint8Array(row.length);
      for (let s = 0; s < row.length; s++) {
        if (taken[s]) continue;
        const own = [row[s]];
        taken[s] = 1;
        let last = row[s];
        for (let i = s + 1; i < row.length; i++) {
          const p = row[i];
          if (taken[i]) continue;
          const tall = Math.max(p.y1 - p.y0, last.y1 - last.y0) + 1;
          const low = Math.min(p.y1 - p.y0, last.y1 - last.y0) + 1;
          if (p.x0 - last.x1 > tall * LINE_MAX_GAP) {
            if (p.x0 - last.x1 > maxH * LINE_MAX_GAP) break;
            continue;
          }
          const level = Math.min(p.y1, last.y1) - Math.max(p.y0, last.y0) + 1;
          if (level < low * 0.7 || tall > low * 2.2 || Math.abs(p.y1 - last.y1) > tall * 0.35)
            continue;
          own.push(p);
          taken[i] = 1;
          last = p;
        }
        if (own.length < LINE_MIN_PIECES) continue;
        const y0 = Math.min(...own.map(p => p.y0));
        const y1 = Math.max(...own.map(p => p.y1)) + 1;
        if (last.x1 - own[0].x0 < (y1 - y0) * LINE_MIN_ASPECT) continue;
        out.push({ rim, y0, y1, pieces: own });
      }
    }
    return out;
  }

  return {
    push(frame, shot, n = 0) {
      shots.add(shot);
      shrink(frame);
      for (const line of linesOf(pieces())) lines.push({ shot, frame: n, line });
    },
    finish() {
      const none: CaptionLook = {
        shots: shots.size,
        rows: null,
        share: 0,
        inks: [],
        elsewhere: false,
        letters: []
      };
      if (!shots.size) return none;
      // In how many shots a line stands on each row.
      const cover = Array.from({ length: h }, () => new Set<number>());
      for (const { shot, line } of lines)
        for (let y = line.y0; y < line.y1; y++) cover[y].add(shot);
      let best = 0;
      for (let y = 1; y < h; y++) if (cover[y].size > cover[best].size) best = y;
      const peak = cover[best].size;
      if (peak < ROWS_MIN_SHOTS || peak / shots.size < ROWS_MIN_SHOTS_SHARE) return none;
      const floor = Math.max(2, peak * ROWS_EDGE);
      let top = best;
      let bottom = best + 1;
      while (top > 0 && cover[top - 1].size >= floor) top--;
      while (bottom < h && cover[bottom].size >= floor) bottom++;
      const slack = Math.max(2, Math.round(3 * k));
      const own = lines.filter(({ line }) => line.y0 >= top - slack && line.y1 <= bottom + slack);
      const seen = new Set(own.map(l => l.shot));
      const inks: LookInk[] = [];
      for (let c = WHITE; c < CLASSES; c++)
        for (const rim of ['dark', 'light'] as const) {
          const mine = own.filter(l => l.line.rim === rim && l.line.pieces.some(p => p.cls === c));
          const at = new Set(mine.map(l => l.shot));
          if (at.size < 2 || at.size / seen.size < INK_MIN_SHOTS_SHARE) continue;
          const letters = mine.flatMap(l => l.line.pieces.filter(p => p.cls === c));
          const middle = (of: (p: Piece) => number) => {
            const sorted = letters.map(of).sort((a, b) => a - b);
            return Math.round(sorted[sorted.length >> 1]);
          };
          inks.push({
            rgb: [middle(p => p.r), middle(p => p.g), middle(p => p.b)],
            rim,
            share: +(at.size / seen.size).toFixed(3),
            around: [middle(p => p.ar), middle(p => p.ag), middle(p => p.ab)]
          });
        }
      inks.sort((a, b) => b.share - a.share);
      let elsewhere = false;
      for (let y = 0; y < h && !elsewhere; y++)
        elsewhere =
          (y < top - slack || y >= bottom + slack) &&
          cover[y].size >= ROWS_MIN_SHOTS &&
          cover[y].size / shots.size >= ROWS_MIN_SHOTS_SHARE;
      return {
        shots: shots.size,
        rows: { top: top * step, bottom: Math.min(height, bottom * step) },
        share: +(seen.size / shots.size).toFixed(3),
        inks,
        elsewhere,
        letters: own.flatMap(({ frame, line }) =>
          line.pieces.map(p => ({
            frame,
            x0: p.x0 * step,
            x1: (p.x1 + 1) * step,
            y0: p.y0 * step,
            y1: (p.y1 + 1) * step,
            area: p.area * step * step
          }))
        )
      };
    }
  };
}
