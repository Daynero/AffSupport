import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import { useI18n } from '../../i18n';
import { useToasts } from '../../components/toast';
import type { ExplorerView, TeamRouteQuery } from '../routes';
import type { useExplorer } from './ExplorerProvider';
import type { useExplorerClipboard } from './useExplorerClipboard';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import { summaryOf } from './summary';
import { EXPLORER_SEARCH_ATTRIBUTE } from './ExplorerToolbar';
import { requestRename } from './detailsPane';
import { rangeBetween } from './selectionGestures';
import { isR2Space } from '../../api/space-storage';

/**
 * The explorer's keys, out of `ExplorerShell` (070, FR-001): the content area's own, and the
 * three the folder screen listens for on the whole document — `/` for the search, ⌘C/⌘X/⌘V
 * for the clipboard, ⌘A and Escape for the selection.
 */
export function useExplorerKeyboard({
  surfaceRef,
  sortedRows,
  selectedId,
  select,
  clearSelection,
  focused,
  view,
  explorer,
  onPreview,
  selectedRows,
  permissions,
  trashRows,
  searching,
  inlineSearch = false,
  openSearchBox,
  trash,
  readOnly,
  onQueryChange,
  clipboard,
  currentFolderId,
  onToggleDetails
}: {
  surfaceRef: RefObject<HTMLDivElement | null>;
  sortedRows: TeamMaterialRow[];
  selectedId: string | null;
  select: (id: string | null) => void;
  clearSelection: () => void;
  focused: TeamMaterialRow | null;
  view: ExplorerView;
  explorer: ReturnType<typeof useExplorer>;
  onPreview?: (material: TeamMaterialSummary) => void;
  selectedRows: TeamMaterialRow[];
  permissions: TeamPermissions | null;
  trashRows: (rows: TeamMaterialRow[]) => Promise<void>;
  searching: boolean;
  /** The toolbar's box is the search (070, US3): `/` goes to it from the results too. */
  inlineSearch?: boolean;
  /** Opens the box where the row is too short to show it (070). */
  openSearchBox?: RefObject<(() => void) | null>;
  trash: boolean;
  readOnly: boolean;
  onQueryChange: (patch: Partial<TeamRouteQuery>) => void;
  clipboard: ReturnType<typeof useExplorerClipboard>;
  currentFolderId: string | null;
  /** `I` opens and closes the details pane (090, FR-021); absent where there is none. */
  onToggleDetails?: () => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  /** One key that did something to files, told once (090, FR-017). */
  const pressed = (action: string, count = 1) =>
    trackMaterialAction({ action, surface: 'keyboard', count, teamId: explorer.teamId });
  /**
   * What a key acts on (090, FR-022): the whole selection when several are chosen, otherwise the
   * highlighted file — so Delete after two presses of ↓ is about the third file, not the first.
   * With nothing highlighted and nothing chosen (after Escape) there is nothing to act on.
   */
  const keyTargets = (): TeamMaterialRow[] =>
    selectedRows.length > 1 ? selectedRows : focused ? [focused] : selectedRows;

  /** Shift+arrow: the run from where it began to the file the highlight moved to. */
  const run = useRef<{ anchor: string; target: string; base: string[] } | null>(null);
  const extendTo = (next: TeamMaterialRow) => {
    let current = run.current;
    if (!current || current.target !== selectedId) {
      const from = focused?.id ?? next.id;
      current = { anchor: from, target: from, base: selectedRows.map(row => row.id) };
    }
    current = { ...current, target: next.id };
    run.current = current;
    const known = new Map([...selectedRows, ...sortedRows].map(row => [row.id, row]));
    const ids = new Set(current.base);
    for (const id of rangeBetween(
      sortedRows.map(row => row.id),
      current.anchor,
      next.id
    ))
      ids.add(id);
    explorer.replaceSelection(
      [...ids].map(id => known.get(id)).filter((row): row is TeamMaterialRow => Boolean(row))
    );
    select(next.id);
  };

  /**
   * Keyboard on the content area (FR-027, 090 FR-022): arrows move the highlight, Space chooses
   * it, Enter opens it, F2 renames it, Delete trashes it, Escape lets go. Keys typed into a field
   * — the rename form inside a row menu, most of all — are that field's; letting them through
   * here opened a preview on Enter and toggled the selection on every space in the new name.
   * The same goes for an open menu or dialog, whose keys reach here through the React tree.
   */
  const onContentKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (sortedRows.length === 0) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (isEditableTarget(target) || inOverlay(target)) return;
    const trashKey = event.key === 'Delete' || event.key === 'Backspace';
    // ⌘/Ctrl chords are the document's (copy, paste, select all); only ⌘⌫ is the list's.
    if ((event.metaKey || event.ctrlKey || event.altKey) && !trashKey) return;
    const index = sortedRows.findIndex(row => row.id === selectedId);
    const last = sortedRows.length - 1;
    const step = view === 'grid' ? gridColumns(event.currentTarget) : 1;
    let next: TeamMaterialRow | undefined;
    switch (event.key) {
      case 'ArrowDown':
        // Rows of the real column count; on the last full row a part row below is still reached.
        next =
          sortedRows[
            index < 0
              ? 0
              : index + step <= last
                ? index + step
                : Math.floor(index / step) < Math.floor(last / step)
                  ? last
                  : index
          ];
        break;
      case 'ArrowUp':
        next = sortedRows[index < 0 ? 0 : index - step >= 0 ? index - step : index];
        break;
      case 'ArrowRight':
        if (view !== 'grid') return;
        next = sortedRows[Math.min(last, index + 1)];
        break;
      case 'ArrowLeft':
        if (view !== 'grid') return;
        next = sortedRows[Math.max(0, index - 1)];
        break;
      case 'Home':
        next = sortedRows[0];
        break;
      case 'End':
        next = sortedRows[last];
        break;
      case 'Enter':
        if (!focused) return;
        pressed('open');
        if (focused.kind === 'folder') explorer.openFolder(focused.driveFileId);
        else onPreview?.(summaryOf(focused));
        break;
      case 'F2': {
        const row = focused ?? (selectedRows.length === 1 ? selectedRows[0] : undefined);
        if (!row || !permissions?.edit) return;
        // A folder is renamed on Soty storage only; the row's own menu says no for the rest.
        if (row.kind === 'folder' && !isR2Space(explorer.teamId)) return;
        pressed('rename');
        requestRename(row.id);
        break;
      }
      case 'Escape':
        run.current = null;
        select(null);
        clearSelection();
        break;
      case ' ':
        if (focused) explorer.toggleSelected(focused);
        break;
      case 'Delete':
      case 'Backspace': {
        const rows = keyTargets();
        if (rows.length === 0 || !permissions?.delete) return;
        pressed('trash', rows.length);
        void trashRows(rows);
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    if (!next) return;
    if (event.shiftKey) extendTo(next);
    else select(next.id);
  };

  /* The explorer stays mounted while another section is showing, hidden. Its
     document-level shortcuts must not act from there: Cmd+C on a task card copied
     the explorer's focused file, Cmd+V pasted a duplicate into the open folder,
     and the copy event Tasks listens for never fired. */
  const onScreen = () => {
    const surface = surfaceRef.current;
    return Boolean(surface && !surface.closest('[hidden]'));
  };

  // `I` opens and closes the details pane from anywhere on the folder screen (090, FR-021).
  useEffect(() => {
    if (!onToggleDetails || searching || trash) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'i' || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!onScreen()) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (isEditableTarget(target) || inOverlay(target)) return;
      event.preventDefault();
      onToggleDetails();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onToggleDetails, searching, surfaceRef, trash]);

  // `/` opens the search from anywhere on the folder screen (FR-027). The
  // search bar binds the same key once it is mounted; before that there was
  // nothing listening, so the shortcut only worked when it was not needed.
  useEffect(() => {
    if ((searching && !inlineSearch) || trash) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!onScreen()) return;
      if (isEditableTarget(event.target instanceof HTMLElement ? event.target : null)) return;
      event.preventDefault();
      // The toolbar's box takes the caret (070, T012); without one, the search opens.
      const box = surfaceRef.current?.querySelector<HTMLInputElement>(
        `[${EXPLORER_SEARCH_ATTRIBUTE}] input`
      );
      if (box) box.focus();
      // A short row opens the box in the path's place.
      else if (inlineSearch) openSearchBox?.current?.();
      else onQueryChange({ scope: 'space' });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [inlineSearch, onQueryChange, openSearchBox, searching, surfaceRef, trash]);

  // Cmd/Ctrl+C copies, +X cuts, +V pastes into the open folder — from anywhere
  // on the folder screen, because focus rarely sits inside the list. The batch
  // is the toggled selection (even from other folders), or the focused row.
  useEffect(() => {
    if (searching || trash || readOnly) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (!onScreen()) return;
      if (isEditableTarget(event.target instanceof HTMLElement ? event.target : null)) return;
      /* Text first (063): a transcript, its translation or a note selected with the mouse is
         what Cmd+C means, and inside a dialog the folder is not what the keys are about.
         Files are copied only when nothing is selected on the page. */
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"]')
      )
        return;
      const key = event.key.toLowerCase();
      if ((key === 'c' || key === 'x') && (window.getSelection()?.toString().trim() ?? '') !== '')
        return;
      if (key === 'c' || key === 'x') {
        const rows = selectedRows.length > 0 ? selectedRows : focused ? [focused] : [];
        if (rows.length === 0) return;
        pressed(key === 'c' ? 'copyToClipboard' : 'cutToClipboard', rows.length);
        clipboard.take(
          key === 'c' ? 'copy' : 'cut',
          rows.map(row => ({
            id: row.id,
            name: row.name,
            kind: row.kind,
            category: row.category,
            sourceFolderId: row.parentFolderId ?? currentFolderId ?? null
          }))
        );
        push({
          tone: 'success',
          text: t(key === 'c' ? 'teamExplorerCopiedCount' : 'teamExplorerCutCount', {
            count: rows.length
          })
        });
        event.preventDefault();
        return;
      }
      if (key === 'v' && clipboard.has()) {
        event.preventDefault();
        pressed('paste');
        void clipboard.paste();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    /* The handler reads the current selection and the open folder, and this
       component re-renders on every toast and every page. With no dependency
       list at all a document-level listener was torn down and rebuilt on each
       of those. */
  }, [clipboard, explorer.teamId, focused, push, readOnly, searching, selectedRows, t, trash]);

  // Cmd/Ctrl+A checks every loaded row of the open folder, as the bar's Select all does — the
  // page's own select-all would only have painted the text of the screen blue.
  useEffect(() => {
    if (searching || trash) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      /* Escape lets go of a selection from anywhere on the folder screen, as ⌘A makes one
         from anywhere: after ⌘A the focus is on the page, not the list, and the list's own
         Escape never heard it. The list still handles it first when it has the focus. */
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        selectedRows.length > 0 &&
        onScreen() &&
        !isEditableTarget(target) &&
        !target?.closest('[role="dialog"], [role="menu"], .team-explorer-content-keys')
      ) {
        // The highlight goes with the selection, or Delete would still have a file to act on.
        explorer.select(null);
        explorer.clearSelection();
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'a') return;
      if (!onScreen()) return;
      if (isEditableTarget(target) || target?.closest('[role="dialog"], [role="menu"]')) return;
      if (sortedRows.length === 0) return;
      event.preventDefault();
      pressed('select_all', sortedRows.length);
      explorer.selectRows(sortedRows);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [explorer, searching, selectedRows.length, sortedRows, trash]);

  return onContentKeyDown;
}

/** Someone typing owns their keys; the explorer's shortcuts never apply there. */
function isEditableTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

/** A menu or a dialog the key was typed into: its keys are its own, though the tree is ours. */
function inOverlay(target: HTMLElement | null): boolean {
  return Boolean(
    target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
  );
}

function gridColumns(element: HTMLElement): number {
  const grid = element.querySelector<HTMLElement>('.team-explorer-grid');
  if (!grid) return 1;
  const tiles = grid.querySelectorAll<HTMLElement>('.team-explorer-tile');
  if (tiles.length < 2) return 1;
  const firstTop = tiles[0]!.offsetTop;
  let columns = 1;
  for (let index = 1; index < tiles.length; index += 1) {
    if (tiles[index]!.offsetTop !== firstTop) break;
    columns += 1;
  }
  return Math.max(1, columns);
}
