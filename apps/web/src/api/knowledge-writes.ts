import type { KnowledgePlaceId } from '@video-compressor/shared';
import { rpc, settle, type KnowledgeMarkEvent } from './knowledge';

/**
 * 094 — what a person's knowledge guide writes: their marks on a place and the switch. It rides
 * in the KnowledgeRoot chunk with the store; the owner's table is `knowledge-admin.ts`.
 */

export const knowledgeWrites = {
  async mark(place: KnowledgePlaceId, version: number, event: KnowledgeMarkEvent): Promise<void> {
    await settle(() =>
      rpc().rpc('knowledge_guide_mark', { p_place: place, p_version: version, p_event: event })
    );
  },
  async setEnabled(enabled: boolean): Promise<void> {
    await settle(() => rpc().rpc('set_knowledge_guides_enabled', { p_enabled: enabled }));
  }
};
