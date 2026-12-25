import type { LandingMedia } from '@video-compressor/shared';
import type { InlineCss, ParseCounters, Span, TextEdit } from './parse.js';

/** Background pictures: one per file, wherever in the landing's CSS its address stands. */

export interface CssAddress extends Span {
  value: string;
  /** Another stylesheet, not a picture. */
  sheet: boolean;
  /** The declarations of the rule it stands in. */
  rule: string;
}

export interface CssBackground {
  media: LandingMedia;
  file: string;
}
/** Media id → the file behind it. */
export type CssBackgrounds = ReadonlyMap<string, CssBackground>;

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/iu;
const URLS =
  /\/\*[\s\S]*?\*\/|(@import\s+)(?:url\(\s*)?(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'();]+))|url\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'()]+))\s*\)/giu;

/** Every address of a stylesheet, comments left out, and fonts unless they are asked for. */
export function cssAddresses(css: string, fonts = false): CssAddress[] {
  const found: CssAddress[] = [];
  for (const match of css.matchAll(URLS)) {
    const sheet = Boolean(match[1]);
    const value = match.slice(2).find(Boolean);
    if (!value) continue;
    const start = match.index + match[0].lastIndexOf(value);
    const end = start + value.length;
    const open = css.lastIndexOf('{', start);
    const close = css.indexOf('}', end);
    const before = css.slice(Math.max(0, open - 40), Math.max(0, open));
    if (!fonts && !sheet && /@font-face\s*$/iu.test(before)) continue;
    const rule = sheet ? '' : css.slice(open + 1, close < 0 ? undefined : close);
    found.push({ value, start, end, sheet, rule });
  }
  return found;
}

/** Where in its file the rule takes the picture from, when that is a place in pixels. */
function shiftOf(rule: string): string | null {
  return (
    /(?:background-position|background)\s*:[^;]*?(-\d+(?:\.\d+)?px(?:\s+-?\d+(?:\.\d+)?(?:px)?)?|0(?:px)?\s+-\d+(?:\.\d+)?px)/iu.exec(
      rule
    )?.[1] ?? null
  );
}

export interface CssSource {
  /** The page the CSS belongs to. */
  page: string;
  /** Every page a shared stylesheet is on. */
  pages?: readonly string[];
  css: string;
  resolve: (address: string) => string | null;
}

export function readBackgrounds(
  sources: readonly CssSource[],
  counters: ParseCounters,
  limit: number
): Map<string, CssBackground> {
  const byFile = new Map<string, { pages: Set<string>; uses: number; shifts: Set<string> }>();
  for (const { page, pages = [page], css, resolve } of sources)
    for (const { value, rule, sheet } of cssAddresses(css)) {
      const file = sheet ? null : resolve(value);
      if (!file || !PICTURE.test(file)) continue;
      const seen = byFile.get(file) ?? { pages: new Set(), uses: 0, shifts: new Set<string>() };
      for (const one of pages) seen.pages.add(one);
      seen.uses += 1;
      const shift = shiftOf(rule);
      if (shift) seen.shifts.add(shift);
      byFile.set(file, seen);
    }
  const backgrounds = new Map<string, CssBackground>();
  for (const [file, { pages, uses, shifts }] of byFile) {
    if (counters.media >= limit) {
      counters.cut = true;
      break;
    }
    counters.media += 1;
    const id = `m${counters.media}`;
    // Cut out at different places of one file: a sheet of small pictures, not a background.
    const sprite = shifts.size > 1 || (shifts.size > 0 && uses > 1) || /sprite/iu.test(file);
    const [page = ''] = pages;
    const media: LandingMedia = { id, kind: 'background', page, file, sprite };
    if (pages.size > 1) media.pages = [...pages];
    backgrounds.set(id, { file, media });
  }
  return backgrounds;
}

/**
 * Changes for the addresses `replace` has another one for; offsets are inside `css`. A new address
 * comes ready for a URL; what could still end the brackets or the quotes around it is written away.
 */
export function cssEdits(
  css: string,
  replace: (address: string, sheet: boolean) => string | null,
  fonts = false
): TextEdit[] {
  return cssAddresses(css, fonts).flatMap(({ value, start, end, sheet }) => {
    const next = replace(value, sheet);
    if (next === null) return [];
    const text = next.replace(/[\s"'()\\]/gu, char =>
      char === '\\' ? '/' : `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`
    );
    return [{ start, end, text }];
  });
}

/** `style="…"` holds escaped text: it is written again whole, a `<style>` piece by piece. */
export function inlineCssEdits(
  inline: InlineCss,
  replace: (address: string, sheet: boolean) => string | null,
  attribute: (name: string, value: string) => string,
  fonts = false
): TextEdit[] {
  const edits = cssEdits(inline.css, replace, fonts);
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

/** The class of a video that stands where another site's player stood. */
export const PLAYER = 'soty-player';
/** As high as its own picture: a tall video in a wide player's box would be a thin strip. */
export const PLAYER_STYLE = 'height:auto;max-width:100%';

/** `.box iframe{…}` has to hold for the `<video>` that stands there now. */
export function playerCss(css: string): TextEdit[] {
  const edits: TextEdit[] = [];
  for (const match of css.matchAll(/(?<=^|[{};]|\*\/)([^{}@;]*\biframe\b[^{}@;]*)\{/giu)) {
    const own = match[1]!.replace(/\/\*[\s\S]*?\*\//gu, '').split(',');
    const more = own
      .filter(one => /(?:^|[\s>+~(])iframe\b/iu.test(one))
      .map(one => one.trim().replace(/(^|[\s>+~(])iframe(?:\[[^\]]*\])*/giu, `$1video.${PLAYER}`));
    const at = match.index + match[1]!.length;
    if (more.length) edits.push({ start: at, end: at, text: `,${more.join(',')}` });
  }
  return edits;
}
