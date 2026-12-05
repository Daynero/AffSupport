import { catalogCellText } from './catalog-feed.ts';
import { TeamFunctionError } from './errors.ts';
import { PRODUCT_CATALOG_TEMPLATE, type Cell } from './product-catalog.ts';
import { isRecord } from './validation.ts';

/**
 * 081: the catalog sheet editor's cells, shared by the save (drive-ops), its recovery and the
 * round (catalog-updater).
 *
 * A pin names a product by its position (row 0 is the first product, the sheet's third row) and
 * a column by its template key. The round writes every pin over the rows it rebuilt; the editor
 * writes only the cells a save names, and never a marker.
 */
export const SHEET_COLUMNS = [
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

export const SHEET_COLUMN_INDEX: Readonly<Record<SheetColumn | 'id', number>> = {
  id: columnIndex('id'),
  title: columnIndex('title'),
  description: columnIndex('description'),
  availability: columnIndex('availability'),
  price: columnIndex('price'),
  link: columnIndex('link'),
  image_link: columnIndex('image_link')
};

/** The editor's columns in the order the sheet holds them (one Sheets range each). */
export const SHEET_READ_COLUMNS: readonly (SheetColumn | 'id')[] = [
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
 * The round's step: every pin written over the rows it rebuilt. Returns what the round built for
 * those cells — the automatic values a pin given back restores. A pin past the last product
 * (a catalog that never grew that far) and a picture pin of an image catalog (its H belongs to the
 * publication) are left alone. Header rows are never touched.
 */
export function applySheetPins(
  rows: Cell[][],
  pins: readonly SheetCell[],
  kind: 'video' | 'image' = 'video'
): SheetCell[] {
  const autos: SheetCell[] = [];
  for (const pin of pins) {
    if (kind === 'image' && pin.column === 'image_link') continue;
    const row = rows[pin.row + 2];
    const column = SHEET_COLUMN_INDEX[pin.column];
    if (!row || column >= row.length) continue;
    autos.push({ row: pin.row, column: pin.column, value: catalogCellText(row[column]!) });
    row[column] = { t: 'string', v: pin.value };
  }
  return autos;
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
  const cell = (row: readonly string[], key: SheetColumn | 'id') =>
    row[SHEET_COLUMN_INDEX[key]] ?? '';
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
