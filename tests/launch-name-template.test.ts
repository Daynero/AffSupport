import { describe, expect, it } from 'vitest';
import { productCatalogName, renderLaunchName } from '../packages/shared/src/team/launches/name-template';

describe('launch name templates', () => {
  it('keeps literal spacing and drops redundant separators around missing fields', () => {
    const result = renderLaunchName(
      [
        { kind: 'separator', text: '-' },
        { kind: 'text', text: 'Prefix  ' },
        { kind: 'separator', text: '| ' },
        { kind: 'field', field: 'offer' },
        { kind: 'separator', text: '_ ' },
        { kind: 'field', field: 'creative' },
        { kind: 'separator', text: '-' }
      ],
      { creative: 'Video' },
      100
    );
    expect(result).toEqual({ name: 'Prefix  | Video', truncated: false });
  });

  it('truncates at a whole grapheme boundary', () => {
    const result = renderLaunchName([{ kind: 'text', text: 'A 👩🏽‍💻 B' }], {}, 5);
    expect(result).toEqual({ name: 'A', truncated: true });
  });
});

describe('default catalog names', () => {
  it('keeps the existing output for one or several creatives', () => {
    expect(productCatalogName('clip.final.mp4', 2)).toBe('clip.final_v2_catalog');
    expect(productCatalogName('IN 40.mp4', 1, 3)).toBe('IN 40+3_v1_catalog');
    expect(productCatalogName('.mp4', 2)).toBe('.mp4_v2_catalog');
  });
});
