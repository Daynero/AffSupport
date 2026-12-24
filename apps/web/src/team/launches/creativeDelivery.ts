import type { LaunchDraft, LaunchSourceSnapshot } from '@video-compressor/shared';
import { launchApi, TeamApiError } from '../../api/team.js';
import { privateCacheActorEpoch } from '../private-cache-scope.js';
import {
  addPickedCreatives,
  type CreativeRefusal,
  type PickedCreative
} from './launchCreatives.js';

export type CreativePickError =
  { kind: CreativeRefusal | 'oversize' } | { kind: 'upload'; cause?: unknown };

/** What an upload brought: the files that are up, and why the rest are not. */
export interface CreativeResult {
  picked: PickedCreative[];
  error: CreativePickError | null;
}
/** Where the files belong; a launch never saved is made when they arrive. */
export interface CreativeTarget {
  teamId: string;
  launchId: string | null;
  config: LaunchDraft;
  sources: LaunchSourceSnapshot | null;
}
export interface CreativeDelivery {
  launchId: string | null;
  added: number;
  error: CreativePickError | null;
}

/*
 * Creatives that outlive the launch window they were dropped into.
 *
 * Closing the launch, opening an old version of it or going to another section ends the window,
 * not the upload: its files are carried here and written into the saved launch once they are up.
 * When the same launch is open again by then, its form takes them instead, so nothing is written
 * under a person's hands.
 */
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000];
/** Then every half a minute, for about half an hour. */
const RETRY_LATER_MS = 30_000;
const RETRY_ATTEMPTS = 60;
const MOVED_ATTEMPTS = 3;
const keyOf = (teamId: string, launchId: string | null) => `${teamId}:${launchId ?? ''}`;
const carried = new Map<string, number>();
const watchers = new Set<() => void>();
const receivers = new Map<string, (result: CreativeResult) => void>();
/** Answers whether it could say it: the space it speaks in may be gone. */
type Listener = (delivery: CreativeDelivery) => boolean;
const listeners = new Map<string, Listener>();
/** Said once the space is on screen again, when nobody was there to hear it. */
const unheard = new Map<string, { epoch: number; deliveries: CreativeDelivery[] }>();

const warnBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};
function count(key: string, change: 1 | -1) {
  const next = (carried.get(key) ?? 0) + change;
  if (next > 0) carried.set(key, next);
  else carried.delete(key);
  if (carried.size) window.addEventListener('beforeunload', warnBeforeUnload);
  else window.removeEventListener('beforeunload', warnBeforeUnload);
  for (const notify of watchers) notify();
}
export function watchCarriedCreatives(notify: () => void): () => void {
  watchers.add(notify);
  return () => {
    watchers.delete(notify);
  };
}
export const creativesCarried = (teamId: string, launchId: string | null) =>
  launchId !== null && carried.has(keyOf(teamId, launchId));
/** The open window's own upload is on its way to its launch too, for whoever would start it. */
export function holdCreatives(teamId: string, launchId: string): () => void {
  const key = keyOf(teamId, launchId);
  count(key, 1);
  return () => count(key, -1);
}
/** Once nothing is on its way to these launches any more. */
export const creativesSettled = (teamId: string, launchIds: string[]) =>
  new Promise<void>(resolve => {
    const look = () => {
      if (launchIds.some(id => creativesCarried(teamId, id))) return;
      stop();
      resolve();
    };
    const stop = watchCarriedCreatives(look);
    look();
  });

/** The open form of a launch takes what is still on its way to it. */
export function receiveCarriedCreatives(
  teamId: string,
  launchId: string,
  receive: (result: CreativeResult) => void
): () => void {
  const key = keyOf(teamId, launchId);
  receivers.set(key, receive);
  return () => {
    if (receivers.get(key) === receive) receivers.delete(key);
  };
}

/**
 * Every delivery made without a form, and the ones nobody has heard of yet. The last listener
 * stays after its section is left, so that the result is said wherever the person is by then.
 */
