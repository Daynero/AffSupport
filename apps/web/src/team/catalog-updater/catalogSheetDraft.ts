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
 *
 * A catalog holds up to 2 500 products (more later), so nothing here walks every row on a change:
 * the sheet is indexed once when it is read (`indexSheet`), and a change costs only the cells the
 * draft holds (`viewOf`).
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

/** What the sheet as read says about all its rows, counted once. */
export interface SheetIndex {
  /** How many products carry each ID (trimmed). */
  idCounts: ReadonlyMap<string, number>;
  /** Products on sale. */
  shown: number;
}

export function indexSheet(sheet: CatalogSheet): SheetIndex {
  const idCounts = new Map<string, number>();
  let shown = 0;
  for (const product of sheet.rows) {
    const id = product.id.trim();
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    if (product.availability !== CATALOG_SHEET_REMOVED) shown++;
  }
  return { idCounts, shown };
}

/** The sheet with the draft in it: the index plus what the draft's cells change. */
export interface DraftView {
  shownCount: number;
  /** How many products would carry this ID (trimmed) once saved. */
  idCount(id: string): number;
}

export function viewOf(
  sheet: CatalogSheet,
  index: SheetIndex,
  draft: CatalogSheetDraft
): DraftView {
  const delta = new Map<string, number>();
  for (const [key, value] of Object.entries(draft.cells)) {
    if (!key.endsWith(':id')) continue;
    const row = Number(key.slice(0, key.indexOf(':')));
    const saved = savedValue(sheet, row, 'id').trim();
    delta.set(saved, (delta.get(saved) ?? 0) - 1);
    delta.set(value.trim(), (delta.get(value.trim()) ?? 0) + 1);
  }
  let shownCount = index.shown;
  // `setShown` keeps only what differs from the sheet: each entry moves the count by one.
  for (const shown of Object.values(draft.shown)) shownCount += shown ? 1 : -1;
  return {
    shownCount,
    idCount: id => (index.idCounts.get(id) ?? 0) + (delta.get(id) ?? 0)
  };
}

/** A row may go off sale while another one stays on it. */
export function mayRemove(
  sheet: CatalogSheet,
  draft: CatalogSheetDraft,
  view: DraftView,
  row: number
) {
  return !isRemoved(sheet, draft, row) && view.shownCount > 1;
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

export function problemOf(
  draft: CatalogSheetDraft,
  view: DraftView,
  row: number,
  column: CatalogSheetTypedColumn
): CatalogSheetValueProblem | null {
  const value = draft.cells[cellKey(row, column)];
  if (value === undefined) return null;
  const problem = catalogSheetValueProblem(column, value);
  if (problem) return problem;
  // Meta keeps one product per ID.
  return column === 'id' && view.idCount(value.trim()) > 1 ? 'id_taken' : null;
}

/** The first product with a cell that holds the save back, or null. */
export function firstProblemRow(draft: CatalogSheetDraft, view: DraftView): number | null {
  let first: number | null = null;
  for (const key of Object.keys(draft.cells)) {
    const row = Number(key.slice(0, key.indexOf(':')));
    const column = key.slice(key.indexOf(':') + 1) as CatalogSheetTypedColumn;
    if ((first === null || row < first) && problemOf(draft, view, row, column) !== null)
      first = row;
  }
  return first;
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
