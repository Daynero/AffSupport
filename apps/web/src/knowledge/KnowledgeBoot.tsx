import { Suspense, useEffect } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { useAtlasRequest } from './atlas-state';
import { anyPinToShow, ensureKnowledgeLoaded, useKnowledgeSnapshot } from './knowledge-store';
import { LazyAtlas, LazyKnowledgeLayer } from './LazyKnowledge';

/**
 * 094 — all the knowledge guide puts in the first screens: one read of the person's state,
 * in idle time after the first frame, and the `import()` of what it decides to show.
 *
 * The pins' layer is fetched only after the read, and only when there is a pin to draw (a
 * video, not dismissed, the switch on). The atlas is fetched only when it is opened. Until
 * then not a byte of either.
 */
export function KnowledgeBoot() {
  const auth = useOptionalAuth();
  const userId = auth?.status === 'authenticated' ? (auth.user?.id ?? null) : null;
  const signingOut = !auth || auth.status === 'unauthenticated' || auth.status === 'signing-out';
  const snapshot = useKnowledgeSnapshot();
  const atlas = useAtlasRequest();

  useEffect(() => {
    if (userId) ensureKnowledgeLoaded(userId);
    else if (signingOut) ensureKnowledgeLoaded(null);
  }, [signingOut, userId]);

  if (!userId || snapshot.userId !== userId) return null;
  return (
    <Suspense fallback={null}>
      {anyPinToShow(snapshot) && <LazyKnowledgeLayer />}
      {atlas.open && <LazyAtlas request={atlas} />}
    </Suspense>
  );
}
