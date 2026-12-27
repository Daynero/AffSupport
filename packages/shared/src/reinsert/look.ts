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
 * Words the rows were not found by are looked for beside them, so that a style that would lose
 * them is not trusted: words of a colour that is not plain (grey, cream), and letters whose
 * outline does not show in this shot. Where only such words are seen, that is said (`hint`).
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
/** The other line of a two-line caption: letters of this much the same height... */
export const NEXT_LINE_ALIKE = 1.6;
/** ...no further from it than this many of its heights... */
export const NEXT_LINE_GAP = 1.2;
/** ...and seen in at least this many shots before the rows are widened for it. */
export const NEXT_LINE_MIN_SHOTS = 2;
/** A caption has at most this many lines: a page of text beside it is not a part of it. */
export const CAPTION_MAX_LINES = 3;
/** Letters stand on a plate when its colour still goes on this far above and below them... */
export const PLATE_PADDING = 4;
/** ...over this share of the line (colours this close, summed over channels, are one)... */
export const PLATE_SIDE_SHARE = 0.8;
export const PLATE_ALIKE = 60;
/** ...it goes on above and below while this share of a row has it: letters are written there... */
export const PLATE_ROW_SHARE = 0.25;
/** ...it ends within this many heights of the line, or it is the picture... */
export const PLATE_MAX_REACH = 3.5;
/** ...and this share of the lines stand on one of the same colour. */
export const PLATE_MIN_LINES_SHARE = 0.6;
/** A colour of those lines is an ink when it is in at least this share of the shots with a line. */
export const INK_MIN_SHOTS_SHARE = 0.12;
/** A colour that is not plain is a pale one from this brightness up... */
export const PALE_LUMA = 130;
/** ...and a dim one up to this. */
export const DIM_LUMA = 100;
/** A letter with no outline still differs from what is around it this much (sum of channels). */
export const BARE_CONTRAST = 90;
/** Such letters are taken for the captions' own when their height is within this of theirs. */
export const SAME_LETTERS = 1.35;
/** Letters like those of the captions in other rows of at least this many shots: they move. */
export const MOVED_MIN_SHOTS = 2;
/** Letters without an outline hint at captions in lines of at least this many pieces. */
export const HINT_MIN_PIECES = 5;
/** Two lines are one sign on the wall when their pieces stand this close... */
const SAME_PLACE = 2;
/** ...and what is around the pieces is of one colour (sum of channels). */
const SAME_AROUND = 40;

export type Rim = 'dark' | 'light';

export interface LookInk {
  rgb: [number, number, number];
  /** What stands around its letters. */
  rim: Rim;
  /** The share of the shots with captions it was seen in. */
  share: number;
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

/** One plain colour under the captions, and the rows [top, bottom) of the full frame it takes. */
export interface CaptionPlate {
  rgb: [number, number, number];
  top: number;
  bottom: number;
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
  /**
   * Lines of letters stand in other rows too: in as many shots as captions do (a headline), or
   * just like the captions in a few (they move for a while).
   */
  elsewhere: boolean;
  /** No rows were found, yet something in the same rows of the shots looks like words. */
  hint: boolean;
  /** What the captions stand on; null when it is the picture. */
  plate: CaptionPlate | null;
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
const PALE = VIVID + HUES.length;
const DIM = PALE + 1;
const CLASSES = DIM + 1;

interface Piece {
  cls: number;
  /** null: it only differs from what is around it. */
  rim: Rim | null;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  area: number;
  r: number;
  g: number;
  b: number;
  /** The colour of what is around it. */
  around: readonly [number, number, number];
}
interface Line {
  rim: Rim;
  y0: number;
  y1: number;
  pieces: Piece[];
  plate: { rgb: [number, number, number]; y0: number; y1: number } | null;
}

const middleOf = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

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
  // The smoothed edge of a black letter on a coloured plate is still dark that close to it.
  const blackRingAt = ringAt + Math.max(1, Math.round(k));
  const minH = LETTER_MIN * k;
  const maxH = LETTER_MAX * k;
  const padding = Math.max(2, Math.round(PLATE_PADDING * k));
  const shots = new Set<number>();
  const lines: { shot: number; frame: number; line: Line }[] = [];
  /** Letters of one colour side by side, whatever is around them. */
  const words: { shot: number; frame: number; pieces: Piece[] }[] = [];
  let lastId = 0;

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

