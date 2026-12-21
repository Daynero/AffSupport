import type { KnowledgePlaceId } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { currentRoute, leaveTo, navigateTo } from '../lib/navigation';
import { buildTeamRoute, parseTeamRoute } from '../team/routes';
import { steppedBackTo } from '../team/workspace/history-rules';
import { setLocalAtlas } from './atlas-state';

export type { AtlasRequest } from './atlas-state';

/**
 * 094 — opening the atlas, leafing through it and closing it. Inside a space each is a move
 * of the address (opening is an entry, another article replaces it, closing steps back with
 * `leaveTo`); elsewhere it is the local state in `atlas-state.ts`.
 */

export type AtlasSource = 'menu' | 'popover' | 'palette' | 'help' | 'link';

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
  else {
    setLocalAtlas({ open: true, place: options.place ?? null });
    // KNOWLEDGE_ATLAS_EVENT (knowledge-read.ts), spelled out: importing it would pull the
    // shell's read into this lazy chunk's graph and split it out of the shell.
    window.dispatchEvent(new Event('soty:knowledge-atlas'));
  }
}

/** Another article inside the open atlas: the address is replaced, not added to. */
export function showAtlasPlace(place: KnowledgePlaceId | null) {
  const route = withKnowledge(place ?? '1');
  if (route) navigateTo(route, { replace: true, motion: 'none' });
  else setLocalAtlas({ open: true, place });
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
  setLocalAtlas({ open: false, place: null });
}
