import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { LANDING_MAX_MEDIA, type LandingBlock, type LandingMedia } from '@video-compressor/shared';
import { resolveReference } from '../landing/references.js';
import { walkFiles } from '../landing/scan.js';
import { cssAddresses, readBackgrounds, type CssBackgrounds, type CssSource } from './css.js';
import { parsePage, type ParseCounters, type ParsedPage } from './parse.js';
import { decodeText } from './text.js';

/** One landing on the disk, read: its files, pages, stylesheets and what can be changed in them. */

const PAGE = /\.html?$/iu;
const SCHEME = /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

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
  stylesheets: ReadonlyMap<string, Stylesheet>;
  backgrounds: CssBackgrounds;
  /** Pages that could not be read; they stay in the export as they are. */
  unread: string[];
  blocks: LandingBlock[];
  media: LandingMedia[];
}

/** `index.html` first, pages of the root before the ones in folders. */
export function orderPages(names: Iterable<string>): string[] {
  const rank = (name: string) =>
    name.split('/').length * 2 - (/^index\.html?$/iu.test(path.posix.basename(name)) ? 1 : 0);
  return [...names]
    .filter(name => PAGE.test(name))
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

export async function readLanding(root: string): Promise<Landing> {
  const files = new LandingFiles((await walkFiles(root)).map(file => file.relPath));
  const bytes = (name: string) => readFile(path.join(root, ...name.split('/')));
  const counters: ParseCounters = { blocks: 0, media: 0 };
  const pages = new Map<string, ParsedPage>();
  const legacyPages = new Set<string>();
  const stylesheets = new Map<string, Stylesheet>();
  const unread: string[] = [];
  const sources: CssSource[] = [];
  const ownerOf = new Map<string, string>();

  for (const name of orderPages(files.names)) {
    const before = { ...counters };
    try {
      const { text, utf8 } = decodeText(await bytes(name));
      const resolve = (address: string, base: string | null) => files.resolve(name, address, base);
      const parsed = parsePage(name, text, resolve, counters);
      pages.set(name, parsed);
      if (!utf8) legacyPages.add(name);
      for (const { css } of parsed.css)
        sources.push({ page: name, css, resolve: address => resolve(address, parsed.base) });
      for (const address of parsed.stylesheets) {
        const file = resolve(address, parsed.base);
        if (file && !ownerOf.has(file)) ownerOf.set(file, name);
      }
    } catch {
      Object.assign(counters, before);
      unread.push(name);
    }
  }
  const first = pages.keys().next().value ?? '';
  for (const name of [...files.names].filter(one => /\.css$/iu.test(one)).sort()) {
    const { text, utf8 } = decodeText(await bytes(name));
    stylesheets.set(name, { file: name, css: text, utf8 });
  }
  // A stylesheet brought in by another one belongs to the same page.
  for (const [file, page] of ownerOf)
    for (const { value, sheet } of cssAddresses(stylesheets.get(file)?.css ?? '')) {
      const next = sheet ? files.resolve(file, value) : null;
      if (next && !ownerOf.has(next)) ownerOf.set(next, page);
    }
  for (const { file, css } of stylesheets.values())
    sources.push({
      page: ownerOf.get(file) ?? first,
      css,
      resolve: address => files.resolve(file, address)
    });
  const backgrounds = readBackgrounds(sources, counters, LANDING_MAX_MEDIA);
  const parsed = [...pages.values()];
  return {
    root,
    files,
    pages,
    legacyPages,
    stylesheets,
    backgrounds,
    unread,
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
          sprite
        }))
      ),
      ...[...backgrounds.values()].map(one => one.media)
    ]
  };
}
