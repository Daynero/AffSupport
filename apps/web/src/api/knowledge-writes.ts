import type { KnowledgePlaceId } from '@video-compressor/shared';
import {
  isObject,
  positive,
  rpc,
  settle,
  type AdminKnowledgeVideo,
  type KnowledgeMarkEvent
} from './knowledge';

/**
 * 094 — what the knowledge guide writes: a person's marks on a place, the switch, and the
 * owner's table of videos. Kept out of the first screens: only the pins' popover, the atlas,
 * the account page and the admin page import it.
 */

export const knowledgeWrites = {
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
