/**
 * One answer of the server about a space, read once for all who look at it. It is kept while the
 * page lives, and read again when somebody begins to look, when the page is looked at again, and
 * when it is told to (`refresh`). An answer that cannot be read leaves the last one as it was.
 */

import { useCallback, useSyncExternalStore } from 'react';
import {
  privateCacheActorEpoch,
  registerActorCache,
  registerPrivateCache
} from '../private-cache-scope';

export interface SpaceAnswer<T> {
  /** undefined: not known yet; null: the server knows no such thing. */
  value: T | null | undefined;
  /** Why the last reading brought nothing; null once one did. */
  error: unknown;
}

interface Entry<T> {
  answer: SpaceAnswer<T>;
  listeners: Set<() => void>;
  reading: Promise<void> | null;
  /** Something changed while it was being read. */
  again: boolean;
}

const UNKNOWN: SpaceAnswer<never> = { value: undefined, error: null };
const NOBODY: SpaceAnswer<never> = { value: null, error: null };

export function createSpaceStore<T>(read: (teamId: string) => Promise<T | null>) {
  const entries = new Map<string, Entry<T>>();
  const entryOf = (teamId: string): Entry<T> => {
    let entry = entries.get(teamId);
    if (!entry) {
      entry = { answer: UNKNOWN, listeners: new Set(), reading: null, again: false };
      entries.set(teamId, entry);
    }
    return entry;
  };
  const put = (entry: Entry<T>, answer: SpaceAnswer<T>) => {
    entry.answer = answer;
    for (const listener of entry.listeners) listener();
  };
  // Another person's answers go at once. For the same person with other rights the last answer stays
  // until the new one is in: a screen that stands on it does not blink. This comes while the provider
  // renders, so whoever looks is told after it.
  registerActorCache(() => {
    for (const entry of entries.values()) entry.answer = UNKNOWN;
  });
  registerPrivateCache(() =>
    queueMicrotask(() => {
      for (const [teamId, { listeners }] of entries) {
        if (!listeners.size) continue;
        for (const listener of listeners) listener();
        void refresh(teamId);
      }
    })
  );

  /** Reads it now; whoever looks is told when it is another one. Never throws. */
  function refresh(teamId: string): Promise<void> {
    const entry = entryOf(teamId);
    if (entry.reading) {
      entry.again = true;
      return entry.reading;
    }
    const epoch = privateCacheActorEpoch();
    entry.reading = read(teamId)
      .then(
        value => {
          if (epoch !== privateCacheActorEpoch()) return;
          const same = JSON.stringify(value) === JSON.stringify(entry.answer.value);
          if (same && !entry.answer.error) return;
          put(entry, { value: same ? entry.answer.value : value, error: null });
        },
        error => {
          if (epoch === privateCacheActorEpoch()) put(entry, { ...entry.answer, error });
        }
      )
      .then(() => {
        entry.reading = null;
        if (!entry.again) return;
        entry.again = false;
        return refresh(teamId);
      });
    return entry.reading;
  }

  const looked = () => [...entries.values()].some(({ listeners }) => listeners.size);
  const onFocus = () => {
    if (document.visibilityState !== 'visible') return;
    for (const [teamId, { listeners }] of entries) if (listeners.size) void refresh(teamId);
  };
  const watch = (teamId: string, listener: () => void) => {
    const entry = entryOf(teamId);
    if (!looked()) document.addEventListener('visibilitychange', onFocus);
    if (!entry.listeners.size) void refresh(teamId);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (!looked()) document.removeEventListener('visibilitychange', onFocus);
    };
  };

  return {
    refresh,
    /** What a change answered with; a reading that began before it is made again. */
    accept(teamId: string, value: T) {
      const entry = entryOf(teamId);
      put(entry, { value, error: null });
      if (entry.reading) entry.again = true;
    },
    /** What is known now, for work that no component does. */
    peek: (teamId: string) => entryOf(teamId).answer.value,
    /** `null` for a space that is not asked about. */
    use: (teamId: string | null): SpaceAnswer<T> =>
      useSyncExternalStore(
        useCallback(listener => (teamId ? watch(teamId, listener) : () => undefined), [teamId]),
        () => (teamId ? entryOf(teamId).answer : NOBODY)
      )
  };
}
