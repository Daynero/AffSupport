import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  LANDING_MAX_MEDIA,
  type LandingBlock,
  type LandingHiddenField,
  type LandingLink,
  type LandingMedia,
  type LandingSpot
} from '@video-compressor/shared';
import { resolveReference } from '../landing/references.js';
import { walkFiles } from '../landing/scan.js';
import {
  cssAddresses,
  paintedClasses,
  readBackgrounds,
  type CssBackgrounds,
  type CssSource
} from './css.js';
import { landingHosts } from './hosts.js';
import { landingSpots } from './layout.js';
import { parsePage, SCHEME, type ParseCounters, type ParsedPage } from './parse.js';
import { decodeText } from './text.js';

/** One landing on the disk, read: its files, pages, stylesheets and what can be changed in them. */

const PAGE = /\.html?$/iu;

/** The landing's files by the way an address may spell them. */
export class LandingFiles {
  private readonly loose = new Map<string, string>();
  readonly names: ReadonlySet<string>;

  constructor(names: Iterable<string>) {
    this.names = new Set(names);
    for (const name of this.names) {
      const key = LandingFiles.key(name);
      if (!this.loose.has(key)) this.loose.set(key, name);
    }
  }

  /** The same name for a disk that does not tell case, or `й` in one letter from `й` in two. */
  static key(name: string): string {
    return name.normalize('NFC').toLowerCase();
  }

  find(name: string): string | null {
    if (this.names.has(name)) return name;
    return this.loose.get(LandingFiles.key(name)) ?? null;
  }

