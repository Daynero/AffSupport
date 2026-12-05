/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PRODUCT_CATALOG_HEADER_ROWS,
  PRODUCT_CATALOG_TEMPLATE,
  PRODUCT_COUNT_DEFAULT,
  SOURCE_LINK_MAX,
  buildProductCatalogRows,
  formatPrice,
  parseProductCount,
  parseWebLink,
  productCatalogName,
  videoShareLink,
  type Cell
} from '../supabase/functions/_shared/product-catalog.js';

/**
 * Feature 022: the owner's Meta catalog template and the rows a sheet is built from.
 *
 * The contract in `specs/022-video-catalog-sheet/contracts/catalog-template.json` was extracted
 * from the owner's example file, so the embedded template is checked against it cell by cell —
 * a retyped header would drift the first time someone "tidied" a Russian sentence.
 */

interface ContractColumn {
  column: string;
  key: string;
  description: string;
  source:
    | { kind: 'rowNumber' | 'dialogLink' | 'videoLink' }
    | { kind: 'spaceSetting'; setting: string; format?: string }
    | { kind: 'copyOf'; column: string }
    | { kind: 'fixed'; value: string | number; cellType: 'text' | 'number' };
}

const contract = JSON.parse(
  readFileSync('specs/022-video-catalog-sheet/contracts/catalog-template.json', 'utf8')
) as { sheetName: string; headerRows: number; columns: ContractColumn[] };

const settings = {
  title: "Essentials Men's Polo",
  description: ' Lightweight Wool Blend Knit',
  price: 10,
  imageLink: 'https://drive.google.com/file/d/img/view?usp=sharing'
};
const videoLink = 'https://drive.google.com/file/d/vid/view?usp=sharing';
const sourceLink = 'https://offer.example.test/?sub_1=a&fb_ad_id={{ad.id}}';

function cellAt(rows: Cell[][], column: string, row: number): Cell {
  const index = PRODUCT_CATALOG_TEMPLATE.findIndex(entry => entry.column === column);
  return rows[row - 1]![index]!;
}

describe('the embedded template matches the owner’s example', () => {
  it('has the same 31 columns, keys and header descriptions', () => {
    expect(PRODUCT_CATALOG_TEMPLATE).toHaveLength(31);
    expect(contract.headerRows).toBe(PRODUCT_CATALOG_HEADER_ROWS);
    PRODUCT_CATALOG_TEMPLATE.forEach((column, index) => {
      const expected = contract.columns[index]!;
      expect(column.column).toBe(expected.column);
      expect(column.key).toBe(expected.key);
      expect(column.description).toBe(expected.description);
    });
  });

  it('fills every column from the source the contract gives it', () => {
    PRODUCT_CATALOG_TEMPLATE.forEach((column, index) => {
      const expected = contract.columns[index]!.source;
      const actual = column.source;
      switch (expected.kind) {
        case 'contentId':
          expect(actual.kind).toBe('contentId');
          break;
        case 'blank':
          expect(actual.kind).toBe('blank');
          break;
        case 'rowDetail':
          expect(actual).toEqual({
            kind: 'rowDetail',
            detail: expected.detail,
            fallback:
              expected.fallback.cellType === 'number'
                ? { t: 'number', v: expected.fallback.value }
                : { t: 'string', v: expected.fallback.value }
          });
          break;
        case 'dialogLink':
          expect(actual.kind).toBe('sourceLink');
          break;
        case 'videoLink':
          expect(actual.kind).toBe('videoLink');
          break;
        case 'spaceSetting':
          expect(actual).toEqual({ kind: 'setting', setting: expected.setting });
          break;
        case 'copyOf':
          expect(actual).toEqual({ kind: 'copyOf', column: expected.column });
          break;
        case 'fixed':
          expect(actual).toEqual({
            kind: 'fixed',
            cell:
              expected.cellType === 'number'
                ? { t: 'number', v: expected.value }
                : { t: 'string', v: expected.value }
          });
          break;
      }
    });
  });
});

