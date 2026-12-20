/**
 * What the search of a finished video found, kept on this device (088).
 *
 * The search is the paid step and the slow one: about a minute of the app's reading, then the
 * shots asked about. Its answer belongs to a content of a video, so the same person asking again
 * about the same content — «Decline» and «Make» once more in the catalogs, another project on the
 * same video in the Studio — is answered from here: no reading, no request, nothing to pay, and
 * the button says so by showing no price.
 *
 * The memory is this browser's and may be gone or stale; the server keeps the paid answer too.
 * So nothing here is trusted with money: a button that showed no price sends the price 0 with
 * the press, and a search that then has to ask the server is stopped before it is charged
 * (`price_changed` in `version.ts`, the moved price in `useFinding`).
 */

import { useSyncExternalStore } from 'react';
import {
  parseFoundInserts,
  REINSERT_PROMPT_VERSION,
  type FoundInserts
} from '@video-compressor/shared';
import { privateCacheActor } from '../../team/private-cache-scope';

const KEY = 'soty.reinsert.found.v1';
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

let entries: Entry[] | null = null;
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

/** A search of the video is kept here: the button shows no price until a press says otherwise. */
export function foundKnown(teamId: string, videoId: string): boolean {
  const actor = privateCacheActor();
  return actor !== null && load().some(item => same(item, actor, teamId, videoId));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** `foundKnown`, read again whenever the memory changes. */
export function useFoundKnown(): (teamId: string, videoId: string) => boolean {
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
  version += 1;
  for (const listener of listeners) listener();
}
