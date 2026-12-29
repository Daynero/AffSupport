// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';
import type { GivenInserts } from '../apps/web/src/api/team-inserts';

/**
 * The folders a space gives to the Studio as inserts, seen from the file browser (100): their
 * sign, the door to their settings in the folder's menu, and the question before one is deleted.
 */
const space = vi.hoisted(() => ({ given: null as unknown }));

vi.mock('../apps/web/src/team/inserts/givenStore', () => ({
  useGivenInserts: (teamId: string | null) => (teamId ? space.given : undefined)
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
  useCatalogAddress: () => null
}));
vi.mock('../apps/web/src/team/materials/MaterialActionHost', () => ({
  useMaterialActionHost: () => ({ handlers: {}, dialogs: null })
}));

import { DeleteItemsDialog } from '../apps/web/src/team/DeleteItemsDialog';
import { ExplorerKindIcon } from '../apps/web/src/team/explorer/ExplorerKindIcon';
import { RowActions } from '../apps/web/src/team/explorer/RowActions';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';

const TEAM = '11111111-1111-4111-8111-111111111111';
const FOLDER = '22222222-2222-4222-8222-222222222222';
const SIGN = 'Team inserts';

const given = (over: Partial<GivenInserts> = {}): GivenInserts => ({
  team: true,
  manage: true,
  content: false,
  resume: false,
  folders: [FOLDER],
  sources: [
    {
      teamId: TEAM,
      space: null,
      version: 1,
      total: null,
      roots: [
        {
          id: FOLDER,
          name: 'Inserts',
          description: '',
          groups: [
            { id: FOLDER, path: ['Inserts'], clips: 3 },
            { id: 'sub', path: ['Inserts', 'Sub'], clips: 4 }
          ]
        }
      ]
    }
  ],
  ...over
});

beforeEach(() => {
  localStorage.setItem('language', 'en');
  space.given = given();
  window.history.replaceState(null, '', `/team/${TEAM}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const sign = (id = FOLDER, kind: 'folder' | 'video' = 'folder') =>
  render(<ExplorerKindIcon kind={kind} teamId={TEAM} id={id} />);

it('marks a folder that is given as inserts, by name', () => {
  sign();
  expect(screen.getByRole('img', { name: SIGN })).toBeTruthy();
});

it('marks no other folder, no file, and nothing outside a team', () => {
  sign('other');
  sign(FOLDER, 'video');
  space.given = given({ team: false });
  sign();
  space.given = null;
  sign();
  expect(screen.queryByRole('img', { name: SIGN })).toBeNull();
});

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

function menu(how: 'button' | 'context' = 'button') {
  const row = {
    id: FOLDER,
    teamId: TEAM,
    name: 'Inserts',
    kind: 'folder',
    category: null,
    driveFileId: FOLDER,
    parentFolderId: 'root'
  } as unknown as TeamMaterialRow;
  render(
    <div className="team-explorer-row">
      <RowActions
        teamId={TEAM}
        permissions={permissions}
        browseClient={{} as never}
        storageKind={null}
        onChanged={vi.fn()}
        onOpen={vi.fn()}
        row={row}
      />
    </div>
  );
  const button = screen.getByRole('button', { name: /Inserts/u });
  if (how === 'button') fireEvent.click(button);
  else fireEvent.contextMenu(button);
}

it.each(['button', 'context'] as const)(
  'offers the settings of the inserts in the menu opened by %s, to who keeps them',
  async how => {
    menu(how);
    fireEvent.click(await screen.findByRole('menuitem', { name: SIGN }));
    expect(window.location.href).toContain('tab=inserts');
  }
);

it.each([
  ['one who does not keep them', { manage: false }],
  ['a space without a team', { team: false }],
  ['a folder that is not given', { folders: [] }]
])('offers no such thing to %s', async (_, over) => {
  space.given = given(over);
  menu();
  expect(await screen.findByRole('menuitem', { name: 'Open' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: SIGN })).toBeNull();
});

it('says before such a folder is deleted how many clips the Studio loses', () => {
  rememberSpaceBackend(TEAM, 'r2');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
  const ask = (ids: string[]) =>
    render(
      <DeleteItemsDialog
        teamId={TEAM}
        ids={ids}
        names={['Inserts']}
        folder
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />
    );
  ask([FOLDER]);
  expect(within(screen.getByRole('dialog')).getByText(/leave the Studio: 7/u)).toBeTruthy();
  cleanup();
  // A folder inside it takes only its own.
  ask(['sub']);
  expect(within(screen.getByRole('dialog')).getByText(/leave the Studio: 4/u)).toBeTruthy();
  cleanup();
  ask(['other']);
  expect(screen.queryByText(/leave the Studio/u)).toBeNull();
});
