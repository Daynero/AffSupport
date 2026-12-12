import { TeamFunctionError } from './errors.ts';
import { PRODUCT_CATALOG_TEMPLATE } from './product-catalog.ts';
import { isRecord } from './validation.ts';

/**
 * 081: the catalog sheet editor's cells, shared by the save (drive-ops) and its recovery.
 *
 * A cell names a product by its position (row 0 is the first product, the sheet's third row) and
 * a column by its template key. A save writes only the cells it names, and never a marker. What
 * it writes is one-off (owner, 2026-12-05): the next update rebuilds every cell as usual.
 */
export const SHEET_COLUMNS = [
  'id',
  'title',
  'description',
  'availability',
  'price',
  'link',
  'image_link'
] as const;
export type SheetColumn = (typeof SHEET_COLUMNS)[number];

function columnIndex(key: string): number {
  const index = PRODUCT_CATALOG_TEMPLATE.findIndex(column => column.key === key);
  if (index < 0) throw new Error(`catalog template has no ${key}`);
  return index;
}

export const SHEET_COLUMN_INDEX: Readonly<Record<SheetColumn, number>> = {
  id: columnIndex('id'),
  title: columnIndex('title'),
  description: columnIndex('description'),
  availability: columnIndex('availability'),
  price: columnIndex('price'),
  link: columnIndex('link'),
  image_link: columnIndex('image_link')
};

/** The editor's columns in the order the sheet holds them (one Sheets range each). */
export const SHEET_READ_COLUMNS: readonly SheetColumn[] = [
  'id',
  'title',
  'description',
  'availability',
  'price',
  'link',
  'image_link'
];

export interface SheetCell {
  row: number;
  column: SheetColumn;
  value: string;
}

/** Cells as a database function returns them; anything else is no answer at all. */
export function parseSheetCells(value: unknown): SheetCell[] | null {
  if (!Array.isArray(value)) return null;
  const cells: SheetCell[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !Number.isSafeInteger(entry.row) ||
      (entry.row as number) < 0 ||
      (entry.row as number) > 9999 ||
      !SHEET_COLUMNS.includes(entry.column as SheetColumn) ||
      typeof entry.value !== 'string' ||
      entry.value.length > 20000
    )
      return null;
    cells.push({
      row: entry.row as number,
      column: entry.column as SheetColumn,
      value: entry.value
    });
  }
  return cells;
}

/**
 * What the save's cells would leave in the catalog, checked against its current rows before
 * anything is written: every ID present and told apart from the others (Meta keeps one product
 * per ID), and at least one product still shown. Null when the save may go ahead.
 */
export function sheetWritesRefusal(
  rows: readonly (readonly string[])[],
  writes: readonly SheetCell[],
  productCount: number
): 'INVALID_INPUT' | 'SOURCE_CHANGED' | null {
  const ids: string[] = [];
  const shown: boolean[] = [];
  for (let index = 0; index < productCount; index++) {
    const row = rows[index + 2] ?? [];
    ids.push(row[SHEET_COLUMN_INDEX.id] ?? '');
    shown.push((row[SHEET_COLUMN_INDEX.availability] ?? '') !== 'out of stock');
  }
  for (const write of writes) {
    // A cell past the products: the catalog is not the one the save was planned for.
    if (write.row >= productCount) return 'SOURCE_CHANGED';
    if (write.column === 'id') ids[write.row] = write.value;
    if (write.column === 'availability') shown[write.row] = write.value !== 'out of stock';
  }
  if (writes.some(write => write.column === 'id')) {
    const seen = new Set<string>();
    for (const id of ids) {
      const key = id.trim();
      if (!key || seen.has(key)) return 'INVALID_INPUT';
      seen.add(key);
    }
  }
  if (writes.some(write => write.column === 'availability') && !shown.some(Boolean))
    return 'INVALID_INPUT';
  return null;
}

/**
 * The feed's rows with the save's cells in them; every other cell as it was. A cell past the
 * feed's products means the feed is not the catalog the save was planned for.
 */
export function patchSheetRows(rows: readonly (readonly string[])[], writes: readonly SheetCell[]) {
  const patched = rows.map(row => [...row]);
  for (const write of writes) {
    const row = patched[write.row + 2];
    const column = SHEET_COLUMN_INDEX[write.column];
    if (!row || column >= row.length) throw new TeamFunctionError('SOURCE_CHANGED');
    row[column] = write.value;
  }
  return patched;
}

/** True when every written cell holds its value. */
export function sheetCellsHold(rows: readonly (readonly string[])[], writes: readonly SheetCell[]) {
  return writes.every(
    write => rows[write.row + 2]?.[SHEET_COLUMN_INDEX[write.column]] === write.value
  );
}

/**
 * The save's cells as native Sheets updates: one update per run of neighbouring rows in a column,
 * in groups the writer takes in one request.
 */
export function sheetCellUpdates(writes: readonly SheetCell[], sheetId: number) {
  const byColumn = new Map<number, Map<number, string>>();
  for (const write of writes) {
    const column = SHEET_COLUMN_INDEX[write.column];
    const cells = byColumn.get(column) ?? new Map<number, string>();
    cells.set(write.row + 2, write.value);
    byColumn.set(column, cells);
  }
  const updates: { sheetId: number; rowIndex: number; columnIndex: number; values: string[] }[] =
    [];
  for (const [columnIndex, cells] of [...byColumn].sort((a, b) => a[0] - b[0])) {
    let run: { rowIndex: number; values: string[] } | null = null;
    for (const rowIndex of [...cells.keys()].sort((a, b) => a - b)) {
      if (run && rowIndex === run.rowIndex + run.values.length)
        run.values.push(cells.get(rowIndex)!);
      else {
        if (run) updates.push({ sheetId, columnIndex, ...run });
        run = { rowIndex, values: [cells.get(rowIndex)!] };
      }
    }
    if (run) updates.push({ sheetId, columnIndex, ...run });
  }
  const batches: (typeof updates)[] = [];
  for (let index = 0; index < updates.length; index += 64)
    batches.push(updates.slice(index, index + 64));
  return batches;
}

export interface SheetRowView {
  id: string;
  title: string;
  description: string;
  availability: string;
  price: string;
  link: string;
  imageLink: string;
}

/** The editor's view of the products: rows from the third on, its columns only. */
export function sheetRowsOf(rows: readonly (readonly string[])[], productCount: number) {
  const cell = (row: readonly string[], key: SheetColumn) => row[SHEET_COLUMN_INDEX[key]] ?? '';
  return Array.from({ length: productCount }, (_, index): SheetRowView => {
    const row = rows[index + 2] ?? [];
    return {
      id: cell(row, 'id'),
      title: cell(row, 'title'),
      description: cell(row, 'description'),
      availability: cell(row, 'availability'),
      price: cell(row, 'price'),
      link: cell(row, 'link'),
      imageLink: cell(row, 'image_link')
    };
  });
}
