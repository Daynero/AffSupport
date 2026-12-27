import {
  baseTemplate,
  blockChanged,
  blockLanguage,
  blockNodes,
  blockText,
  changeMedia,
  fillTokens,
  replaceEntity,
  sourceLanguage
} from './edits.js';
import { findOwn, replaceOwn } from './own.js';
import { isGone } from './place.js';
import { parseTemplate, printTemplate, tokenValue, type LandingNode } from './template.js';
import {
  LANDING_ENTITY_KEYS,
  type LandingBlock,
  type LandingEditState,
  type LandingEntityKey,
  type LandingForms,
  type LandingLink,
  type LandingMedia,
  type LandingPage
} from './types.js';

/** A landing of several pages: where they lead, what changed on each, one change made on all. */

export interface LandingSite {
  pages: readonly LandingPage[];
  blocks: readonly LandingBlock[];
  media: readonly LandingMedia[];
  links: readonly LandingLink[];
}

/** The shortest way from the first page: «Головна › Форма › Дякуємо»; only itself when none leads. */
export function pageTrail(
  site: LandingSite,
  page: string,
  /** With it the links lead where the person has sent them. */
  state?: LandingEditState
): string[] {
  const first = site.pages[0]?.path;
  if (first === undefined || first === page) return [page];
  const cameFrom = new Map<string, string>();
  const queue = [first];
  for (let at = queue.shift(); at !== undefined; at = queue.shift())
    for (const link of site.links) {
      if (link.page !== at) continue;
      const to = state ? linkTarget(state, site.pages, link).to : link.to;
      if (!to || to === first || cameFrom.has(to)) continue;
      cameFrom.set(to, at);
      queue.push(to);
    }
  const trail = [page];
  for (let at = cameFrom.get(page); at !== undefined; at = cameFrom.get(at)) trail.unshift(at);
  return trail;
}

export function onPage(media: LandingMedia, page: string): boolean {
  return media.page === page || Boolean(media.pages?.includes(page));
}

function without<T>(all: Readonly<Record<string, T>>, gone: ReadonlySet<string>) {
  return Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id)));
}

/** The landing with the names and prices it came with. */
function firstNames(state: LandingEditState): LandingEditState {
  let next = state;
  for (const key of LANDING_ENTITY_KEYS) {
    const { found } = next.entities[key];
    if (found) next = replaceEntity(next, key, found);
  }
  return next;
}

/**
 * Blocks a person's own edit reads differently in, by language. One that only kept the first name
 * while the rest of the landing took another is not changed.
 */
function editedBlocks(state: LandingEditState, site: LandingSite): Map<string, Set<string>> {
  const edited = new Map<string, Set<string>>();
  const { entities } = firstNames(state);
  for (const [language, texts] of Object.entries(state.edits)) {
    const ids = new Set<string>();
    const without = { ...state, edits: { ...state.edits, [language]: {} } };
    for (const block of site.blocks) {
      const edit = texts[block.id];
      if (edit === undefined) continue;
      const read = (template: string, words: string) =>
        printTemplate(fillTokens(parseTemplate(template, block.marks), entities, words));
      const base = read(
        baseTemplate(state, block, language),
        blockLanguage(without, block, language)
      );
      if (read(edit, language) !== base) ids.add(block.id);
    }
    edited.set(language, ids);
  }
  return edited;
}

/** Pages with something of their own to reset. Names and prices are the whole landing's. */
export function changedPages(state: LandingEditState, site: LandingSite): Set<string> {
  const ids = new Set([
    ...[...editedBlocks(state, site).values()].flatMap(blocks => [...blocks]),
    ...Object.keys(state.media),
    ...Object.keys(state.places),
    ...Object.keys(state.links)
  ]);
  const pages = new Set(Object.values(state.added).map(({ page }) => page));
  for (const one of [...site.blocks, ...site.links]) if (ids.has(one.id)) pages.add(one.page);
  for (const one of site.media)
    if (ids.has(one.id)) for (const page of [one.page, ...(one.pages ?? [])]) pages.add(page);
  return pages;
}

