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
const MOVED_ATTEMPTS = 3;
const keyOf = (teamId: string, launchId: string | null) => `${teamId}:${launchId ?? ''}`;
const carried = new Map<string, number>();
const watchers = new Set<() => void>();
const receivers = new Map<string, (result: CreativeResult) => void>();
const listeners = new Map<string, (delivery: CreativeDelivery) => void>();
/** Said once the launches are on screen again, when nobody was there to hear it. */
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

/** Every delivery made without a form, and the ones nobody has heard of yet. */
export function onCreativeDelivery(
  teamId: string,
  listen: (delivery: CreativeDelivery) => void
): () => void {
  listeners.set(teamId, listen);
  const waiting = unheard.get(teamId);
  unheard.delete(teamId);
  if (waiting?.epoch === privateCacheActorEpoch()) waiting.deliveries.forEach(listen);
  return () => {
    if (listeners.get(teamId) === listen) listeners.delete(teamId);
  };
}
function announce(teamId: string, delivery: CreativeDelivery) {
  const listen = listeners.get(teamId);
  if (listen) {
    listen(delivery);
    return;
  }
  const epoch = privateCacheActorEpoch();
  const waiting = unheard.get(teamId);
  unheard.set(teamId, {
    epoch,
    deliveries: [...(waiting?.epoch === epoch ? waiting.deliveries : []), delivery]
  });
}

/** The same request again while the server may yet answer it. */
async function patient<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !(error instanceof TeamApiError) || !error.retryable) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

async function write(target: CreativeTarget, picked: PickedCreative[]): Promise<CreativeDelivery> {
  const { teamId, launchId } = target;
  for (let attempt = 1; ; attempt++) {
    const latest = launchId ? await patient(() => launchApi.detail(teamId, launchId)) : null;
    const base = latest?.draft ?? target.config;
    const { patch, refusal } = addPickedCreatives(base, picked);
    if (!patch)
      // Already there is what was wanted; any other refusal is said.
      return {
        launchId,
        added: 0,
        error: refusal && refusal !== 'duplicate' ? { kind: refusal } : null
      };
    const config: LaunchDraft = { ...base, ...patch };
    // The form looks its sources up when a creative changes them; so does this.
    const complete = [config.agentRowId, config.offerId, config.buyerId, config.materialId].every(
      Boolean
    );
    const sources = complete ? await launchApi.selection(teamId, config).catch(() => null) : null;
    const request = {
      teamId,
      id: launchId,
      version: latest?.version ?? null,
      requestKey: crypto.randomUUID(),
      config,
      sources
    };
    try {
      const saved = await patient(() => launchApi.save(request));
      return { launchId: saved.id, added: picked.length, error: null };
    } catch (error) {
      const moved = error instanceof TeamApiError && error.code === 'LAUNCH_VERSION_CONFLICT';
      if (!moved || !launchId || attempt >= MOVED_ATTEMPTS) throw error;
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
      const receive = target.launchId ? receivers.get(key) : undefined;
      if (receive) {
        receive(brought);
        return;
      }
      let delivery: CreativeDelivery = { launchId: target.launchId, added: 0, error: null };
      if (brought.picked.length) {
        try {
          delivery = await write(target, brought.picked);
        } catch (cause) {
          delivery.error = { kind: 'upload', cause };
        }
      }
      if (actor !== privateCacheActorEpoch()) return;
      announce(target.teamId, { ...delivery, error: delivery.error ?? brought.error });
    } finally {
      count(key, -1);
    }
  })();
}