describe('the rows of a catalog', () => {
  const rows = buildProductCatalogRows({ settings, sourceLink, videoLink, count: 400 });

  it('is two header rows and one row per product', () => {
    expect(rows).toHaveLength(402);
    expect(rows[0]!.map(cell => cell.v)).toEqual(contract.columns.map(c => c.description));
    expect(rows[1]!.map(cell => cell.v)).toEqual(contract.columns.map(c => c.key));
    expect(rows.every(row => row.length === 31)).toBe(true);
  });

  it('gives every product an ID of its own and a video link of its own', () => {
    // 024 US21: an ID is minted per write, never a row number — a re-created catalog would repeat those.
    const ids = rows.slice(2).map(row => row[0]!);
    expect(new Set(ids.map(cell => cell.v)).size).toBe(400);
    expect(
      ids.every(cell => cell.t === 'string' && /^[0-9A-Z]+-[0-9A-Z]{7}$/u.test(String(cell.v)))
    ).toBe(true);
    expect(cellAt(rows, 'Z', 3)).toEqual({ t: 'string', v: `${videoLink}&v=001` });
    expect(cellAt(rows, 'Z', 12)).toEqual({ t: 'string', v: `${videoLink}&v=010` });
    expect(cellAt(rows, 'Z', 402)).toEqual({ t: 'string', v: `${videoLink}&v=400` });
    const links = new Set(rows.slice(2).map(row => cellAt([row], 'Z', 1).v));
    expect(links.size).toBe(400);
  });

  it('repeats the space’s values and the pasted link on every product', () => {
    for (const row of [3, 200, 402]) {
      expect(cellAt(rows, 'B', row).v).toBe(settings.title);
      expect(cellAt(rows, 'C', row).v).toBe(settings.description);
      expect(cellAt(rows, 'F', row)).toEqual({ t: 'string', v: '10,00 USD' });
      expect(cellAt(rows, 'G', row).v).toBe(sourceLink);
      expect(cellAt(rows, 'H', row).v).toBe(settings.imageLink);
    }
  });

  it('keeps Meta’s example values for a catalog planned without details, and blanks the rest', () => {
    expect(cellAt(rows, 'D', 3).v).toBe('in stock');
    expect(cellAt(rows, 'I', 3).v).toBe('Facebook');
    expect(cellAt(rows, 'L', 3)).toEqual({ t: 'number', v: 75 });
    expect(cellAt(rows, 'O', 3).v).toBe('');
    expect(cellAt(rows, 'AE', 3).v).toBe('Bodycon');
    // 024 US21: an expired sale and a shared barcode say nothing true.
    for (const column of ['M', 'N', 'AB']) {
      expect(cellAt(rows, column, 3)).toEqual({ t: 'string', v: '' });
    }
    // Owner decision 2026-11-16: the disclaimer columns are filled — a standard line, and the
    // row's own product link for the full terms.
    expect(cellAt(rows, 'X', 3).v).toBe('Valid while supplies last. Terms and conditions apply.');
    expect(cellAt(rows, 'Y', 3).v).toBe(cellAt(rows, 'G', 3).v);
  });
});

describe('what a person can type', () => {
  it.each([
    [1, 1],
    ['1', 1],
    ['007', 7],
    [' 12 ', 12],
    ['400', 400],
    [String(PRODUCT_COUNT_DEFAULT), 100]
  ])('accepts the count %j', (input, expected) => {
    expect(parseProductCount(input)).toEqual({ ok: true, value: expected });
  });

  it.each([0, '0', '2501', 2_501, '-1', -1, '2.5', 2.5, 'abc', '', '1000000', null, undefined])(
    'refuses the count %j',
    input => {
      expect(parseProductCount(input)).toEqual({ ok: false, error: 'count' });
    }
  );

  it('accepts http and https links, trimmed', () => {
    expect(parseWebLink(' https://a.test/x?y=1 ', SOURCE_LINK_MAX)).toEqual({
      ok: true,
      value: 'https://a.test/x?y=1'
    });
    expect(parseWebLink('http://a.test', SOURCE_LINK_MAX).ok).toBe(true);
  });

  it('takes a link as pasted: spaces dropped, https added where the scheme is missing', () => {
    expect(parseWebLink('sdsadas.com', SOURCE_LINK_MAX)).toEqual({
      ok: true,
      value: 'https://sdsadas.com'
    });
    expect(parseWebLink('https://a b.test\n', SOURCE_LINK_MAX)).toEqual({
      ok: true,
      value: 'https://ab.test'
    });
  });

  it.each(['', '   ', 42])('refuses only an empty link %j', input => {
    expect(parseWebLink(input, SOURCE_LINK_MAX)).toEqual({ ok: false, error: 'link' });
  });

  it('refuses a link past its limit', () => {
    expect(parseWebLink(`https://a.test/${'x'.repeat(100)}`, 50).ok).toBe(false);
  });
});

