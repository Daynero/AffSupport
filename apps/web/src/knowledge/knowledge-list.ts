import { useSyncExternalStore } from 'react';
import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import {
  YOUTUBE_ID,
  isObject,
  parseKnowledgeState,
  positive,
  rpc,
  settle,
  videoTitle,
  type KnowledgeVideo
} from '../api/knowledge';
import { insist, markKnowledge } from './knowledge-marks';
import { knowledgeSnapshot, publishKnowledgeSnapshot } from './knowledge-store';

/**
 * 094 — every video of every place, in the owner's order (`knowledge_guide_list()`): what an
 * article draws under its player. Read each time the atlas opens and by nothing else; the pins
 * need only the one video a place offers, and the person's state already has it. Rides in the
 * surface's lazy chunk.
 *
 * An unread list costs nothing but the list: the article shows the video from the state.
 */

export interface KnowledgeLesson {
  id: number | null;
  place: KnowledgePlaceId;
  youtubeId: string;
  durationSeconds: number | null;
  /** The video's own version, not the place's. */
  version: number;
  titleUk: string | null;
  titleEn: string | null;
  watched: boolean;
}

export interface KnowledgeList {
  userId: string | null;
  status: 'loading' | 'ready' | 'error';
  lessons: readonly KnowledgeLesson[];
}

/**
 * «Watched» marks the database never got, by video: sent again the next time the atlas opens.
 * Only as long as this tab lives.
 */
const owed = new Map<number, { userId: string; version: number; place: KnowledgePlaceId }>();

const NOTHING: KnowledgeList = { userId: null, status: 'loading', lessons: [] };
let list: KnowledgeList = NOTHING;
const listeners = new Set<() => void>();

function publish(next: KnowledgeList) {
  list = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function parseKnowledgeList(data: unknown): KnowledgeLesson[] {
  if (!Array.isArray(data)) throw new Error('INVALID_RESPONSE');
  const lessons: KnowledgeLesson[] = [];
  for (const row of data as unknown[]) {
    if (!isObject(row) || !isKnowledgePlace(row.place)) continue;
    if (typeof row.youtube_id !== 'string' || !YOUTUBE_ID.test(row.youtube_id)) continue;
    const id = positive(row.id);
    if (id === null) continue;
    lessons.push({
      id,
      place: row.place,
      youtubeId: row.youtube_id,
      durationSeconds: positive(row.duration_seconds),
      version: positive(row.version) ?? 1,
      titleUk: videoTitle(row.title_uk),
      titleEn: videoTitle(row.title_en),
      watched: row.watched === true
    });
  }
  return lessons;
}

/** What was read before stays on screen while the fresh list comes. */
export async function loadKnowledgeList(userId: string): Promise<void> {
  if (list.userId !== userId) publish({ ...NOTHING, userId });
  else if (list.status === 'error') publish({ ...list, status: 'loading' });
  for (const [id, mark] of owed) {
    if (mark.userId !== userId) continue;
    // Unticked by the person since: the late mark must not tick «Більше не показувати» again.
    const marks = knowledgeSnapshot().progress.get(mark.place);
    const unticked = !!marks?.completed && !marks.dismissed;
    try {
      await sendWatched(userId, mark.place, id, mark.version);
      owed.delete(id);
      if (unticked) markKnowledge(mark.place, 'restored');
    } catch {
      break;
    }
  }
  try {
    const lessons = parseKnowledgeList(await settle(() => rpc().rpc('knowledge_guide_list'))).map(
      row =>
        row.id !== null && owed.get(row.id)?.userId === userId ? { ...row, watched: true } : row
    );
    if (list.userId === userId) publish({ userId, status: 'ready', lessons });
  } catch {
    if (list.userId === userId && list.status !== 'ready') publish({ ...list, status: 'error' });
  }
}

/** For tests: the list outlives the atlas. */
export function resetKnowledgeList() {
  owed.clear();
  publish(NOTHING);
}

export function useKnowledgeList(userId: string | null): KnowledgeList {
  const current = useSyncExternalStore(
    subscribe,
    () => list,
    () => list
  );
  return current.userId === userId ? current : NOTHING;
}

/** The state's one video of a place, as a lesson: the popover's, and an article's without a list. */
export function lessonOf(video: KnowledgeVideo): KnowledgeLesson {
  return {
    id: video.id,
    place: video.place,
    youtubeId: video.youtubeId,
    durationSeconds: video.durationSeconds,
    version: video.videoVersion,
    titleUk: video.titleUk,
    titleEn: video.titleEn,
    watched: false
  };
}

/** One «watched», and what the database says the place offers now. */
async function sendWatched(
  userId: string | null,
  place: KnowledgePlaceId,
  id: number,
  version: number
): Promise<void> {
  const answer = await settle(() =>
    rpc().rpc('knowledge_video_watched', { p_video: id, p_version: version })
  );
  // The video was removed or replaced while it played.
  if (answer === null) return;
  const fresh = parseKnowledgeState(answer);
  const now = knowledgeSnapshot();
  if (now.status !== 'ready' || now.userId !== userId) return;
  const videos = new Map(now.videos);
  const progress = new Map(now.progress);
  const video = fresh.videos.find(row => row.place === place);
  const marks = fresh.progress.find(row => row.place === place);
  if (video) videos.set(place, video);
  if (marks) progress.set(place, marks);
  publishKnowledgeSnapshot({ ...now, videos, progress });
}

/**
 * A video watched to the end. A place's only video closes the place at once, as a mark does. Of
 * several, the database says what the place offers next and whether its pin goes; only this
 * place is taken from the answer, so marks still on their way elsewhere are not undone. A mark
 * that does not arrive is tried again, then kept for the next opening of the atlas.
 */
export async function lessonWatched(lesson: KnowledgeLesson): Promise<void> {
  const { place, id, version } = lesson;
  publish({
    ...list,
    lessons: list.lessons.map(row => (row.id === id ? { ...row, watched: true } : row))
  });
  const before = knowledgeSnapshot();
  const owe = () => {
    if (id !== null && before.userId) owed.set(id, { userId: before.userId, version, place });
  };
  if (id === null || (before.videos.get(place)?.total ?? 1) <= 1) {
    markKnowledge(place, 'completed', owe);
    return;
  }
  try {
    await insist(() => sendWatched(before.userId, place, id, version));
  } catch {
    owe();
  }
}
