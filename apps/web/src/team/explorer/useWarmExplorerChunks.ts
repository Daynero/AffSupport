import { useEffect, type RefObject } from 'react';
import { warmSelection } from './lazySelection';
import { warmBackgroundMenu } from './lazyBackgroundMenu';

/**
 * Fetches the explorer's lazy chunks before they are needed: the selection's on the first press
 * or key inside the explorer, the empty place's menu on the first right-click or hover. Each
 * fetch happens once.
 */
export function useWarmExplorerChunks(surfaceRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const warm = {
      pointerdown: warmSelection,
      keydown: warmSelection,
      contextmenu: warmBackgroundMenu,
      pointerenter: warmBackgroundMenu
    };
    const entries = Object.entries(warm) as [string, () => void][];
    for (const [type, run] of entries) surface.addEventListener(type, run, { passive: true });
    return () => {
      for (const [type, run] of entries) surface.removeEventListener(type, run);
    };
  }, [surfaceRef]);
}
