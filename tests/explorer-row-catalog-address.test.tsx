// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';

/**
 * 090 with 091: a catalog file's «link» in the Explorer is its address — what is pasted into
 * Meta — second in the menu, under «Open». Which file is a catalog only the manager's list knows;
 * the row asks it once its menu is open, and only for a file named like a catalog.
 */
const seen = vi.hoisted(() => ({
  address: vi.fn<(team: string, id: string, client: unknown, enabled: boolean) => unknown>(),
  host: vi.fn<(input: { catalogAddress?: unknown }) => void>()
}));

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
vi.mock('../apps/web/src/team/product-catalog/useCatalogAddress', () => ({
  useCatalogAddress: seen.address
}));
vi.mock('../apps/web/src/team/materials/MaterialActionHost', () => ({
  useMaterialActionHost: (input: { catalogAddress?: unknown }) => {
    seen.host(input);
    return { handlers: { copyLink: vi.fn(), rename: vi.fn(), trash: vi.fn() }, dialogs: null };
  }
}));

import { RowActions } from '../apps/web/src/team/explorer/RowActions';

const permissions = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: true,
  manage_metadata: true
} as TeamPermissions;

const ADDRESS = { url: 'https://feed.example/clip.csv', feed: true };

function draw(name: string) {
  const row = {
    id: 'file-1',
    teamId: 'team-1',
    name,
    category: null,
    mimeType: 'text/csv',
    fileExtension: 'csv',
    sizeBytes: 2048,
    kind: 'document',
    driveFileId: 'file-1',
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'ready',
    thumbnailReady: false
  } as unknown as TeamMaterialRow;
  render(
    <RowActions
      teamId="team-1"
      permissions={permissions}
      browseClient={{} as never}
      storageKind={null}
      onChanged={vi.fn()}
      onOpen={vi.fn()}
      row={row}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  return screen.getAllByRole('menuitem').map(item => item.textContent ?? '');
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  seen.address.mockReset();
  seen.host.mockReset();
  seen.address.mockImplementation((_team, _id, _client, enabled) => (enabled ? ADDRESS : null));
});
afterEach(cleanup);

it('a catalog file offers «Copy address» right under «Open», and the host is given the address', () => {
  const items = draw('clip_catalog.csv');
  const open = items.findIndex(text => text.startsWith('Open'));
  expect(open).toBeGreaterThanOrEqual(0);
  expect(items[open + 1]).toContain('Copy address');
  expect(items.some(text => text.startsWith('Copy link'))).toBe(false);
  expect(seen.host.mock.calls.at(-1)?.[0].catalogAddress).toEqual(ADDRESS);
});

it('asks nothing until the menu is open', () => {
  draw('clip_catalog');
  expect(seen.address.mock.calls[0]?.[3]).toBe(false);
  expect(seen.address.mock.calls.at(-1)?.[3]).toBe(true);
});

it('a file not named like a catalog is never asked about and keeps «Copy link»', () => {
  const items = draw('notes.csv');
  expect(seen.address.mock.calls.every(call => call[3] === false)).toBe(true);
  expect(items.some(text => text.startsWith('Copy link'))).toBe(true);
  expect(items.some(text => text.includes('Copy address'))).toBe(false);
  expect(seen.host.mock.calls.every(([input]) => input.catalogAddress === undefined)).toBe(true);
});