  const sides = [-1, 1, -w, w];
  interface Ring {
    size: number;
    dark: number;
    light: number;
    /** Pixels of a colour that is not the piece's. */
    other: number;
    /** The colours of all of it, summed. */
    sum: [number, number, number];
  }
  /**
   * What stands up to `away` pixels off the piece `id`, whose pixels are the first `used` of
   * `order` and `own` their colour; with `past`, only what stands exactly that far, past the edge.
   */
  function ringOf(
    id: number,
    used: number,
    own: readonly [number, number, number],
    away: number,
    past = false
  ): Ring {
    const ring: Ring = { size: 0, dark: 0, light: 0, other: 0, sum: [0, 0, 0] };
    for (let p = 0; p < used; p++) {
      const i = order[p];
      for (const side of sides) {
        const j = i + side * away;
        if (label[j] === id || (past && label[i + side] === id)) continue;
        ring.size++;
        const q = j * 3;
        const luma = 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
        if (luma < RIM_DARK_LUMA) ring.dark++;
        else if (luma > RIM_LIGHT_LUMA) ring.light++;
        const far =
          Math.abs(rgb[q] - own[0]) + Math.abs(rgb[q + 1] - own[1]) + Math.abs(rgb[q + 2] - own[2]);
        if (far >= BARE_CONTRAST) ring.other++;
        for (let ch = 0; ch < 3; ch++) ring.sum[ch] += rgb[q + ch];
      }
    }
    return ring;
  }

  function classify() {
    for (let i = 0, q = 0; i < n; i++, q += 3) {
      const c = plain(rgb[q], rgb[q + 1], rgb[q + 2]);
      if (c) {
        cls[i] = c;
        continue;
      }
      const luma = 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
      cls[i] = luma >= PALE_LUMA ? PALE : luma <= DIM_LUMA ? DIM : 0;
    }
    label.fill(0);
    lastId = 0;
  }

