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

export const CAPTION_MAX_WORDS = 4;
export const CAPTION_MAX_MS = 1800;
/** A pause this long ends a caption line even if it has room for more words. */
export const CAPTION_BREAK_GAP_MS = 450;
/** How long a line stays after its last word, unless the next line starts sooner. */
export const CAPTION_HOLD_MS = 250;
/** How long a hook's text stays when the hook gives no length. */
export const CAPTION_HOOK_DEFAULT_MS = 3000;

export interface CaptionStyleSpec {
  /** Font size as a share of the frame height. */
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

/** Groups words into short caption lines. */
export function captionLines(words: readonly InsertWord[]): InsertWord[][] {
  const lines: InsertWord[][] = [];
  let line: InsertWord[] = [];
  for (const word of words) {
    if (!word.text.trim()) continue;
    const first = line[0];
    const previous = line.at(-1);
    // A line the person wrote is one line, whatever its length; it is also never joined to a
    // line that was recognised or to another written one.
    const written = word.line !== undefined || previous?.line !== undefined;
    const full = written
      ? word.line !== previous?.line
      : line.length >= CAPTION_MAX_WORDS ||
        (first !== undefined && word.endMs - first.startMs > CAPTION_MAX_MS) ||
        (previous !== undefined && word.startMs - previous.endMs > CAPTION_BREAK_GAP_MS) ||
        // A sentence of one word waits for the next one: alone it would only blink.
        (line.length > 1 && /[.!?…。！？]/u.test(previous?.after ?? ''));
    if (full && line.length) {
      lines.push(line);
      line = [];
    }
    line.push(word);
  }
  if (line.length) lines.push(line);
  return lines;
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
  const lines = captionLines(words);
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

/** The lines as the person edits them: the words in their own case. */
export function captionTexts(
  words: readonly InsertWord[],
  fixes: readonly CaptionFix[] | undefined
): { startMs: number; endMs: number; text: string; fixed: boolean }[] {
  const byStart = new Map((fixes ?? []).map(fix => [`${fix.startMs}:${fix.endMs}`, fix] as const));
  return captionLines(words).map(line => {
    const startMs = line[0].startMs;
    const endMs = line.at(-1)!.endMs;
    const fix = byStart.get(`${startMs}:${endMs}`);
    return {
      startMs,
      endMs,
      text: fix ? squeeze(fix.text) : squeeze(line.map(word => word.text).join(' ')),
      fixed: fix !== undefined
    };
  });
}

/**
 * The fixes after the person wrote `text` for the recognised line `startMs`..`endMs`. A text
 * equal to what was recognised takes the fix away; none is left as `undefined`.
 */
export function withCaptionFix(
  words: readonly InsertWord[],
  fixes: readonly CaptionFix[] | undefined,
  startMs: number,
  endMs: number,
  text: string
): readonly CaptionFix[] | undefined {
  const line = captionLines(words).find(
    entry => entry[0].startMs === startMs && entry.at(-1)!.endMs === endMs
  );
  if (!line) return fixes;
  const clean = squeeze(text);
  const rest = (fixes ?? []).filter(fix => !(fix.startMs === startMs && fix.endMs === endMs));
  const same = clean === squeeze(line.map(word => word.text).join(' '));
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
    cues.push({ kind: 'hook', startMs: 0, endMs: hookMs, words: [hookText], highlight: null });
  }
  if (style === 'none') return cues;
  const spec = CAPTION_STYLES[style];
  const lines = captionLines(words);
  lines.forEach((line, lineIndex) => {
    const nextStart = lines[lineIndex + 1]?.[0]?.startMs ?? Infinity;
    const end = Math.min(line.at(-1)!.endMs + CAPTION_HOLD_MS, nextStart);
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

/** Where a line sits and how big it is, in pixels of a frame of `height`. */
export function captionPlacement(
  spec: CaptionStyleSpec,
  height: number,
  layout: InsertCaptionLayout | undefined
): { fontSize: number; bottom: number } {
  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const scale = Number.isFinite(layout?.scale)
    ? Math.min(maxScale, Math.max(minScale, layout!.scale))
    : 1;
  const fontSize = Math.round(height * spec.size * scale);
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
 */
export function encodeQoi(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('QOI_SIZE');
  }
  const pixels = width * height;
  if (rgba.length !== pixels * 4) throw new RangeError('QOI_LENGTH');
  // The worst case: every pixel as QOI_OP_RGBA, plus the header and the end marker.
  const out = new Uint8Array(14 + pixels * 5 + 8);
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
  let run = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const at = pixel * 4;
    const r = rgba[at];
    const g = rgba[at + 1];
    const b = rgba[at + 2];
    const a = rgba[at + 3];
    if (r === pr && g === pg && b === pb && a === pa) {
      run += 1;
      if (run === 62 || pixel === pixels - 1) {
        out[p++] = QOI_OP_RUN | (run - 1);
        run = 0;
      }
      continue;
    }
    if (run > 0) {
      out[p++] = QOI_OP_RUN | (run - 1);
      run = 0;
    }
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
  }
  for (let i = 0; i < 7; i += 1) out[p++] = 0;
  out[p++] = 1;
  return out.slice(0, p);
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
