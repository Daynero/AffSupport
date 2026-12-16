import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Peaks } from '../../inserts/waveform';
import type { ClipFacts, ClipSprite, MediaLibrary } from '../montage/types';

/*
 * The media library read from a component: drawn again only when the answer about this very
 * file changed (types.ts `MediaLibrary`). A null key is a file that is not chosen yet.
 */

export function useFacts(library: MediaLibrary, key: string | null): ClipFacts | null {
  const read = useCallback(() => (key ? library.facts(key) : null), [library, key]);
  return useSyncExternalStore(library.subscribe, read, read);
}

/**
 * What is known of several files: the same array until one of these very files changed, so it
 * can stand in a dependency list. `keys` is kept by the caller between renders.
 */
export function useFactsOf(library: MediaLibrary, keys: readonly string[]): readonly ClipFacts[] {
  const last = useRef<readonly ClipFacts[]>([]);
  const read = useCallback(() => {
    const before = last.current;
    const next = keys.flatMap(key => library.facts(key) ?? []);
    if (next.length === before.length && next.every((facts, at) => facts === before[at]))
      return before;
    last.current = next;
    return next;
  }, [library, keys]);
  return useSyncExternalStore(library.subscribe, read, read);
}

export function useSprite(library: MediaLibrary, key: string | null): ClipSprite | null {
  const read = useCallback(() => (key ? library.sprite(key) : null), [library, key]);
  return useSyncExternalStore(library.subscribe, read, read);
}

export function useTile(library: MediaLibrary, key: string | null): string | null {
  const read = useCallback(() => (key ? library.tile(key) : null), [library, key]);
  return useSyncExternalStore(library.subscribe, read, read);
}

/** undefined: still being read; null: the file has no sound, or it cannot be read. */
export function usePeaks(library: MediaLibrary, key: string | null): Peaks | null | undefined {
  const [read, setRead] = useState<{ key: string; peaks: Peaks | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let current = true;
    void library.peaks(key).then(peaks => current && setRead({ key, peaks }));
    return () => {
      current = false;
    };
  }, [library, key]);
  return key === null ? null : read?.key === key ? read.peaks : undefined;
}
