// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CatalogUpdateProfile } from '@video-compressor/shared';

const r2 = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/api/space-storage', async importActual => ({
  ...(await importActual<typeof import('../apps/web/src/api/space-storage')>()),
  isR2Space: () => r2.on
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useOptionalTeam: () => ({ activeTeamId: 'team' }),
  useLegacyCatalogImageSettings: () => false
}));
import { CatalogIconControls } from '../apps/web/src/team/catalog-updater/CatalogIconControls';

beforeEach(() => {
  localStorage.setItem('language', 'en');
  r2.on = true;
});
afterEach(cleanup);

const base: CatalogUpdateProfile = {
  catalogId: 'catalog',
  restitch: true,
  refreshImages: false,
  refreshTexts: false,
  growProducts: false,
  randomLinkVariation: false,
  version: 1,
  updatedAt: '',
  restitchStatus: 'waiting'
};

function label(profile: CatalogUpdateProfile): string {
  render(
    <CatalogIconControls
      profile={profile}
      name="Catalog"
      onChange={vi.fn()}
      updatePending={false}
    />
  );
  return document.querySelector('[data-catalog-field="restitch"]')!.getAttribute('aria-label')!;
}

it('says the video is stitched during an update for an R2 catalog of several creatives', () => {
  const text = label({
    ...base,
    creatives: [
      { alias: 'ID_3', kind: 'video' },
      { alias: 'ID_5', kind: 'video' }
    ]
  });
  expect(text).toContain('re-stitched during an update');
  expect(text).not.toContain('No video prepared yet');
});

it('says it for an R2 catalog with several variations', () => {
  expect(label({ ...base, videoVariantCount: 3 })).toContain('re-stitched during an update');
});

it('keeps «not prepared» for a single-creative R2 catalog and for a non-R2 space', () => {
  expect(label(base)).toContain('No video prepared yet');
  cleanup();
  r2.on = false;
  expect(
    label({
      ...base,
      creatives: [
        { alias: 'a', kind: 'video' },
        { alias: 'b', kind: 'video' }
      ]
    })
  ).toContain('No video prepared yet');
});
