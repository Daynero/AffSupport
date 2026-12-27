import { useEffect, useSyncExternalStore } from 'react';
import type { LaunchSummary } from '@video-compressor/shared';
import { launchApi } from '../../api/team';
import { buildTeamRoute, emptyTeamRouteQuery, LANDING_TOOL, parseTeamRoute } from '../routes';

/*
 * Launches named in a task's brief (owner, 2026-12-05): «посилання на запуски закинути в
 * завдання… має сприйматись як клікабельна кнопка… назва оферу запуску і рк».
 *
 * The brief stays plain text with the launch's address in it, so the server, the app and any
 * copy of the text (a chat, another task) keep a working link; only this site draws the address
 * of a launch of the same space as a chip with its offer and ad account.
 */

const HEX = '[0-9a-f]';
const UUID = [8, 4, 4, 4, 12].map(size => `${HEX}{${size}}`).join('-');
const PARAM = '[A-Za-z0-9_%.~-]+=[A-Za-z0-9_%.~-]*';
/** The address «Скопіювати посилання на запуски» gives, from any of the site's hosts. */
const LAUNCH_URL = new RegExp(
  `https?://[^\\s/?#]+/team/(${UUID})/launches\\?(?:${PARAM}&)*launch=(${UUID})(?:&${PARAM})*`,
  'giu'
);

export interface TaskLaunchLink {
  launchId: string;
  /** The address as written in the brief; it is what the brief keeps. */
  url: string;
}
/** An address that is not this space's launch and is too long to read as text. */
export interface TaskExternalLink {
  external: string;
}
/**
 * A file, a folder, a Studio project (089) or a catalog (091) of this space, named by its address.
 * `parent` is what the name is looked up by: the folder a file stands in, the tool a project was
 * made with.
 */
export type TaskThingKind = 'item' | 'folder' | 'project' | 'catalog';
export interface TaskThingLink {
  thing: TaskThingKind;
  id: string;
  parent: string | null;
  url: string;
}
export type TaskNotePart = string | TaskLaunchLink | TaskExternalLink | TaskThingLink;

/** Addresses up to this long stay words in the brief. */
export const EXTERNAL_LINK_MIN = 60;
const ANY_URL = /https?:\/\/[^\s]+/giu;
const TRAILING = /[.,;:!?)»"']+$/u;

export const isLaunchLink = (part: TaskNotePart): part is TaskLaunchLink =>
  typeof part === 'object' && 'launchId' in part;
export const isExternalLink = (part: TaskNotePart): part is TaskExternalLink =>
  typeof part === 'object' && 'external' in part;
export const isThingLink = (part: TaskNotePart): part is TaskThingLink =>
  typeof part === 'object' && 'thing' in part;
/** What a part of the brief spells, as it is kept. */
export const partText = (part: TaskNotePart): string =>
  typeof part === 'string'
    ? part
    : isLaunchLink(part) || isThingLink(part)
      ? part.url
      : part.external;

/**
 * What an address of this space points at, read by the site's own route parser: a file, a
 * folder of the explorer, a project of the Studio, a catalog in the manager. Anything else is not
 * a thing.
 */
export function thingOfUrl(url: string, teamId: string): TaskThingLink | null {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  const route = parseTeamRoute(`${address.pathname}${address.search}`);
  if (route?.kind !== 'space' || route.spaceId.toLowerCase() !== teamId.toLowerCase()) return null;
  const query = route.query;
  if (route.section === 'explorer') {
    // `catalogManagerRoute`: the manager opened at one catalog.
    const catalog = query.updater ? address.searchParams.get('catalog')?.trim() : null;
    if (catalog) return { thing: 'catalog', id: catalog, parent: null, url };
    // A view of the explorer (a search, the trash, a dialog) is not one thing.
    if (
      query.q ||
      query.trash ||
      query.settings ||
      query.updater ||
      query.history ||
      query.palette ||
      query.process ||
      query.storage
    )
      return null;
    if (query.itemId) return { thing: 'item', id: query.itemId, parent: query.folderId, url };
    if (query.folderId) return { thing: 'folder', id: query.folderId, parent: null, url };
    return null;
  }
  // A montage only: a landing is kept on one computer, and nobody else could be told its name.
  if (
    route.section === 'studio' &&
    query.studioTool &&
    query.studioTool !== LANDING_TOOL &&
    query.studioProject
  )
    return { thing: 'project', id: query.studioProject, parent: query.studioTool, url };
  return null;
}

/** Where a thing opens on this site: its address without the host. */
export function thingPath(link: TaskThingLink): string {
  try {
    const address = new URL(link.url);
    return `${address.pathname}${address.search}`;
  } catch {
    return link.url;
  }
}

/** Plain text between launches: the things of this space and the long addresses in it are links. */
function pushText(parts: TaskNotePart[], text: string, teamId: string) {
  let last = 0;
  for (const match of text.matchAll(ANY_URL)) {
    const url = match[0].replace(TRAILING, '');
    const thing = thingOfUrl(url, teamId);
    if (!thing && url.length <= EXTERNAL_LINK_MIN) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(thing ?? { external: url });
    last = match.index + url.length;
  }
  if (last < text.length) parts.push(text.slice(last));
}

