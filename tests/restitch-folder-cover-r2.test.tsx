// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RestitchSourcesListing } from '@video-compressor/shared';

const CONTENT = 'a'.repeat(43);
const readMaterials = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/api/space-storage', async importActual => {
  const actual = await importActual<typeof import('../apps/web/src/api/space-storage')>();
  return {
    ...actual,
    isR2Space: () => true,
    spaceStorageApi: { ...actual.spaceStorageApi, readMaterials }
  };
});

import { spaceMaterialOf, rememberSpaceMaterials } from '../apps/web/src/api/space-storage';
import {
  clearRestitchFolderCovers,
  useRestitchFolderCovers
} from '../apps/web/src/team/workspace/restitch/useRestitchFolderCovers';

const TEAM = '11111111-1111-4111-8111-111111111111';
const FOLDER = '22222222-2222-4222-8222-222222222222';
const PICTURE = '33333333-3333-4333-8333-333333333333';

const listing = {
  pools: {
    start: {
      sources: [{ kind: 'folder', materialId: FOLDER, availability: 'available' }]
    },
    end: { sources: [] }
  }
} as unknown as RestitchSourcesListing;

afterEach(() => {
  clearRestitchFolderCovers();
  readMaterials.mockReset();
});

describe('a folder cover in an R2 space', () => {
  it('learns the content of the first pictures, which the folder read does not say', async () => {
    readMaterials.mockImplementation(async (teamId: string, ids: string[]) => {
      rememberSpaceMaterials(
        teamId,
        ids.map(id => ({ id, contentId: CONTENT, mimeType: 'image/png', name: 'Arrow1.png' }))
      );
      return [];
    });
    // The folder read of an R2 space: no content id, no tile flag.
    const list = vi.fn(async () => [
      { id: PICTURE, name: 'Arrow1.png', kind: 'file', category: 'image', mimeType: 'image/png' }
    ]) as never;
    const owner = {};
    const { result } = renderHook(() => useRestitchFolderCovers(TEAM, listing, list, owner));
    await waitFor(() => expect(result.current?.get(FOLDER)).toEqual([PICTURE]));
    expect(readMaterials).toHaveBeenCalledWith(TEAM, [PICTURE]);
    expect(spaceMaterialOf(TEAM, PICTURE)?.contentId).toBe(CONTENT);
  });
});
