import { useEffect, useRef } from 'react';
import { onPreviewClosed } from '../preview/previewNeighbors';
import { useExplorer } from './ExplorerProvider';

/** How long after the viewer closes the address may still put its own highlight back. */
const SETTLE_MS = 2000;

/**
 * After the viewer closes, the file looked at last is the highlighted one, in view (090, FR-035).
 *
 * Closing goes back in the address to the file the viewer was opened from, and the explorer
 * highlights what the address names — a moment after the close. So the highlight is set at the
 * close and set again if that one moment puts the opening file back.
 */
export function useReturnToViewedFile(): void {
  const { select, selectedId } = useExplorer();
  const pending = useRef<{ opened: string; last: string; until: number } | null>(null);
  const reveal = (id: string) =>
    window.requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-material-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    );

  const selectRef = useRef(select);
  selectRef.current = select;
  useEffect(
    () =>
      onPreviewClosed(({ opened, last }) => {
        pending.current = { opened, last, until: Date.now() + SETTLE_MS };
        selectRef.current(last);
        reveal(last);
      }),
    []
  );

  useEffect(() => {
    const wait = pending.current;
    if (!wait) return;
    if (Date.now() > wait.until) {
      pending.current = null;
      return;
    }
    if (selectedId === wait.opened) {
      pending.current = null;
      selectRef.current(wait.last);
      reveal(wait.last);
    }
  }, [selectedId]);
}
