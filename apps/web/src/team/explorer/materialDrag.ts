import { useCallback, useState, type DragEvent } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { fileCountKey, useI18n } from '../../i18n';
import { DRAG_TYPE } from './rowKinds';

/**
 * The two places a drop can land that are not a folder: the root («Усі файли», in the tree and
 * the first crumb) and the trash. They travel through the one drop callback as these words, so
 * the tree, the crumbs and the list need no second door (FR-029).
 */
export const ROOT_DROP = '__root__';
export const TRASH_DROP = '__trash__';

/**
 * The handlers of a place that takes a drop but is not a row: highlight while a drag is over it,
 * and hand the dragged ids to the callback. The same on the tree's rows and the crumbs.
 */
export function dropZoneProps({
  target,
  onDropMaterials,
  active,
  setActive
}: {
  target: string;
  onDropMaterials: ((target: string, ids: string[]) => void) | undefined;
  active: boolean;
  setActive: (active: boolean) => void;
}) {
  if (!onDropMaterials) return { className: undefined };
  return {
    className: active ? 'is-drop-target' : undefined,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      setActive(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setActive(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const raw = event.dataTransfer.getData(DRAG_TYPE);
      setActive(false);
      if (!raw) return;
      event.preventDefault();
      event.stopPropagation();
      onDropMaterials(target, raw.split(',').filter(Boolean));
    }
  };
}

/**
 * Dragging files onto a folder moves them there (011, 024) — the way Drive does it, with the move's
 * Undo on the toast. It was there and nobody could tell: the browser drew the whole row as the
 * ghost, only the one row under the pointer went even when forty were ticked, and only the tree on
 * the left took the drop. Now the ticked files go together, the ghost says what is going, and a
 * folder in the list or the grid takes the drop as well.
 */
export function useMaterialDrag({
  selectedIds,
  rows,
  onDropMaterials
}: {
  selectedIds: ReadonlySet<string>;
  rows: readonly TeamMaterialRow[];
  /** Absent where the reader may not move files: nothing is draggable then. */
  onDropMaterials?: (folderDriveId: string, materialIds: string[]) => void;
}) {
  const { t, language } = useI18n();
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const dragProps = useCallback(
    (row: TeamMaterialRow) => {
      if (!onDropMaterials) return {};
      return {
        draggable: true,
        onDragStart: (event: DragEvent<HTMLElement>) => {
          const ids = selectedIds.has(row.id)
            ? rows.filter(item => selectedIds.has(item.id)).map(item => item.id)
            : [row.id];
          event.dataTransfer.setData(DRAG_TYPE, ids.join(','));
          event.dataTransfer.effectAllowed = 'move';
          const label =
            ids.length === 1
              ? row.name
              : t(fileCountKey(language, ids.length), { count: ids.length });
          showGhost(event, label);
        },
        onDragOver: (event: DragEvent<HTMLElement>) => {
          if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropTarget(row.id);
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDropTarget(current => (current === row.id ? null : current));
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          const raw = event.dataTransfer.getData(DRAG_TYPE);
          setDropTarget(null);
          if (!raw) return;
          event.preventDefault();
          event.stopPropagation();
          onDropMaterials(row.driveFileId, raw.split(',').filter(Boolean));
        }
      };
    },
    [language, onDropMaterials, rows, selectedIds, t]
  );

  return { dragProps, dropTarget };
}

function showGhost(event: DragEvent<HTMLElement>, label: string) {
  if (typeof document === 'undefined' || !event.dataTransfer.setDragImage) return;
  const ghost = document.createElement('div');
  ghost.className = 'team-explorer-drag-ghost';
  ghost.textContent = label;
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage(ghost, -12, -12);
  window.setTimeout(() => ghost.remove(), 0);
}
