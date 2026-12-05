import {
  CATALOG_SHEET_REMOVED,
  catalogSheetValueProblem,
  type CatalogSheet,
  type CatalogSheetChange,
  type CatalogSheetColumn,
  type CatalogSheetRow,
  type CatalogSheetTypedColumn,
  type CatalogSheetValueProblem
} from '@video-compressor/shared';

/**
 * 081: what a person has changed in the catalog sheet editor and not saved yet.
 *
 * - `cells`: a typed value, or `revert` (give the pinned cell back to Soty).
 * - `shown`: a row taken off sale (`false`) or put back (`true`).
 *
 * Everything the window shows is derived from the sheet as read and this draft; nothing else is
 * kept, so cancelling is dropping the draft.
 */
export interface CatalogSheetDraft {
  cells: Readonly<Record<string, { value: string } | { revert: true }>>;
  shown: Readonly<Record<number, boolean>>;
}
export const EMPTY_SHEET_DRAFT: CatalogSheetDraft = { cells: {}, shown: {} };

export const cellKey = (row: number, column: CatalogSheetColumn) => `${row}:${column}`;

const FIELD: Record<CatalogSheetTypedColumn, keyof CatalogSheetRow> = {
  title: 'title',
  description: 'description',
  price: 'price',
  link: 'link',
  image_link: 'imageLink'
};

export function pinOf(sheet: CatalogSheet, row: number, column: CatalogSheetColumn) {
  return sheet.pins.find(pin => pin.row === row && pin.column === column);
}

/** The cell as the sheet holds it now. */
export function savedValue(sheet: CatalogSheet, row: number, column: CatalogSheetTypedColumn) {
  return sheet.rows[row]?.[FIELD[column]] ?? '';
}

/** The cell as the window shows it: a typed value, the automatic one on revert, or the saved. */
export function shownValue(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
) {
  const edit = draft.cells[cellKey(row, column)];
  if (edit && 'value' in edit) return edit.value;
  if (edit && 'revert' in edit)
    return pinOf(sheet, row, column)?.auto ?? savedValue(sheet, row, column);
  return savedValue(sheet, row, column);
}

/** Whether the cell will be pinned once saved (the mark beside it). */
export function isPinned(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
) {
  const edit = draft.cells[cellKey(row, column)];
  const pin = pinOf(sheet, row, column);
  if (edit && 'revert' in edit) return false;
  if (edit && 'value' in edit) {
    const auto = pin ? pin.auto : savedValue(sheet, row, column);
    return auto === null || edit.value !== auto;
  }
  return Boolean(pin);
}

export function isEdited(draft: CatalogSheetDraft, row: number, column: CatalogSheetTypedColumn) {
  return draft.cells[cellKey(row, column)] !== undefined;
}

/** Off sale now (saved), whatever the draft says. */
export function savedRemoved(sheet: CatalogSheet, row: number) {
  return (
    Boolean(pinOf(sheet, row, 'availability')) &&
    sheet.rows[row]?.availability === CATALOG_SHEET_REMOVED
  );
}

export function isRemoved(sheet: CatalogSheet, draft: CatalogSheetDraft, row: number) {
  const shown = draft.shown[row];
  return shown === undefined ? savedRemoved(sheet, row) : !shown;
}

export function shownCount(sheet: CatalogSheet, draft: CatalogSheetDraft) {
  return sheet.rows.filter((_, row) => !isRemoved(sheet, draft, row)).length;
}

/** A row may go off sale while another one stays on it. */
export function mayRemove(sheet: CatalogSheet, draft: CatalogSheetDraft, row: number) {
  return !isRemoved(sheet, draft, row) && shownCount(sheet, draft) > 1;
}

export function setCell(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn,
  value: string
): CatalogSheetDraft {
  const key = cellKey(row, column);
  const cells = { ...draft.cells };
  // Typing back what the sheet holds is no change.
  if (value === savedValue(sheet, row, column)) delete cells[key];
  else cells[key] = { value };
  return { ...draft, cells };
}

export function revertCell(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
): CatalogSheetDraft {
  const key = cellKey(row, column);
  const cells = { ...draft.cells };
  if (pinOf(sheet, row, column)) cells[key] = { revert: true };
  else delete cells[key];
  return { ...draft, cells };
}

export function setShown(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  shown: boolean
): CatalogSheetDraft {
  const next = { ...draft.shown };
  if (shown === !savedRemoved(sheet, row)) delete next[row];
  else next[row] = shown;
  return { ...draft, shown: next };
}

export function problemOf(
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
): CatalogSheetValueProblem | null {
  const edit = draft.cells[cellKey(row, column)];
  return edit && 'value' in edit ? catalogSheetValueProblem(column, edit.value) : null;
}

export function hasProblems(draft: CatalogSheetDraft) {
  return Object.entries(draft.cells).some(([key, edit]) => {
    if (!('value' in edit)) return false;
    const column = key.slice(key.indexOf(':') + 1) as CatalogSheetTypedColumn;
    return catalogSheetValueProblem(column, edit.value) !== null;
  });
}

export function changeCount(draft: CatalogSheetDraft) {
  return Object.keys(draft.cells).length + Object.keys(draft.shown).length;
}

/** The save's changes and the values the changed cells hold now. */
export function draftChanges(sheet: CatalogSheet, draft: CatalogSheetDraft) {
  const changes: CatalogSheetChange[] = [];
  const current: Array<{ row: number; column: CatalogSheetColumn; value: string }> = [];
  for (const [key, edit] of Object.entries(draft.cells)) {
    const row = Number(key.slice(0, key.indexOf(':')));
    const column = key.slice(key.indexOf(':') + 1) as CatalogSheetTypedColumn;
    changes.push(
      'revert' in edit ? { row, column, revert: true } : { row, column, value: edit.value }
    );
    current.push({ row, column, value: savedValue(sheet, row, column) });
  }
  for (const [key, shown] of Object.entries(draft.shown)) {
    const row = Number(key);
    changes.push(
      shown
        ? { row, column: 'availability', revert: true }
        : { row, column: 'availability', value: CATALOG_SHEET_REMOVED }
    );
    current.push({ row, column: 'availability', value: sheet.rows[row]?.availability ?? '' });
  }
  return { changes, current };
}
