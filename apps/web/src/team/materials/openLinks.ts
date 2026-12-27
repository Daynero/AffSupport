/**
 * Which files have a public link that opens, and which folders hold one — as the server said it
 * last. Every mark and every «Закрити посилання» reads it here, so a tile, its menu and its card
 * cannot disagree.
 *
 * It is a hint for what to offer, never a permission: the server counts again before the question
 * and decides link by link when it closes them. Spaces on Soty storage only.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { SPACE_LINK_ITEMS_MAX, isSpaceUuid } from '@video-compressor/shared';
import { spaceStorageApi } from '../../api/space-storage';
import { registerPrivateCache } from '../private-cache-scope';
import { spaceOnR2 } from '../storage/spaceSignals';

export interface OpenLinks {
  open: number;
  closable: number;
}

const NONE: OpenLinks = { open: 0, closable: 0 };
/** A row that comes back on screen asks again only after this long. */
const FRESH_MS = 60_000;

interface Space {
  known: Map<string, OpenLinks & { at: number }>;
  /** What is on screen, by how many places draw it. */
  watched: Map<string, number>;
  pending: Set<string>;
  reading: boolean;
  /** Rises with every refresh: an answer asked for before it is thrown away. */
  revision: number;
}

let spaces = new Map<string, Space>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of [...listeners]) listener();
}

registerPrivateCache(() => {
  const before = spaces;
  spaces = new Map();
  // What is on screen stays on screen, and is asked for again under the new account or access.
  for (const [teamId, space] of before) {
    if (space.watched.size === 0) continue;
    spaceOf(teamId).watched = space.watched;
    queueMicrotask(() => request(teamId, [...space.watched.keys()]));
  }
  queueMicrotask(notify);
});

function spaceOf(teamId: string): Space {
  let space = spaces.get(teamId);
  if (!space) {
    space = {
      known: new Map(),
      watched: new Map(),
      pending: new Set(),
      reading: false,
      revision: 0
    };
    spaces.set(teamId, space);
  }
  return space;
}

function request(teamId: string, ids: readonly string[]) {
  // One foreign id would have the server refuse everything asked for with it.
  const asked = ids.filter(isSpaceUuid);
  if (asked.length === 0 || !spaceOnR2(teamId)) return;
  const space = spaceOf(teamId);
  for (const id of asked) space.pending.add(id);
  if (space.reading) return;
  space.reading = true;
  // The rows of one screen mount together and are asked for together.
  queueMicrotask(() => void read(teamId, space));
}

async function read(teamId: string, space: Space) {
  while (space.pending.size > 0 && spaces.get(teamId) === space) {
    const batch = [...space.pending].slice(0, SPACE_LINK_ITEMS_MAX);
    for (const id of batch) space.pending.delete(id);
    const asked = space.revision;
    try {
      const rows = await spaceStorageApi.openShareLinks(teamId, batch);
      if (spaces.get(teamId) !== space) break;
      // Closed or issued while this was on its way: the refresh asks for what is on screen itself.
      if (space.revision !== asked) continue;
      const found = new Map(rows.map(row => [row.materialId, row]));
      const at = Date.now();
      let changed = false;
      for (const id of batch) {
        const { open, closable } = found.get(id) ?? NONE;
        const before = space.known.get(id) ?? NONE;
        if (before.open !== open || before.closable !== closable) changed = true;
        space.known.set(id, { open, closable, at });
      }
      if (changed) notify();
    } catch {
      // No mark and no row in the menu; the next look asks again.
    }
  }
  space.reading = false;
}

/** Asks again about everything on screen: a link was issued or closed, or a menu opened. */
export function refreshOpenLinks(teamId: string, { olderThanMs = 0 } = {}): void {
  const space = spaces.get(teamId);
  if (!space) return;
  const due = Date.now() - olderThanMs;
  const ids = [...space.watched.keys()].filter(id => (space.known.get(id)?.at ?? 0) <= due);
  if (olderThanMs === 0) {
    space.revision += 1;
    // What is off screen is asked for when it comes back.
    for (const id of [...space.known.keys()]) if (!space.watched.has(id)) space.known.delete(id);
  }
  request(teamId, ids);
}

export function openLinksOf(teamId: string, id: string): OpenLinks {
  return spaces.get(teamId)?.known.get(id) ?? NONE;
}

/** How many links of this file, or of what the folder holds, this member may close. */
export const closableLinksOf = (teamId: string, id: string): number =>
  openLinksOf(teamId, id).closable;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The same for a selection: draws again when any of it changes. */
export function useOpenLinksOf(teamId: string | undefined, ids: readonly string[]): void {
  // Only what changed for these ids draws again, not every row for every other row's answer.
  const said = () =>
    teamId
      ? ids
          .map(id => {
            const { open, closable } = openLinksOf(teamId, id);
            return `${open}/${closable}`;
          })
          .join(' ')
      : '';
  useSyncExternalStore(subscribe, said, said);
  const key = ids.join(' ');
  useEffect(() => {
    if (!teamId || !key || !spaceOnR2(teamId)) return;
    const watched = key.split(' ');
    const { watched: counts, known } = spaceOf(teamId);
    for (const id of watched) counts.set(id, (counts.get(id) ?? 0) + 1);
    const due = Date.now() - FRESH_MS;
    request(
      teamId,
      watched.filter(id => (known.get(id)?.at ?? 0) <= due)
    );
    return () => {
      for (const id of watched) {
        const left = (counts.get(id) ?? 1) - 1;
        if (left > 0) counts.set(id, left);
        else counts.delete(id);
      }
    };
  }, [teamId, key]);
}

/** What is known of one file or folder, asked for while it is on screen. */
export function useOpenLinks(teamId: string, id: string): OpenLinks {
  useOpenLinksOf(teamId, [id]);
  return openLinksOf(teamId, id);
}
