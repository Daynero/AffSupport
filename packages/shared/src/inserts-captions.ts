/**
 * Captions for auto inserts, drawn as pictures and laid over the video by FFmpeg.
 *
 * The FFmpeg that ships with Soty has no libass and no fonts (it is built from pinned sources
 * on three platforms), so it cannot draw text. The browser can: the timeline draws each
 * caption on a canvas over the preview, and the export sends those same pictures to the agent,
 * which lays them over the video with the plain `overlay` filter. What the timeline shows is
 * what the file gets.
 *
 * This module is the part both sides share: which words form a caption line and when it is on
 * screen (`captionCues`), the cuts where the picture changes (`captionSegments`), where a line
 * sits and how big it is (`captionPlacement`), the QOI encoder for the pictures (FFmpeg decodes
 * QOI natively, with no zlib) and the concat script that turns them into one picture stream.
 */

import {
  INSERT_CAPTION_SCALE_RANGE,
  type InsertCaptionLayout,
  type InsertCaptionStyle,
  type InsertWord
} from './inserts.js';

/** Never more words than this in a line; how many of them fit is a matter of letters. */
export const CAPTION_MAX_WORDS = 6;
/** No line of several words is said for longer than this. */
export const CAPTION_MAX_MS = 2500;
/** A pause this long ends a caption line even if it has room for more words. */
export const CAPTION_BREAK_GAP_MS = 450;
/** How long a line stays after its last word when nothing is said soon after. */
export const CAPTION_HOLD_MS = 250;
/** A pause this short is not seen: the line stays until the next one, or the screen would blink. */
export const CAPTION_BRIDGE_MS = 600;
/** How long a hook's text stays when the hook gives no length. */
export const CAPTION_HOOK_DEFAULT_MS = 3000;

export interface CaptionStyleSpec {
  /** Font size as a share of the frame height (see `captionPlacement` for a tall frame). */
  size: number;
  bold: boolean;
  upper: boolean;
  /** CSS colours. */
  fill: string;
  highlight: string;
  stroke: string;
  /** Outline width as a share of the font size. */
  outline: number;
  /** Where the line's bottom edge sits, as a share of the frame height from the top. */
  bottom: number;
}

export type DrawnCaptionStyle = Exclude<InsertCaptionStyle, 'none'>;

export const CAPTION_STYLES: Record<DrawnCaptionStyle, CaptionStyleSpec> = {
  // White, thin black outline, low on the frame: the neutral default.
  classic: {
    size: 0.045,
    bold: false,
    upper: false,
    fill: '#ffffff',
    highlight: '#ffffff',
    stroke: '#000000',
    outline: 0.08,
    bottom: 0.88
  },
  // Big yellow capitals with a heavy outline, the usual short-form look.
  bold: {
    size: 0.06,
    bold: true,
    upper: true,
    fill: '#ffe500',
    highlight: '#ffe500',
    stroke: '#000000',
    outline: 0.12,
    bottom: 0.72
  },
  // White capitals, the spoken word in yellow.
  karaoke: {
    size: 0.055,
    bold: true,
    upper: true,
    fill: '#ffffff',
    highlight: '#ffe500',
    stroke: '#000000',
    outline: 0.1,
    bottom: 0.72
  }
};

/** The hook's line: big white capitals in the middle of the frame. */
export const HOOK_TEXT_STYLE: CaptionStyleSpec = {
  size: 0.065,
  bold: true,
  upper: true,
  fill: '#ffffff',
  highlight: '#ffffff',
  stroke: '#000000',
  outline: 0.1,
  bottom: 0.55
};

const ENDS_SENTENCE = /[.!?…。！？]/u;
const ENDS_CLAUSE = /[,;:—–]/u;

/**
 * What a line of these words costs; the cheapest way to cut the speech is the one that reads
 * best. `before` and `next` are the words around the line, when they are said without a pause.
 */
