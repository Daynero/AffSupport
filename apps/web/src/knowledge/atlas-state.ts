import { useSyncExternalStore } from 'react';
import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { useBrowserRoute } from '../lib/navigation';
import { parseTeamRoute } from '../team/routes';

/**
 * 094 — whether the atlas is open, and on which article: all the first screens need to know
 * to fetch it. Opening, leafing and closing are in `atlas.ts`.
 *
 * Inside a space the address is the truth (`?knowledge=1` or `?knowledge=<place>`, the rule in
 * history-rules.ts). Anywhere else — a tool page, the account — it is this module's own
 * state, with no address, because those pages have no history of surfaces to step back
 * through.
 */

export interface AtlasRequest {
  open: boolean;
  /** The article shown; null is the atlas's first page. */
  place: KnowledgePlaceId | null;
  /** Inside a space: the place sections can be opened from the article. */
  spaceId: string | null;
}

type LocalAtlas = { open: boolean; place: KnowledgePlaceId | null };
let local: LocalAtlas = { open: false, place: null };
const listeners = new Set<() => void>();

export function setLocalAtlas(next: LocalAtlas) {
  local = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAtlasRequest(): AtlasRequest {
  const route = useBrowserRoute();
  const state = useSyncExternalStore(
    subscribe,
    () => local,
    () => local
  );
  const team = parseTeamRoute(route);
  if (team?.kind === 'space') {
    const value = team.query.knowledge ?? null;
    return {
      open: value !== null,
      place: value && isKnowledgePlace(value) ? value : null,
      spaceId: team.spaceId
    };
  }
  return { open: state.open, place: state.place, spaceId: null };
}

export function resetAtlasForTests() {
  setLocalAtlas({ open: false, place: null });
}