export function onCreativeDelivery(teamId: string, listen: Listener): void {
  listeners.set(teamId, listen);
  const waiting = unheard.get(teamId);
  unheard.delete(teamId);
  if (waiting?.epoch === privateCacheActorEpoch()) waiting.deliveries.forEach(listen);
}
function announce(teamId: string, delivery: CreativeDelivery) {
  if (listeners.get(teamId)?.(delivery)) return;
  const epoch = privateCacheActorEpoch();
  const waiting = unheard.get(teamId);
  unheard.set(teamId, {
    epoch,
    deliveries: [...(waiting?.epoch === epoch ? waiting.deliveries : []), delivery]
  });
}

/**
 * Writes the files into the saved launch, asking again until the server answers: a lost connection
 * does not end what is already uploaded. null: the launch was opened again and its form has them,
 * or it is gone.
 */
async function write(
  { teamId, launchId, ...unsaved }: CreativeTarget,
  brought: CreativeResult
): Promise<CreativeDelivery | null> {
  const { picked } = brought;
  let sent: Parameters<typeof launchApi.save>[0] | null = null;
  let moved = 0;
  const actor = privateCacheActorEpoch();
  for (let attempt = 0; ;) {
    if (actor !== privateCacheActorEpoch()) return null;
    const receive = launchId && receivers.get(keyOf(teamId, launchId));
    if (receive) {
      receive(brought);
      return null;
    }
    if (!picked.length) return { launchId, added: 0, error: null };
    try {
      // A launch never saved is made by one request, the same one each time.
      if (launchId || !sent) {
        const latest = launchId ? await launchApi.detail(teamId, launchId) : null;
        const base = latest?.draft ?? unsaved.config;
        const { patch, refusal } = addPickedCreatives(base, picked);
        if (!patch)
          // Already there is what was wanted, by an answer that was lost; other refusals are said.
          return refusal === 'duplicate' || !refusal
            ? { launchId, added: sent ? picked.length : 0, error: null }
            : { launchId, added: 0, error: { kind: refusal } };
        const config: LaunchDraft = { ...base, ...patch };
        // The form looks its sources up when a creative changes them; so does this.
        const complete = [
          config.agentRowId,
          config.offerId,
          config.buyerId,
          config.materialId
        ].every(Boolean);
        const sources = complete
          ? await launchApi.selection(teamId, config).catch(error => {
              if (error instanceof TeamApiError && error.retryable) throw error;
              return null;
            })
          : null;
        sent = {
          teamId,
          id: launchId,
          version: latest?.version ?? null,
          requestKey: crypto.randomUUID(),
          config,
          sources
        };
      }
      return { launchId: (await launchApi.save(sent)).id, added: picked.length, error: null };
    } catch (error) {
      if (!(error instanceof TeamApiError)) throw error;
      // The launch was deleted meanwhile: nothing is owed to it, and nothing is said.
      if (launchId && error.code === 'NOT_FOUND') return null;
      if (launchId && error.code === 'LAUNCH_VERSION_CONFLICT' && ++moved < MOVED_ATTEMPTS)
        continue;
      // A launch being generated takes no changes; it does once that is over.
      const later = error.retryable || error.code === 'LAUNCH_BUSY';
      if (!later || attempt >= RETRY_ATTEMPTS) throw error;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS_MS[attempt] ?? RETRY_LATER_MS));
      attempt++;
    }
  }
}

/** Takes over an upload whose window is gone. `result` never rejects; `null` is «not wanted». */
export function carryCreatives(
  target: CreativeTarget,
  result: Promise<CreativeResult | null>
): void {
  const key = keyOf(target.teamId, target.launchId);
  const actor = privateCacheActorEpoch();
  count(key, 1);
  void (async () => {
    try {
      const brought = await result;
      if (!brought || actor !== privateCacheActorEpoch()) return;
      const delivery = await write(target, brought).catch((cause: unknown): CreativeDelivery => ({
        launchId: target.launchId,
        added: 0,
        error: { kind: 'upload', cause }
      }));
      if (!delivery || actor !== privateCacheActorEpoch()) return;
      announce(target.teamId, { ...delivery, error: delivery.error ?? brought.error });
    } finally {
      count(key, -1);
    }
  })();
}
