import type { LandingMedia } from '@video-compressor/shared';
import type { InlineCss, ParseCounters, Span, TextEdit } from './parse.js';

/** Background pictures: one per file, wherever in the landing's CSS its address stands. */

export interface CssAddress extends Span {
  value: string;
}

export interface CssBackground {
  media: LandingMedia;
  file: string;
}
/** Media id → the file behind it. */
export type CssBackgrounds = ReadonlyMap<string, CssBackground>;

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/iu;

/** Every `url(…)` of a stylesheet, comments and `@import` left out. */
export function cssAddresses(css: string): CssAddress[] {
  const found: CssAddress[] = [];
  const pattern =
    /\/\*[\s\S]*?\*\/|@import\b[^;]*;?|url\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'()]*))\s*\)/giu;
  for (const match of css.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? match[3];
    if (value === undefined || !value) continue;
    const start = match.index + match[0].indexOf(value, 4);
    found.push({ value, start, end: start + value.length });
  }
  return found;
}

/** One file with two or more shifted positions is a sheet of small pictures, not a background. */
function isSprite(css: string, address: CssAddress): boolean {
  const open = css.lastIndexOf('{', address.start);
  const close = css.indexOf('}', address.end);
  const rule = css.slice(open + 1, close < 0 ? undefined : close);
  return /(?:background-position|background)\s*:[^;]*\s-\d+(?:\.\d+)?px/iu.test(rule);
}

export interface CssSource {
  /** The stylesheet, or the page the CSS is written into. */
  page: string;
  css: string;
  resolve: (address: string) => string | null;
}

export function readBackgrounds(
  sources: readonly CssSource[],
  counters: ParseCounters
): Map<string, CssBackground> {
  const byFile = new Map<string, { page: string; shifted: boolean }>();
  for (const { page, css, resolve } of sources)
    for (const address of cssAddresses(css)) {
      const file = resolve(address.value);
      if (!file || !PICTURE.test(file)) continue;
      const before = byFile.get(file);
      const shifted = isSprite(css, address) || Boolean(before?.shifted);
      byFile.set(file, { page: before?.page ?? page, shifted });
    }
  const backgrounds = new Map<string, CssBackground>();
  for (const [file, { page, shifted }] of byFile) {
    counters.media += 1;
    const id = `m${counters.media}`;
    backgrounds.set(id, {
      file,
      media: { id, kind: 'background', page, file, sprite: shifted || /sprite/iu.test(file) }
    });
  }
  return backgrounds;
}

/** Changes for the addresses `replace` has another one for; offsets are inside `css`. */
export function cssEdits(css: string, replace: (address: string) => string | null): TextEdit[] {
  return cssAddresses(css).flatMap(({ value, start, end }) => {
    const next = replace(value);
    return next === null
      ? []
      : [
          {
            start,
            end,
            text: encodeURI(next).replace(/['()]/gu, char => `%${char.charCodeAt(0).toString(16)}`)
          }
        ];
  });
}

/** `style="…"` holds escaped text: it is written again whole, a `<style>` piece by piece. */
export function inlineCssEdits(
  inline: InlineCss,
  replace: (address: string) => string | null,
  attribute: (name: string, value: string) => string
): TextEdit[] {
  const edits = cssEdits(inline.css, replace);
  if (!edits.length) return [];
  if (!inline.attribute)
    return edits.map(({ start, end, text }) => ({
      start: start + inline.span.start,
      end: end + inline.span.start,
      text
    }));
  let css = '';
  let at = 0;
  for (const { start, end, text } of edits) {
    css += inline.css.slice(at, start) + text;
    at = end;
  }
  return [{ ...inline.span, text: attribute('style', css + inline.css.slice(at)) }];
}
