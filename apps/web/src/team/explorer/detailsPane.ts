import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react';
import type { MenuEntry } from '../../components/ui/index';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useI18n } from '../../i18n';
import { materialMenuEntries } from '../materials/MaterialActionMenu';
import type { MaterialActionList } from '../materials/useMaterialActionList';
import { PANE_ARRIVAL_MS } from './usePaneArrival';

/** The one file's own menu, less the acts that already stand as buttons (`shown`). */
export type PaneMenu = (shown: ReadonlySet<string>) => MenuEntry[];

/** What the list, the pane and the acts in it share, above all three. */
export interface ExplorerPaneControl {
  /** On a phone the pane is the whole screen, so it waits for a press on a file. */
  pressed: boolean;
  close: () => void;
  /**
   * A plain press on a file. `presses` is the browser's own count, so a double click, which opens
   * the file itself, takes the pane's turn away.
   */
  reveal: (presses: number) => void;
  /** Set by the card of the file on show, read by the acts' «More». */
  menu: RefObject<PaneMenu | null>;
}

/** Absent (null) outside the explorer: a card on its own has no acts beside it. */
export const ExplorerPaneContext = createContext<ExplorerPaneControl | null>(null);

export function useExplorerPane(): ExplorerPaneControl | null {
  return useContext(ExplorerPaneContext);
}

export function usePaneControl(): ExplorerPaneControl {
  const [pressed, setPressed] = useState(false);
  const arrival = useRef<number | undefined>(undefined);
  const menu = useRef<PaneMenu | null>(null);
  const close = useCallback(() => {
    window.clearTimeout(arrival.current);
    setPressed(false);
  }, []);
  const reveal = useCallback((presses: number) => {
    window.clearTimeout(arrival.current);
    if (presses > 1) return;
    arrival.current = window.setTimeout(() => setPressed(true), PANE_ARRIVAL_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(arrival.current), []);
  return useMemo(() => ({ pressed, close, reveal, menu }), [close, pressed, reveal]);
}

/** Hands the file's own actions to the pane's «More». */
export function usePaneMenu(list: MaterialActionList): void {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const slot = useExplorerPane()?.menu;
  useLayoutEffect(() => {
    if (!slot) return;
    const menu: PaneMenu = shown => {
      const groups = list.groups
        .map(group => ({
          ...group,
          actions: group.actions.filter(entry => !shown.has(entry.action.id))
        }))
        .filter(group => group.actions.length > 0);
      return materialMenuEntries({ ...list, groups }, t, subject => agentLock.explain({ subject }));
    };
    slot.current = menu;
    return () => {
      if (slot.current === menu) slot.current = null;
    };
  }, [agentLock, list, slot, t]);
}

/**
 * F2 asks the row to open its own rename dialog — the very one its menu opens, whose rules
 * (who may rename, a folder only on Soty storage) stay in the action registry. The row listens.
 */
export const EXPLORER_RENAME_EVENT = 'soty:explorer-rename';

export function requestRename(materialId: string): void {
  document.dispatchEvent(new CustomEvent(EXPLORER_RENAME_EVENT, { detail: { materialId } }));
}
