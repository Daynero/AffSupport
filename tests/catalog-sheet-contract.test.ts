import { describe, expect, it } from 'vitest';
import {
  CATALOG_SHEET_MAX_CHANGES,
  CATALOG_SHEET_REMOVED,
  catalogSheetValueProblem,
  isCatalogSheetColumn,
  parseCatalogSheet,
  parseCatalogSheetReceipt,
  parseCatalogSheetSaveRequest
} from '../packages/shared/src/team/catalog-sheet';

/**
 * 081's wire contract between the web editor and the `catalog-sheet` function. The shared module
 * is reachable from a run-state entry point, so it carries a coverage floor; these pin the
 * parsers that floor stands on.
 */
const CATALOG = '77000000-0000-4000-8000-000000000001';
const TEAM = '77000000-0000-4000-8000-000000000002';
const ACTOR = '77000000-0000-4000-8000-000000000003';
const EDIT = '77000000-0000-4000-8000-000000000004';

const row = {
  id: 'p-1',
  title: 'Title',
  description: 'Line one\nline two',
  availability: 'in stock',
  price: '12,00 USD',
  link: 'https://example.com/p-1',
  imageLink: 'https://example.com/p-1.jpg'
};

describe('catalog sheet values', () => {
  it('names the problem of a value the server would refuse', () => {
    expect(isCatalogSheetColumn('price')).toBe(true);
    expect(isCatalogSheetColumn('colour')).toBe(false);
    expect(catalogSheetValueProblem('title', '')).toBe('required');
    expect(catalogSheetValueProblem('title', 'a\nb')).toBe('line_break');
    expect(catalogSheetValueProblem('description', 'a\nb')).toBeNull();
    expect(catalogSheetValueProblem('price', '12 dollars')).toBe('price_format');
    expect(catalogSheetValueProblem('price', '12.5 USD')).toBeNull();
    expect(catalogSheetValueProblem('link', 'example.com')).toBe('url_format');
    expect(catalogSheetValueProblem('id', 'x'.repeat(101))).toBe('too_long');
  });

  // Vady 9eff2f2c: a row pasted from a sheet carries tabs; the database refuses them in a
  // one-line cell, so the editor must too, before the press of «Save».
  it('refuses a tab in a one-line cell and allows it in a description', () => {
    for (const column of ['id', 'title', 'link', 'image_link'] as const)
      expect(catalogSheetValueProblem(column, 'https://a.test/\tb')).toBe('line_break');
    expect(catalogSheetValueProblem('description', 'a\tb')).toBeNull();
  });
});

describe('parseCatalogSheet', () => {
  const sheet = {
    catalogId: CATALOG,
    backend: 'r2',
    kind: 'video',
    revision: '',
    busy: false,
    rows: [row]
  };

  it('reads what the function writes', () => {
    expect(parseCatalogSheet(sheet)).toEqual(sheet);
  });

  it('refuses a sheet with a wrong field or a broken row', () => {
    expect(parseCatalogSheet({ ...sheet, backend: 'ftp' })).toBeNull();
    expect(parseCatalogSheet({ ...sheet, revision: 'r1' })).toBeNull();
    expect(parseCatalogSheet({ ...sheet, rows: [] })).toBeNull();
    expect(parseCatalogSheet({ ...sheet, rows: [{ ...row, price: 12 }] })).toBeNull();
  });
});

describe('parseCatalogSheetSaveRequest', () => {
  const request = {
    teamId: TEAM,
    catalogId: CATALOG,
    expectedActorId: ACTOR,
    editId: EDIT,
    revision: '',
    productCount: 2,
    changes: [
      { row: 0, column: 'title', value: 'New title' },
      { row: 1, column: 'availability', value: CATALOG_SHEET_REMOVED }
    ]
  };

  it('reads a valid save', () => {
    expect(parseCatalogSheetSaveRequest(request)).toEqual(request);
  });

  it('refuses a change outside the sheet, an invalid value or one cell twice', () => {
    const save = (changes: unknown[]) => parseCatalogSheetSaveRequest({ ...request, changes });
    expect(save([{ row: 2, column: 'title', value: 'x' }])).toBeNull();
    expect(save([{ row: 0, column: 'availability', value: 'maybe' }])).toBeNull();
    expect(save([{ row: 0, column: 'price', value: 'free' }])).toBeNull();
    expect(save([{ row: 0, column: 'title', value: 7 }])).toBeNull();
    expect(
      save([
        { row: 0, column: 'title', value: 'a' },
        { row: 0, column: 'title', value: 'b' }
      ])
    ).toBeNull();
    expect(save([])).toBeNull();
    expect(
      save(
        Array.from({ length: CATALOG_SHEET_MAX_CHANGES + 1 }, () => ({
          row: 0,
          column: 'title',
          value: 'a'
        }))
      )
    ).toBeNull();
    expect(parseCatalogSheetSaveRequest({ ...request, productCount: 0 })).toBeNull();
  });
});

describe('parseCatalogSheetReceipt', () => {
  it('reads a receipt and refuses an unknown state or error code', () => {
    const receipt = { editId: EDIT, state: 'saved', errorCode: null, revision: EDIT };
    expect(parseCatalogSheetReceipt(receipt)).toEqual(receipt);
    expect(parseCatalogSheetReceipt({ ...receipt, state: 'done' })).toBeNull();
    expect(parseCatalogSheetReceipt({ ...receipt, errorCode: 'NOT_A_CODE' })).toBeNull();
  });
});
