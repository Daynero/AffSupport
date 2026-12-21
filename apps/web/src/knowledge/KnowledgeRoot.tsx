import { Suspense, useEffect } from 'react';
import { useAtlasRequest } from './atlas-state';
import {
  anyPinToShow,
  ensureKnowledgeLoaded,
  resetKnowledgeStore,
  useKnowledgeSnapshot
} from './knowledge-store';
import { KnowledgeBoundary } from './KnowledgeBoundary';
import { LazyAtlas, LazyKnowledgeLayer } from './LazyKnowledge';

/*
 * Every other way into the guide comes through this chunk too — the menu's atlas, the account
 * page's switch — and it carries the glyph and the marks. A module two lazy entries shared would
 * otherwise get a small chunk of its own; one chunk is one request and one wrapper. The layer
 * and the surface, fetched only from here, find all of it already loaded.
 */
export { openKnowledgeAtlas } from './atlas';
export { KnowledgeGuidesSwitch } from './KnowledgeGuidesSwitch';
export { KnowledgeGlyph } from './KnowledgeGlyph';
export { formatVideoLength } from './knowledge-marks';

/**
 * 094 — the guide's lazy root: fetched by KnowledgeBoot only once the read says there is a pin
 * to draw, or the atlas is asked for. It holds the store, the places and the rule of what to
 * show; the pins' layer and the atlas are two more chunks behind it.
 */
export function KnowledgeRoot({ userId }: { userId: string }) {
  const snapshot = useKnowledgeSnapshot();
  const atlas = useAtlasRequest();

  // Boot has already waited for idle time, and the read it made is the one taken here.
  useEffect(() => {
    ensureKnowledgeLoaded(userId, { immediate: true });
  }, [userId]);
  // Boot lets go of the root only when nobody is signed in.
  useEffect(() => resetKnowledgeStore, []);

  if (snapshot.userId !== userId) return null;
  return (
    <KnowledgeBoundary>
      <Suspense fallback={null}>
        {anyPinToShow(snapshot) && <LazyKnowledgeLayer />}
        {atlas.open && <LazyAtlas request={atlas} />}
      </Suspense>
    </KnowledgeBoundary>
  );
}