/**
 * The brief as text, the launches of this space named in it, and the long addresses, in order.
 * A launch of this space wins over the address it is written as.
 */
export function parseTaskNote(text: string, teamId: string): TaskNotePart[] {
  const parts: TaskNotePart[] = [];
  let last = 0;
  for (const match of text.matchAll(LAUNCH_URL)) {
    // Another space's launch stays its address: its name is not this space's to read.
    if (match[1]!.toLowerCase() !== teamId.toLowerCase()) continue;
    if (match.index > last) pushText(parts, text.slice(last, match.index), teamId);
    parts.push({ launchId: match[2]!.toLowerCase(), url: match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) pushText(parts, text.slice(last), teamId);
  return parts;
}

/** «example.com/path?utm=…»: the domain and the start of the rest, about thirty characters. */
export function externalChipLabel(url: string, limit = 30): string {
  const rest = /^https?:\/\/(?:www\.)?(.*)$/iu.exec(url)?.[1] ?? url;
  const chars = [...rest];
  return chars.length <= limit ? rest : `${chars.slice(0, limit - 1).join('')}…`;
}

/** Puts text on the clipboard; `false` when the browser will not let the page. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Where a launch opens on this site; the launch itself picks its settings or its result. */
export function launchPath(teamId: string, launchId: string): string {
  return buildTeamRoute({
    spaceId: teamId,
    section: 'launches',
    query: { ...emptyTeamRouteQuery(), launchId }
  });
}

export function launchUrl(teamId: string, launchId: string): string {
  return new URL(launchPath(teamId, launchId), window.location.origin).href;
}

// Names ---------------------------------------------------------------------------------------

export type LaunchChipName = { offer: string; social: string; alias: string } | 'missing';

const names = new Map<string, LaunchChipName>();
const asked = new Set<string>();
const queue = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let version = 0;
let flushing: ReturnType<typeof setTimeout> | null = null;

const key = (teamId: string, launchId: string) => `${teamId}:${launchId}`;
const notify = () => {
  version += 1;
  for (const listener of listeners) listener();
};

/** What a list of launches already says, so a task made from it names them at once. */
export function rememberLaunchChipNames(
  teamId: string,
  launches: readonly Pick<LaunchSummary, 'id' | 'offer' | 'social' | 'creativeAlias'>[]
): void {
  for (const launch of launches)
    names.set(key(teamId, launch.id), {
      offer: launch.offer,
      social: launch.social,
      alias: launch.creativeAlias
    });
  notify();
}

/**
 * Every brief on a board asks at once; the names are read for all of them together, a hundred
 * launches a call, not one call per card.
 */
async function flush() {
  flushing = null;
  const work = [...queue];
  queue.clear();
  for (const [teamId, ids] of work) {
    const all = [...ids];
    for (let start = 0; start < all.length; start += 100) {
      const chunk = all.slice(start, start + 100);
      try {
        const { items } = await launchApi.list(teamId, { ids: chunk }, 100);
        const found = new Set<string>();
        for (const item of items) {
          found.add(item.id);
          names.set(key(teamId, item.id), {
            offer: item.offer,
            social: item.social,
            alias: item.creativeAlias
          });
        }
        // Deleted, or not this person's to see: the chip says so instead of a name.
        for (const id of chunk) if (!found.has(id)) names.set(key(teamId, id), 'missing');
      } catch {
        // Not read now: the chip keeps its plain word, and a later brief may ask again.
        for (const id of chunk) asked.delete(key(teamId, id));
      }
      notify();
    }
  }
}

function ask(teamId: string, launchIds: readonly string[]) {
  for (const id of launchIds) {
    const k = key(teamId, id);
    if (names.has(k) || asked.has(k)) continue;
    asked.add(k);
    const wanted = queue.get(teamId) ?? new Set<string>();
    wanted.add(id);
    queue.set(teamId, wanted);
  }
  if (queue.size && !flushing) flushing = setTimeout(() => void flush(), 0);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The names of the launches a brief names; `undefined` while they are being read. */
export function useLaunchChipNames(
  teamId: string,
  launchIds: readonly string[]
): (launchId: string) => LaunchChipName | undefined {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );
  const wanted = launchIds.join(',');
  useEffect(() => {
    if (wanted) ask(teamId, wanted.split(','));
  }, [teamId, wanted]);
  return launchId => names.get(key(teamId, launchId));
}

/** «ProCaps TR · g4-569»: the offer and the ad account, as the launch's card names it. */
export function launchChipLabel(name: LaunchChipName | undefined, fallback: string): string {
  if (!name || name === 'missing') return fallback;
  const words = [name.offer, name.social].map(word => word.trim()).filter(Boolean);
  return words.length ? words.join(' · ') : name.alias.trim() || fallback;
}

/** For tests: forget every name read. */
export function forgetLaunchChipNames(): void {
  names.clear();
  asked.clear();
  queue.clear();
  notify();
}