function lineCost(
  line: readonly InsertWord[],
  before: InsertWord | undefined,
  next: InsertWord | undefined
): number {
  const last = line[line.length - 1];
  const inside = line.slice(0, -1);
  const startMs = line[0].startMs;
  const ends = (word: InsertWord | undefined, mark: RegExp) => mark.test(word?.after ?? '');
  const whole = (!before || ends(before, ENDS_SENTENCE)) && (!next || ends(last, ENDS_SENTENCE));
  // Some twenty letters are read at a glance.
  const wide = (line.reduce((sum, word) => sum + word.text.length + 1, -1) - 20) / 10;
  const shownMs = (next ? next.startMs : last.endMs + CAPTION_HOLD_MS) - startMs;
  let cost = 0.45 + wide * wide * (wide > 0 ? 1 : 0.5);
  cost += Math.max(0, (last.endMs - startMs - 1800) / 1200);
  // Gone before it is read.
  cost += Math.max(0, 3 * (1 - shownMs / 800));
  // Sentences do not share a line, and clauses would rather not.
  cost += 2.5 * inside.filter(word => ends(word, ENDS_SENTENCE)).length;
  cost += 0.7 * inside.filter(word => ends(word, ENDS_CLAUSE)).length;
  // A word left over on its own.
  if (line.length === 1 && !whole) cost += 1;
  if (next) {
    // The longer the pause, the better the place to cut.
    cost -= Math.min(300, Math.max(0, next.startMs - last.endMs)) / 600;
    if (!last.after) {
      // «в», «a», «ve» and a number belong to the word after them.
      if (last.text.length <= 3) cost += last.text.length <= 2 ? 0.5 : 0.25;
      if (/\p{N}$/u.test(last.text)) cost += 0.8;
    }
  }
  return cost;
}

/**
 * Groups words into short caption lines: whole sentences and clauses where they fit, lines of a
 * like length where they do not. A line the person wrote is one line, whatever its length, and
 * so are the words of a line they have corrected (`fixes`), however the rest is cut.
 */
export function captionLines(
  words: readonly InsertWord[],
  fixes?: readonly CaptionFix[]
): InsertWord[][] {
  const said = words.filter(word => word.text.trim());
  const given = said.map(
    word => word.line ?? fixes?.find(fix => word.startMs >= fix.startMs && word.endMs <= fix.endMs)
  );
  /** Is the word at `at` said after a pause? So are the first one and the end. */
  const paused = (at: number) =>
    at <= 0 || at >= said.length || said[at].startMs - said[at - 1].endMs > CAPTION_BREAK_GAP_MS;
  /** Nothing joins the word at `at` to the one before it. */
  const parted = (at: number) =>
    given[at] !== given[at - 1] || (given[at] === undefined && paused(at));
  const cost: number[] = [];
  const end: number[] = [];
  cost[said.length] = 0;
  for (let at = said.length - 1; at >= 0; at -= 1) {
    cost[at] = Infinity;
    for (let to = at + 1; to <= said.length; to += 1) {
      if (to - at > 1 && parted(to - 1)) break;
      if (given[at] !== undefined) {
        if (!parted(to)) continue;
      } else if (
        to - at > CAPTION_MAX_WORDS ||
        (to - at > 1 && said[to - 1].endMs - said[at].startMs > CAPTION_MAX_MS)
      )
        break;
      const all =
        cost[to] +
        lineCost(
          said.slice(at, to),
          // The words around it, corrected or not: so a line keeps its place when the one
          // beside it is written over.
          paused(at) ? undefined : said[at - 1],
          paused(to) ? undefined : said[to]
        );
      if (all < cost[at]) {
        cost[at] = all;
        end[at] = to;
      }
    }
  }
  const lines: InsertWord[][] = [];
  for (let at = 0; at < said.length; at = end[at]) lines.push(said.slice(at, end[at]));
  return lines;
}

/** When a line leaves the screen: a little after its last word, or when the next one comes. */
function lineLeavesMs(endMs: number, nextMs: number | undefined): number {
  return nextMs !== undefined && nextMs - endMs <= CAPTION_BRIDGE_MS
    ? nextMs
    : endMs + CAPTION_HOLD_MS;
}

/** A caption line the person wrote over the recognised one. */
export interface CaptionFix {
  /** The recognised line it stands for: its first word's start and its last word's end. */
  startMs: number;
  endMs: number;
  /** What it says now; empty takes the line off the screen. */
  text: string;
}

const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The recognised words with the person's lines in place of theirs, timed along the same stretch.
 *
 * A line with as many words as it had keeps each word's own time; otherwise the line's time is
 * shared out by the length of the words. A line with no text has no words. A fix that stands for
 * no recognised line is ignored.
 */