/** The page's own texts, media with their places, and addresses go back; added fields go away; names and prices stay as they are. */
export function resetPage(
  state: LandingEditState,
  site: LandingSite,
  page: string
): LandingEditState {
  const here = new Set(site.blocks.filter(block => block.page === page).map(block => block.id));
  const edited = editedBlocks(state, site);
  const edits = Object.fromEntries(
    Object.entries(state.edits)
      .map(([language, texts]) => {
        const gone = [...(edited.get(language) ?? [])].filter(id => here.has(id));
        return [language, without(texts, new Set(gone))] as const;
      })
      .filter(([, texts]) => Object.keys(texts).length)
  );
  const added = Object.keys(state.added).filter(id => state.added[id]!.page === page);
  const media = new Set([
    ...site.media.filter(item => onPage(item, page)).map(item => item.id),
    ...added
  ]);
  const links = site.links.filter(link => link.page === page).map(link => link.id);
  return {
    ...state,
    edits,
    media: without(state.media, media),
    links: without(state.links, new Set(links)),
    places: without(state.places, media),
    added: without(state.added, new Set(added))
  };
}

/** Everything a person changed goes back, names and prices too. Translations were paid for: kept. */
export function resetLanding(state: LandingEditState): LandingEditState {
  return firstNames({ ...state, edits: {}, media: {}, links: {}, places: {}, added: {} });
}

const SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'sms', 'tg', 'viber', 'whatsapp']);

/**
 * An address a person may put into a link; null when it could run a script or is no address. Macros
 * of trackers (`{offer}`) and paths inside the landing are addresses too.
 */
export function landingHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const href = value.trim();
  // Browsers drop control characters before they look for a scheme.
  if (!href || href.length > 2_000 || /\p{Cc}/u.test(href)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(href)?.[1];
  return scheme && !SCHEMES.has(scheme.toLowerCase()) ? null : href;
}

export function linkHref(state: LandingEditState, link: LandingLink): string {
  return state.links[link.id] ?? link.href;
}

/** A scheme or another server: nothing of the landing's own folder. */
const ELSEWHERE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The folders the addresses on `page` are counted from. */
function foldersOf(pages: readonly LandingPage[], page: string): string[] {
  const base = pages.find(one => one.path === page)?.base;
  if (base === undefined) return page.split('/').slice(0, -1);
  return base ? base.split('/') : [];
}

/**
 * The file of the landing an address on `page` leads to, and the place in it; null for another
 * site, a macro of a tracker and an address of nothing, `outside` when it climbs out of the folder.
 */
