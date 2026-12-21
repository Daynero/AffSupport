import { useSyncExternalStore } from 'react';

/**
 * Rows an action has been confirmed for and the server has not yet answered (090, FR-023): a
 * delete of several waits seconds for its receipt, and the rows must say so at once rather than
 * stand as they were. They wear the same quiet «Working» mark a queued file wears (`QueueMark`).
 */
let working: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(next: ReadonlySet<string>) {
  working = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markRowsWorking(ids: readonly string[]) {
  if (ids.length === 0) return;
  publish(new Set([...working, ...ids]));
}

export function releaseRowsWorking(ids: readonly string[]) {
  if (!ids.some(id => working.has(id))) return;
  const next = new Set(working);
  for (const id of ids) next.delete(id);
  publish(next);
}

/** Drops what is no longer on screen: a deleted row has left the page and needs no mark. */
export function pruneRowsWorking(present: ReadonlySet<string>) {
  const stale = [...working].filter(id => !present.has(id));
  if (stale.length) releaseRowsWorking(stale);
}

export function useRowWorking(id: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => working.has(id),
    () => false
  );
}
