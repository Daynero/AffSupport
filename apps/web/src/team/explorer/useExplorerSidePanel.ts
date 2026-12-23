import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type RefObject
} from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import {
  NO_PANEL,
  SIDE_PANEL_WIDTH,
  useInnerWidth,
  useSidePanelWidth,
  type SidePanelSize
} from '../../components/ui/useSidePanelWidth';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { SIDE_PANEL } from '../../lib/side-panel-flag';
import { useMediaQuery } from '../../lib/useMediaQuery';
import type { ExplorerView } from '../routes';
import { panelWidthForColumns, tileFit, tilesIn } from './tileFit';
import { LIST_MOVERS } from './useExplorerRowFacts';
import { scrollTarget, shiftScroll, viewportTop } from './useVisibleRowAnchor';

/* The sheet's own numbers (`explorer.css`): the smallest tile, the smallest folder line, the gap
   between tiles and the gap between the columns. */
const TILE_MIN = 184;
const FOLDER_MIN = 232;
const TILE_GAP = 12;
const COLUMN_GAP = 16;
/** What a list of rows keeps before the panel may grow: a row with its name. */
const ROWS_FLOOR = 380;
const FULL_SCREEN = '(max-width: 768px)';

/** The space the files, the tree and the panel share, and what the files need of it. */
export interface ExplorerRoom {
  inner: number;
  /** The files' width with no panel out, beside a tree this wide (null — no tree). */
  full: (tree: number | null) => number;
  /** What the files keep whatever the panel wants: two of their tiles, or a row with its name. */
  floor: (tree: number | null) => number;
  /** Whether the tree, the files' floor and the narrowest panel do not fit side by side. */
  crowded: (tree: number) => boolean;
}

function useRoom(surfaceRef: RefObject<HTMLElement | null>, view: ExplorerView): ExplorerRoom {
  const inner = useInnerWidth(surfaceRef, SIDE_PANEL);
  return useMemo(() => {
    const full = (tree: number | null) =>
      Math.max(0, inner - (tree === null ? 0 : tree + COLUMN_GAP));
    const floor = (tree: number | null) =>
      view === 'grid' ? 2 * tileFit(full(tree), TILE_MIN, TILE_GAP).size + TILE_GAP : ROWS_FLOOR;
    return {
      inner,
      full,
      floor,
      crowded: tree =>
        inner > 0 && full(tree) - COLUMN_GAP - SIDE_PANEL_WIDTH.min < Math.floor(floor(tree))
    };
  }, [inner, view]);
}

const NO_ROOM: ExplorerRoom = { inner: 0, full: () => 0, floor: () => 0, crowded: () => false };

/** `useRoom`; in a build without the panel, nothing (`lib/side-panel-flag.ts`). */
export const useExplorerRoom: typeof useRoom =
  import.meta.env.VITE_SIDE_PANEL === false ? () => NO_ROOM : useRoom;

/**
 * The files beside the shared side panel: how wide the panel may be, the size the tiles keep, and
 * where the eye is while the row gets shorter or longer.
 *
 * Opening the panel, closing it and moving its edge re-flow the tiles and never re-size them. The
 * chosen file (or, with none in sight, the first one that is) stays at the height it was pressed
 * at: the page is scrolled by as much as the file was moved, and every tile travels to its place.
 */
