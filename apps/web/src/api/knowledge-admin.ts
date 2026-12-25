import type { KnowledgePlaceId } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * 094 — the owner's lists of videos, a place at a time (20270325140000). Its own module,
 * sharing nothing at run time with `knowledge.ts`/`knowledge-writes.ts`: a shared import would
 * split them out of the KnowledgeRoot chunk into a chunk of their own for the admin page's sake.
 */

export interface AdminKnowledgeVideo {
  id: number;
  place: string;
  youtubeId: string | null;
  durationSeconds: number | null;
  titleUk: string;
  titleEn: string;
}

export interface KnowledgeVideoInput {
  /** Null adds the video to the end of the place. */
  id: number | null;
  place: KnowledgePlaceId;
  youtubeId: string;
  durationSeconds: number;
  titleUk: string;
  titleEn: string;
}

async function settle<T>(
  run: () => PromiseLike<{ data: T; error: { message: string } | null }>
): Promise<T> {
  const { data, error } = await withFreshSession(run);
  if (error) throw new Error(error.message || 'KNOWLEDGE_REQUEST_FAILED');
  return data;
}

export const knowledgeAdmin = {
  /** Every place's videos, each place's in its order. */
  async list(): Promise<AdminKnowledgeVideo[]> {
    const rows = await settle(() =>
      requireSupabaseClient().rpc('admin_list_knowledge_place_videos')
    );
    if (!Array.isArray(rows)) throw new Error('INVALID_RESPONSE');
    return rows.map(row => ({
      id: row.id,
      place: row.place,
      youtubeId: row.youtube_id,
      durationSeconds: row.duration_seconds,
      titleUk: row.title_uk ?? '',
      titleEn: row.title_en ?? ''
    }));
  },
  async save(video: KnowledgeVideoInput): Promise<void> {
    await settle(() =>
      requireSupabaseClient().rpc('admin_save_knowledge_place_video', {
        p_id: video.id,
        p_place: video.place,
        p_youtube_id: video.youtubeId,
        p_duration_seconds: video.durationSeconds,
        p_title_uk: video.titleUk,
        p_title_en: video.titleEn
      })
    );
  },
  async remove(id: number): Promise<void> {
    await settle(() =>
      requireSupabaseClient().rpc('admin_remove_knowledge_place_video', { p_id: id })
    );
  },
  /** The whole new order of a place; refused when its videos changed meanwhile. */
  async order(place: KnowledgePlaceId, ids: number[]): Promise<void> {
    await settle(() =>
      requireSupabaseClient().rpc('admin_order_knowledge_place_videos', {
        p_place: place,
        p_ids: ids
      })
    );
  }
};
