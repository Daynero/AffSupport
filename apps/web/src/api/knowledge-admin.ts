import type { KnowledgePlaceId } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * 094 — the owner's table of videos (`admin_list_knowledge_videos`,
 * `admin_set_knowledge_video`). Its own module, sharing nothing at run time with
 * `knowledge.ts`/`knowledge-writes.ts`: a shared import would split them out of the
 * KnowledgeRoot chunk into a chunk of their own for the admin page's sake.
 */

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

const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;

export const knowledgeAdmin = {
  async list(): Promise<AdminKnowledgeVideo[]> {
    const data: unknown = await settle(() =>
      requireSupabaseClient().rpc('admin_list_knowledge_videos')
    );
    if (!Array.isArray(data)) throw new Error('INVALID_RESPONSE');
    return (data as unknown[])
      .filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object' && !Array.isArray(row)
      )
      .map(row => ({
        place: String(row.place ?? ''),
        youtubeId: typeof row.youtube_id === 'string' ? row.youtube_id : null,
        durationSeconds: positive(row.duration_seconds),
        version: positive(row.version) ?? 1,
        updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
        updatedByEmail: typeof row.updated_by_email === 'string' ? row.updated_by_email : null
      }));
  },
  async set(
    place: KnowledgePlaceId,
    youtubeId: string | null,
    durationSeconds: number | null
  ): Promise<void> {
    await settle(() =>
      requireSupabaseClient().rpc('admin_set_knowledge_video', {
        p_place: place,
        p_youtube_id: youtubeId,
        p_duration_seconds: durationSeconds
      })
    );
  }
};