function useBesidePanel({
  room,
  mainRef,
  shown,
  view,
  treePane,
  selectedId
}: {
  room: ExplorerRoom;
  mainRef: RefObject<HTMLElement | null>;
  shown: boolean;
  view: ExplorerView;
  treePane: { asDrawer: boolean; column: number | null; surfaceStyle: CSSProperties | undefined };
  selectedId: string | null;
}): {
  size: SidePanelSize;
  style: CSSProperties | undefined;
  /** What the surface wears while the pane is out. */
  className: string;
  /** What changes when the files are about to stand elsewhere, and what to do before that. */
  flow: string;
  beforeFlow: () => void;
} {
  const accountId = useOptionalAuth()?.user?.id ?? 'device';
  const fullScreen = useMediaQuery(FULL_SCREEN);
  const { asDrawer, column, surfaceStyle: treeStyle } = treePane;
  /* The tiles' size is the one they have with the panel closed — tree and all — and the room is
     what the panel and the files have now, which is more when the tree has stepped aside. */
  const closed = room.full(column);
  const full = room.full(asDrawer ? null : column);
  const tile = useMemo(() => tileFit(closed, TILE_MIN, TILE_GAP).size, [closed]);
  const folder = useMemo(() => tileFit(closed, FOLDER_MIN, TILE_GAP).size, [closed]);
  const size = useSidePanelWidth({
    section: 'explorer',
    owner: accountId,
    hostWidth: full,
    // A whole pixel less: the floor's own fraction must not cost the second column.
    reserve: Math.ceil(room.floor(column)) + COLUMN_GAP,
    usual: ({ min, max }) =>
      view === 'grid' && full > 0
        ? panelWidthForColumns({
            full,
            tile,
            tileGap: TILE_GAP,
            panelGap: COLUMN_GAP,
            initial: SIDE_PANEL_WIDTH.initial,
            min,
            max
          })
        : SIDE_PANEL_WIDTH.initial
  });

  const beside = SIDE_PANEL && shown && !fullScreen;
  const row = beside ? full - COLUMN_GAP - size.width : full;
  const columns =
    view === 'grid'
      ? `${tilesIn(row, tile, TILE_GAP)}:${tilesIn(row, folder, TILE_GAP)}`
      : String(size.width);
  const flow = beside ? `${asDrawer}:${columns}` : String(shown && !SIDE_PANEL);

  const anchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const selected = useRef(selectedId);
  selected.current = selectedId;
  const beforeFlow = useCallback(() => {
    const main = mainRef.current;
    if (!main) return;
    rememberPlaces(main, LIST_MOVERS);
    anchor.current = SIDE_PANEL ? eyeOn(main, selected.current) : null;
  }, [mainRef]);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const kept = anchor.current;
    anchor.current = null;
    if (main && kept?.node.isConnected) {
      const moved = kept.node.getBoundingClientRect().top - kept.top;
      if (Math.abs(moved) >= 1) shiftScroll(scrollTarget(main), moved);
    }
    moveFromPlaces(main);
  }, [flow, mainRef]);

  const style = useMemo(
    () =>
      beside && tile > 0
        ? // Never a hair more than fits: a row that is short by a rounding loses its last tile.
          ({
            ...treeStyle,
            '--explorer-tile-kept': `${floor(tile)}px`,
            '--explorer-folder-kept': `${floor(folder)}px`
          } as CSSProperties)
        : treeStyle,
    [beside, folder, tile, treeStyle]
  );
  const className = !shown ? '' : SIDE_PANEL ? ' has-side-panel' : ' has-pane';
  return { size, style, className, flow, beforeFlow };
}

/** The pane as it is in a build without the panel: a column that comes and goes. */
const useColumnPane: typeof useBesidePanel = ({ mainRef, shown, treePane }) => {
  useLayoutEffect(() => {
    moveFromPlaces(mainRef.current);
  }, [mainRef, shown]);
  return {
    size: NO_PANEL,
    style: treePane.surfaceStyle,
    className: shown ? ' has-pane' : '',
    flow: String(shown),
    beforeFlow: useCallback(() => rememberPlaces(mainRef.current, LIST_MOVERS), [mainRef])
  };
};

export const useExplorerSidePanel: typeof useBesidePanel =
  import.meta.env.VITE_SIDE_PANEL === false ? useColumnPane : useBesidePanel;

const floor = (value: number) => Math.floor(value * 100) / 100;

/** The file the reader is looking at and where it stands: the chosen one, or the first in sight. */
function eyeOn(main: HTMLElement, selectedId: string | null) {
  const top = viewportTop(scrollTarget(main));
  const inSight = (node: HTMLElement) => {
    const rect = node.getBoundingClientRect();
    return rect.bottom > top && rect.top < window.innerHeight;
  };
  const files = [...main.querySelectorAll<HTMLElement>('[data-material-id]')];
  const chosen = files.find(node => node.dataset.materialId === selectedId);
  const node = chosen && inSight(chosen) ? chosen : files.find(inSight);
  return node ? { node, top: node.getBoundingClientRect().top } : null;
}
