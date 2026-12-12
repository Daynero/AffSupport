import { describe, expect, it } from 'vitest';
import {
  catalogFileName,
  catalogNameValues,
  productCatalogName,
  renderLaunchName,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import {
  catalogVariantMisplaced,
  previewCatalogName
} from '../apps/web/src/team/launches/catalogNamePreview';

type Blocks = LaunchNameBlock<CatalogNameField>[];
const goor: Blocks = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_v' },
  { kind: 'text', text: '_catalog' }
];
const standard: Blocks = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'text', text: '_v' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_catalog' }
];

/** What drive-ops/launch-catalog.ts writes. */
function serverName(file: string, count: number, variant: number, template: Blocks | null) {
  if (!template) return productCatalogName(file, variant, count - 1);
  return catalogFileName(
    renderLaunchName(
      template,
      catalogNameValues({ fileName: file, creativeCount: count, variant, ordinal: 1 }),
      512
    ).name
  );
}

describe('catalog name preview equals the server name', () => {
  for (const [label, template] of [
    ['Goor template', goor],
    ['default template', standard],
    ['no template', null]
  ] as const) {
    for (const [file, count, variant] of [
      ['ID_3.mp4', 2, 1],
      ['ID_4.mp4', 1, 1],
      ['ES_1.mp4', 2, 2],
      ['a.b.mp4', 3, 12]
    ] as const) {
      it(`${label}: ${file} x${count} v${variant}`, () => {
        const pending = productCatalogName(file, variant, count - 1);
        expect(previewCatalogName({ pending, template, creativeCount: count })).toBe(
          serverName(file, count, variant, template)
        );
      });
    }
  }
  it('names the default result', () => {
    expect(productCatalogName('ID_3.mp4', 1, 1)).toBe('ID_3+1_v1_catalog');
    expect(productCatalogName('ID_4.mp4', 1)).toBe('ID_4_v1_catalog');
  });
  it('shows the Goor result the server writes', () => {
    expect(
      previewCatalogName({ pending: 'ID_3+1_v1_catalog', template: goor, creativeCount: 2 })
    ).toBe('ID_3+11_v_catalog');
  });
});

describe('catalogVariantMisplaced', () => {
  it('flags the Goor template and passes the default', () => {
    expect(catalogVariantMisplaced(goor)).toBe(true);
    expect(catalogVariantMisplaced(standard)).toBe(false);
  });
});
