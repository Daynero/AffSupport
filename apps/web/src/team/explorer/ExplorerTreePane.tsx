import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Drawer, Splitter } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { NARROW_LG_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { boundedNumber, persistedViewKey, usePersistedState } from '../persistedView';
import { FolderTree } from './FolderTree';
import type { ExplorerRoom } from './useExplorerSidePanel';

/** The folder tree's width (070, FR-006): what it was (280, the old column's widest), and the
 *  bounds the edge moves between. */
export const TREE_WIDTH = { initial: 280, min: 200, max: 480 } as const;

/**
 * Where the folder tree lives (070, US2, out of `ExplorerShell`).
 *
 * From 1024 px up it is a column whose edge moves (FR-006): 200–480 px by the pointer or the
 * arrows, kept per space in this browser and stored once, when the edge is let go. Up to and
 * including 1024 px it is a drawer opened from the toolbar (FR-007) that closes when a folder
 * is chosen — a block over the list pushed the files below the fold on a tablet.
 *
 * Returns what the shell needs: whether the tree is a drawer, its open state and toggle, the
 * column's width for the surface, and the tree itself, to render first in the surface.
 */
export function useExplorerTreePane({
  room,
  paneOut,
  teamId,
  currentFolderId,
  elsewhere,
  inTrash,
  onOpenTrash,
  onDropMaterials,
  onReset
}: {
  /** The room the side panel leaves, while it is out: with too little for two columns of files
   *  beside the tree, the tree waits in its drawer until the panel is closed. */
  room: ExplorerRoom;
  /** Whether the panel is out beside a tree this wide. */
  paneOut: (tree: number | null) => boolean;
  teamId: string;
  currentFolderId: string | null;
  elsewhere: boolean;
  inTrash: boolean;
  onOpenTrash: () => void;
  onDropMaterials?: (folderDriveId: string, materialIds: string[]) => void;
  onReset?: () => void;
}): {
  asDrawer: boolean;
  open: boolean;
  toggle: () => void;
  surfaceStyle: CSSProperties | undefined;
  /** The column's width in pixels; null in a window where the tree is never a column. */
  column: number | null;
  tree: ReactNode;
  /** What a drop on a place outside the tree (the crumbs) is handed to: the tree's own. */
  onDropMaterials: ((target: string, materialIds: string[]) => void) | undefined;
} {
  const { t } = useI18n();
  const narrow = useMediaQuery(NARROW_LG_QUERY);
  const [open, setOpen] = useState(false);
  const [stored, setStored] = usePersistedState(
    persistedViewKey(teamId, 'explorer.treeWidth'),
    TREE_WIDTH.initial,
    boundedNumber(TREE_WIDTH.min, TREE_WIDTH.max)
  );
  /* While the edge is held the width follows the pointer; it is stored when it is let go. */
  const [dragged, setDragged] = useState<number | null>(null);
  const width = dragged ?? stored;
  const asDrawer = narrow || (paneOut(width) && room.crowded(width));

  /* A folder chosen in the drawer is where the reader wanted to go: the drawer has done its
     job. And a window that grows past the drawer's width leaves nothing open. */
  const lastFolder = useRef(currentFolderId);
  useEffect(() => {
    if (lastFolder.current === currentFolderId) return;
    lastFolder.current = currentFolderId;
    setOpen(false);
  }, [currentFolderId]);
  useEffect(() => {
    if (!asDrawer) setOpen(false);
  }, [asDrawer]);

  const folders = (
    <FolderTree
      elsewhere={elsewhere}
      inTrash={inTrash}
      onOpenTrash={() => {
        setOpen(false);
        onOpenTrash();
      }}
      onDropMaterials={onDropMaterials}
      onReset={onReset}
    />
  );
  const tree = asDrawer ? (
    <Drawer
      open={open}
      side="left"
      size="sm"
      title={t('teamExplorerTreeLabel')}
      className="team-explorer-tree-drawer"
      onClose={() => setOpen(false)}
    >
      {folders}
    </Drawer>
  ) : (
    <>
      {folders}
      <Splitter
        className="team-explorer-tree-splitter"
        label={t('teamExplorerTreeWidth')}
        value={width}
        min={TREE_WIDTH.min}
        max={TREE_WIDTH.max}
        onChange={setDragged}
        onChangeEnd={next => {
          setStored(next);
          setDragged(null);
        }}
      />
    </>
  );
  const surfaceStyle = useMemo(
    () => (asDrawer ? undefined : ({ '--explorer-tree-width': `${width}px` } as CSSProperties)),
    [asDrawer, width]
  );
  return {
    asDrawer,
    open,
    toggle: () => setOpen(value => !value),
    surfaceStyle,
    column: narrow ? null : width,
    tree,
    onDropMaterials
  };
}
