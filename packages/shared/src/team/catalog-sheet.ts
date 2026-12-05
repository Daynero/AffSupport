import { isRecord } from './contract.js';
import { isLaunchUuid } from './launches.js';
import { TEAM_ERROR_CODES, type TeamErrorCode } from './transport.js';

/**
 * 081: the catalog sheet editor. A person changes the cells of a catalog's products — the feed of
 * an R2 space or the Google sheet of a Drive space — and what they change is *pinned*: every
 * update after it writes their value into that cell, until they give the cell back.
 *
 * Pins are keyed by the product's position, never by its ID: an update mints new IDs, while the
 * position of a product never moves (updates rebuild rows in place and add new ones at the end).
 *
 * «Remove a row» pins `availability` to `out of stock`: Meta does not show such a product in ads,
 * and the catalog keeps its rows, IDs and video links (removing a row outright would break the
 * video publication and the growth recipes that count rows).
 */
export const CATALOG_SHEET_COLUMNS = [
  'title',
  'description',
  'availability',
  'price',
  'link',
  'image_link'
] as const;
export type CatalogSheetColumn = (typeof CATALOG_SHEET_COLUMNS)[number];
/** The columns a person types into; `availability` changes only through remove / restore. */
export type CatalogSheetTypedColumn = Exclude<CatalogSheetColumn, 'availability'>;
export const CATALOG_SHEET_TYPED_COLUMNS: readonly CatalogSheetTypedColumn[] = [
  'title',
  'description',
  'price',
  'link',
  'image_link'
];
export const CATALOG_SHEET_REMOVED = 'out of stock';
/** The most changes one save carries. */
export const CATALOG_SHEET_MAX_CHANGES = 400;
/** The highest product position a pin may name (the 400 cap is being lifted elsewhere). */
export const CATALOG_SHEET_MAX_ROW = 9999;

export function isCatalogSheetColumn(value: unknown): value is CatalogSheetColumn {
  return CATALOG_SHEET_COLUMNS.includes(value as CatalogSheetColumn);
}

export type CatalogSheetValueProblem =
  'required' | 'too_long' | 'price_format' | 'url_format' | 'line_break';

const LIMITS: Record<CatalogSheetTypedColumn, number> = {
  title: 200,
  description: 9999,
  price: 32,
  link: 2000,
  image_link: 2000
};
/** A number (Soty itself writes «123,00 USD»; a period is the template's form), then the ISO 4217 code. */
export const CATALOG_SHEET_PRICE = /^\d{1,9}([.,]\d{1,2})? [A-Z]{3}$/u;
const URL_TEXT = /^https?:\/\/[^\s]+$/iu;
// eslint-disable-next-line no-control-regex -- control characters are refused, not stored.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/** Why a value cannot go into a cell, or null when it can. The server applies the same rules. */
export function catalogSheetValueProblem(
  column: CatalogSheetTypedColumn,
  value: string
): CatalogSheetValueProblem | null {
  if (value.length > LIMITS[column]) return 'too_long';
  if (column === 'description') return CONTROL.test(value) ? 'line_break' : null;
  if (/[\r\n]/u.test(value) || CONTROL.test(value)) return 'line_break';
  if (value.trim().length === 0) return 'required';
  if (column === 'price') return CATALOG_SHEET_PRICE.test(value) ? null : 'price_format';
  if (column === 'link' || column === 'image_link')
    return URL_TEXT.test(value) ? null : 'url_format';
  return null;
}

export interface CatalogSheetRow {
  id: string;
  title: string;
  description: string;
  availability: string;
  price: string;
  link: string;
  imageLink: string;
}
export interface CatalogSheetPin {
  row: number;
  column: CatalogSheetColumn;
  /** The value Soty would write when the pin is given back; null when not known yet. */
  auto: string | null;
}
export interface CatalogSheet {
  catalogId: string;
  backend: 'r2' | 'drive';
  kind: 'video' | 'image';
  /** The last saved editor change of this catalog ('' when there was none). */
  revision: string;
  /** Set when the catalog is updating or publishing and cannot be written now. */
  busy: boolean;
  rows: CatalogSheetRow[];
  pins: CatalogSheetPin[];
}

export type CatalogSheetChange =
  | { row: number; column: CatalogSheetTypedColumn; value: string }
  | { row: number; column: 'availability'; value: typeof CATALOG_SHEET_REMOVED }
  | { row: number; column: CatalogSheetColumn; revert: true };

export interface CatalogSheetSaveRequest {
  teamId: string;
  catalogId: string;
  expectedActorId: string;
  editId: string;
  revision: string;
  productCount: number;
  changes: CatalogSheetChange[];
  /** The value each changed cell holds now, as the editor read it: a new pin's automatic value. */
  current: Array<{ row: number; column: CatalogSheetColumn; value: string }>;
}

