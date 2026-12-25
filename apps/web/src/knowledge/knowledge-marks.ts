import type { KnowledgePlaceId } from '@video-compressor/shared';
import { type KnowledgeMarkEvent, type KnowledgeProgress } from '../api/knowledge';
import { knowledgeWrites } from '../api/knowledge-writes';
import {
  knowledgeSnapshot,
  publishKnowledgeSnapshot,
  type KnowledgeSnapshot
} from './knowledge-store';

/** A video's length as the pin and the atlas say it: `0:45`. */
export function formatVideoLength(seconds: number | null | undefined): string | null {
  if (!seconds) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * 094 — what a person does with a place's video, written optimistically: the pin turns quiet
 * or goes away at once, and the database catches up. Imported only by the code a press
 * fetches (the popover, the atlas) and by the account page.
 */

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

/** The pauses before each further try of a write that can safely be repeated. */
const RETRY_MS = [1_000, 4_000];

export async function insist<T>(run: () => Promise<T>): Promise<T> {
  for (const wait of RETRY_MS) {
    try {
      return await run();
    } catch {
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
  return run();
}

/**
 * Leave a mark on the place's current video: the snapshot changes now, the database after.
 * A mark that would change nothing is not sent. «Watched» is tried again, and `lost` hears
 * that it never arrived; the other marks are not, or a late one would undo the person's next.
 */
export function markKnowledge(
  place: KnowledgePlaceId,
  event: KnowledgeMarkEvent,
  lost?: () => void
): void {
  const snapshot = knowledgeSnapshot();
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
  publishKnowledgeSnapshot({ ...snapshot, progress });
  const send = () => knowledgeWrites.mark(place, video.version, event);
  void (event === 'completed' ? insist(send) : send()).catch(() => lost?.());
}

/** The switch «Відеопідказки». Optimistic; a refusal puts it back. */
export async function setKnowledgeGuidesEnabled(enabled: boolean): Promise<void> {
  const before = knowledgeSnapshot().enabled;
  publishKnowledgeSnapshot({ ...knowledgeSnapshot(), enabled });
  // Turned on in a session that started with it off: the shell never fetched the guide's
  // root (its read had no pin to draw), so the pins' layer is not there to show them. Ask the
  // shell for the root — KNOWLEDGE_ATLAS_EVENT (knowledge-read.ts), spelled out for the same
  // reason as in atlas.ts; it only fetches the root, it opens nothing.
  if (enabled && typeof window !== 'undefined')
    window.dispatchEvent(new Event('soty:knowledge-atlas'));
  try {
    await knowledgeWrites.setEnabled(enabled);
  } catch (error) {
    publishKnowledgeSnapshot({ ...knowledgeSnapshot(), enabled: before });
    throw error;
  }
}
