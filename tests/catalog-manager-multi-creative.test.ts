import { describe, expect, it } from 'vitest';
import {
  catalogHasOneVideo,
  catalogUpdateFieldAllowed,
  type CatalogUpdateField
} from '../packages/shared/src/team/catalog-updater';

const fields: CatalogUpdateField[] = [
  'restitch',
  'randomLinkVariation',
  'refreshImages',
  'refreshTexts',
  'growProducts'
];
const allowed = (profile: Parameters<typeof catalogUpdateFieldAllowed>[0]) =>
  fields.filter(field => catalogUpdateFieldAllowed(profile, field));

describe('catalog manager actions (FR-022)', () => {
  it('keeps everything for a single video, including older catalogs', () => {
    expect(allowed({})).toEqual(fields);
    expect(allowed({ creativeKind: 'video', creatives: [{ alias: 'a', kind: 'video' }] })).toEqual(
      fields
    );
    expect(catalogHasOneVideo({})).toBe(true);
  });
  it('keeps restitch and texts for several videos', () => {
    const profile = {
      creativeKind: 'video' as const,
      creatives: [
        { alias: 'a', kind: 'video' as const },
        { alias: 'b', kind: 'video' as const }
      ]
    };
    expect(allowed(profile)).toEqual(['restitch', 'refreshTexts']);
    expect(catalogHasOneVideo(profile)).toBe(false);
  });
  it('in an R2 space several videos also add products, while they re-stitch', () => {
    const profile = {
      creativeKind: 'video' as const,
      creatives: [
        { alias: 'a', kind: 'video' as const },
        { alias: 'b', kind: 'video' as const }
      ]
    };
    const r2 = (restitch: boolean | undefined) =>
      fields.filter(field =>
        catalogUpdateFieldAllowed({ ...profile, restitch }, field, { r2: true })
      );
    expect(r2(true)).toEqual(['restitch', 'refreshTexts', 'growProducts']);
    expect(r2(false)).toEqual(['restitch', 'refreshTexts']);
    expect(r2(undefined)).toEqual(['restitch', 'refreshTexts']);
    // Google Drive, and a caller that does not say the space, stay as they were.
    expect(catalogUpdateFieldAllowed({ ...profile, restitch: true }, 'growProducts')).toBe(false);
    expect(
      catalogUpdateFieldAllowed({ ...profile, restitch: true }, 'growProducts', { r2: false })
    ).toBe(false);
    // Pictures never.
    expect(
      catalogUpdateFieldAllowed(
        { creativeKind: 'image', creatives: profile.creatives, restitch: true },
        'growProducts',
        { r2: true }
      )
    ).toBe(false);
  });
  it('keeps only texts for images, even a single one', () => {
    const profile = {
      creativeKind: 'image' as const,
      creatives: [{ alias: 'a', kind: 'image' as const }]
    };
    expect(allowed(profile)).toEqual(['refreshTexts']);
    expect(catalogHasOneVideo(profile)).toBe(false);
  });
});