export interface CatalogSheetReceipt {
  editId: string;
  state: 'accepted' | 'saved' | 'failed';
  errorCode: TeamErrorCode | null;
  revision: string;
}

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
const position = (value: unknown, count = CATALOG_SHEET_MAX_ROW + 1): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < count;
const revision = (value: unknown): value is string => value === '' || isLaunchUuid(value);

function parseRow(value: unknown): CatalogSheetRow | null {
  if (
    !isRecord(value) ||
    !text(value.id, 200) ||
    !text(value.title, 8192) ||
    !text(value.description, 20000) ||
    !text(value.availability, 64) ||
    !text(value.price, 128) ||
    !text(value.link, 8192) ||
    !text(value.imageLink, 8192)
  )
    return null;
  return {
    id: value.id,
    title: value.title,
    description: value.description,
    availability: value.availability,
    price: value.price,
    link: value.link,
    imageLink: value.imageLink
  };
}

export function parseCatalogSheet(value: unknown): CatalogSheet | null {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.catalogId) ||
    (value.backend !== 'r2' && value.backend !== 'drive') ||
    (value.kind !== 'video' && value.kind !== 'image') ||
    !revision(value.revision) ||
    typeof value.busy !== 'boolean' ||
    !Array.isArray(value.rows) ||
    value.rows.length < 1 ||
    value.rows.length > CATALOG_SHEET_MAX_ROW + 1 ||
    !Array.isArray(value.pins)
  )
    return null;
  const rows = value.rows.map(parseRow);
  if (rows.some(row => row === null)) return null;
  const pins: CatalogSheetPin[] = [];
  for (const pin of value.pins) {
    if (
      !isRecord(pin) ||
      !position(pin.row) ||
      !isCatalogSheetColumn(pin.column) ||
      (pin.auto !== null && !text(pin.auto, 20000))
    )
      return null;
    pins.push({ row: pin.row, column: pin.column, auto: pin.auto });
  }
  return {
    catalogId: value.catalogId,
    backend: value.backend,
    kind: value.kind,
    revision: value.revision,
    busy: value.busy,
    rows: rows as CatalogSheetRow[],
    pins
  };
}

function parseChange(value: unknown, count: number): CatalogSheetChange | null {
  if (!isRecord(value) || !position(value.row, count) || !isCatalogSheetColumn(value.column))
    return null;
  if (value.revert === true) return { row: value.row, column: value.column, revert: true };
  if (typeof value.value !== 'string') return null;
  if (value.column === 'availability')
    return value.value === CATALOG_SHEET_REMOVED
      ? { row: value.row, column: 'availability', value: CATALOG_SHEET_REMOVED }
      : null;
  if (catalogSheetValueProblem(value.column, value.value)) return null;
  return { row: value.row, column: value.column, value: value.value };
}

export function parseCatalogSheetSaveRequest(value: unknown): CatalogSheetSaveRequest | null {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.teamId) ||
    !isLaunchUuid(value.catalogId) ||
    !isLaunchUuid(value.expectedActorId) ||
    !isLaunchUuid(value.editId) ||
    !revision(value.revision) ||
    !Number.isSafeInteger(value.productCount) ||
    (value.productCount as number) < 1 ||
    (value.productCount as number) > CATALOG_SHEET_MAX_ROW + 1 ||
    !Array.isArray(value.changes) ||
    value.changes.length < 1 ||
    value.changes.length > CATALOG_SHEET_MAX_CHANGES ||
    !Array.isArray(value.current) ||
    value.current.length > CATALOG_SHEET_MAX_CHANGES
  )
    return null;
  const count = value.productCount as number;
  const changes = value.changes.map(change => parseChange(change, count));
  if (changes.some(change => change === null)) return null;
  const cells = new Set(changes.map(change => `${change!.row}:${change!.column}`));
  if (cells.size !== changes.length) return null;
  const current: CatalogSheetSaveRequest['current'] = [];
  for (const cell of value.current) {
    if (
      !isRecord(cell) ||
      !position(cell.row, count) ||
      !isCatalogSheetColumn(cell.column) ||
      !text(cell.value, 20000) ||
      !cells.has(`${cell.row}:${cell.column}`)
    )
      return null;
    current.push({ row: cell.row, column: cell.column, value: cell.value });
  }
  return {
    teamId: value.teamId,
    catalogId: value.catalogId,
    expectedActorId: value.expectedActorId,
    editId: value.editId,
    revision: value.revision,
    productCount: count,
    changes: changes as CatalogSheetChange[],
    current
  };
}

export function parseCatalogSheetReceipt(value: unknown): CatalogSheetReceipt | null {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.editId) ||
    (value.state !== 'accepted' && value.state !== 'saved' && value.state !== 'failed') ||
    !revision(value.revision) ||
    (value.errorCode !== null && !TEAM_ERROR_CODES.includes(value.errorCode as TeamErrorCode))
  )
    return null;
  return {
    editId: value.editId,
    state: value.state,
    errorCode: value.errorCode as TeamErrorCode | null,
    revision: value.revision
  };
}