function leadsTo(
  pages: readonly LandingPage[],
  page: string,
  href: string
): { path: string; place: string } | 'outside' | null {
  const [, name = '', query = '', place = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/su.exec(href.trim())!;
  const plain = name.trim().replace(/\\/gu, '/');
  if (ELSEWHERE.test(plain) || /[{}]/u.test(plain)) return null;
  if (!plain) return query || place.length > 1 ? { path: page, place } : null;
  const parts = plain.startsWith('/') ? [] : foldersOf(pages, page);
  const steps = decoded(plain).split('/');
  for (const step of steps) {
    if (step === '..') {
      if (!parts.length) return 'outside';
      parts.pop();
    } else if (step && step !== '.') parts.push(step);
  }
  const folder = ['', '.', '..'].includes(steps.at(-1)!) && parts.length;
  return { path: parts.join('/') + (folder ? '/' : ''), place };
}

/** The page behind a path, which may name only its folder. */
function pageAt(pages: readonly LandingPage[], path: string): string | null {
  const folder = path.replace(/\/$/u, '');
  const names = ['index.html', 'index.htm'].map(name => (folder ? `${folder}/${name}` : name));
  return [folder, ...names].find(one => pages.some(page => page.path === one)) ?? null;
}

export interface LinkTarget {
  /** The landing's page it opens; null for everything else. */
  to: string | null;
  /** A page of the landing that is not there. */
  broken: boolean;
}

/** Where a link leads now: the local app knows it for the address it came with, not for a new one. */
export function linkTarget(
  state: LandingEditState,
  pages: readonly LandingPage[],
  link: LandingLink
): LinkTarget {
  const href = linkHref(state, link);
  if (href === link.href) return { to: link.to, broken: link.broken };
  const aim = leadsTo(pages, link.page, href);
  if (aim === 'outside') return { to: null, broken: true };
  // Another site, a macro of a tracker, a place on the same page.
  if (!aim || /^[?#]/u.test(href)) return { to: null, broken: false };
  const to = pageAt(pages, aim.path);
  return { to, broken: to === null && /\.html?$/iu.test(aim.path) };
}

/** `mysite.com`, `t.me/bot`, `shop.example:8080?x=1`: another site with its scheme left out. */
const DOMAIN =
  /^((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}]))(?::\d{1,5})?(?=[/?#]|$)/u;
/** Endings of files a landing links to; none of them is taken for a site's. */
const FILES = new Set(
  (
    'html htm xhtml php asp aspx jsp js mjs css json xml txt md pdf rtf doc docx xls xlsx csv ppt ' +
    'pptx zip rar gz apk exe dmg svg png jpg jpeg jfif gif webp avif ico bmp tif tiff mp4 webm mov ' +
    'avi mkv ogv mp3 wav ogg aac flac woff ttf otf eot'
  ).split(' ')
);

/** `refused`: `outside` leads out of the landing's folder, `address` is no address at all. */
export type LandingAddress =
  { href: string; refused?: never } | { href?: never; refused: 'outside' | 'address' };

/** `https//site.com`, `https:/site.com`, `http:site.com`, `http://site .com`: a slip of the hand. */
function mended(typed: string): string {
  const slip = /^(https?)(?:\s*:[\s/\\]*|\s*\/\/\s*)(?=[\p{L}\p{N}{])/iu.exec(typed);
  if (!slip) return typed;
  const rest = typed.slice(slip[0].length);
  const end = rest.search(/[/?#]/u);
  const host = end < 0 ? rest : rest.slice(0, end);
  return `${slip[1]}://${host.replace(/\s*\.\s*/gu, '.')}${rest.slice(host.length)}`;
}

/** What an address typed into a link of `page` is written as. */
export function landingAddress(site: LandingSite, page: string, typed: string): LandingAddress {
  const text = mended(typed.trim());
  const ending = DOMAIN.exec(text)?.[2]?.toLowerCase();
  if (ending !== undefined && !FILES.has(ending)) {
    const aim = leadsTo(site.pages, page, text);
    const own =
      typeof aim === 'object' &&
      aim !== null &&
      (pageAt(site.pages, aim.path) !== null || site.media.some(({ file }) => file === aim.path));
    const href = own ? null : landingHref(`https://${text}`);
    if (href !== null) return { href };
  }
  const href = landingHref(text);
  if (href === null) return { refused: 'address' };
  return leadsTo(site.pages, page, href) === 'outside' ? { refused: 'outside' } : { href };
}

/** Equal for addresses that lead to one place, from whichever pages and however written. */
function aimOf(state: LandingEditState, site: LandingSite, link: LandingLink): string {
  const href = linkHref(state, link);
  const aim = leadsTo(site.pages, link.page, href);
  if (aim === null || aim === 'outside') return `as written ${href}`;
  const page = linkTarget(state, site.pages, link).to ?? pageAt(site.pages, aim.path);
  return `file ${page ?? aim.path}${aim.place}`;
}

/** An address typed on the page `from`, written so that it leads to the same place from `page`. */
function hrefFor(pages: readonly LandingPage[], href: string, from: string, page: string): string {
  const aim = leadsTo(pages, from, href);
  if (from === page || aim === null || aim === 'outside' || /^[\\/]/u.test(href)) return href;
  const folders = foldersOf(pages, page);
  if (/^[^?#]/u.test(href) && folders.join('/') === foldersOf(pages, from).join('/')) return href;
  const names = aim.path.split('/');
  let same = 0;
  while (same < Math.min(folders.length, names.length - 1) && folders[same] === names[same])
    same += 1;
  const path = [...folders.slice(same).map(() => '..'), ...names.slice(same)]
    .join('/')
    .replace(/[%?#\\]/gu, encodeURIComponent);
  return (path || './') + (/[?#].*$/su.exec(href)?.[0] ?? '');
}

/** `null`, or the address it came with, takes the change back. */
export function changeLink(
  state: LandingEditState,
  link: LandingLink,
  href: string | null,
  /** For what a `<base>` makes of the address. */
  pages: readonly LandingPage[] = []
): LandingEditState {
  const next = href === null ? link.href : landingHref(href);
  if (next === null || next === linkHref(state, link)) return state;
  if (next !== link.href && leadsTo(pages, link.page, next) === 'outside') return state;
  const others = without(state.links, new Set([link.id]));
  return { ...state, links: next === link.href ? others : { ...others, [link.id]: next } };
}

/**
 * The other places of the same file, which a new file may go to as well: `kind` is the new file's
 * (left out, it is taken to be of the old one's kind). A background can only be a picture, and what
 * was removed by `state` is not offered.
 */
export function sameMedia(
  media: readonly LandingMedia[],
  id: string,
  kind?: 'image' | 'video',
  state?: LandingEditState
): LandingMedia[] {
  const one = media.find(item => item.id === id);
  if (!one?.file || one.sprite) return [];
  const video = kind ? kind === 'video' : one.kind === 'video';
  return media.filter(
    item =>
      item.id !== id &&
      item.file === one.file &&
      !item.sprite &&
      !(video && item.kind === 'background') &&
      !(state && isGone(state, item.id))
  );
}

export function changeMediaAt(
  state: LandingEditState,
  ids: Iterable<string>,
  change: { file?: string | undefined; scale?: number | undefined }
): LandingEditState {
  let next = state;
  for (const id of ids) next = changeMedia(next, id, change);
  return next;
}

/** One change for the whole landing, looked over before it is made. */
export type LandingReplace =
  | { kind: 'own'; language: string; query: string; by: string }
  | {
      kind: 'entity';
      language: string;
      key: LandingEntityKey;
      value: string;
      forms?: Record<string, LandingForms>;
      short?: Record<string, LandingForms>;
    }
  /** `link`: the one the change began from; `to` is written as on its page. */
  | { kind: 'link'; link: string; to: string };

/** One place of a change: one word, one name or one address. */
export interface LandingMatch {
  id: string;
  /** The block or the link it is in. */
  place: string;
  page: string;
  /** The language of the words; null for an address. */
  language: string | null;
  before: string;
  /** The same text with this one place changed. */
  after: string;
}

const entityOf = (name: string) => (name === 'short' ? 'person' : name);
const matchId = (block: LandingBlock, language: string, index: number) =>
  `${block.id}:${language}:${index}`;

/** Links that lead where the changed one does. A page shown in a frame keeps its address. */
function sameLinks(state: LandingEditState, site: LandingSite, id: string): LandingLink[] {
  const one = site.links.find(link => link.id === id);
  if (!one) return [];
  const aim = aimOf(state, site, one);
  return site.links.filter(link => link.via !== 'frame' && aimOf(state, site, link) === aim);
}

function changeLinks(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace & { kind: 'link' },
  leaveOut: ReadonlySet<string>
): LandingEditState {
  const from = site.links.find(link => link.id === change.link)?.page;
  let next = state;
  if (from !== undefined)
    for (const link of sameLinks(state, site, change.link))
      if (!leaveOut.has(link.id))
        next = changeLink(next, link, hrefFor(site.pages, change.to, from, link.page), site.pages);
  return next;
}

/** Names of one card in the block, as they read now and as they will. */
function findNames(
  state: LandingEditState,
  next: LandingEditState,
  block: LandingBlock,
  language: string,
  key: LandingEntityKey
): { at: number; was: string; now: string }[] {
  const places: { at: number; was: string; now: string }[] = [];
  let start = 0;
  const walk = (nodes: readonly LandingNode[]) => {
    for (const node of nodes) {
      if (node.type === 'mark') walk(node.children);
      else if (node.type === 'token') {
        const was = tokenValue(node, state.entities, language);
        if (entityOf(node.name) === key)
          places.push({ at: start, was, now: tokenValue(node, next.entities, language) });
        start += was.length;
      } else start += node.type === 'text' ? node.text.length : 1;
    }
  };
  walk(blockNodes(state, block, language));
  return places;
}

/** Every place the change would touch, in the order of the pages; a name, in every language. */
export function findMatches(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace
): LandingMatch[] {
  const matches: LandingMatch[] = [];
  const order = new Map(site.pages.map((page, index) => [page.path, index]));
  if (change.kind === 'link') {
    const next = changeLinks(state, site, change, new Set());
    for (const link of sameLinks(state, site, change.link))
      matches.push({
        id: link.id,
        place: link.id,
        page: link.page,
        language: null,
        before: linkHref(state, link),
        after: linkHref(next, link)
      });
  } else {
    const add = (
      block: LandingBlock,
      language: string,
      places: readonly { at: number; was: string; now: string }[]
    ) => {
      if (!places.length) return;
      const before = blockText(state, block, language);
      places.forEach(({ at, was, now }, index) =>
        matches.push({
          id: matchId(block, language, index),
          place: block.id,
          page: block.page,
          language,
          before,
          after: before.slice(0, at) + now + before.slice(at + was.length)
        })
      );
    };
    if (change.kind === 'own')
      for (const block of site.blocks)
        add(
          block,
          blockLanguage(state, block, change.language),
          findOwn(state, block, change.language, change.query).map(place => ({
            ...place,
            now: change.by
          }))
        );
    else {
      const next = replaceEntity(state, change.key, change.value, change.forms, change.short);
      for (const language of new Set([sourceLanguage(state), ...state.languages]))
        for (const block of site.blocks)
          // A block not translated yet is the original's, counted there.
          if (blockLanguage(state, block, language) === language)
            add(block, language, findNames(state, next, block, language, change.key));
    }
  }
  return matches.sort((a, b) => (order.get(a.page) ?? 0) - (order.get(b.page) ?? 0));
}

/** Writes names into the block as plain words, so another name for the landing passes them by. */
function keepNames(
  state: LandingEditState,
  block: LandingBlock,
  language: string,
  key: LandingEntityKey,
  leaveOut: ReadonlySet<string>
): LandingEditState {
  let index = 0;
  let kept = false;
  const fill = (nodes: readonly LandingNode[]): LandingNode[] =>
    nodes.map(node => {
      if (node.type === 'mark') return { ...node, children: fill(node.children) };
      if (node.type !== 'token' || entityOf(node.name) !== key) return node;
      if (!leaveOut.has(matchId(block, language, index++))) return node;
      kept = true;
      return { type: 'text', text: tokenValue(node, state.entities, language) };
    });
  const nodes = fill(blockNodes(state, block, language));
  if (!kept) return state;
  const texts = { ...state.edits[language], [block.id]: printTemplate(nodes) };
  return { ...state, edits: { ...state.edits, [language]: texts } };
}

/**
 * Makes the change everywhere but in the places left out, named by the `id` of their match; one
 * state, so one Undo.
 */
export function replaceEverywhere(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace,
  leaveOut: ReadonlySet<string> = new Set()
): LandingEditState {
  if (change.kind === 'link') return changeLinks(state, site, change, leaveOut);
  if (change.kind === 'own')
    return replaceOwn(
      state,
      site.blocks,
      change.language,
      change.query,
      change.by,
      (block, index) =>
        leaveOut.has(matchId(block, blockLanguage(state, block, change.language), index))
    );
  let next = state;
  if (leaveOut.size)
    for (const language of new Set([sourceLanguage(state), ...state.languages]))
      for (const block of site.blocks)
        if (blockLanguage(state, block, language) === language)
          next = keepNames(next, block, language, change.key, leaveOut);
  return replaceEntity(next, change.key, change.value, change.forms, change.short);
}

/** Whether anything at all is different from the landing as it came. */
export function landingChanged(state: LandingEditState, site: LandingSite): boolean {
  return (
    changedPages(state, site).size > 0 ||
    site.blocks.some(block => blockChanged(state, block, sourceLanguage(state)))
  );
}
