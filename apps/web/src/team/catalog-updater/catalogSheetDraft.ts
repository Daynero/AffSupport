import {
  CATALOG_SHEET_REMOVED,
  CATALOG_SHEET_SHOWN,
  catalogSheetValueProblem,
  type CatalogSheet,
  type CatalogSheetChange,
  type CatalogSheetRow,
  type CatalogSheetTypedColumn,
  type CatalogSheetValueProblem
} from '@video-compressor/shared';

/**
 * 081: what a person has changed in the catalog sheet editor and not saved yet.
 *
 * - `cells`: a typed value per cell.
 * - `shown`: a row taken off sale (`false`) or put back (`true`).
 *
 * A save writes these into the sheet once; the next update rebuilds every cell as usual
 * (owner, 2026-12-05). Everything the window shows is derived from the sheet as read and this
 * draft; nothing else is kept, so cancelling is dropping the draft.
 */
export interface CatalogSheetDraft {
  cells: Readonly<Record<string, string>>;
  shown: Readonly<Record<number, boolean>>;
}
export const EMPTY_SHEET_DRAFT: CatalogSheetDraft = { cells: {}, shown: {} };

export const cellKey = (row: number, column: CatalogSheetTypedColumn) => `${row}:${column}`;

const FIELD: Record<CatalogSheetTypedColumn, keyof CatalogSheetRow> = {
  id: 'id',
  title: 'title',
  description: 'description',
  price: 'price',
  link: 'link',
  image_link: 'imageLink'
};

/** The cell as the sheet holds it now. */
export function savedValue(sheet: CatalogSheet, row: number, column: CatalogSheetTypedColumn) {
  return sheet.rows[row]?.[FIELD[column]] ?? '';
}

/** The cell as the window shows it: the typed value, else the saved one. */
export function shownValue(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
) {
  return draft.cells[cellKey(row, column)] ?? savedValue(sheet, row, column);
}

export function isEdited(draft: CatalogSheetDraft, row: number, column: CatalogSheetTypedColumn) {
  return draft.cells[cellKey(row, column)] !== undefined;
}

/** Off sale now (saved), whatever the draft says. */
export function savedRemoved(sheet: CatalogSheet, row: number) {
  return sheet.rows[row]?.availability === CATALOG_SHEET_REMOVED;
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
  else cells[key] = value;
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

/** True when another product would carry the same ID (Meta keeps one product per ID). */
function idTaken(sheet: CatalogSheet, draft: CatalogSheetDraft, row: number, id: string) {
  const key = id.trim();
  return sheet.rows.some(
    (_, other) => other !== row && shownValue(sheet, draft, other, 'id').trim() === key
  );
}

export function problemOf(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  row: number,
  column: CatalogSheetTypedColumn
): CatalogSheetValueProblem | null {
  const value = draft.cells[cellKey(row, column)];
  if (value === undefined) return null;
  const problem = catalogSheetValueProblem(column, value);
  if (problem) return problem;
  return column === 'id' && idTaken(sheet, draft, row, value) ? 'id_taken' : null;
}

export function hasProblems(sheet: CatalogSheet, draft: CatalogSheetDraft) {
  return Object.keys(draft.cells).some(key => {
    const row = Number(key.slice(0, key.indexOf(':')));
    const column = key.slice(key.indexOf(':') + 1) as CatalogSheetTypedColumn;
    return problemOf(sheet, draft, row, column) !== null;
  });
}

export function changeCount(draft: CatalogSheetDraft) {
  return Object.keys(draft.cells).length + Object.keys(draft.shown).length;
}

/** The save's changes: every typed cell and every row taken off sale or put back. */
export function draftChanges(draft: CatalogSheetDraft): CatalogSheetChange[] {
  const changes: CatalogSheetChange[] = [];
  for (const [key, value] of Object.entries(draft.cells)) {
    const row = Number(key.slice(0, key.indexOf(':')));
    const column = key.slice(key.indexOf(':') + 1) as CatalogSheetTypedColumn;
    changes.push({ row, column, value });
  }
  for (const [key, shown] of Object.entries(draft.shown))
    changes.push({
      row: Number(key),
      column: 'availability',
      value: shown ? CATALOG_SHEET_SHOWN : CATALOG_SHEET_REMOVED
    });
  return changes;
}