describe('names and links', () => {
  it('writes the price the owner’s way', () => {
    expect(formatPrice(10)).toBe('10,00 USD');
    expect(formatPrice(999999)).toBe('999999,00 USD');
  });

  it('names a catalog after its video', () => {
    expect(productCatalogName('IN 40.mp4', 1)).toBe('IN 40_v1_catalog');
    expect(productCatalogName('clip.final.mp4', 2)).toBe('clip.final_v2_catalog');
    expect(productCatalogName('no-extension', 3)).toBe('no-extension_v3_catalog');
  });

  it('builds the shared link a signed-out viewer can open', () => {
    expect(videoShareLink('abc_123', null)).toBe(
      'https://drive.google.com/file/d/abc_123/view?usp=sharing'
    );
    expect(videoShareLink('abc', '0-key')).toBe(
      'https://drive.google.com/file/d/abc/view?usp=sharing&resourcekey=0-key'
    );
  });
});

describe('the updater leaves 022 alone (023)', () => {
  it('still writes distinct IDs for a fresh catalog once the updater module is loaded', async () => {
    await import('../supabase/functions/_shared/catalog-updater.js');
    const rows = buildProductCatalogRows({ settings, sourceLink, videoLink, count: 3 });
    const ids = [3, 4, 5].map(row => cellAt(rows, 'A', row).v);
    expect(new Set(ids).size).toBe(3);
  });
});
// @ts-nocheck — template assertions include legacy row variants for compatibility coverage.

it.each(['', '#preview'])(
  'keeps the Drive resource key intact when adding a per-row video variation %s',
  fragment => {
    const protectedLink = `https://drive.google.com/file/d/video/view?usp=sharing&resourcekey=0-safe-key${fragment}`;
    const rows = buildProductCatalogRows({
      settings,
      sourceLink,
      videoLink: protectedLink,
      count: 1
    });
    const link = new URL(String(cellAt(rows, 'Z', 3).v));
    expect(link.searchParams.get('resourcekey')).toBe('0-safe-key');
    expect(link.searchParams.get('usp')).toBe('sharing');
    expect(link.searchParams.get('v')).toBe('001');
    expect(link.hash).toBe(fragment);
  }
);

it('keeps video cells and their copied columns empty for a deferred delivery', () => {
  const rows = buildProductCatalogRows({
    settings,
    videoLink,
    sourceLink,
    count: 2,
    videoDelivery: { kind: 'deferred' }
  });
  const columns = PRODUCT_CATALOG_TEMPLATE.filter(c => c.source.kind === 'videoLink');
  expect(columns.length).toBeGreaterThan(0);
  for (const column of columns)
    for (const row of [3, 4]) {
      expect(cellAt(rows, column.column, row).v).toBe('');
      for (const copy of PRODUCT_CATALOG_TEMPLATE.filter(
        c => c.source.kind === 'copyOf' && c.source.column === column.column
      ))
        expect(cellAt(rows, copy.column, row).v).toBe('');
    }
});
it('uses the frozen exact row assignments without appending legacy random parameters', () => {
  const links = ['https://example.test/video/b', 'https://example.test/video/a'];
  const rows = buildProductCatalogRows({
    settings,
    videoLink,
    sourceLink,
    count: 2,
    videoDelivery: { kind: 'assigned', videoLinks: links }
  });
  for (const column of PRODUCT_CATALOG_TEMPLATE.filter(c => c.source.kind === 'videoLink'))
    expect([cellAt(rows, column.column, 3).v, cellAt(rows, column.column, 4).v]).toEqual(links);
  expect(() =>
    buildProductCatalogRows({
      settings,
      videoLink,
      sourceLink,
      count: 2,
      videoDelivery: { kind: 'assigned', videoLinks: [links[0]] }
    })
  ).toThrow('INVALID_INPUT');
});
