import { useSyncExternalStore } from 'react';
import type { KnowledgePlaceId } from '@video-compressor/shared';
import {
  readKnowledgeState,
  type KnowledgeProgress,
  type KnowledgeState,
  type KnowledgeVideo
} from '../api/knowledge';
import { forgetKnowledgeRead } from './knowledge-read';

/**
 * 094 — what the knowledge guide knows about the signed-in person, read once.
 *
 * Exactly one `knowledge_guide_state()` per session of a user (`knowledge-read.ts` keeps it):
 * asked for in idle time after the first frame, never polled, no realtime. Signing out (or
 * another person signing in) forgets everything, and the next person's read is their own.
 * This module is lazy — it arrives with the guide's root, the account page or the atlas; the
 * marks, written optimistically, are in `knowledge-marks.ts`.
 */

export type GuideMarkState = 'new' | 'seen' | 'hidden';

export interface KnowledgeSnapshot {
  /** Whose state this is; null before anyone has asked. */
  userId: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  enabled: boolean;
  videos: ReadonlyMap<KnowledgePlaceId, KnowledgeVideo>;
  progress: ReadonlyMap<KnowledgePlaceId, KnowledgeProgress>;
}

const EMPTY: KnowledgeSnapshot = {
  userId: null,
  status: 'idle',
  enabled: true,
  videos: new Map(),
  progress: new Map()
};

let snapshot: KnowledgeSnapshot = EMPTY;
const listeners = new Set<() => void>();
let cancelScheduled: (() => void) | null = null;

/** For `knowledge-marks.ts`: a mark or the switch, written into the snapshot. */
export function publishKnowledgeSnapshot(next: KnowledgeSnapshot) {
  publish(next);
}

function publish(next: KnowledgeSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeKnowledge(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function knowledgeSnapshot(): KnowledgeSnapshot {
  return snapshot;
}

function fromState(userId: string, state: KnowledgeState): KnowledgeSnapshot {
  return {
    userId,
    status: 'ready',
    enabled: state.enabled,
    videos: new Map(state.videos.map(video => [video.place, video])),
    progress: new Map(state.progress.map(row => [row.place, row]))
  };
}

async function read(userId: string) {
  try {
    const state = await readKnowledgeState(userId);
    if (snapshot.userId !== userId) return;
    publish(fromState(userId, state));
  } catch {
    // A failed read draws no pins; the next session tries again. Never a retry loop.
    if (snapshot.userId === userId) publish({ ...snapshot, status: 'error' });
  }
}

/** After the first frame, when the main thread is idle: the read never competes with a screen. */
function whenIdleAfterFirstFrame(run: () => void): () => void {
  let cancelled = false;
  let idle: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const frame =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
          if (cancelled) return;
          if (typeof requestIdleCallback === 'function')
            idle = requestIdleCallback(() => !cancelled && run(), { timeout: 4000 });
          else timer = setTimeout(() => !cancelled && run(), 1);
        })
      : null;
  if (frame === null) timer = setTimeout(() => !cancelled && run(), 1);
  return () => {
    cancelled = true;
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    if (idle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
    if (timer !== null) clearTimeout(timer);
  };
}

/**
 * Ask for the person's state, once. A second call for the same person is a no-op; a call for
 * another person forgets the first one's. `immediate` skips the idle wait — the account page
 * and the atlas need the answer to draw themselves.
 */
export function ensureKnowledgeLoaded(
  userId: string | null,
  options: { immediate?: boolean } = {}
) {
  if (!userId) {
    resetKnowledgeStore();
    return;
  }
  if (snapshot.userId === userId) {
    if (options.immediate && cancelScheduled && snapshot.status === 'loading') {
      cancelScheduled();
      cancelScheduled = null;
      void read(userId);
    }
    return;
  }
  cancelScheduled?.();
  publish({ ...EMPTY, userId, status: 'loading' });
  if (options.immediate) {
    cancelScheduled = null;
    void read(userId);
    return;
  }
  cancelScheduled = whenIdleAfterFirstFrame(() => {
    cancelScheduled = null;
    void read(userId);
  });
}

/** Sign-out: nothing of the last person stays in memory. */
export function resetKnowledgeStore() {
  forgetKnowledgeRead();
  cancelScheduled?.();
  cancelScheduled = null;
  if (snapshot !== EMPTY) publish(EMPTY);
}

/** The pin of a place, from what was read. `null` while nothing is known yet. */
export function guideMarkState(
  state: KnowledgeSnapshot,
  place: KnowledgePlaceId
): GuideMarkState | null {
  if (state.status !== 'ready') return null;
  if (!state.enabled) return 'hidden';
  const video = state.videos.get(place);
  if (!video) return 'hidden';
  const progress = state.progress.get(place);
  // A new video in the place starts over: whatever was marked was about the old one.
  if (!progress || progress.videoVersion !== video.version) return 'new';
  // Watched to the end ticks «Більше не показувати»; untick it, and the pin is back, quiet.
  if (progress.dismissed) return 'hidden';
  return progress.opened ? 'seen' : 'new';
}

/** Whether any pin would be drawn — the layer's code is fetched only then. */
export function anyPinToShow(state: KnowledgeSnapshot): boolean {
  if (state.status !== 'ready' || !state.enabled) return false;
  for (const place of state.videos.keys()) {
    const mark = guideMarkState(state, place);
    if (mark === 'new' || mark === 'seen') return true;
  }
  return false;
}

export function useKnowledgeSnapshot(): KnowledgeSnapshot {
  return useSyncExternalStore(subscribeKnowledge, knowledgeSnapshot, knowledgeSnapshot);
}

export function useKnowledgeGuide(place: KnowledgePlaceId): GuideMarkState | null {
  return guideMarkState(useKnowledgeSnapshot(), place);
}
