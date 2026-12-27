import { useSyncExternalStore } from 'react';
import {
  isKnowledgePlace,
  parseAiCreditsStatus,
  type KnowledgePlaceId
} from '@video-compressor/shared';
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
import { playReward, seen } from '../credits/reward-scene';
import { refreshCredits } from '../credits/store';
import { markKnowledge } from './knowledge-marks';
import { knowledgeSnapshot, publishKnowledgeSnapshot } from './knowledge-store';
import { sendOwed, type Clip, type PlayedAnswer } from './watch-report';

/**
 * 094 — every video of every place, in the owner's order, how much of each is left to play and
 * what watching pays (`knowledge_atlas_open()`). Read each time the atlas or a pin's popover opens
 * and by nothing else; the pins need only the one video a place offers, and the person's state
 * already has it. Rides in the surface's lazy chunk.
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
  /** The database has it played from start to end; one ticked before it counted is not. */
  counted: boolean;
  /** Seconds still to play before it counts as watched; null when nothing was played yet. */
  left: number | null;
}

/** What a watched video pays, and the videos that already did. */
export interface KnowledgeReward {
  cells: number;
  paid: ReadonlySet<number>;
}

export interface KnowledgeList {
  userId: string | null;
  status: 'loading' | 'ready' | 'error';
  lessons: readonly KnowledgeLesson[];
  /** Null for a person who is not shown чарунки, and while nothing is promised. */
  reward: KnowledgeReward | null;
}

const NOTHING: KnowledgeList = { userId: null, status: 'loading', lessons: [], reward: null };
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

export function parseKnowledgeList(
  data: unknown,
  left: unknown = null,
  counted: unknown = null
): KnowledgeLesson[] {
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
      watched: row.watched === true,
      counted: Array.isArray(counted) && counted.includes(id),
      left: isObject(left) ? seconds(left[id]) : null
    });
  }
  return lessons;
}

const seconds = (value: unknown): number | null =>
  typeof value === 'number' && value >= 0 ? value : null;

function parseReward(data: unknown): KnowledgeReward | null {
  const cells = isObject(data) ? positive(data.cells) : null;
  if (!isObject(data) || cells === null) return null;
  const paid = Array.isArray(data.paid) ? data.paid : [];
  return { cells, paid: new Set(paid.filter(id => typeof id === 'number')) };
}

/** The first of these a person can see: чарунки leave from it. */
function onScreen(...selectors: string[]): Element | null {
  for (const selector of selectors)
    for (const element of document.querySelectorAll(selector)) if (seen(element)) return element;
  return null;
}

/** Чарунки the database has just given fly into the balance. */
function celebrate(reward: unknown, from: () => Element | null) {
  if (!isObject(reward)) return;
  const given = positive(reward.given);
  const credits = parseAiCreditsStatus(reward.credits);
  if (given !== null && credits) void playReward(credits, given, from);
}

/** What was read before stays on screen while the fresh list comes. */
export async function loadKnowledgeList(userId: string): Promise<void> {
  if (list.userId !== userId) publish({ ...NOTHING, userId });
  else if (list.status === 'error') publish({ ...list, status: 'loading' });
  await sendOwed(userId, hearPlayed);
  try {
    const atlas: unknown = await settle(() => rpc().rpc('knowledge_atlas_open'));
    if (!isObject(atlas)) throw new Error('INVALID_RESPONSE');
    const lessons = parseKnowledgeList(atlas.videos, atlas.left, atlas.counted);
    if (list.userId !== userId) return;
    publish({ userId, status: 'ready', lessons, reward: parseReward(atlas.reward) });
    // Watched before the tariff: paid now.
    celebrate(atlas.reward, () => onScreen('.kg-reward[data-face="paid"]', '.ui-youtube'));
  } catch {
    if (list.userId === userId && list.status !== 'ready') publish({ ...list, status: 'error' });
  }
}

/** For tests: the list outlives the atlas. */
export function resetKnowledgeList() {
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
    watched: false,
    counted: false,
    left: null
  };
}

/** The place's part of a fresh state; marks still on their way elsewhere are not undone. */
function takePlace(userId: string, place: KnowledgePlaceId, state: unknown) {
  const now = knowledgeSnapshot();
  if (!isObject(state) || now.status !== 'ready' || now.userId !== userId) return;
  const fresh = parseKnowledgeState(state);
  const videos = new Map(now.videos);
  const progress = new Map(now.progress);
  const video = fresh.videos.find(row => row.place === place);
  const marks = fresh.progress.find(row => row.place === place);
  const before = progress.get(place);
  if (video) videos.set(place, video);
  if (marks) progress.set(place, marks);
  publishKnowledgeSnapshot({ ...now, videos, progress });
  // Unticked by the person since: a late «watched» must not tick «Більше не показувати» again.
  if (
    before?.completed &&
    !before.dismissed &&
    marks?.dismissed &&
    marks.videoVersion === before.videoVersion
  )
    markKnowledge(place, 'restored');
}

/** What the database says of a video that is being played, or was: the only place it is «watched». */
export function hearPlayed(userId: string, { id, place }: Clip, answer: PlayedAnswer): void {
  if (!answer) return;
  if (list.userId === userId) {
    const youtubeId = list.lessons.find(row => row.id === id)?.youtubeId;
    const reward = parseReward(answer.reward);
    // Paid by a request whose answer was lost, or in another tab: only the number is behind.
    const paidBefore = !list.reward || list.reward.paid.has(id);
    if (!paidBefore && reward?.paid.has(id) && !(isObject(answer.reward) && answer.reward.given))
      void refreshCredits();
    publish({
      ...list,
      reward,
      lessons: list.lessons.map(row =>
        row.youtubeId === youtubeId
          ? {
              ...row,
              left: seconds(answer.left),
              counted: answer.counted === true,
              watched: row.watched || (row.id === id && answer.watched === true)
            }
          : row
      )
    });
  }
  takePlace(userId, place, answer.state);
  if (knowledgeSnapshot().userId === userId)
    celebrate(answer.reward, () => onScreen(`.kg-reward[data-video="${id}"]`, '.ui-youtube'));
}

/** Whether playing this video still changes anything. What is counted is paid by the database. */
export function stillCounts(userId: string, id: number): boolean {
  if (list.userId !== userId) return true;
  const row = list.lessons.find(lesson => lesson.id === id);
  return !row?.watched || !row.counted;
}