export function fixedWords(
  words: readonly InsertWord[],
  fixes: readonly CaptionFix[] | undefined
): InsertWord[] {
  if (!fixes?.length) return words as InsertWord[];
  const byStart = new Map(fixes.map(fix => [`${fix.startMs}:${fix.endMs}`, fix] as const));
  const out: InsertWord[] = [];
  let number = 0;
  const lines = captionLines(words, fixes);
  // Words without text are never in a line; they stay out of the result as well.
  for (const line of lines) {
    const startMs = line[0].startMs;
    const endMs = line.at(-1)!.endMs;
    const fix = byStart.get(`${startMs}:${endMs}`);
    number += 1;
    if (!fix) {
      // Tagged too: a line the person took away must not let its neighbours run together.
      for (const word of line) out.push({ ...word, line: number });
      continue;
    }
    const parts = squeeze(fix.text).split(' ').filter(Boolean);
    if (parts.length === line.length) {
      parts.forEach((text, at) => out.push({ ...line[at], text, line: number }));
      continue;
    }
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    let from = startMs;
    let used = 0;
    parts.forEach((text, at) => {
      used += text.length;
      const to =
        at === parts.length - 1 ? endMs : Math.round(startMs + ((endMs - startMs) * used) / total);
      out.push({ text, startMs: from, endMs: Math.max(from, to), line: number });
      from = Math.max(from, to);
    });
  }
  return out;
}

/** A line as the person edits it: the words in their own case. */
export interface CaptionText {
  startMs: number;
  endMs: number;
  /** When it leaves the screen. */
  untilMs: number;
  text: string;
  /** What was heard there. */
  recognised: string;
  fixed: boolean;
}

export function captionTexts(
  words: readonly InsertWord[],
  fixes: readonly CaptionFix[] | undefined
): CaptionText[] {
  const byStart = new Map((fixes ?? []).map(fix => [`${fix.startMs}:${fix.endMs}`, fix] as const));
  return captionLines(words, fixes).map((line, at, lines) => {
    const startMs = line[0].startMs;
    const endMs = line.at(-1)!.endMs;
    const fix = byStart.get(`${startMs}:${endMs}`);
    const recognised = squeeze(line.map(word => word.text).join(' '));
    return {
      startMs,
      endMs,
      untilMs: lineLeavesMs(endMs, lines[at + 1]?.[0].startMs),
      text: fix ? squeeze(fix.text) : recognised,
      recognised,
      fixed: fix !== undefined
    };
  });
}

/**
 * The fixes after the person wrote `text` for the recognised line `startMs`..`endMs`. A text
 * equal to what was recognised, or `null`, takes the fix away; none is left as `undefined`.
 */
export function withCaptionFix(
  words: readonly InsertWord[],
  fixes: readonly CaptionFix[] | undefined,
  startMs: number,
  endMs: number,
  text: string | null
): readonly CaptionFix[] | undefined {
  const line = captionTexts(words, fixes).find(
    entry => entry.startMs === startMs && entry.endMs === endMs
  );
  if (!line) return fixes;
  const clean = squeeze(text ?? line.recognised);
  const rest = (fixes ?? []).filter(fix => !(fix.startMs === startMs && fix.endMs === endMs));
  const same = clean === line.recognised;
  const next = same
    ? rest
    : [...rest, { startMs, endMs, text: clean }].sort((a, b) => a.startMs - b.startMs);
  return next.length ? next : undefined;
}

/**
 * Whose capitals the captions take: the video's, never the computer's. A Turkish «i» is «İ» and
 * «ı» is «I», and Greek capitals drop their accents. A transcript does not say its language, so
 * the letters that belong to one of these speak for it.
 */
export function captionLocale(words: readonly InsertWord[], language?: string | null): string {
  if (language && /^[a-z]{2,3}$/u.test(language)) return language;
  const has = (letters: RegExp) => words.some(word => letters.test(word.text));
  return has(/[ıİ]/u) ? 'tr' : has(/\p{Script=Greek}/u) ? 'el' : 'und';
}

/** A word as it is drawn: whitespace squeezed, capitals where the style asks for them. */
export function captionText(text: string, upper: boolean, locale = 'und'): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return upper ? clean.toLocaleUpperCase(locale) : clean;
}

export interface CaptionCue {
  kind: 'caption' | 'hook';
  startMs: number;
  endMs: number;
  /** The words of the line, already in the style's case. */
  words: string[];
  /** The word drawn in the highlight colour (karaoke), or null. */
  highlight: number | null;
}

export interface CaptionCueOptions {
  /** The language that is spoken, when it is known. */
  language?: string | null;
  /** A line shown over the hook, from 0 for `hookDurationMs`. */
  hookText?: string;
  hookDurationMs?: number;
}

/**
 * Every caption and hook line with the time it is on screen; the output's time is the
 * voiceover's own.
 *
 * `style: 'none'` gives no voiceover captions, but still the hook's line when there is one.
 * Karaoke gives one cue per spoken word: the same line, with that word lit.
 */
