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
  /** Of the listeners, those that wait only for an ask or its answer (`quiet`). */
  quiet: Set<() => void>;
  unfollow: (() => void) | null;
  /** The number of the last request sent. */
  issued: number;
  /** The number of the request whose answer is on screen. */
  shown: number;
  /** Reads up to here left before an action was answered: a later read replaces them. */
  stale: number;
  /** The number of the read under way, 0 when there is none. */
  reading: number;
  /** When a signal was last followed, and the read put off since then. */
  followed: number;
  later: number;
}

/** An upload of a hundred files says so a hundred times: the pool is read once in this while. */
const FOLLOW_MS = 2_000;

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
      quiet: new Set(),
      unfollow: null,
      issued: 0,
      shown: 0,
      stale: 0,
      reading: 0,
      followed: -Infinity,
      later: 0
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
  entry.reading = number;
  const settle = (next: () => State) => {
    if (entry.reading === number) entry.reading = 0;
    if (number > entry.shown && number > entry.stale) show(entry, number, next());
  };
  entry.client.read(teamId).then(
    view => settle(() => ({ view, failed: false })),
    // The last good view stays on screen; the next signal tries again.
    () => settle(() => ({ view: entry.state.view, failed: true }))
  );
}

/** Whether a signal concerns anybody: a mark in the header waits only for asks and answers. */
function awaited({ listeners, quiet, state: { view } }: Entry): boolean {
  if (listeners.size > quiet.size) return true;
  if (!view?.pool) return false;
  return view.scope === 'pool' || view.wantsGb > 0 || view.wantsSeats > 0;
}

/** The first signal is read at once, those that crowd behind it together. */
function follow(entry: Entry, teamId: string): void {
  if (entry.later || !awaited(entry)) return;
  const now = () => {
    entry.later = 0;
    entry.followed = Date.now();
    read(entry, teamId);
  };
  const wait = entry.followed + FOLLOW_MS - Date.now();
  if (wait > 0) entry.later = window.setTimeout(now, wait);
  else now();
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
    // Whatever the refusal, it was made of numbers newer than these.
    if (error instanceof TeamApiError) read(entry, teamId);
    throw error;
  }
}

export function useTeamPool(
  teamId: string,
  options: {
    enabled?: boolean;
    client?: TeamPoolClient;
    /** Follows the pool only while something is asked for, or can be asked of the reader. */
    quiet?: boolean;
  } = {}
): {
  view: TeamPool | null;
  failed: boolean;
  reload: () => void;
  act: (action: (client: TeamPoolClient) => Promise<TeamPool>) => Promise<TeamPool>;
} {
  const client = options.client ?? teamPoolApi;
  const enabled = (options.enabled ?? true) && isR2Space(teamId);
  const quiet = options.quiet ?? false;
  // After the private cache is cleared, a new subscription starts from nothing.
  const epoch = usePrivateCacheEpoch();

  const subscribe = useCallback(
    (notify: () => void) => {
      void epoch;
      if (!enabled) return () => {};
      const entry = entryOf(teamId, client);
      entry.listeners.add(notify);
      if (quiet) entry.quiet.add(notify);
      if (!entry.unfollow) {
        entry.unfollow = subscribeSpaceStorageSignals(teamId, signal => {
          if (signal.kind === 'usage') follow(entry, teamId);
        });
        if (!entry.reading) read(entry, teamId);
      } else if (!quiet && entry.listeners.size === entry.quiet.size + 1 && !entry.reading) {
        // Until now only the header listened, and it let the signals by.
        read(entry, teamId);
      }
      return () => {
        entry.listeners.delete(notify);
        entry.quiet.delete(notify);
        if (entry.listeners.size > 0) return;
        entry.unfollow?.();
        entry.unfollow = null;
        window.clearTimeout(entry.later);
        entry.later = 0;
      };
    },
    [client, enabled, epoch, quiet, teamId]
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
