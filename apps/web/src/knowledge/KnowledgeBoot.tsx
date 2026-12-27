import { lazy, Suspense, useEffect, useState } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { KNOWLEDGE_UI_ENABLED } from '../lib/knowledge-flag';
import { useBrowserRoute } from '../lib/navigation';
import {
  KNOWLEDGE_ATLAS_EVENT,
  forgetKnowledgeRead,
  rawHasPin,
  readKnowledgeRaw
} from './knowledge-read';

const KnowledgeRoot = lazy(() =>
  import('./KnowledgeRoot').then(
    module => ({ default: module.KnowledgeRoot }),
    () => ({ default: () => null })
  )
);

/**
 * 094 — all the knowledge guide puts in the signed-in first screens: one read of the person's
 * state in idle time after the first frame, and the `import()` of the guide's root when the
 * read has a pin to draw or the atlas is asked for (`?knowledge=` in the address, or the
 * account menu). No places, texts or rules here — those are in the lazy root.
 */
export function KnowledgeBoot() {
  return KNOWLEDGE_UI_ENABLED ? <ActiveKnowledgeBoot /> : null;
}

function ActiveKnowledgeBoot() {
  const auth = useOptionalAuth();
  const userId = auth?.status === 'authenticated' ? (auth.user?.id ?? null) : null;
  const atlasInAddress = useBrowserRoute().includes('knowledge=');
  const [wanted, setWanted] = useState<string | null>(null);

  useEffect(() => {
    setWanted(null);
    if (!userId) return forgetKnowledgeRead();
    const want = () => setWanted(userId);
    window.addEventListener(KNOWLEDGE_ATLAS_EVENT, want);
    const read = () =>
      readKnowledgeRaw(userId).then(
        data => rawHasPin(data) && want(),
        () => undefined
      );
    // Safari has no requestIdleCallback: a zero timeout after the first frame stands in.
    const idleApi = typeof requestIdleCallback === 'function';
    let idle = 0;
    const frame = requestAnimationFrame(() => {
      idle = idleApi ? requestIdleCallback(read) : window.setTimeout(read, 0);
    });
    return () => {
      window.removeEventListener(KNOWLEDGE_ATLAS_EVENT, want);
      cancelAnimationFrame(frame);
      if (idleApi) cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, [userId]);

  // Once fetched, the root stays until the person signs out: closing the atlas must not drop
  // the store and its one read.
  useEffect(() => {
    if (userId && atlasInAddress) setWanted(userId);
  }, [atlasInAddress, userId]);

  if (!userId || wanted !== userId) return null;
  return (
    <Suspense fallback={null}>
      <KnowledgeRoot userId={userId} />
    </Suspense>
  );
}
