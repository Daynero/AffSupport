import { useSyncExternalStore } from 'react';

let scope = '';
let actorId: string | null = null;
let epoch = 0;
// Changes only when the signed-in account changes (including sign-out), never on
// an access-scope refresh for the same person.
let actorEpoch = 0;
const clearers = new Set<() => void>();
const subscribers = new Set<() => void>();
const identities = new WeakMap<object, number>();
let identity = 0;
/** What this person may do, space by space; null when the caller cannot tell spaces apart. */
let spaceAccess: Readonly<Record<string, string>> | null = null;
let sharedAccess = '';
const spaceEpochs = new Map<string, { access: string; epoch: number }>();
// A space that is no longer listed counts as changed; an untold access counts for every space.
const accessOf = (teamId: string) =>
  JSON.stringify([actorEpoch, spaceAccess ? (spaceAccess[teamId] ?? null) : sharedAccess]);

/** Called before rendering private children, using confirmed actor and access state. */
export function setPrivateCacheScope(
  actor: string | null,
  access: string,
  spaces: Readonly<Record<string, string>> | null = null
): void {
  const next = JSON.stringify([actor, access]);
  if (next === scope) return;
  scope = next;
  if (actor !== actorId) actorEpoch += 1;
  actorId = actor;
  epoch += 1;
  spaceAccess = spaces;
  sharedAccess = access;
  for (const [teamId, known] of spaceEpochs) {
    const now = accessOf(teamId);
    if (now !== known.access) spaceEpochs.set(teamId, { access: now, epoch });
  }
  for (const clear of clearers) clear();
  // Do not synchronously update a mounted child while its parent renders.
  queueMicrotask(() => {
    for (const notify of subscribers) notify();
  });
}
export const privateCacheActor = () => actorId;
export const privateCacheEpoch = () => epoch;
/** For work that must never complete under another account, but must survive a
 * same-person access refresh (realtime membership signal, teams re-read): a
 * long request owned by one actor keeps going while that actor stays signed in. */
export const privateCacheActorEpoch = () => actorEpoch;
/** For a form of one space: moves when the account changes or the space is gone from this person
 * (the provider puts into `spaces` only what makes it another window) — not when rights inside it
 * change or somebody else joins or leaves, which only makes the lists be read again. */
export function privateCacheSpaceEpoch(teamId: string): number {
  let known = spaceEpochs.get(teamId);
  if (!known) {
    known = { access: accessOf(teamId), epoch };
    spaceEpochs.set(teamId, known);
  }
  return known.epoch;
}
export function registerPrivateCache(clear: () => void): void {
  clearers.add(clear);
}
/** For what a row fills once and is not told to fill again: it goes with the account only, not
 * with a change of this person's rights — the rows that stay on screen still rely on it. */
export function registerActorCache(clear: () => void): void {
  let seen = actorEpoch;
  clearers.add(() => {
    if (seen === actorEpoch) return;
    seen = actorEpoch;
    clear();
  });
}
export function privateClientId(client: object): number {
  let id = identities.get(client);
  if (id === undefined) {
    id = ++identity;
    identities.set(client, id);
  }
  return id;
}
const subscribe = (notify: () => void) => {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
};
export function usePrivateCacheEpoch(): number {
  return useSyncExternalStore(subscribe, privateCacheEpoch, privateCacheEpoch);
}
export function usePrivateCacheSpaceEpoch(teamId: string): number {
  const read = () => privateCacheSpaceEpoch(teamId);
  return useSyncExternalStore(subscribe, read, read);
}
export function privateCacheSuperseded(): Error {
  return Object.assign(new Error('PRIVATE_CACHE_SUPERSEDED'), { name: 'AbortError' });
}
