// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';

/**
 * Owner, 2026-12-05: «в провіднику прибери каталог, зроби швидкий запуск чи детальний». The
 * registry put «Швидкий запуск» inline on a file, but the explorer's tile and row drew only the
 * «…», so on beta the quick launch was two clicks deep, beside the detailed one.
 */
const launches = vi.hoisted(() => ({ quick: vi.fn(), full: vi.fn() }));

vi.mock('../apps/web/src/team/explorer/ExplorerProvider', () => ({
  useExplorer: () => ({ currentFolderId: 'root' })
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({ teams: [], activeTeam: null })
}));
vi.mock('../apps/web/src/AgentContext', async importOriginal => ({
  ...(await importOriginal<object>()),
  useOptionalAgent: () => null
}));
vi.mock('../apps/web/src/components/toast', () => ({ useToasts: () => ({ push: vi.fn() }) }));
vi.mock('../apps/web/src/team/explorer/useSelectionDownload', () => ({
  useSelectionDownload: () => ({ download: vi.fn() })
}));
vi.mock('../apps/web/src/team/tasks/AddToTask', () => ({ useOptionalAddToTask: () => null }));
// The catalog address is the manager's business; these rows are not catalogs (091).
vi.mock('../apps/web/src/team/product-catalog/useCatalogAddress', () => ({
  useCatalogAddress: () => null
}));
vi.mock('../apps/web/src/team/materials/MaterialActionHost', () => ({
  useMaterialActionHost: () => ({
    handlers: { launchQuick: launches.quick, launchFull: launches.full },
    dialogs: null
  })
}));

import { RowActions } from '../apps/web/src/team/explorer/RowActions';

const permissions: TeamPermissions = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: true,
  manage_metadata: true
} as TeamPermissions;

function row(over: Partial<TeamMaterialRow>): TeamMaterialRow {
  return {
    id: 'video-1',
    teamId: 'team-1',
    name: 'clip.mp4',
    category: 'video',
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 2048,
    kind: 'video',
    driveFileId: 'drive-1',
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'ready',
    thumbnailReady: true,
    ...over
  } as TeamMaterialRow;
}

const draw = (material: TeamMaterialRow, may: TeamPermissions = permissions) =>
  render(
    <RowActions
      teamId="team-1"
      permissions={may}
      browseClient={{} as never}
      storageKind={null}
      onChanged={vi.fn()}
      row={material}
    />
  );

beforeEach(() => {
  localStorage.setItem('language', 'en');
  launches.quick.mockReset();
  launches.full.mockReset();
});
afterEach(cleanup);

it('a video carries «Quick launch» beside the menu, and it starts one', () => {
  draw(row({}));
  fireEvent.click(screen.getByRole('button', { name: 'Quick launch' }));
  expect(launches.quick).toHaveBeenCalledTimes(1);
  expect(launches.full).not.toHaveBeenCalled();
  // The detailed launch stays in the menu, not beside it.
  expect(screen.queryByRole('button', { name: 'Detailed launch' })).toBeNull();
});

it('an image carries it too; a folder, a landing and a reader without upload do not', () => {
  draw(row({ id: 'image-1', name: 'a.png', category: 'image', kind: 'image' }));
  expect(screen.getByRole('button', { name: 'Quick launch' })).toBeTruthy();
  cleanup();
  draw(row({ id: 'folder-1', name: 'Folder', category: null, kind: 'folder' } as never));
  expect(screen.queryByRole('button', { name: 'Quick launch' })).toBeNull();
  cleanup();
  draw(row({ id: 'landing-1', name: 'l.zip', category: 'landing', kind: 'landing' } as never));
  expect(screen.queryByRole('button', { name: 'Quick launch' })).toBeNull();
  cleanup();
  draw(row({}), { ...permissions, upload: false });
  expect(screen.queryByRole('button', { name: 'Quick launch' })).toBeNull();
});
