import { useCallback, useSyncExternalStore } from 'react';
import type { TeamPool } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { TeamApiError } from '../../api/team';
import { teamPoolApi, type TeamPoolClient } from '../../api/team-pool';
import { registerPrivateCache, usePrivateCacheEpoch } from '../private-cache-scope';
import { subscribeSpaceStorageSignals } from '../storage/spaceSignals';

/**
 * The pool of a team as the screen reads it: one request per space and `usage` signal however
 * many places show it, and the answer of an action shown at once. Requests are numbered as they
 * leave, so a late answer never covers a newer one.
 */

interface State {
  view: TeamPool | null;
  failed: boolean;
}

interface Entry {
  state: State;
  client: TeamPoolClient;
  listeners: Set<() => void>;
  unfollow: (() => void) | null;
  /** The number of the last request sent. */
  issued: number;
  /** The number of the request whose answer is on screen. */
  shown: number;
  /** Reads up to here left before an action was answered: a later read replaces them. */
  stale: number;
  reading: boolean;
}

const EMPTY: State = { view: null, failed: false };
const entries = new Map<string, Entry>();
registerPrivateCache(() => entries.clear());

export function clearTeamPoolReads(): void {
  entries.clear();
}

function entryOf(teamId: string, client: TeamPoolClient): Entry {
  let entry = entries.get(teamId);
  if (!entry) {
    entry = {
      state: EMPTY,
      client,
      listeners: new Set(),
      unfollow: null,
      issued: 0,
      shown: 0,
      stale: 0,
      reading: false
    };
    entries.set(teamId, entry);
  }
  entry.client = client;
  return entry;
}

function show(entry: Entry, number: number, state: State): void {
  entry.shown = number;
  entry.state = state;
  for (const notify of entry.listeners) notify();
}

function read(entry: Entry, teamId: string): void {
  const number = ++entry.issued;
  entry.reading = true;
  const settle = (next: () => State) => {
    if (number === entry.issued) entry.reading = false;
    if (number > entry.shown && number > entry.stale) show(entry, number, next());
  };
  entry.client.read(teamId).then(
    view => settle(() => ({ view, failed: false })),
    // The last good view stays on screen; the next signal tries again.
    () => settle(() => ({ view: entry.state.view, failed: true }))
  );
}

async function run(
  entry: Entry,
  teamId: string,
  action: (client: TeamPoolClient) => Promise<TeamPool>
): Promise<TeamPool> {
  const number = ++entry.issued;
  try {
    const view = await action(entry.client);
    const overtaken = number !== entry.issued;
    if (overtaken) entry.stale = entry.issued;
    if (number > entry.shown) show(entry, number, { view, failed: false });
    // Something left after this action did, maybe before it was done: ask once more.
    if (overtaken) read(entry, teamId);
    return view;
  } catch (error) {
    if (error instanceof TeamApiError && error.code === 'POOL_CHANGED') read(entry, teamId);
    throw error;
  }
}

export function useTeamPool(
  teamId: string,
  options: { enabled?: boolean; client?: TeamPoolClient } = {}
): {
  view: TeamPool | null;
  failed: boolean;
  reload: () => void;
  act: (action: (client: TeamPoolClient) => Promise<TeamPool>) => Promise<TeamPool>;
} {
  const client = options.client ?? teamPoolApi;
  const enabled = (options.enabled ?? true) && isR2Space(teamId);
  // After the private cache is cleared, a new subscription starts from nothing.
  const epoch = usePrivateCacheEpoch();

  const subscribe = useCallback(
    (notify: () => void) => {
      void epoch;
      if (!enabled) return () => {};
      const entry = entryOf(teamId, client);
      entry.listeners.add(notify);
      if (!entry.unfollow) {
        entry.unfollow = subscribeSpaceStorageSignals(teamId, signal => {
          if (signal.kind === 'usage') read(entry, teamId);
        });
        if (!entry.reading) read(entry, teamId);
      }
      return () => {
        entry.listeners.delete(notify);
        if (entry.listeners.size > 0) return;
        entry.unfollow?.();
        entry.unfollow = null;
      };
    },
    [client, enabled, epoch, teamId]
  );
  const snapshot = () => (enabled ? (entries.get(teamId)?.state ?? EMPTY) : EMPTY);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  const reload = useCallback(() => {
    if (enabled) read(entryOf(teamId, client), teamId);
  }, [client, enabled, teamId]);
  const act = useCallback(
    (action: (client: TeamPoolClient) => Promise<TeamPool>) =>
      run(entryOf(teamId, client), teamId, action),
    [client, teamId]
  );

  return { ...state, reload, act };
}
