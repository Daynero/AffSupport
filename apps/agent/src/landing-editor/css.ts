import { LANDING_SIZE_LAYER, type LandingMedia } from '@video-compressor/shared';
import type { InlineCss, ParseCounters } from './parse.js';
import { applyEdits, type Span, type TextEdit } from './tree.js';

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

/** The classes of an element that stands where one of another kind stood. */
export const STANDS = {
  /** A video in place of a picture. */
  image: 'soty-was-img',
  /** A picture in place of a video. */
  video: 'soty-was-video',
  /** A picture in place of a player. */
  embed: 'soty-was-iframe'
} as const;
export type Stand = keyof typeof STANDS;
const STAND_TAGS: Record<Stand, readonly [from: string, to: string]> = {
  image: ['img', 'video'],
  video: ['video', 'img'],
  embed: ['iframe', 'img']
};
export const ALL_STANDS = Object.keys(STANDS) as Stand[];

/** Classes by which a script finds pictures to load later and a style hides them until then. */
export const LAZY_CLASS =
  /^(?:lazy|lazyload(?:ed|ing)?|b-lazy|lozad|js-lazy|unveil|entered|loading)$/iu;

/** By its own proportions unless the page says otherwise, and seen: a lazy one waits unseen. */
export function standCss(stands: readonly Stand[]): string {
  return stands
    .map(stand => {
      const [, tag] = STAND_TAGS[stand];
      return (
        `:where(${tag}.${STANDS[stand]}){max-width:100%;height:auto}` +
        `@layer ${LANDING_SIZE_LAYER}{.${STANDS[stand]}{opacity:1!important}}`
      );
    })
    .join('');
}

/** `a:is(b,c),d` is two selectors. */
function selectorsOf(list: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let at = 0;
  for (const [index, char] of [...list.split('')].entries()) {
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      found.push(list.slice(at, index));
      at = index + 1;
    }
  }
  return [...found, list.slice(at)].map(one => one.trim());
}

/** The selectors of every rule that name the tag, the same ones with `next` in place of it. */
function rulesFor(css: string, tag: string, next: string): { at: number; more: string[] }[] {
  const rules = new RegExp(`(?<=^|[{};]|\\*\\/)([^{}@;]*\\b${tag}\\b[^{}@;]*)\\{`, 'giu');
  // Not one in brackets: `:not(iframe)` says what the rule is not about.
  const one = `(^|[\\s>+~])${tag}(?![\\w-])(?:\\[[^\\]]*\\])*`;
  return [...css.matchAll(rules)].flatMap(match => {
    const more = selectorsOf(match[1]!.replace(/\/\*[\s\S]*?\*\//gu, ''))
      .filter(selector => new RegExp(one, 'iu').test(selector))
      .map(selector => selector.replace(new RegExp(one, 'giu'), `$1${next}`));
    return more.length ? [{ at: match.index + match[1]!.length, more }] : [];
  });
}

/** `.box iframe{…}` has to hold for the `<video>` that stands there now. */
export function playerCss(css: string): TextEdit[] {
  return rulesFor(css, 'iframe', `video.${PLAYER}`).map(({ at, more }) => ({
    start: at,
    end: at,
    text: `,${more.join(',')}`
  }));
}

/**
 * The same for the other kinds, in a rule of its own after the page's: a browser that does not know
 * `:where` drops the whole rule, and must not drop the page's with it. It weighs as much as the one
 * it repeats. `edits` are what else changes in this CSS: they hold in the repeated words as well.
 */
export function standRules(
  css: string,
  stands: readonly Stand[],
  edits: readonly TextEdit[] = []
): TextEdit[] {
  return stands.flatMap(stand => {
    const [from, to] = STAND_TAGS[stand];
    return rulesFor(css, from, `${to}:where(.${STANDS[stand]})`).flatMap(({ at, more }) => {
      const end = /^\{[^{}]*\}/u.exec(css.slice(at, at + 20_000))?.[0].length;
      if (!end) return [];
      const body = applyEdits(css, edits, { start: at, end: at + end });
      return [{ start: at + end, end: at + end, text: more.join(',') + body }];
    });
  });
}

/** The classes of every rule that draws a picture of the landing's own. */
export function paintedClasses(css: string): string[] {
  return cssAddresses(css).flatMap(({ start, sheet }) => {
    const open = sheet ? -1 : css.lastIndexOf('{', start);
    if (open < 0) return [];
    const before = css.slice(Math.max(0, open - 2_000), open);
    const selector = before.slice(
      Math.max(...['{', '}', ';'].map(one => before.lastIndexOf(one))) + 1
    );
    return [...selector.matchAll(/\.(-?[_a-z][\w-]*)/giu)].map(match => match[1]!);
  });
}