export function captionCues(
  words: readonly InsertWord[],
  style: InsertCaptionStyle,
  options: CaptionCueOptions = {}
): CaptionCue[] {
  const cues: CaptionCue[] = [];
  const locale = captionLocale(words, options.language);
  const hookText = options.hookText ? captionText(options.hookText, true, locale) : '';
  const hookMs = options.hookDurationMs ?? CAPTION_HOOK_DEFAULT_MS;
  if (hookText && hookMs > 0) {
    const said = hookText.split(' ');
    cues.push({ kind: 'hook', startMs: 0, endMs: hookMs, words: said, highlight: null });
  }
  if (style === 'none') return cues;
  const spec = CAPTION_STYLES[style];
  const lines = captionLines(words);
  lines.forEach((line, lineIndex) => {
    const end = lineLeavesMs(line.at(-1)!.endMs, lines[lineIndex + 1]?.[0].startMs);
    const text = line.map(word => captionText(word.text, spec.upper, locale));
    if (style !== 'karaoke') {
      if (end > line[0].startMs) {
        cues.push({
          kind: 'caption',
          startMs: line[0].startMs,
          endMs: end,
          words: text,
          highlight: null
        });
      }
      return;
    }
    line.forEach((word, wordIndex) => {
      const from = wordIndex === 0 ? line[0].startMs : word.startMs;
      const to = wordIndex === line.length - 1 ? end : line[wordIndex + 1].startMs;
      if (to <= from) return;
      cues.push({
        kind: 'caption',
        startMs: from,
        endMs: to,
        words: text,
        highlight: wordIndex
      });
    });
  });
  return cues;
}

/** The cues on screen at a moment of the output, hook first. */
export function cuesAt(cues: readonly CaptionCue[], ms: number): CaptionCue[] {
  return cues
    .filter(cue => cue.startMs <= ms && ms < cue.endMs)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'hook' ? -1 : 1));
}

export interface CaptionSegment {
  startMs: number;
  endMs: number;
  /** What is on screen for the whole segment; empty for a gap. */
  cues: CaptionCue[];
}

/**
 * The output cut where the captions' picture changes, from 0 to `totalMs`, gaps included.
 *
 * One picture is drawn per segment, so two cues on screen at once (a hook's line over the
 * opening captions) are drawn together, and a gap needs no picture of its own.
 */
export function captionSegments(cues: readonly CaptionCue[], totalMs: number): CaptionSegment[] {
  const end = Math.max(0, totalMs);
  const cuts = new Set<number>([0, end]);
  for (const cue of cues) {
    if (cue.startMs > 0 && cue.startMs < end) cuts.add(cue.startMs);
    if (cue.endMs > 0 && cue.endMs < end) cuts.add(cue.endMs);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const segments: CaptionSegment[] = [];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const startMs = sorted[index];
    const endMs = sorted[index + 1];
    const on = cuesAt(cues, startMs);
    const last = segments.at(-1);
    // Two neighbours that show nothing are one gap.
    if (!on.length && last && !last.cues.length) {
      last.endMs = endMs;
      continue;
    }
    segments.push({ startMs, endMs, cues: on });
  }
  return segments;
}

/**
 * Where a line sits and how big it is, in pixels of the frame. The size goes by the height, but
 * a frame for a phone counts as one a third taller than wide: by its full height, a few words
 * would not fit across it.
 */
export function captionPlacement(
  spec: CaptionStyleSpec,
  width: number,
  height: number,
  layout: InsertCaptionLayout | undefined
): { fontSize: number; bottom: number } {
  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const scale = Number.isFinite(layout?.scale)
    ? Math.min(maxScale, Math.max(minScale, layout!.scale))
    : 1;
  const fontSize = Math.round(Math.min(height, width * 1.35) * spec.size * scale);
  const y = layout?.y;
  // y is the line's bottom edge from the top; keep the whole line on the frame.
  const share =
    y === null || y === undefined || !Number.isFinite(y)
      ? spec.bottom
      : Math.min(0.98, Math.max(fontSize / height + 0.02, y));
  return { fontSize, bottom: Math.round(height * share) };
}

const QOI_OP_INDEX = 0x00;
const QOI_OP_DIFF = 0x40;
const QOI_OP_LUMA = 0x80;
const QOI_OP_RUN = 0xc0;
const QOI_OP_RGB = 0xfe;
const QOI_OP_RGBA = 0xff;

