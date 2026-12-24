/**
 * What the search of a finished video found, kept on this device (088).
 *
 * The search is the paid step and the slow one: about a minute of the app's reading, then the
 * shots asked about. Its answer belongs to a content of a video, so the same person asking again
 * about the same content — «Decline» and «Make» once more in the catalogs, another project on the
 * same video in the Studio — is answered from here: no reading, no request, nothing to pay, and
 * the button says so by showing no price.
 *
 * A search may also be paid for and not end: the answer came, and then the disk was full or the
 * app was closed. That is kept as well, the moment the answer is there: the next press reads the
 * video again and is given the same answer for nothing, so its button shows no price either.
 *
 * The memory is this browser's and may be gone or stale; the server keeps the paid answer too.
 * So nothing here is trusted with money: a button that showed no price sends the price 0 with
 * the press, and the server refuses what was not paid for before it charges anything
 * (`agreedJob` in `find.ts`); the button then shows the price.
 */

import { useSyncExternalStore } from 'react';
import {
  parseFoundInserts,
  REINSERT_PROMPT_VERSION,
  type FoundInserts
} from '@video-compressor/shared';
import { privateCacheActor } from '../../team/private-cache-scope';

const KEY = 'soty.reinsert.found.v1';
const PAID_KEY = 'soty.reinsert.paid.v1';
/** The paid answers remembered: a line each, so more of them than of the searches. */
export const PAID_MEMORY_MAX = 100;
/** The videos remembered; the one asked about longest ago goes first. */
export const FOUND_MEMORY_MAX = 12;
/** A search with more written down than this is not kept: the storage is shared with the app. */
export const FOUND_MEMORY_MAX_CHARS = 200_000;

interface Entry {
  actor: string;
  team: string;
  video: string;
  content: string;
  prompt: number | string;
  at: number;
  found: FoundInserts;
}

/** A search whose answer was paid for: [person, space, video, content, prompt]. */
type Paid = readonly [string, string, string, string, string];

let entries: Entry[] | null = null;
let paid: Paid[] | null = null;
let version = 0;
const listeners = new Set<() => void>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseEntry(value: unknown): Entry | null {
  if (!isRecord(value)) return null;
  const { actor, team, video, content, prompt, at } = value;
  const found = parseFoundInserts(value.found);
  if (
    typeof actor !== 'string' ||
    typeof team !== 'string' ||
    typeof video !== 'string' ||
    typeof content !== 'string' ||
    (typeof prompt !== 'number' && typeof prompt !== 'string') ||
    typeof at !== 'number' ||
    !found
  )
    return null;
  return { actor, team, video, content, prompt, at, found };
}

function load(): Entry[] {
  if (entries) return entries;
  entries = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(raw))
      for (const item of raw) {
        const entry = parseEntry(item);
        if (entry && entry.prompt === REINSERT_PROMPT_VERSION) entries.push(entry);
      }
  } catch {
    /* no storage, or not ours: nothing is remembered */
  }
  return entries;
}

function store(next: Entry[]): void {
  entries = next;
  version += 1;
  try {
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    /* no storage, or it is full: the memory lasts as long as the page */
  }
  for (const listener of listeners) listener();
}

function loadPaid(): Paid[] {
  if (paid) return paid;
  paid = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PAID_KEY) ?? '[]');
    if (Array.isArray(raw))
      paid = raw.filter(
        (row): row is Paid =>
          Array.isArray(row) &&
          row.length === 5 &&
          row.every(part => typeof part === 'string') &&
          row[4] === String(REINSERT_PROMPT_VERSION)
      );
  } catch {
    /* no storage, or not ours: nothing is remembered */
  }
  return paid;
}

function storePaid(next: Paid[]): void {
  paid = next.slice(-PAID_MEMORY_MAX);
  version += 1;
  try {
    if (paid.length) localStorage.setItem(PAID_KEY, JSON.stringify(paid));
    else localStorage.removeItem(PAID_KEY);
  } catch {
    /* no storage: the memory lasts as long as the page */
  }
  for (const listener of listeners) listener();
}

const paidFor = (row: Paid, actor: string, teamId: string, videoId: string) =>
  row[0] === actor && row[1] === teamId && row[2] === videoId;

/** The shots of this content were answered: asking about them again costs nothing. */
export function rememberPaid(teamId: string, videoId: string, contentId: string): void {
  const actor = privateCacheActor();
  if (!actor) return;
  const rest = loadPaid().filter(row => !paidFor(row, actor, teamId, videoId));
  storePaid([...rest, [actor, teamId, videoId, contentId, String(REINSERT_PROMPT_VERSION)]]);
}

/** What is kept as paid for of the video is not true: of another content, or the server says so. */
export function forgetPaid(teamId: string, videoId: string, exceptContentId?: string): void {
  const actor = privateCacheActor();
  if (!actor) return;
  const rest = loadPaid().filter(
    row => !paidFor(row, actor, teamId, videoId) || row[3] === exceptContentId
  );
  if (rest.length !== loadPaid().length) storePaid(rest);
}

const same = (entry: Entry, actor: string, teamId: string, videoId: string) =>
  entry.actor === actor && entry.team === teamId && entry.video === videoId;

/** The search of this content of the video, if this person made it on this device. */
export function recalledFound(
  teamId: string,
  videoId: string,
  contentId: string
): FoundInserts | null {
  const actor = privateCacheActor();
  if (!actor) return null;
  const entry = load().find(item => same(item, actor, teamId, videoId));
  return entry && entry.content === contentId ? entry.found : null;
}

/** A search that ended is kept; what was kept of another content of the video is dropped. */
export function rememberFound(
  teamId: string,
  videoId: string,
  contentId: string,
  found: FoundInserts
): void {
  const actor = privateCacheActor();
  if (!actor) return;
  const rest = load().filter(item => !same(item, actor, teamId, videoId));
  if (JSON.stringify(found).length > FOUND_MEMORY_MAX_CHARS) {
    if (rest.length !== load().length) store(rest);
    return;
  }
  const entry: Entry = {
    actor,
    team: teamId,
    video: videoId,
    content: contentId,
    prompt: REINSERT_PROMPT_VERSION,
    at: Date.now(),
    found
  };
  store([...rest, entry].sort((a, b) => a.at - b.at).slice(-FOUND_MEMORY_MAX));
}

/** The video has another content now (it was replaced), or its search is no longer true. */
export function forgetFound(teamId: string, videoId: string): void {
  const actor = privateCacheActor();
  if (!actor) return;
  const rest = load().filter(item => !same(item, actor, teamId, videoId));
  if (rest.length !== load().length) store(rest);
}

/**
 * A search of the video is kept here, or its answer was paid for: the button shows no price.
 * It is so of one content: a video that was replaced costs again. A caller that knows the
 * content gives it, or null when it cannot be told (then nothing is known); one that does not
 * leaves it out, and `findInserts` looks at the content before anything is read.
 */
export function foundKnown(teamId: string, videoId: string, contentId?: string | null): boolean {
  const actor = privateCacheActor();
  const holds = (content: string) => contentId === undefined || content === contentId;
  return (
    actor !== null &&
    (load().some(item => same(item, actor, teamId, videoId) && holds(item.content)) ||
      loadPaid().some(row => paidFor(row, actor, teamId, videoId) && holds(row[3])))
  );
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** `foundKnown`, read again whenever the memory changes. */
export function useFoundKnown(): typeof foundKnown {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );
  return foundKnown;
}

/** Tests: the memory is read from the storage again. */
export function resetFoundMemory(): void {
  entries = null;
  paid = null;
  version += 1;
  for (const listener of listeners) listener();
}
