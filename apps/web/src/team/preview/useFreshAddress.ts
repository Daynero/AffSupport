import { useRef } from 'react';
import type { TeamPreviewResult } from '@video-compressor/shared';

type Media = Extract<TeamPreviewResult, { kind: 'media' }>;

/**
 * A file's address lives for minutes, and a viewer stays open longer. The browser asks a dead
 * address again and again for half a minute before it says so, so a viewer that opens a file,
 * runs out of data or is told of an error calls this: past the address's end it asks for another
 * one, once at a time. It answers whether the file has another address now.
 */
export function useFreshAddress(
  media: Pick<Media, 'expiresAt'> | null,
  ask: () => Promise<TeamPreviewResult>,
  take: (next: Media) => void
): () => Promise<boolean> {
  const asking = useRef<Promise<boolean> | null>(null);
  /** A clock that calls a new address dead can judge none of them. */
  const clockIsWrong = useRef(false);
  const renew = async () => {
    try {
      const next = await ask();
      if (next.kind !== 'media') return false;
      clockIsWrong.current = !(Date.parse(next.expiresAt) > Date.now());
      take(next);
      return true;
    } catch {
      return false;
    } finally {
      asking.current = null;
    }
  };
  return async () => {
    if (asking.current) return asking.current;
    if (!media || clockIsWrong.current || Date.parse(media.expiresAt) > Date.now()) return false;
    return (asking.current = renew());
  };
}
