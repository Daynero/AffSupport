import { useSyncExternalStore } from 'react';
import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { currentRoute, leaveTo, navigateTo, useBrowserRoute } from '../lib/navigation';
import { buildTeamRoute, parseTeamRoute } from '../team/routes';
import { steppedBackTo } from '../team/workspace/history-rules';

/**
 * 094 — whether the atlas is open, and on which article.
 *
 * Inside a space the address is the truth (`?knowledge=1` or `?knowledge=<place>`, the rule in
 * history-rules.ts): opening is an entry, another article replaces it, closing steps back
 * (`leaveTo`). Anywhere else — a tool page, the account — it is this module's own state, with
 * no address, because those pages have no history of surfaces to step back through.
 */

export type AtlasSource = 'menu' | 'popover' | 'palette' | 'help' | 'link';

export interface AtlasRequest {
  open: boolean;
  /** The article shown; null is the atlas's first page. */
  place: KnowledgePlaceId | null;
  /** Inside a space: the place sections can be opened from the article. */
  spaceId: string | null;
}

let local: { open: boolean; place: KnowledgePlaceId | null } = { open: false, place: null };
const listeners = new Set<() => void>();

function setLocal(next: typeof local) {
  local = next;
  for (const listener of listeners) listener();
}

function spaceHere() {
  const route = parseTeamRoute(currentRoute());
  return route?.kind === 'space' ? route : null;
}

function withKnowledge(value: string | null): string | null {
  const route = spaceHere();
  if (!route) return null;
  return buildTeamRoute({
    spaceId: route.spaceId,
    section: route.section,
    query: { ...route.query, knowledge: value }
  });
}

export function openKnowledgeAtlas(options: {
  place?: KnowledgePlaceId | null;
  source: AtlasSource;
}) {
  analytics.track('knowledge_almanac_opened', {
    source_kind: options.source,
    ...(options.place ? { feature_identifier: options.place } : {})
  });
  const route = withKnowledge(options.place ?? '1');
  if (route) navigateTo(route);
  else setLocal({ open: true, place: options.place ?? null });
}

/** Another article inside the open atlas: the address is replaced, not added to. */
export function showAtlasPlace(place: KnowledgePlaceId | null) {
  const route = withKnowledge(place ?? '1');
  if (route) navigateTo(route, { replace: true, motion: 'none' });
  else setLocal({ open: true, place });
}

export function closeKnowledgeAtlas() {
  const here = spaceHere();
  if (here && here.query.knowledge) {
    const route = withKnowledge(null)!;
    leaveTo(route, {
      motion: 'none',
      cameFrom: previous =>
        steppedBackTo(
          parseTeamRoute(previous),
          { spaceId: here.spaceId, section: here.section, query: here.query },
          ['knowledge']
        )
    });
    return;
  }
  setLocal({ open: false, place: null });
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
  setLocal({ open: false, place: null });
}
