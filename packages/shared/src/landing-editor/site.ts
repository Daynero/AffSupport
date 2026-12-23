import {
  blockChanged,
  blockLanguage,
  blockNodes,
  blockText,
  changeMedia,
  replaceEntity,
  sourceLanguage
} from './edits.js';
import { countOwn, replaceOwn } from './own.js';
import { printTemplate, tokenValue, type LandingNode } from './template.js';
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
export function pageTrail(site: LandingSite, page: string): string[] {
  const first = site.pages[0]?.path;
  if (first === undefined || first === page) return [page];
  const cameFrom = new Map<string, string>();
  const queue = [first];
  for (let at = queue.shift(); at !== undefined; at = queue.shift())
    for (const link of site.links) {
      if (link.page !== at || !link.to || link.to === first || cameFrom.has(link.to)) continue;
      cameFrom.set(link.to, at);
      queue.push(link.to);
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

function idsOn(site: LandingSite, page: string): Set<string> {
  return new Set([
    ...site.blocks.filter(block => block.page === page).map(block => block.id),
    ...site.media.filter(media => onPage(media, page)).map(media => media.id),
    ...site.links.filter(link => link.page === page).map(link => link.id)
  ]);
}

/** Pages with something of their own to reset. Names and prices are the whole landing's. */
export function changedPages(state: LandingEditState, site: LandingSite): Set<string> {
  const ids = new Set([
    ...Object.values(state.edits).flatMap(texts => Object.keys(texts)),
    ...Object.keys(state.media),
    ...Object.keys(state.links)
  ]);
  const pages = new Set<string>();
  for (const one of [...site.blocks, ...site.links]) if (ids.has(one.id)) pages.add(one.page);
  for (const one of site.media)
    if (ids.has(one.id)) for (const page of [one.page, ...(one.pages ?? [])]) pages.add(page);
  return pages;
}

/** The page's own texts, files, sizes and addresses go back; names and prices stay as they are. */
export function resetPage(
  state: LandingEditState,
  site: LandingSite,
  page: string
): LandingEditState {
  const ids = idsOn(site, page);
  const edits = Object.fromEntries(
    Object.entries(state.edits)
      .map(([language, texts]) => [language, without(texts, ids)] as const)
      .filter(([, texts]) => Object.keys(texts).length)
  );
  return { ...state, edits, media: without(state.media, ids), links: without(state.links, ids) };
}

/** Everything a person changed goes back, names and prices too. Translations were paid for: kept. */
export function resetLanding(state: LandingEditState): LandingEditState {
  let next: LandingEditState = { ...state, edits: {}, media: {}, links: {} };
  for (const key of LANDING_ENTITY_KEYS) {
    const { found } = next.entities[key];
    if (found) next = replaceEntity(next, key, found);
  }
  return next;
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

/** `null`, or the address it came with, takes the change back. */
export function changeLink(
  state: LandingEditState,
  link: LandingLink,
  href: string | null
): LandingEditState {
  const next = href === null ? link.href : landingHref(href);
  if (next === null || next === linkHref(state, link)) return state;
  const others = without(state.links, new Set([link.id]));
  return { ...state, links: next === link.href ? others : { ...others, [link.id]: next } };
}

/** The other places of the same file, which a new file may go to as well. */
export function sameMedia(media: readonly LandingMedia[], id: string): LandingMedia[] {
  const one = media.find(item => item.id === id);
  if (!one?.file || one.sprite) return [];
  return media.filter(
    item =>
      item.id !== id &&
      item.file === one.file &&
      !item.sprite &&
      (item.kind === 'video') === (one.kind === 'video')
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
  | { kind: 'link'; from: string; to: string };

export interface LandingMatch {
  /** A block or a link. */
  id: string;
  page: string;
  count: number;
  before: string;
  after: string;
}

const entityOf = (name: string) => (name === 'short' ? 'person' : name);

function countTokens(nodes: readonly LandingNode[], key: LandingEntityKey): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === 'token' && entityOf(node.name) === key) count += 1;
    if (node.type === 'mark') count += countTokens(node.children, key);
  }
  return count;
}

function everywhere(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace
): LandingEditState {
  if (change.kind === 'own')
    return replaceOwn(state, site.blocks, change.language, change.query, change.by);
  if (change.kind === 'entity')
    return replaceEntity(state, change.key, change.value, change.forms, change.short);
  let next = state;
  for (const link of site.links)
    if (link.via !== 'frame' && linkHref(state, link) === change.from)
      next = changeLink(next, link, change.to);
  return next;
}

/** Every place the change would touch, in the order of the pages. */
export function findMatches(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace
): LandingMatch[] {
  const next = everywhere(state, site, change);
  const matches: LandingMatch[] = [];
  if (change.kind === 'link') {
    for (const link of site.links)
      if (link.via !== 'frame' && linkHref(state, link) === change.from)
        matches.push({
          id: link.id,
          page: link.page,
          count: 1,
          before: change.from,
          after: linkHref(next, link)
        });
  } else
    for (const block of site.blocks) {
      const count =
        change.kind === 'own'
          ? countOwn(state, [block], change.language, change.query)
          : countTokens(blockNodes(state, block, change.language), change.key);
      if (!count) continue;
      matches.push({
        id: block.id,
        page: block.page,
        count,
        before: blockText(state, block, change.language),
        after: blockText(next, block, change.language)
      });
    }
  const order = new Map(site.pages.map((page, index) => [page.path, index]));
  return matches.sort((a, b) => (order.get(a.page) ?? 0) - (order.get(b.page) ?? 0));
}

/** Writes the name into the block as plain words, so another name for the landing passes it by. */
function keepName(
  state: LandingEditState,
  block: LandingBlock,
  language: string,
  key: LandingEntityKey
): LandingEditState {
  const nodes = blockNodes(state, block, language);
  if (!countTokens(nodes, key)) return state;
  const words = blockLanguage(state, block, language);
  const fill = (list: readonly LandingNode[]): LandingNode[] =>
    list.map(node => {
      if (node.type === 'token' && entityOf(node.name) === key)
        return { type: 'text', text: tokenValue(node, state.entities, words) };
      return node.type === 'mark' ? { ...node, children: fill(node.children) } : node;
    });
  const texts = { ...state.edits[language], [block.id]: printTemplate(fill(nodes)) };
  return { ...state, edits: { ...state.edits, [language]: texts } };
}

/** Makes the change everywhere but in the places left out; one state, so one Undo. */
export function replaceEverywhere(
  state: LandingEditState,
  site: LandingSite,
  change: LandingReplace,
  leaveOut: ReadonlySet<string> = new Set()
): LandingEditState {
  if (!leaveOut.size) return everywhere(state, site, change);
  if (change.kind !== 'entity')
    return everywhere(
      state,
      {
        ...site,
        blocks: site.blocks.filter(block => !leaveOut.has(block.id)),
        links: site.links.filter(link => !leaveOut.has(link.id))
      },
      change
    );
  const source = sourceLanguage(state);
  let next = state;
  for (const block of site.blocks) {
    if (!leaveOut.has(block.id)) continue;
    for (const language of new Set([source, ...state.languages]))
      // A block not translated yet follows the original, which is kept already.
      if (language === source || blockLanguage(state, block, language) === language)
        next = keepName(next, block, language, change.key);
  }
  return everywhere(next, site, change);
}

/** Whether anything at all is different from the landing as it came. */
export function landingChanged(state: LandingEditState, site: LandingSite): boolean {
  return (
    changedPages(state, site).size > 0 ||
    site.blocks.some(block => blockChanged(state, block, sourceLanguage(state)))
  );
}
