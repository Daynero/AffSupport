/**
 * A file name cut in the middle, as the widget and the Studio's cards draw it. Pure functions
 * over a measuring function, so they run in a test with no layout.
 */

/**
 * A file name cut in the middle: the head gives way to an ellipsis, the tail stays.
 *
 * The end of a name is what tells two takes apart («…_v2.mp4», «…таргету.mp4»), so the tail is
 * the last word when it is short, otherwise the last few characters, always with the
 * extension. The cut itself is drawn by CSS on the head, so a name that fits is never touched.
 * The head keeps the space before the last word, so when it is cut the ellipsis takes that
 * space's place and the tail starts flush; a space in the tail would always show as a gap.
 */
export function splitName(
  name: string,
  tailLength = 9,
  /** The most characters a tail without a short last word may have. */
  mostChars = 6
): { head: string; tail: string } {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const space = base.lastIndexOf(' ');
  const cut =
    space >= 0 && base.length - space - 1 <= tailLength
      ? space + 1
      : Math.max(0, base.length - Math.min(tailLength, mostChars));
  return { head: name.slice(0, cut), tail: name.slice(cut) };
}

/**
 * The tail of a name that may take several lines: its last `length` characters, begun at a word
 * boundary when one falls in them and leaves a few words to read («…і TikTok.mp4»). The
 * extension counts; a cut never splits an emoji or an accent.
 */
export function splitNameLong(name: string, length = 12): { head: string; tail: string } {
  const parts = graphemes(name);
  const start = Math.max(0, parts.length - length);
  let cut = start;
  for (let at = start; at < parts.length; at++)
    if (parts[at - 1] === ' ') {
      // Too little left after the space is no tail at all: the plain last characters are better.
      if (parts.length - at >= MIN_TAIL) cut = at;
      break;
    }
  return { head: parts.slice(0, cut).join(''), tail: parts.slice(cut).join('') };
}

const MIN_TAIL = 6;
const ELLIPSIS = '…';

/** User-perceived characters, so a cut never splits an emoji, a flag or a combining accent. */
export function graphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(text), part => part.segment);
  }
  return Array.from(text);
}

/**
 * The head of a name, cut so that head + «…» + tail fits `available` pixels, or null when the
 * whole name fits.
 *
 * CSS `text-overflow` cannot do this: it ends the head on the last glyph that fits and leaves the
 * rest of the head's box empty, so a gap of up to a character opens between «…» and the tail.
 * Cutting the text itself puts the ellipsis tight against the tail. Spaces before the cut are
 * dropped so the ellipsis never stands alone after a word.
 */
export function cutHead(
  head: string,
  tail: string,
  available: number,
  measure: (text: string) => number
): string | null {
  if (measure(head + tail) <= available) return null;
  const room = available - measure(tail);
  const parts = graphemes(head);
  const at = (count: number) => parts.slice(0, count).join('').trimEnd() + ELLIPSIS;
  // Widths grow with the count, so the longest fitting prefix is found by halving.
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(at(mid)) <= room) low = mid;
    else high = mid - 1;
  }
  return at(low);
}

/**
 * How many lines `text` takes in a box `room` wide, the way a browser breaks it: at spaces, a
 * word that does not fit the rest of a line goes to the next one, and a word longer than a
 * whole line is broken between characters (`overflow-wrap: anywhere`).
 */
export function lineCount(text: string, room: number, measure: (text: string) => number): number {
  let lines = 1;
  let used = 0;
  for (const piece of text.match(/\S+\s*|\s+/gu) ?? []) {
    const core = piece.trimEnd();
    const coreWidth = measure(core);
    if (used + coreWidth <= room) {
      used += measure(piece);
    } else if (coreWidth <= room) {
      lines += 1;
      used = measure(piece);
    } else {
      if (used > 0) lines += 1;
      used = 0;
      for (const part of graphemes(core)) {
        const width = measure(part);
        if (used > 0 && used + width > room) {
          lines += 1;
          used = 0;
        }
        used += width;
      }
    }
  }
  return lines;
}

/**
 * `cutHead` for a name that may take several lines: the head of the name is cut so that head +
 * «…» + tail fits `lines` lines of `room` pixels, or null when the whole name does.
 */
export function cutHeadLines(
  head: string,
  tail: string,
  room: number,
  lines: number,
  measure: (text: string) => number
): string | null {
  if (lineCount(head + tail, room, measure) <= lines) return null;
  const parts = graphemes(head);
  const at = (count: number) => parts.slice(0, count).join('').trimEnd() + ELLIPSIS;
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lineCount(at(mid) + tail, room, measure) <= lines) low = mid;
    else high = mid - 1;
  }
  return at(low);
}
