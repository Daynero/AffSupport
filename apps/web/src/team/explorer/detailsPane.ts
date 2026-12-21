import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * The details pane's switch (090, FR-021). A click selects; the pane that describes the
 * selection opens only when asked — from the toolbar's button or with `I` — so the grid does not
 * lose columns under the pointer on every press. The choice is remembered by this browser, as
 * the view and the order are.
 */
const DETAILS_KEY = 'soty.team.explorer.details';

export function readRememberedDetails(): boolean {
  try {
    return localStorage.getItem(DETAILS_KEY) === 'open';
  } catch {
    return false;
  }
}

export function rememberDetails(open: boolean): void {
  try {
    localStorage.setItem(DETAILS_KEY, open ? 'open' : 'closed');
  } catch {
    /* A browser that refuses storage still opens and closes the pane; it just forgets. */
  }
}

export interface ExplorerDetailsControl {
  open: boolean;
  toggle: () => void;
}

/**
 * Handed down by the shell so the toolbar can draw the pane's button without the header passing
 * it through. Absent (null) outside a shell: a toolbar on its own has no pane to switch.
 */
export const ExplorerDetailsContext = createContext<ExplorerDetailsControl | null>(null);

export function useExplorerDetails(): ExplorerDetailsControl | null {
  return useContext(ExplorerDetailsContext);
}

/**
 * F2 asks the row to open its own rename dialog — the very one its menu opens, whose rules
 * (who may rename, a folder only on Soty storage) stay in the action registry. The row listens.
 */
export const EXPLORER_RENAME_EVENT = 'soty:explorer-rename';

export function requestRename(materialId: string): void {
  document.dispatchEvent(new CustomEvent(EXPLORER_RENAME_EVENT, { detail: { materialId } }));
}

/** What the body falls back to outside a provider: a pane that stays shut. */
export const NO_DETAILS: ExplorerDetailsControl = { open: false, toggle: () => {} };

/** The switch's state: remembered, and closed until somebody asks. */
export function useDetailsState(): ExplorerDetailsControl {
  const [open, setOpen] = useState(readRememberedDetails);
  const toggle = useCallback(() => setOpen(current => !current), []);
  useEffect(() => rememberDetails(open), [open]);
  return useMemo(() => ({ open, toggle }), [open, toggle]);
}
