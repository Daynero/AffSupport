import { useRef } from 'react';
import type { TeamPreviewResult } from '@video-compressor/shared';

type Media = Extract<TeamPreviewResult, { kind: 'media' }>;

/**
 * A file's address lives for minutes, and a viewer stays open longer. The browser asks a dead
 * address again and again for half a minute before it says so, so a viewer that opens a file, or
 * runs out of data, calls this: past the address's end it asks for another one, once at a time.
 */
export function useFreshAddress(
  media: Pick<Media, 'expiresAt'> | null,
  ask: () => Promise<TeamPreviewResult>,
  take: (next: Media) => void
): () => void {
  const asking = useRef(false);
  return () => {
    if (!media || asking.current || !(Date.parse(media.expiresAt) <= Date.now())) return;
    asking.current = true;
    void ask().then(
      next => {
        if (next.kind !== 'media') return;
        // A clock that calls a new address dead can judge none of them: no more asking.
        asking.current = !(Date.parse(next.expiresAt) > Date.now());
        take(next);
      },
      () => {
        asking.current = false;
      }
    );
  };
}
