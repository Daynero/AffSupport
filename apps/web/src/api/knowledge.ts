import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * 094 — the knowledge guide's one read of the whole state per session
 * (`knowledge_guide_state()`, 20270129400000/20270129410000). It sits in the first screens'
 * code, so it holds the read and nothing else; the marks, the switch and the owner's table
 * are in `knowledge-writes.ts`, fetched with the code that uses them.
 */

export interface KnowledgeVideo {
  place: KnowledgePlaceId;
  youtubeId: string;
  durationSeconds: number | null;
  version: number;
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

export interface AdminKnowledgeVideo {
  place: string;
  youtubeId: string | null;
  durationSeconds: number | null;
  version: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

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

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/u;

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
      version: positive(row.version) ?? 1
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
export async function readKnowledgeState(): Promise<KnowledgeState> {
  return parseKnowledgeState(await settle(() => rpc().rpc('knowledge_guide_state')));
}
