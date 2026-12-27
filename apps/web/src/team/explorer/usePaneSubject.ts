import { useEffect, useState, type RefObject } from 'react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useExplorerPane } from './detailsPane';
import { useExplorer } from './ExplorerProvider';
import { FULL_SCREEN, type ExplorerRoom } from './useExplorerSidePanel';
import { usePaneArrival } from './usePaneArrival';

/**
 * What the pane describes and its acts act on: everything ticked, or the one file in focus.
 *
 * A tick put or taken away elsewhere leaves the focus where it was, for the arrow keys to go on
 * from; the pane goes to what is ticked, so nothing is ever done to a thing that is not. The
 * arrows move the focus and the pane with it.
 */
export function useDescribed<T extends { id: string }>(
  checked: readonly T[],
  focused: T | null
): readonly T[] {
  const [before, setBefore] = useState(checked);
  const [released, setReleased] = useState<string | null>(null);
  if (before !== checked) {
    setBefore(checked);
    const id = focused?.id;
    if (id && !checked.some(item => item.id === id)) setReleased(id);
    else if (released !== null && checked.some(item => item.id === released)) setReleased(null);
  }
  if (released !== null && focused?.id !== released) setReleased(null);
  if (checked.length > 1) return checked;
  if (focused && !(checked.length === 1 && focused.id === released)) return [focused];
  return checked;
}

/** Whether the pane is out, and what puts it away. */
export function usePaneShown({
  chosen,
  trash,
  searching,
  standsInSearch,
  room,
  letGoOfResult
}: {
  /** Something is chosen, in the folder or among the results. */
  chosen: boolean;
  trash: boolean;
  searching: boolean;
  /** The search is drawn in the folder's own place, so the pane may stay where it was. */
  standsInSearch: boolean;
  room: ExplorerRoom;
  /** Set by the results: lets go of what is chosen among them. */
  letGoOfResult: RefObject<(() => void) | null>;
}) {
  const pane = useExplorerPane();
  const { select, clearSelection } = useExplorer();
  const fullScreen = useMediaQuery(FULL_SCREEN);
  const arrived = usePaneArrival(!trash && chosen);
  const pressed = pane?.pressed ?? false;
  const closePressed = pane?.close;
  // A file pressed later opens the pane again; one only ticked does not.
  useEffect(() => {
    if (!chosen) closePressed?.();
  }, [chosen, closePressed]);
  return {
    fullScreen,
    /** The cross and Escape let go of what is chosen; on a phone they uncover the list. */
    close: () => {
      if (searching) letGoOfResult.current?.();
      else if (fullScreen) closePressed?.();
      else {
        select(null);
        clearSelection();
      }
    },
    /** Beside a tree this wide (null — no tree). */
    out: (tree: number | null): boolean => {
      if (trash) return false;
      if (fullScreen) return arrived && (searching || pressed);
      return arrived || ((!searching || standsInSearch) && room.stands(tree));
    }
  };
}
