import { useEffect, useRef, useState, type RefObject } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import type { BackgroundMenuActs } from './ExplorerBackgroundMenu';

/**
 * Whether the empty place has any act to offer: the same rule `backgroundMenuEntries` draws, kept
 * here so the shell can ask it without loading the menu's code.
 */
export function backgroundHasActs(acts: BackgroundMenuActs): boolean {
  return acts.canUpload || acts.canPaste || acts.canSelectAll;
}

/** Text the reader has selected, a link, a field: the browser's own menu belongs there. */
const NATIVE_TARGETS = 'input, textarea, select, [contenteditable="true"], a[href]';
/** What is already a control, so the press on it is that control's. */
const CONTROLS =
  'button, [role="button"], [role="menu"], [role="dialog"], thead, [role="columnheader"]';

/**
 * Where a right-click in the folder's list or grid goes (090, FR-007, FR-008):
 *
 * - on one of several checked things — the selection's menu, headed by the count;
 * - on a thing that is not checked, while something is — the selection narrows to that one, and
 *   the thing's own menu opens, as it always did;
 * - on the empty place, beside the tiles or below the last row — the open folder's menu, when
 *   it has anything to offer and this is not the trash or a search.
 *
 * It listens on the zone in the capture phase, ahead of the row's own menu, and takes the click
 * only in the first and the last case. The browser's own menu stays on fields, links and
 * selected text.
 */
export function useExplorerContextRouting({
  zoneRef,
  contentRef,
  enabled,
  rows,
  checked,
  replaceSelection,
  background
}: {
  zoneRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  /** The folder screen: not the trash, not a search. */
  enabled: boolean;
  rows: readonly TeamMaterialRow[];
  checked: ReadonlyMap<string, TeamMaterialRow>;
  replaceSelection: (rows: readonly TeamMaterialRow[]) => void;
  /** Whether the empty place has any act to offer right now. */
  background: () => boolean;
}) {
  const [selectionAt, setSelectionAt] = useState<{ x: number; y: number } | null>(null);
  const [backgroundAt, setBackgroundAt] = useState<{ x: number; y: number } | null>(null);
  const latest = useRef({ enabled, rows, checked, replaceSelection, background });
  latest.current = { enabled, rows, checked, replaceSelection, background };

  useEffect(() => {
    const zone = zoneRef.current;
    if (!zone) return;
    const onContextMenu = (event: MouseEvent) => {
      const now = latest.current;
      if (!now.enabled) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest(NATIVE_TARGETS)) return;
      if ((window.getSelection?.()?.toString() ?? '').trim() !== '') return;
      const content = contentRef.current;
      const at = { x: event.clientX, y: event.clientY };
      const rowEl = target.closest<HTMLElement>('[data-material-id]');
      if (rowEl) {
        const id = rowEl.dataset.materialId;
        const row = now.rows.find(candidate => candidate.id === id);
        if (!row || (content && !content.contains(rowEl))) return;
        if (now.checked.has(row.id)) {
          if (now.checked.size < 2) return;
          event.preventDefault();
          event.stopPropagation();
          setBackgroundAt(null);
          setSelectionAt(at);
          return;
        }
        // The thing's own menu follows; the selection is only this thing from now on. The pane is
        // not opened by a right-click: it would move the list under the menu.
        if (now.checked.size > 0) now.replaceSelection([row]);
        return;
      }
      if (target.closest(CONTROLS)) return;
      if (!(target === zone || content?.contains(target))) return;
      if (!now.background()) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectionAt(null);
      setBackgroundAt(at);
    };
    zone.addEventListener('contextmenu', onContextMenu, true);
    return () => zone.removeEventListener('contextmenu', onContextMenu, true);
  }, [zoneRef, contentRef]);

  return {
    selectionAt,
    backgroundAt,
    closeSelection: () => setSelectionAt(null),
    closeBackground: () => setBackgroundAt(null)
  };
}
