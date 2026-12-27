import { useMemo, type CSSProperties, type RefObject } from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import {
  SIDE_PANEL_WIDTH,
  useInnerWidth,
  useSidePanelWidth,
  type SidePanelSize
} from '../../components/ui/useSidePanelWidth';
import { useKeptEye } from '../../lib/kept-eye';
import { panelWidthForColumns, tileFit, tilesIn } from '../../lib/tile-fit';
import { useMediaQuery } from '../../lib/useMediaQuery';
import type { ExplorerView } from '../routes';
import { LIST_MOVERS } from './useExplorerRowFacts';

/* The sheet's own numbers (`explorer.css`): the smallest tile, the smallest folder line, the gap
   between tiles and the gap between the columns. */
const TILE_MIN = 184;
const FOLDER_MIN = 232;
const TILE_GAP = 12;
const COLUMN_GAP = 16;
/** What a list of rows keeps before the panel may grow: a row with its name. */
const ROWS_FLOOR = 380;
/** Beside a panel that is always there three tiles stand in a row, down to this width of each. */
const STANDING_COLUMNS = 3;
const STANDING_TILE = 172;
const STANDING_FLOOR = STANDING_COLUMNS * (STANDING_TILE + TILE_GAP) - TILE_GAP;
export const FULL_SCREEN = '(max-width: 768px)';

/** The space the files, the tree and the panel share, and what the files need of it. */
export interface ExplorerRoom {
  inner: number;
  /** The files' width with no panel out, beside a tree this wide (null — no tree). */
  full: (tree: number | null) => number;
  /** What the files keep whatever the panel wants: two of their tiles, or a row with its name. */
  floor: (tree: number | null) => number;
  /** Whether the tree, the files' floor and the narrowest panel do not fit side by side. */
  crowded: (tree: number) => boolean;
  /**
   * Whether the panel can stand there for good. Choosing a file then moves nothing: the panel is
   * already out, and only what is in it changes.
   */
  stands: (tree: number | null) => boolean;
}

export function useExplorerRoom(
  surfaceRef: RefObject<HTMLElement | null>,
  view: ExplorerView
): ExplorerRoom {
  const inner = useInnerWidth(surfaceRef);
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
        inner > 0 && full(tree) - COLUMN_GAP - SIDE_PANEL_WIDTH.min < Math.floor(floor(tree)),
      stands: tree => full(tree) - COLUMN_GAP - SIDE_PANEL_WIDTH.min >= STANDING_FLOOR
    };
  }, [inner, view]);
}

/**
 * The files beside the shared side panel: how wide the panel may be, the size the tiles keep, and
 * where the eye is while the row gets shorter or longer.
 *
 * Opening the panel, closing it and moving its edge re-flow the tiles and never re-size them. The
 * chosen file (or, with none in sight, the first one that is) stays at the height it was pressed
 * at: the page is scrolled by as much as the file was moved, and every tile travels to its place.
 */
export function useExplorerSidePanel({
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
  const standing = room.stands(column);
  /* A panel that never leaves has no size «without it» to keep: where that one would leave two in
     a row, three narrower ones stand beside the narrowest panel. */
  const besideNarrowest = full - COLUMN_GAP - SIDE_PANEL_WIDTH.min;
  const tile = useMemo(() => {
    const { size } = tileFit(closed, TILE_MIN, TILE_GAP);
    return standing && tilesIn(besideNarrowest, size, TILE_GAP) < STANDING_COLUMNS
      ? tileFit(besideNarrowest, STANDING_TILE, TILE_GAP).size
      : size;
  }, [besideNarrowest, closed, standing]);
  const folder = useMemo(() => tileFit(closed, FOLDER_MIN, TILE_GAP).size, [closed]);
  const size = useSidePanelWidth({
    section: 'explorer',
    owner: accountId,
    hostWidth: full,
    // A whole pixel less: the floor's own fraction must not cost the second column.
    reserve: Math.ceil(room.floor(column)) + COLUMN_GAP,
    usual: ({ min, max }) => {
      if (view !== 'grid' || full <= 0) return SIDE_PANEL_WIDTH.initial;
      const width = panelWidthForColumns({
        full,
        tile,
        tileGap: TILE_GAP,
        panelGap: COLUMN_GAP,
        initial: SIDE_PANEL_WIDTH.initial,
        min,
        max
      });
      return standing && tilesIn(full - COLUMN_GAP - width, tile, TILE_GAP) < STANDING_COLUMNS
        ? min
        : width;
    }
  });

  const beside = shown && !fullScreen;
  const row = beside ? full - COLUMN_GAP - size.width : full;
  const columns =
    view === 'grid'
      ? `${tilesIn(row, tile, TILE_GAP)}:${tilesIn(row, folder, TILE_GAP)}`
      : String(size.width);
  const flow = beside ? `${asDrawer}:${columns}` : '';

  const beforeFlow = useKeptEye({
    scope: mainRef,
    flow,
    movers: LIST_MOVERS,
    items: '[data-material-id]',
    chosen: node => node.dataset.materialId === selectedId
  });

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
  const className = shown ? ' has-side-panel' : '';
  return { size, style, className, flow, beforeFlow };
}

const floor = (value: number) => Math.floor(value * 100) / 100;
