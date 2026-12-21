import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * 094 — the one `knowledge_guide_state()` of a person's session, as the database gave it.
 *
 * Kept apart and small because it is in the first screens' code: KnowledgeBoot asks for it in
 * idle time, and the guide's lazy code (the store) takes the same answer instead of asking
 * again. A failed read stays failed until another person signs in — never a retry loop.
 */
/**
 * atlas.ts says it opened the atlas outside a space, where the address does not carry it.
 * atlas.ts spells the same string rather than importing it: an import would make this module
 * shared with the menu's lazy code and cut it (and KnowledgeBoot) out of the shell's chunk.
 */
export const KNOWLEDGE_ATLAS_EVENT = 'soty:knowledge-atlas';

let cached: { userId: string; answer: Promise<unknown> } | null = null;

export function readKnowledgeRaw(userId: string): Promise<unknown> {
  if (cached?.userId !== userId)
    cached = {
      userId,
      answer: withFreshSession(() => requireSupabaseClient().rpc('knowledge_guide_state')).then(
        ({ data, error }) => {
          if (error) throw new Error(error.message || 'KNOWLEDGE_REQUEST_FAILED');
          return data;
        }
      )
    };
  return cached.answer;
}

/** Sign-out: the next person's read is their own. */
export function forgetKnowledgeRead() {
  cached = null;
}

/**
 * Whether the answer has a pin to draw — the guide's switch on, and a video whose current
 * version was not set aside with «Більше не показувати». The same rule as the store's
 * `anyPinToShow`, on the raw answer, so the layer's code is fetched only when it will draw.
 */
export function rawHasPin(data: unknown): boolean {
  const state = data as {
    enabled?: boolean;
    videos?: { place: string; version: number }[];
    progress?: { place: string; video_version: number; dismissed?: boolean }[];
  } | null;
  if (!state || state.enabled === false) return false;
  return (state.videos ?? []).some(
    video =>
      !(state.progress ?? []).some(
        row => row.place === video.place && row.video_version === video.version && row.dismissed
      )
  );
}
