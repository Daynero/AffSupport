import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import type { PreviewNeighbors } from './previewNeighbors';

/** What the viewer needs to know of a file; narrower than the explorer's row. */
interface Shown {
  id: string;
  name: string;
  category: TeamMaterialRow['category'];
  fileExtension?: TeamMaterialRow['fileExtension'];
  labels?: readonly string[];
  companionKind?: string | null;
}

/** Where a key belongs to the thing the focus is on, not to the viewer (090, FR-035). */
const OWN_ARROWS =
  'input, textarea, select, video, [contenteditable], [role="slider"], [role="menu"], [role="listbox"], [role="tree"]';

function shown(row: TeamMaterialRow): Shown {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    fileExtension: row.fileExtension,
    labels: row.labels,
    companionKind: row.companionKind
  };
}

/**
 * ←/→ between the files of the folder the viewer was opened from, «3 з 36», and what happens to the
 * viewer when the file it shows is taken away (090, FR-035).
 *
 * Arrow keys are the viewer's only when the focus is not on something that reads them itself: a text
 * field, a menu, and above all the video player, where they seek. The player keeps them once it has
 * been pressed or tabbed to; with the focus anywhere else in the viewer — the header, the picture,
 * nothing — they change the file.
 */
export function usePreviewStepping({
  requested,
  neighbors,
  onStep,
  onClose,
  beforeStep
}: {
  requested: Shown;
  neighbors: PreviewNeighbors | null;
  onStep?: (material: Shown) => void;
  onClose: () => void;
  /** Runs before a step lands, so one file's retries are not carried over to the next. */
  beforeStep?: () => void;
}) {
  /* The file stepped to, tied to the file the shell asked for: when the shell opens another one,
     what was stepped to is forgotten. */
  const [stepped, setStepped] = useState<{ from: string; id: string } | null>(null);
  const currentId = stepped && stepped.from === requested.id ? stepped.id : requested.id;
  const rows = neighbors?.rows;
  const index = rows ? rows.findIndex(row => row.id === currentId) : -1;
  const row = rows && index >= 0 ? rows[index] : null;
  /* The row's own name and tags, so a rename made from the header shows at once. */
  const material = useMemo<Shown>(
    () =>
      row ? shown(row) : currentId === requested.id ? requested : { ...requested, id: currentId },
    [row, currentId, requested]
  );
  const lastIndex = useRef(index);
  if (index >= 0) lastIndex.current = index;
  /* Set when the file may have gone from the folder: a move, a trash, or any change. */
  const [changed, setChanged] = useState(false);

  const go = useCallback(
    (to: TeamMaterialRow | undefined) => {
      if (!to) return;
      beforeStep?.();
      setChanged(false);
      setStepped({ from: requested.id, id: to.id });
      onStep?.(shown(to));
      neighbors?.onStepped?.(to.id);
    },
    [beforeStep, neighbors, onStep, requested.id]
  );
  const step = useCallback(
    (delta: -1 | 1) => {
      if (rows && index >= 0) go(rows[index + delta]);
    },
    [go, index, rows]
  );

  useEffect(() => {
    if (!rows || index < 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(OWN_ARROWS)) return;
      // Another dialog over the viewer (rename, move) keeps its keys to itself.
      const dialog = target?.closest('[role="dialog"]');
      if (dialog && !dialog.classList.contains('team-preview-dialog')) return;
      event.preventDefault();
      step(event.key === 'ArrowLeft' ? -1 : 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [rows, index, step]);

  /* The file is no longer in the folder (trashed, moved): on to the one that took its place, or
     out when there is none. While the explorer still lists it, nothing is decided. */
  useEffect(() => {
    if (!changed || !rows || index >= 0) return;
    if (rows.length === 0) {
      onClose();
      return;
    }
    go(rows[Math.min(lastIndex.current, rows.length - 1)]);
  }, [changed, rows, index, go, onClose]);

  return {
    material,
    /** Null when there is no folder to walk. */
    position: rows && index >= 0 ? { index: index + 1, total: rows.length } : null,
    hasPrevious: index > 0,
    hasNext: rows ? index >= 0 && index < rows.length - 1 : false,
    step,
    row,
    markChanged: () => setChanged(true)
  };
}
