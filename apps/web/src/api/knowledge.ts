import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { readKnowledgeRaw } from '../knowledge/knowledge-read';

/**
 * 094 — the knowledge guide's state as the web reads it (`knowledge_guide_state()`,
 * 20270325140000), parsed from the one raw read in `knowledge/knowledge-read.ts`.
 * The marks and the switch are in `knowledge-writes.ts`, the owner's table in `knowledge-admin.ts`.
 */

/** The one video a place offers now: the person's first unwatched, or the first of its list. */
export interface KnowledgeVideo {
  place: KnowledgePlaceId;
  youtubeId: string;
  durationSeconds: number | null;
  /** The place's version: what the marks on its pin are counted against. */
  version: number;
  /** The video itself; null from a database that still keeps one video a place. */
  id: number | null;
  videoVersion: number;
  titleUk: string | null;
  titleEn: string | null;
  /** How many videos the place has. */
  total: number;
}

export interface KnowledgeProgress {
  place: KnowledgePlaceId;
  videoVersion: number;
  opened: boolean;
  completed: boolean;
  /** «Більше не показувати»: set by the person, or by watching to the end. */
  dismissed: boolean;
}

export interface KnowledgeState {
  enabled: boolean;
  videos: KnowledgeVideo[];
  progress: KnowledgeProgress[];
}

export type KnowledgeMarkEvent = 'opened' | 'completed' | 'dismissed' | 'restored';

export async function settle<T>(
  run: () => PromiseLike<{ data: T; error: { message: string } | null }>
): Promise<T> {
  const { data, error } = await withFreshSession(run);
  if (error) throw new Error(error.message || 'KNOWLEDGE_REQUEST_FAILED');
  return data;
}

export const rpc = () => requireSupabaseClient();

export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;

export const videoTitle = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

export const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/u;

export function parseKnowledgeState(data: unknown): KnowledgeState {
  if (!isObject(data)) throw new Error('INVALID_RESPONSE');
  const videos: KnowledgeVideo[] = [];
  for (const row of Array.isArray(data.videos) ? data.videos : []) {
    if (!isObject(row) || !isKnowledgePlace(row.place)) continue;
    if (typeof row.youtube_id !== 'string' || !YOUTUBE_ID.test(row.youtube_id)) continue;
    videos.push({
      place: row.place,
      youtubeId: row.youtube_id,
      durationSeconds: positive(row.duration_seconds),
      version: positive(row.version) ?? 1,
      id: positive(row.id),
      videoVersion: positive(row.video_version) ?? 1,
      titleUk: videoTitle(row.title_uk),
      titleEn: videoTitle(row.title_en),
      total: positive(row.total) ?? 1
    });
  }
  const progress: KnowledgeProgress[] = [];
  for (const row of Array.isArray(data.progress) ? data.progress : []) {
    if (!isObject(row) || !isKnowledgePlace(row.place)) continue;
    progress.push({
      place: row.place,
      videoVersion: positive(row.video_version) ?? 1,
      opened: row.opened === true,
      completed: row.completed === true,
      dismissed: row.dismissed === true
    });
  }
  return { enabled: data.enabled !== false, videos, progress };
}

/** The person's state: which places have a video, and what they did with each. */
export async function readKnowledgeState(userId: string): Promise<KnowledgeState> {
  return parseKnowledgeState(await readKnowledgeRaw(userId));
}
