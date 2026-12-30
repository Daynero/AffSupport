/**
 * What the re-stitch tab last read for a space, kept for the visit (owner 2026-12-07).
 *
 * The tab used to start from Soty's out-of-the-box answer — standard pictures, forty to fifty
 * minutes, no folders — and replace it with the space's own two seconds later, every time it was
 * opened. A default drawn as if it were the space's setting is a false statement, however brief.
 * So the tab draws nothing it has not read: the first visit waits on a skeleton, and every visit
 * after it starts from what was read last and refreshes underneath. Opening the settings starts
 * the read (`prefetchRestitchSettings`), so even the first visit usually finds it done.
 *
 * Held in memory only, per signed-in person and per client, and dropped with every other private
 * cache on sign-out (`registerPrivateCache`).
 */

import type { RestitchSourcesListing, TeamRestitchDefaults } from '@video-compressor/shared';
import { privateCacheEpoch, registerPrivateCache } from '../../private-cache-scope';
import { hasRestitchLevels } from '../../restitch/restitchPools';
import type { RestitchDefaultsClient } from '../RestitchDefaultsSection';

export interface RestitchSettingsSnapshot {
  /** The row this person edits: the space's, or their own when they do not inherit. */
  found: TeamRestitchDefaults | null;
  /** A member who follows the owner's settings (always true for the owner). */
  inherits: boolean;
  pools: RestitchSourcesListing | null;
}

type ReadRow = (teamId: string) => Promise<TeamRestitchDefaults | null>;

// Kept per client object, so two clients (two shells, two tests) never answer for each other.
let snapshots = new WeakMap<object, Map<string, RestitchSettingsSnapshot>>();
let reads = new WeakMap<object, Map<string, Promise<RestitchSettingsSnapshot>>>();

function mapOf<T>(store: WeakMap<object, Map<string, T>>, client: object): Map<string, T> {
  let map = store.get(client);
  if (!map) {
    map = new Map();
    store.set(client, map);
  }
  return map;
}

export function restitchSettingsKey(teamId: string, isOwner: boolean): string {
  return `${privateCacheEpoch()}:${teamId}:${isOwner ? 'owner' : 'member'}`;
}

/** What the tab may draw at once, or null when it has never been read this visit. */
export function cachedRestitchSettings(
  client: RestitchDefaultsClient,
  key: string
): RestitchSettingsSnapshot | null {
  return snapshots.get(client)?.get(key) ?? null;
}

/** Keeps what the tab now shows, so the next visit starts from it. */
export function rememberRestitchSettings(
  client: RestitchDefaultsClient,
  key: string,
  snapshot: RestitchSettingsSnapshot
): void {
  mapOf(snapshots, client).set(key, snapshot);
}

async function readSettings(
  client: RestitchDefaultsClient,
  teamId: string,
  isOwner: boolean,
  readRow?: ReadRow
): Promise<RestitchSettingsSnapshot> {
  const preference =
    !isOwner && client.getMemberRestitchPreference
      ? await client.getMemberRestitchPreference(teamId)
      : null;
  const inherits = preference?.useOwner ?? true;
  const spaceAnswer = isOwner || inherits;
  const found =
    spaceAnswer && readRow ? await readRow(teamId) : await client.getRestitchDefaults(teamId);
  // Where files have levels (102) a member keeps their own beside the space's, whoever's settings.
  const theirs = !isOwner && (!inherits || (await hasRestitchLevels(teamId)));
  const pools = client.listRestitchSources
    ? await client.listRestitchSources(teamId, theirs ? 'self' : 'owner')
    : null;
  return { found, inherits, pools };
}

/**
 * Reads the tab's settings, sharing a read already on its way (the one opening the settings
 * started), and keeps the answer for the next visit.
 */
export function loadRestitchSettings(
  client: RestitchDefaultsClient,
  teamId: string,
  isOwner: boolean,
  readRow?: ReadRow
): Promise<RestitchSettingsSnapshot> {
  const key = restitchSettingsKey(teamId, isOwner);
  const running = mapOf(reads, client);
  const pending = running.get(key);
  if (pending) return pending;
  const epoch = privateCacheEpoch();
  const read = readSettings(client, teamId, isOwner, readRow)
    .then(snapshot => {
      if (epoch === privateCacheEpoch()) rememberRestitchSettings(client, key, snapshot);
      return snapshot;
    })
    .finally(() => {
      if (running.get(key) === read) running.delete(key);
    });
  running.set(key, read);
  return read;
}

/** Starts the read when the settings open, so the tab rarely has to wait for it. */
export function prefetchRestitchSettings(
  client: RestitchDefaultsClient,
  teamId: string,
  isOwner: boolean,
  readRow?: ReadRow
): void {
  const key = restitchSettingsKey(teamId, isOwner);
  if (cachedRestitchSettings(client, key) || reads.get(client)?.has(key)) return;
  void loadRestitchSettings(client, teamId, isOwner, readRow).catch(() => undefined);
}

export function clearRestitchSettings(): void {
  snapshots = new WeakMap();
  reads = new WeakMap();
}

registerPrivateCache(clearRestitchSettings);