/**
 * An RGBA picture (straight alpha, 4 bytes a pixel, rows top to bottom) as a QOI file.
 *
 * QOI is lossless and small for captions, which are mostly transparent: a run of up to 62
 * equal pixels is one byte. FFmpeg 5.1 and later read it natively.
 *
 * `rgba` may hold only the rows that something is drawn on, the first of them being row `top`
 * of the picture. The rest is clear and is written without being read: a line of captions takes
 * a tenth of its frame.
 */
export function encodeQoi(width: number, height: number, rgba: Uint8Array, top = 0): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('QOI_SIZE');
  }
  const pixels = width * height;
  const above = top * width;
  const drawn = rgba.length / 4;
  const below = pixels - above - drawn;
  if (!Number.isInteger(drawn / width) || !Number.isInteger(top) || top < 0 || below < 0) {
    throw new RangeError('QOI_LENGTH');
  }
  // The worst case: every pixel that is read as QOI_OP_RGBA, the clear ones in runs, the two
  // runs' first pixels, the header and the end marker.
  const out = new Uint8Array(14 + drawn * 5 + Math.ceil((above + below) / 62) + 20);
  let p = 0;
  const write32 = (value: number) => {
    out[p++] = (value >>> 24) & 0xff;
    out[p++] = (value >>> 16) & 0xff;
    out[p++] = (value >>> 8) & 0xff;
    out[p++] = value & 0xff;
  };
  out[p++] = 0x71; // q
  out[p++] = 0x6f; // o
  out[p++] = 0x69; // i
  out[p++] = 0x66; // f
  write32(width);
  write32(height);
  out[p++] = 4; // channels: RGBA
  out[p++] = 0; // colour space: sRGB with linear alpha

  const index = new Uint8Array(64 * 4);
  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 255;
  /** How many pixels since the last one written are equal to it. */
  let run = 0;
  const endRun = () => {
    for (; run > 0; run -= Math.min(62, run)) out[p++] = QOI_OP_RUN | (Math.min(62, run) - 1);
  };
  const change = (r: number, g: number, b: number, a: number) => {
    endRun();
    const slot = ((r * 3 + g * 5 + b * 7 + a * 11) % 64) * 4;
    if (
      index[slot] === r &&
      index[slot + 1] === g &&
      index[slot + 2] === b &&
      index[slot + 3] === a
    ) {
      out[p++] = QOI_OP_INDEX | (slot / 4);
    } else {
      index[slot] = r;
      index[slot + 1] = g;
      index[slot + 2] = b;
      index[slot + 3] = a;
      if (a === pa) {
        // Differences wrap around, as the format defines them.
        const dr = ((r - pr + 384) % 256) - 128;
        const dg = ((g - pg + 384) % 256) - 128;
        const db = ((b - pb + 384) % 256) - 128;
        const drg = dr - dg;
        const dbg = db - dg;
        if (dr >= -2 && dr <= 1 && dg >= -2 && dg <= 1 && db >= -2 && db <= 1) {
          out[p++] = QOI_OP_DIFF | ((dr + 2) << 4) | ((dg + 2) << 2) | (db + 2);
        } else if (dg >= -32 && dg <= 31 && drg >= -8 && drg <= 7 && dbg >= -8 && dbg <= 7) {
          out[p++] = QOI_OP_LUMA | (dg + 32);
          out[p++] = ((drg + 8) << 4) | (dbg + 8);
        } else {
          out[p++] = QOI_OP_RGB;
          out[p++] = r;
          out[p++] = g;
          out[p++] = b;
        }
      } else {
        out[p++] = QOI_OP_RGBA;
        out[p++] = r;
        out[p++] = g;
        out[p++] = b;
        out[p++] = a;
      }
    }
    pr = r;
    pg = g;
    pb = b;
    pa = a;
  };
  const clear = (count: number) => {
    if (count === 0) return;
    if (pr === 0 && pg === 0 && pb === 0 && pa === 0) run += 1;
    else change(0, 0, 0, 0);
    run += count - 1;
  };

  clear(above);
  for (let at = 0; at < rgba.length; at += 4) {
    const r = rgba[at];
    const g = rgba[at + 1];
    const b = rgba[at + 2];
    const a = rgba[at + 3];
    if (r === pr && g === pg && b === pb && a === pa) run += 1;
    else change(r, g, b, a);
  }
  clear(below);
  endRun();
  for (let i = 0; i < 7; i += 1) out[p++] = 0;
  out[p++] = 1;
  return out.slice(0, p);
}