  /** The file behind an address written in `from`; null for another server and for no file. */
  resolve(from: string, address: string, base: string | null = null): string | null {
    const here = base === null ? from : baseFile(from, base);
    const plain = address
      .trim()
      .replace(/[?#].*$/su, '')
      .replace(/\\/gu, '/');
    if (here === null || !plain || SCHEME.test(plain)) return null;
    const name = resolveReference(here, plain);
    return name ? this.find(name) : null;
  }
}

/** A name in the folder that `<base href>` points at; null when that is another site. */
export function baseFile(from: string, base: string): string | null {
  const plain = base.trim().replace(/[?#].*$/su, '');
  if (SCHEME.test(plain)) return null;
  if (!plain) return from;
  return resolveReference(from, plain.endsWith('/') ? `${plain}x` : plain);
}

export interface Stylesheet {
  file: string;
  css: string;
  utf8: boolean;
}

export interface Landing {
  root: string;
  files: LandingFiles;
  pages: ReadonlyMap<string, ParsedPage>;
  /** Pages whose bytes are not UTF-8. */
  legacyPages: ReadonlySet<string>;
  /** The encoding its pages say they are in, when that is not UTF; for files that say nothing. */
  encoding: string | null;
  stylesheets: ReadonlyMap<string, Stylesheet>;
  backgrounds: CssBackgrounds;
  /** Pages that could not be read; they stay in the export as they are. */
  unread: string[];
  /** Some of the landing is not offered for editing: a page was not read, or it has too much. */
  partial: boolean;
  blocks: LandingBlock[];
  media: LandingMedia[];
  links: LandingLink[];
  /** Other sites the landing shows something from, as sources for the preview's policy. */
  hosts: string[];
  hidden: LandingHiddenField[];
  /** What a picture or a video can be put beside. */
  spots: LandingSpot[];
  /** Classes whose rules draw a picture. */
  painted: ReadonlySet<string>;
}

/** Where a link leads, by the same rule the page has for an address typed into it. */
function linkLeads(
  files: LandingFiles,
  pages: ReadonlyMap<string, ParsedPage>,
  { page, base }: ParsedPage,
  href: string
): Pick<LandingLink, 'to' | 'broken'> {
  const nowhere = { to: null, broken: false };
  const plain = href
    .trim()
    .replace(/[?#].*$/su, '')
    .replace(/\\/gu, '/');
  // Another site, a script, a macro of a tracker, a place on the same page.
  if (!plain || SCHEME.test(plain) || /[{}]/u.test(plain)) return nowhere;
  const here = base === null ? page : baseFile(page, base);
  if (here === null) return nowhere;
  const name = resolveReference(here, plain);
  const missing = { to: null, broken: /\.html?$/iu.test(plain) };
  if (name === null) return missing;
  const folder = name === '.' ? '' : name.replace(/\/$/u, '');
  for (const one of [
    folder,
    path.posix.join(folder, 'index.html'),
    path.posix.join(folder, 'index.htm')
  ]) {
    const file = one ? files.find(one) : null;
    if (file) return { to: pages.has(file) ? file : null, broken: false };
  }
  return missing;
}

/** `index.html` first, pages of the root before the ones in folders. */
export function orderPages(names: Iterable<string>): string[] {
  const rank = (name: string) =>
    name.split('/').length * 2 - (/^index\.html?$/iu.test(path.posix.basename(name)) ? 1 : 0);
  return (
    [...names]
      // A package's own pages are not the landing's; its files stay, some page may ask for them.
      .filter(name => PAGE.test(name) && !/(?:^|\/)(?:node_modules|\.git)\//u.test(name))
      .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
  );
}

export async function readLanding(root: string): Promise<Landing> {
  const files = new LandingFiles((await walkFiles(root)).map(file => file.relPath));
  const bytes = (name: string) => readFile(path.join(root, ...name.split('/')));
  const counters: ParseCounters = { blocks: 0, media: 0, links: 0 };
  const pages = new Map<string, ParsedPage>();
  const legacyPages = new Set<string>();
  let encoding: string | null = null;
  const stylesheets = new Map<string, Stylesheet>();
  const unread: string[] = [];
  const sources: CssSource[] = [];
  /** Stylesheet → the pages it is on. */
  const sheetPages = new Map<string, Set<string>>();
  const addSheet = (file: string, on: Iterable<string>) => {
    const all = sheetPages.get(file) ?? new Set();
    const before = all.size;
    for (const page of on) all.add(page);
    sheetPages.set(file, all);
    return all.size > before;
  };

  for (const name of orderPages(files.names)) {
    const before = { ...counters };
    try {
      const { text, utf8 } = decodeText(await bytes(name));
      const resolve = (address: string, base: string | null) => files.resolve(name, address, base);
      const parsed = parsePage(name, text, resolve, counters);
      pages.set(name, parsed);
      if (!utf8) legacyPages.add(name);
      // A page saved again as UTF-8 often keeps the old `meta`: its own letters give that away.
      const said = parsed.charset?.label;
      if (said && !/^utf-?(?:8|16)/iu.test(said) && (!utf8 || !/[\u0080-\u{10ffff}]/u.test(text)))
        encoding ??= said;
      for (const { css } of parsed.css)
        sources.push({ page: name, css, resolve: address => resolve(address, parsed.base) });
      for (const address of parsed.stylesheets) {
        const file = resolve(address, parsed.base);
        if (file) addSheet(file, [name]);
      }
    } catch {
      Object.assign(counters, before);
      unread.push(name);
    }
  }
  const first = pages.keys().next().value ?? '';
  for (const name of [...files.names].filter(one => /\.css$/iu.test(one)).sort()) {
    const { text, utf8 } = decodeText(await bytes(name), encoding);
    stylesheets.set(name, { file: name, css: text, utf8 });
  }
  // A stylesheet brought in by another one is on the same pages; two may bring in each other.
  const imports = [...sheetPages.keys()];
  for (let file = imports.pop(); file !== undefined; file = imports.pop())
    for (const { value, sheet } of cssAddresses(stylesheets.get(file)?.css ?? '')) {
      const next = sheet ? files.resolve(file, value) : null;
      if (next && addSheet(next, sheetPages.get(file)!)) imports.push(next);
    }
  for (const { file, css } of stylesheets.values()) {
    const on = sheetPages.get(file);
    sources.push({
      page: first,
      ...(on ? { pages: [...pages.keys()].filter(page => on.has(page)) } : {}),
      css,
      resolve: address => files.resolve(file, address)
    });
  }
  const backgrounds = readBackgrounds(sources, counters, LANDING_MAX_MEDIA);
  const parsed = [...pages.values()];
  const styles = [...parsed.flatMap(page => page.css), ...stylesheets.values()];
  const hosts = landingHosts([
    ...parsed.flatMap(page => page.external),
    ...styles
      .flatMap(({ css }) => cssAddresses(css, true))
      .map(({ value }) => value)
      .filter(value => /^(?:https?:)?\/\//iu.test(value))
  ]);
  return {
    root,
    files,
    pages,
    legacyPages,
    encoding,
    stylesheets,
    backgrounds,
    unread,
    partial: Boolean(counters.cut) || unread.length > 0,
    hosts,
    hidden: parsed.flatMap(page => page.hidden),
    spots: parsed.flatMap(page => landingSpots(page.page, page.places)),
    painted: new Set(styles.flatMap(({ css }) => paintedClasses(css))),
    links: parsed.flatMap(page =>
      page.links.map(({ id, page: name, via, href }) => ({
        id,
        page: name,
        via,
        href,
        ...linkLeads(files, pages, page, href)
      }))
    ),
    blocks: parsed.flatMap(page =>
      page.blocks.map(({ id, page: name, source, marks, attribute }) => ({
        id,
        page: name,
        source,
        marks,
        ...(attribute ? { attribute } : {})
      }))
    ),
    media: [
      ...parsed.flatMap(page =>
        page.media.map(({ id, kind, page: name, file, sprite }) => ({
          id,
          kind,
          page: name,
          file,
          sprite,
          ...(page.places.inline.has(id) ? { inline: true as const } : {}),
          ...(page.places.units.has(id) || sprite || kind === 'background'
            ? {}
            : { fixed: true as const })
        }))
      ),
      ...[...backgrounds.values()].map(one => one.media)
    ]
  };
}
