import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * 094 — the knowledge guide's calls to the database: one read of the whole state per session,
 * the marks a person leaves on a place, the switch, and the owner's table of videos
 * (20270129400000_knowledge_guide.sql).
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

async function settle<T>(
  run: () => PromiseLike<{ data: T; error: { message: string } | null }>
): Promise<T> {
  const { data, error } = await withFreshSession(run);
  if (error) throw new Error(error.message || 'KNOWLEDGE_REQUEST_FAILED');
  return data;
}

const rpc = () => requireSupabaseClient();

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const positive = (value: unknown): number | null =>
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
      dismissed: row.dismissed === true || row.completed === true
    });
  }
  return { enabled: data.enabled !== false, videos, progress };
}

export const knowledgeApi = {
  async state(): Promise<KnowledgeState> {
    return parseKnowledgeState(await settle(() => rpc().rpc('knowledge_guide_state')));
  },
  async mark(place: KnowledgePlaceId, version: number, event: KnowledgeMarkEvent): Promise<void> {
    await settle(() =>
      rpc().rpc('knowledge_guide_mark', { p_place: place, p_version: version, p_event: event })
    );
  },
  async setEnabled(enabled: boolean): Promise<void> {
    await settle(() => rpc().rpc('set_knowledge_guides_enabled', { p_enabled: enabled }));
  },
  async adminList(): Promise<AdminKnowledgeVideo[]> {
    const data: unknown = await settle(() => rpc().rpc('admin_list_knowledge_videos'));
    if (!Array.isArray(data)) throw new Error('INVALID_RESPONSE');
    return (data as unknown[]).filter(isObject).map(row => ({
      place: String(row.place ?? ''),
      youtubeId: typeof row.youtube_id === 'string' ? row.youtube_id : null,
      durationSeconds: positive(row.duration_seconds),
      version: positive(row.version) ?? 1,
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
      updatedByEmail: typeof row.updated_by_email === 'string' ? row.updated_by_email : null
    }));
  },
  async adminSet(
    place: KnowledgePlaceId,
    youtubeId: string | null,
    durationSeconds: number | null
  ): Promise<void> {
    await settle(() =>
      rpc().rpc('admin_set_knowledge_video', {
        p_place: place,
        p_youtube_id: youtubeId,
        p_duration_seconds: durationSeconds
      })
    );
  }
};