  /** Pieces the size of a letter that begin in rows [from, to): of plain colours, or of the rest. */
  function pieces(from: number, to: number, plainOnes: boolean): Piece[] {
    const out: Piece[] = [];
    for (let s = from * w; s < to * w; s++) {
      const c = cls[s];
      if (!c || label[s] || c < PALE !== plainOnes) continue;
      const id = ++lastId;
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
      if (x0 < blackRingAt || y0 < blackRingAt) continue;
      if (x1 >= w - blackRingAt || y1 >= h - blackRingAt) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let p = 0; p < used; p++) {
        const q = order[p] * 3;
        r += rgb[q];
        g += rgb[q + 1];
        b += rgb[q + 2];
      }
      const own = [r / used, g / used, b / used] as const;
      let ring = ringOf(id, used, own, ringAt);
      if (c === BLACK && ring.light < ring.size * RIM_SHARE)
        ring = ringOf(id, used, own, blackRingAt, true);
      if (!ring.size) continue;
      // Dark letters have a light outline and light ones a dark one; a bright hue has either.
      const rim =
        c !== BLACK && c !== DIM && ring.dark >= ring.size * RIM_SHARE
          ? 'dark'
          : c !== WHITE && c !== PALE && ring.light >= ring.size * RIM_SHARE
            ? 'light'
            : null;
      if (rim || ring.other >= ring.size * RIM_SHARE)
        out.push({
          cls: c,
          rim,
          x0,
          x1,
          y0,
          y1,
          area: used,
          r: own[0],
          g: own[1],
          b: own[2],
          around: [ring.sum[0] / ring.size, ring.sum[1] / ring.size, ring.sum[2] / ring.size]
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
        (p.rim && q.rim ? q.rim !== p.rim : q.cls !== p.cls) &&
        q.x0 > p.x0 &&
        q.x1 < p.x1 &&
        q.y0 > p.y0 &&
        q.y1 < p.y1 &&
        q.y1 - q.y0 > (p.y1 - p.y0) * OUTLINE_LETTER_SHARE
    );

  /** Pieces side by side and level with each other: `row` goes from left to right. */
  function chains(row: readonly Piece[]): Piece[][] {
    const out: Piece[][] = [];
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
      const [y0, y1] = rowsOf(own);
      if (last.x1 - own[0].x0 >= (y1 - y0) * LINE_MIN_ASPECT) out.push(own);
    }
    return out;
  }
  const rowsOf = (own: readonly Piece[]) => [
    Math.min(...own.map(p => p.y0)),
    Math.max(...own.map(p => p.y1)) + 1
  ];

  /** Letters with the same kind of outline in a line. */
  function linesOf(row: readonly Piece[]): Line[] {
    return (['dark', 'light'] as const).flatMap(rim =>
      chains(row.filter(p => p.rim === rim)).map(own => {
        const [y0, y1] = rowsOf(own);
        const plate = plateOf(own[0].x0, own[own.length - 1].x1 + 1, y0, y1);
        return { rim, y0, y1, pieces: own, plate };
      })
    );
  }

  /** The plate under a line that fills [x0, x1) × [y0, y1), or null when there is none. */
  function plateOf(x0: number, x1: number, y0: number, y1: number): Line['plate'] {
    const above = y0 - padding;
    const below = y1 - 1 + padding;
    if (above < 0 || below >= h) return null;
    const row = (y: number) => Array.from({ length: x1 - x0 }, (_, i) => y * w + x0 + i);
    const sides = [row(above), row(below)];
    const all = sides.flat();
    const rgbAt = (c: number) => middleOf(all.map(i => rgb[i * 3 + c]));
    const plate: [number, number, number] = [rgbAt(0), rgbAt(1), rgbAt(2)];
    const share = (at: readonly number[]) => {
      let same = 0;
      for (const i of at) {
        const q = i * 3;
        const far =
          Math.abs(rgb[q] - plate[0]) +
          Math.abs(rgb[q + 1] - plate[1]) +
          Math.abs(rgb[q + 2] - plate[2]);
        if (far <= PLATE_ALIKE) same++;
      }
      return same / at.length;
    };
    if (sides.some(side => share(side) < PLATE_SIDE_SHARE)) return null;
    const most = Math.ceil((y1 - y0) * PLATE_MAX_REACH);
    let top = above;
    while (top > 0 && share(row(top - 1)) >= PLATE_ROW_SHARE) if (y0 - --top > most) return null;
    let bottom = below;
    while (bottom < h - 1 && share(row(bottom + 1)) >= PLATE_ROW_SHARE)
      if (++bottom - y1 > most) return null;
    // What ends right there is the outline of the letters.
    if (top === above || bottom === below) return null;
    return { rgb: plate, y0: top, y1: bottom + 1 };
  }

  type SeenLine = (typeof lines)[number];
  /** `line` is the line above or below `of` in one caption: the same frame, edge, colours, size. */
  const isNextLine = (of: SeenLine, { frame, line }: SeenLine) => {
    if (frame !== of.frame || line.rim !== of.line.rim) return false;
    const tall = of.line.y1 - of.line.y0;
    const own = line.y1 - line.y0;
    if (Math.max(tall, own) > Math.min(tall, own) * NEXT_LINE_ALIKE) return false;
    const gap = Math.max(line.y0 - of.line.y1, of.line.y0 - line.y1);
    if (gap < 0 || gap > tall * NEXT_LINE_GAP) return false;
    const [a, b] = [of.line.pieces, line.pieces];
    if (a[0].x0 > b[b.length - 1].x1 || b[0].x0 > a[a.length - 1].x1) return false;
    return b.some(p => a.some(q => q.cls === p.cls));
  };

  const heightOf = (own: readonly Piece[]) => middleOf(own.map(p => p.y1 - p.y0 + 1));
  const alikeHeight = (a: number, b: number) => Math.max(a, b) <= Math.min(a, b) * SAME_LETTERS;
  /** The same writing on the same ground in another shot is a part of the place: a sign, books. */
  const sameSign = (a: readonly Piece[], b: readonly Piece[]) => {
    const [few, many] = a.length < b.length ? [a, b] : [b, a];
    const close = (p: number, q: number) => Math.abs(p - q) <= SAME_PLACE;
    const common = few.filter(p =>
      many.some(
        q =>
          close(p.x0, q.x0) &&
          close(p.y0, q.y0) &&
          p.around.reduce((sum, v, ch) => sum + Math.abs(v - q.around[ch]), 0) <= SAME_AROUND
      )
    );
    return common.length > many.length / 2;
  };

  /**
   * Shots with a line of what may be letters in the same rows, at the rows where they are most.
   * A line that is a sign of the place does not count.
   */
  function mostShots(own: readonly { shot: number; pieces: readonly Piece[] }[]): number {
    const cover = Array.from({ length: h }, () => new Set<number>());
    for (const line of own) {
      if (own.some(l => l.shot !== line.shot && sameSign(l.pieces, line.pieces))) continue;
      const [y0, y1] = rowsOf(line.pieces);
      for (let y = y0; y < y1; y++) cover[y].add(line.shot);
    }
    return Math.max(0, ...cover.map(at => at.size));
  }

  /** Something like words in the same rows of many shots, though no outline tells them. */
  const hinted = (): boolean => {
    const like = words.filter(({ pieces: own }) => {
      if (own.length < HINT_MIN_PIECES) return false;
      if (own[0].cls >= PALE && own.some(p => !p.rim)) return false;
      const tall = heightOf(own);
      return own.filter(p => alikeHeight(p.y1 - p.y0 + 1, tall)).length > own.length * 0.7;
    });
    const most = mostShots(like);
    return most >= ROWS_MIN_SHOTS && most / shots.size >= ROWS_MIN_SHOTS_SHARE;
  };

  return {
    push(frame, shot, n = 0) {
      shots.add(shot);
      shrink(frame);
      classify();
      const strong = pieces(0, h, true);
      const letters = strong.filter(p => !isOutline(p, strong)).sort((a, b) => a.x0 - b.x0);
      const found = linesOf(letters);
      for (const line of found) lines.push({ shot, frame: n, line });
      // Grey words stand beside the active one; only where no line is seen is all looked through.
      const pale: Piece[] = [];
      if (!found.length) pale.push(...pieces(0, h, false));
      for (const { y0, y1 } of found) {
        const room = (y1 - y0) * NEXT_LINE_GAP;
        pale.push(
          ...pieces(Math.max(0, Math.floor(y0 - room)), Math.min(h, Math.ceil(y1 + room)), false)
        );
      }
      const all = [...letters, ...pale].sort((a, b) => a.x0 - b.x0);
      for (let c = WHITE; c < CLASSES; c++)
        for (const own of chains(all.filter(p => p.cls === c)))
          words.push({ shot, frame: n, pieces: own });
    },
    finish() {
      const none: CaptionLook = {
        shots: shots.size,
        rows: null,
        share: 0,
        inks: [],
        elsewhere: false,
        hint: false,
        plate: null,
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
      if (peak < ROWS_MIN_SHOTS || peak / shots.size < ROWS_MIN_SHOTS_SHARE)
        return { ...none, hint: hinted() };
      const floor = Math.max(2, peak * ROWS_EDGE);
      let top = best;
      let bottom = best + 1;
      while (top > 0 && cover[top - 1].size >= floor) top--;
      while (bottom < h && cover[bottom].size >= floor) bottom++;
      const slack = Math.max(2, Math.round(3 * k));
      const inside = ({ line }: SeenLine) => line.y0 >= top - slack && line.y1 <= bottom + slack;
      const own = lines.filter(inside);
      // A caption of two lines, when most have one, has its other line in too few shots to be
      // found by the rows alone. It is known by the line beside it.
      let next = own;
      for (let more = 1; more < CAPTION_MAX_LINES; more++) {
        const added = lines.filter(l => !own.includes(l) && next.some(of => isNextLine(of, l)));
        own.push(...added);
        next = added;
      }
      for (const { line } of own) {
        const same = own.filter(
          l => Math.min(l.line.y1, line.y1) - Math.max(l.line.y0, line.y0) > (line.y1 - line.y0) / 2
        );
        if (new Set(same.map(l => l.shot)).size < NEXT_LINE_MIN_SHOTS) continue;
        top = Math.min(top, line.y0);
        bottom = Math.max(bottom, line.y1);
      }
      const seen = new Set(own.map(l => l.shot));
      const plates = own.flatMap(l => l.line.plate ?? []);
      const rgbOf = (c: number) => middleOf(plates.map(p => p.rgb[c]));
      const common: [number, number, number] = [rgbOf(0), rgbOf(1), rgbOf(2)];
      const isPlate = (rgb: readonly number[]) =>
        rgb.reduce((sum, v, c) => sum + Math.abs(v - common[c]), 0) <= PLATE_ALIKE;
      const alike = plates.filter(p => isPlate(p.rgb));
      const plate =
        alike.length && alike.length >= own.length * PLATE_MIN_LINES_SHARE
          ? {
              rgb: common,
              top: Math.min(...alike.map(p => p.y0)) * step,
              bottom: Math.min(height, Math.max(...alike.map(p => p.y1)) * step)
            }
          : null;
      const tall = heightOf(own.flatMap(l => l.line.pieces));
      const inRows = (y0: number, y1: number) => y0 >= top - slack && y1 <= bottom + slack;
      const beside = words.filter(({ pieces: word }) => {
        const [y0, y1] = rowsOf(word);
        return inRows(y0, y1) && alikeHeight(heightOf(word), tall);
      });
      // Words of a colour that is not plain, with the outline that the captions have.
      const pale = beside.flatMap(({ shot, frame, pieces: word }) =>
        word[0].cls < PALE
          ? []
          : (['dark', 'light'] as const).flatMap(rim => {
              const rimmed = word.filter(p => p.rim === rim);
              if (rimmed.length < LINE_MIN_PIECES) return [];
              const [y0, y1] = rowsOf(rimmed);
              return [{ shot, frame, line: { rim, y0, y1, pieces: rimmed, plate: null } }];
            })
      );
      const written: SeenLine[] = [...own, ...pale];
      const inks: LookInk[] = [];
      const inkOf = new Set<number>();
      for (let c = WHITE; c < CLASSES; c++)
        for (const rim of ['dark', 'light'] as const) {
          const mine = written.filter(
            l => l.line.rim === rim && l.line.pieces.some(p => p.cls === c)
          );
          const at = new Set(mine.map(l => l.shot));
          if (at.size < 2 || at.size / seen.size < INK_MIN_SHOTS_SHARE) continue;
          const letters = mine.flatMap(l => l.line.pieces.filter(p => p.cls === c));
          const middle = (of: (p: Piece) => number) => {
            const sorted = letters.map(of).sort((a, b) => a - b);
            return Math.round(sorted[sorted.length >> 1]);
          };
          const rgb: LookInk['rgb'] = [middle(p => p.r), middle(p => p.g), middle(p => p.b)];
          // What shines through the letters is the plate.
          if (plate && isPlate(rgb)) continue;
          inks.push({
            rgb,
            rim,
            share: +Math.min(1, at.size / seen.size).toFixed(3)
          });
          inkOf.add(c);
        }
      inks.sort((a, b) => b.share - a.share);
      // Every letter there, for the check of the style: those of the lines, those of a pale ink,
      // and those of the same colours that show no outline in their shot.
      const letters = new Map<Piece, number>();
      for (const { frame, line } of own) for (const p of line.pieces) letters.set(p, frame);
      for (const { frame, pieces: word } of beside)
        for (const p of word) if (inkOf.has(p.cls)) letters.set(p, frame);
      const outside = (y0: number, y1: number) => y1 <= top - slack || y0 >= bottom + slack;
      let elsewhere = false;
      for (let y = 0; y < h && !elsewhere; y++)
        elsewhere =
          outside(y, y + 1) &&
          cover[y].size >= ROWS_MIN_SHOTS &&
          cover[y].size / shots.size >= ROWS_MIN_SHOTS_SHARE;
      // A sign on the wall stands beside the captions; captions that moved stand there instead.
      const moved = lines.filter(
        ({ shot, line }) =>
          !seen.has(shot) &&
          outside(line.y0, line.y1) &&
          inks.some(ink => ink.rim === line.rim) &&
          line.pieces.filter(p => inkOf.has(p.cls)).length > line.pieces.length / 2 &&
          alikeHeight(heightOf(line.pieces), tall)
      );
      elsewhere ||= new Set(moved.map(l => l.shot)).size >= MOVED_MIN_SHOTS;
      return {
        shots: shots.size,
        rows: { top: top * step, bottom: Math.min(height, bottom * step) },
        share: +(seen.size / shots.size).toFixed(3),
        inks,
        elsewhere,
        hint: false,
        plate,
        letters: [...letters].map(([p, frame]) => ({
          frame,
          x0: p.x0 * step,
          x1: (p.x1 + 1) * step,
          y0: p.y0 * step,
          y1: (p.y1 + 1) * step,
          area: p.area * step * step
        }))
      };
    }
  };
}
