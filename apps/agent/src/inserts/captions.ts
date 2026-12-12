/**
 * Captions from the transcription, as an ASS subtitle file.
 *
 * ASS is what libass draws: fonts, outline, position and per-word colour in one plain text
 * file, Cyrillic included. The words already carry their own times (whisper), so nothing is
 * re-recognised: the text is grouped into short lines and, for the karaoke style, the word
 * being spoken is lit.
 */

import {
  INSERT_CAPTION_SCALE_RANGE,
  type InsertCaptionLayout,
  type InsertCaptionStyle,
  type InsertWord
} from '@video-compressor/shared';

export const CAPTION_MAX_WORDS = 4;
export const CAPTION_MAX_MS = 1800;
/** A pause this long ends a caption line even if it has room for more words. */
export const CAPTION_BREAK_GAP_MS = 450;

interface StyleSpec {
  /** Font size as a share of the frame height. */
  size: number;
  bold: boolean;
  upper: boolean;
  /** ASS colours are &HAABBGGRR. */
  primary: string;
  highlight: string;
  outline: number;
  /** Bottom margin as a share of the frame height. */
  marginV: number;
}

export const CAPTION_STYLES: Record<Exclude<InsertCaptionStyle, 'none'>, StyleSpec> = {
  // White, thin black outline, low on the frame: the neutral default.
  classic: {
    size: 0.045,
    bold: false,
    upper: false,
    primary: '&H00FFFFFF',
    highlight: '&H00FFFFFF',
    outline: 3,
    marginV: 0.12
  },
  // Big yellow capitals with a heavy outline, the usual short-form look.
  bold: {
    size: 0.06,
    bold: true,
    upper: true,
    primary: '&H0000E5FF',
    highlight: '&H0000E5FF',
    outline: 5,
    marginV: 0.28
  },
  // White capitals, the spoken word in yellow.
  karaoke: {
    size: 0.055,
    bold: true,
    upper: true,
    primary: '&H00FFFFFF',
    highlight: '&H0000E5FF',
    outline: 4,
    marginV: 0.28
  }
};

/** Groups words into short caption lines. */
export function captionLines(words: readonly InsertWord[]): InsertWord[][] {
  const lines: InsertWord[][] = [];
  let line: InsertWord[] = [];
  for (const word of words) {
    if (!word.text.trim()) continue;
    const first = line[0];
    const previous = line.at(-1);
    const full =
      line.length >= CAPTION_MAX_WORDS ||
      (first !== undefined && word.endMs - first.startMs > CAPTION_MAX_MS) ||
      (previous !== undefined && word.startMs - previous.endMs > CAPTION_BREAK_GAP_MS) ||
      (previous !== undefined && /[.!?…]$/.test(previous.text.trim()));
    if (full && line.length) {
      lines.push(line);
      line = [];
    }
    line.push(word);
  }
  if (line.length) lines.push(line);
  return lines;
}

/** h:mm:ss.cc, the ASS time format. */
export function assTime(ms: number): string {
  const centis = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(centis / 360000);
  const m = Math.floor((centis % 360000) / 6000);
  const s = Math.floor((centis % 6000) / 100);
  const c = centis % 100;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${h}:${two(m)}:${two(s)}.${two(c)}`;
}

/** Text is data: braces and backslashes would be read as ASS override tags. */
function assText(text: string, upper: boolean): string {
  const clean = text
    .replace(/[{}\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return upper ? clean.toLocaleUpperCase() : clean;
}

export interface AssOptions {
  /** Moves every caption later, e.g. by the length of a hook played in front. */
  offsetMs?: number;
  /** A line shown over the hook, from 0 for `hookDurationMs`. */
  hookText?: string;
  hookDurationMs?: number;
  /** Where the captions sit and how big they are; the style's own look otherwise. */
  layout?: InsertCaptionLayout;
}

/** The caption line's font size and bottom margin in pixels for a layout. */
export function captionPlacement(
  spec: StyleSpec,
  height: number,
  layout: InsertCaptionLayout | undefined
): { fontSize: number; marginV: number } {
  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const scale = Number.isFinite(layout?.scale)
    ? Math.min(maxScale, Math.max(minScale, layout!.scale))
    : 1;
  const fontSize = Math.round(height * spec.size * scale);
  const y = layout?.y;
  // y is the line's bottom edge from the top; keep the whole line on the frame.
  const bottom =
    y === null || y === undefined || !Number.isFinite(y)
      ? 1 - spec.marginV
      : Math.min(0.98, Math.max(fontSize / height + 0.02, y));
  return { fontSize, marginV: Math.round(height * (1 - bottom)) };
}

/**
 * The whole subtitle file. `style: 'none'` still produces a file when there is a hook line,
 * so a hook can carry text with the voiceover captions off.
 */
export function buildAssSubtitles(
  words: readonly InsertWord[],
  style: InsertCaptionStyle,
  width: number,
  height: number,
  options: AssOptions = {}
): string {
  const spec = CAPTION_STYLES[style === 'none' ? 'bold' : style];
  const offset = Math.max(0, options.offsetMs ?? 0);
  const { fontSize, marginV } = captionPlacement(spec, height, options.layout);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,Arial,${fontSize},${spec.primary},${spec.highlight},&H00000000,&H64000000,${spec.bold ? -1 : 0},0,0,0,100,100,0,0,1,${spec.outline},0,2,${Math.round(width * 0.06)},${Math.round(width * 0.06)},${marginV},1`,
    `Style: Hook,Arial,${Math.round(height * 0.065)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,5,0,5,${Math.round(width * 0.08)},${Math.round(width * 0.08)},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events: string[] = [];
  const hookText = options.hookText ? assText(options.hookText, true) : '';
  if (hookText && (options.hookDurationMs ?? 0) > 0) {
    events.push(
      `Dialogue: 1,${assTime(0)},${assTime(options.hookDurationMs!)},Hook,,0,0,0,,${hookText}`
    );
  }
  const lines = style === 'none' ? [] : captionLines(words);
  const at = (ms: number) => assTime(ms + offset);
  lines.forEach((line, lineIndex) => {
    const nextStart = lines[lineIndex + 1]?.[0]?.startMs ?? Infinity;
    const end = Math.min(line.at(-1)!.endMs + 250, nextStart);
    if (style !== 'karaoke') {
      const text = line.map(word => assText(word.text, spec.upper)).join(' ');
      events.push(`Dialogue: 0,${at(line[0].startMs)},${at(end)},Caption,,0,0,0,,${text}`);
      return;
    }
    // One event per spoken word: the same line, with that word lit.
    line.forEach((word, wordIndex) => {
      const from = wordIndex === 0 ? line[0].startMs : word.startMs;
      const to = wordIndex === line.length - 1 ? end : line[wordIndex + 1].startMs;
      if (to <= from) return;
      const text = line
        .map((other, otherIndex) => {
          const value = assText(other.text, true);
          return otherIndex === wordIndex
            ? `{\\c${spec.highlight}}${value}{\\c${spec.primary}}`
            : value;
        })
        .join(' ');
      events.push(`Dialogue: 0,${at(from)},${at(to)},Caption,,0,0,0,,${text}`);
    });
  });
  return [...header, ...events, ''].join('\n');
}
