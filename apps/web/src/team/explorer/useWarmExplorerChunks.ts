import { useEffect, type RefObject } from 'react';
import { warmSelection } from './lazySelection';
import { warmBackgroundMenu } from './lazyBackgroundMenu';
import { warmUploadDialogs } from './lazyUploadDialogs';
import { preloadDeleteWindow } from '../LazyDeleteItemsDialog';

/**
 * Fetches the explorer's lazy chunks before they are needed: the selection's and the
 * delete window's on the first press or key inside the explorer, the empty place's menu on the first right-click or hover, the upload dialogs when files are
 * dragged over the window (the toolbar warms them when choosing files starts). Each
 * fetch happens once.
 */
export function useWarmExplorerChunks(surfaceRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const warmPressed = () => {
      warmSelection();
      void preloadDeleteWindow();
    };
    const warm = {
      pointerdown: warmPressed,
      keydown: warmPressed,
      contextmenu: warmBackgroundMenu,
      pointerenter: warmBackgroundMenu
    };
    const entries = Object.entries(warm) as [string, () => void][];
    for (const [type, run] of entries) surface.addEventListener(type, run, { passive: true });
    // Files dragged in from the desktop will end in a question or a conflict; the pointer is not
    // over the explorer yet, so this one listens on the window.
    const onDragEnter = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) warmUploadDialogs();
    };
    window.addEventListener('dragenter', onDragEnter, { passive: true });
    return () => {
      for (const [type, run] of entries) surface.removeEventListener(type, run);
      window.removeEventListener('dragenter', onDragEnter);
    };
  }, [surfaceRef]);
}
