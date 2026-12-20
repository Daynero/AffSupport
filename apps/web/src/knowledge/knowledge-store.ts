import { useSyncExternalStore } from 'react';
import type { KnowledgePlaceId } from '@video-compressor/shared';
import {
  knowledgeApi,
  type KnowledgeMarkEvent,
  type KnowledgeProgress,
  type KnowledgeState,
  type KnowledgeVideo
} from '../api/knowledge';

/**
 * 094 — what the knowledge guide knows about the signed-in person, read once.
 *
 * Exactly one `knowledge_guide_state()` per session of a user: asked for in idle time after
 * the first frame, never polled, no realtime. Marks are written optimistically — the pin
 * turns grey or goes away at once, and the database catches up. Signing out (or another
 * person signing in) forgets everything, and the next person's read is their own.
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
    const state = await knowledgeApi.state();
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

/** Whether the person watched the place's current video to the end (the atlas's quiet tick). */
export function watchedToEnd(state: KnowledgeSnapshot, place: KnowledgePlaceId): boolean {
  const video = state.videos.get(place);
  const progress = state.progress.get(place);
  return !!video && !!progress && progress.videoVersion === video.version && progress.completed;
}

/** Whether the place has a video the person has not opened yet (the atlas's «Нове»). */
export function isNewVideo(state: KnowledgeSnapshot, place: KnowledgePlaceId): boolean {
  const video = state.videos.get(place);
  if (!video) return false;
  const progress = state.progress.get(place);
  return !progress || progress.videoVersion !== video.version || !progress.opened;
}

export function isDismissed(state: KnowledgeSnapshot, place: KnowledgePlaceId): boolean {
  const video = state.videos.get(place);
  const progress = state.progress.get(place);
  return !!video && !!progress && progress.videoVersion === video.version && progress.dismissed;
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

function applyMark(
  previous: KnowledgeProgress | undefined,
  place: KnowledgePlaceId,
  version: number,
  event: KnowledgeMarkEvent
): KnowledgeProgress {
  const base: KnowledgeProgress =
    previous && previous.videoVersion === version
      ? previous
      : { place, videoVersion: version, opened: false, completed: false, dismissed: false };
  switch (event) {
    case 'opened':
      return { ...base, opened: true };
    case 'completed':
      // Watching to the end ticks «Більше не показувати» by itself; the person may untick it.
      return { ...base, opened: true, completed: true, dismissed: true };
    case 'dismissed':
      return { ...base, dismissed: true };
    case 'restored':
      return { ...base, dismissed: false };
  }
}

/**
 * Leave a mark on the place's current video: the snapshot changes now, the database after.
 * A mark that would change nothing is not sent.
 */
export function markKnowledge(place: KnowledgePlaceId, event: KnowledgeMarkEvent): void {
  if (snapshot.status !== 'ready') return;
  const video = snapshot.videos.get(place);
  if (!video) return;
  const previous = snapshot.progress.get(place);
  const next = applyMark(previous, place, video.version, event);
  if (
    previous &&
    previous.videoVersion === next.videoVersion &&
    previous.opened === next.opened &&
    previous.completed === next.completed &&
    previous.dismissed === next.dismissed
  )
    return;
  const progress = new Map(snapshot.progress);
  progress.set(place, next);
  publish({ ...snapshot, progress });
  void knowledgeApi.mark(place, video.version, event).catch(() => undefined);
}

/** The switch «Відеопідказки». Optimistic; a refusal puts it back. */
export async function setKnowledgeGuidesEnabled(enabled: boolean): Promise<void> {
  const before = snapshot.enabled;
  publish({ ...snapshot, enabled });
  try {
    await knowledgeApi.setEnabled(enabled);
  } catch (error) {
    publish({ ...snapshot, enabled: before });
    throw error;
  }
}

export function useKnowledgeSnapshot(): KnowledgeSnapshot {
  return useSyncExternalStore(subscribeKnowledge, knowledgeSnapshot, knowledgeSnapshot);
}

export function useKnowledgeGuide(place: KnowledgePlaceId): GuideMarkState | null {
  return guideMarkState(useKnowledgeSnapshot(), place);
}