/** QOI's longest run, 62 pixels like the last: nearly all of a caption picture is these bytes. */
const LONGEST_RUN = 0xfd;
const PACKED_HEAD = 16;

/**
 * A caption picture as it travels to the local app: its two longest stretches of `LONGEST_RUN`
 * (the clear rows above the captions and below them) are left out and only said, four 32-bit
 * numbers ahead of the rest: where the first stretch stood and how long it was, then the second.
 * A full-frame picture of one line is then a third of its size.
 */
export function packCaptionPicture(qoi: Uint8Array): Uint8Array {
  let cuts: { at: number; length: number }[] = [
    { at: 0, length: 0 },
    { at: 0, length: 0 }
  ];
  for (let at = qoi.indexOf(LONGEST_RUN); at >= 0; at = qoi.indexOf(LONGEST_RUN, at)) {
    const from = at;
    while (qoi[at] === LONGEST_RUN) at += 1;
    cuts = [...cuts, { at: from, length: at - from }]
      .sort((a, b) => b.length - a.length)
      .slice(0, 2);
  }
  cuts.sort((a, b) => a.at - b.at);
  const [first, second] = cuts;
  const out = new Uint8Array(PACKED_HEAD + qoi.length - first.length - second.length);
  const head = new DataView(out.buffer);
  [first.at, first.length, second.at, second.length].forEach((value, i) =>
    head.setUint32(i * 4, value)
  );
  out.set(qoi.subarray(0, first.at), PACKED_HEAD);
  let to = PACKED_HEAD + first.at;
  const between = qoi.subarray(first.at + first.length, second.at);
  out.set(between, to);
  to += between.length;
  out.set(qoi.subarray(second.at + second.length), to);
  return out;
}

/** The picture `packCaptionPicture` was given, byte for byte; null when it cannot be one. */
export function unpackCaptionPicture(packed: Uint8Array, maxBytes: number): Uint8Array | null {
  if (packed.length < PACKED_HEAD) return null;
  const head = new DataView(packed.buffer, packed.byteOffset, PACKED_HEAD);
  const [at, length, nextAt, nextLength] = [0, 4, 8, 12].map(i => head.getUint32(i));
  const rest = packed.subarray(PACKED_HEAD);
  const size = rest.length + length + nextLength;
  if (size > maxBytes || nextAt < at + length || nextAt + nextLength > size) return null;
  const out = new Uint8Array(size).fill(LONGEST_RUN);
  out.set(rest.subarray(0, at), 0);
  const between = nextAt - at - length;
  out.set(rest.subarray(at, at + between), at + length);
  out.set(rest.subarray(at + between), nextAt + nextLength);
  return out;
}

/** One segment of the caption stream as the agent receives it: a picture, or none. */
export interface CaptionFrameRef {
  startMs: number;
  endMs: number;
  /** Index into the pictures sent alongside, or null for a gap (a clear picture). */
  frame: number | null;
}

export const CAPTION_FRAME_FILE = (frame: number | null) =>
  frame === null ? 'blank.qoi' : `c${String(frame).padStart(5, '0')}.qoi`;

/**
 * The ffconcat script that plays the pictures as one stream, each for its segment.
 *
 * Every picture is one frame at its segment's start; the overlay keeps showing it until the
 * next one. The stream ends on a clear picture, which the overlay then repeats to the end. The
 * concat demuxer reads a `duration` only when another file follows, so the last entry is
 * listed twice. Names are plain relative files, so the default safe mode accepts them.
 */
export function captionConcatScript(refs: readonly CaptionFrameRef[]): string {
  const lines = ['ffconcat version 1.0'];
  const ordered = [...refs].sort((a, b) => a.startMs - b.startMs);
  let at = 0;
  const add = (file: string, durationMs: number) => {
    lines.push(`file '${file}'`, `duration ${(Math.max(1, durationMs) / 1000).toFixed(3)}`);
  };
  for (const ref of ordered) {
    if (ref.endMs <= ref.startMs) continue;
    if (ref.startMs > at) add(CAPTION_FRAME_FILE(null), ref.startMs - at);
    const start = Math.max(at, ref.startMs);
    if (ref.endMs <= start) continue;
    add(CAPTION_FRAME_FILE(ref.frame), ref.endMs - start);
    at = ref.endMs;
  }
  add(CAPTION_FRAME_FILE(null), 40);
  lines.push(`file '${CAPTION_FRAME_FILE(null)}'`, '');
  return lines.join('\n');
}
