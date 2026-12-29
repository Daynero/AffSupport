/**
 * What the team gives this space (100), read once for all who ask: the settings, the Studio and
 * the file browser. Kept while the page lives; read again when somebody starts to look, when the
 * page is looked at again, and when the inserts were changed here (`refreshGivenInserts`).
 */

import { useCallback, useSyncExternalStore } from 'react';
import { isR2Space } from '../../api/space-storage';
import { readGivenInserts, type GivenInserts } from '../../api/team-inserts';
import { privateCacheActorEpoch, registerPrivateCache } from '../private-cache-scope';

interface Entry {
  /** undefined: not known yet; null: this space knows nothing of a team's inserts. */
  value: GivenInserts | null | undefined;
  listeners: Set<() => void>;
  reading: Promise<void> | null;
  /** Something changed while it was being read. */
  again: boolean;
}

const entries = new Map<string, Entry>();
registerPrivateCache(() => {
  for (const entry of entries.values()) {
    entry.value = undefined;
    for (const listener of entry.listeners) listener();
  }
});

function entryOf(teamId: string): Entry {
  let entry = entries.get(teamId);
  if (!entry) {
    entry = { value: undefined, listeners: new Set(), reading: null, again: false };
    entries.set(teamId, entry);
  }
  return entry;
}

/** Reads it now; whoever looks is told when it is another one. Never throws: the last one stays. */
export function refreshGivenInserts(teamId: string): Promise<void> {
  const entry = entryOf(teamId);
  if (entry.reading) {
    entry.again = true;
    return entry.reading;
  }
  const epoch = privateCacheActorEpoch();
  entry.reading = readGivenInserts(teamId)
    .then(value => {
      if (epoch !== privateCacheActorEpoch()) return;
      if (JSON.stringify(value) === JSON.stringify(entry.value)) return;
      entry.value = value;
      for (const listener of entry.listeners) listener();
    })
    .catch(() => undefined)
    .then(() => {
      entry.reading = null;
      if (!entry.again) return;
      entry.again = false;
      return refreshGivenInserts(teamId);
    });
  return entry.reading;
}

const onFocus = () => {
  if (document.visibilityState !== 'visible') return;
  for (const [teamId, { listeners }] of entries)
    if (listeners.size) void refreshGivenInserts(teamId);
};

function watch(teamId: string, listener: () => void): () => void {
  const entry = entryOf(teamId);
  if (![...entries.values()].some(({ listeners }) => listeners.size))
    document.addEventListener('visibilitychange', onFocus);
  if (!entry.listeners.size) void refreshGivenInserts(teamId);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (![...entries.values()].some(({ listeners }) => listeners.size))
      document.removeEventListener('visibilitychange', onFocus);
  };
}

/** undefined until it is known; null where there is no such thing (an old server, a Drive space). */
export function useGivenInserts(teamId: string | null): GivenInserts | null | undefined {
  const space = teamId && isR2Space(teamId) ? teamId : null;
  return useSyncExternalStore(
    useCallback(listener => (space ? watch(space, listener) : () => undefined), [space]),
    () => (space ? entryOf(space).value : null)
  );
}
