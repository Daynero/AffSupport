// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { User } from '@supabase/supabase-js';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { AgentLockProvider } from '../apps/web/src/agent-lock/AgentLockProvider';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { translateFolder, type FolderKey } from '../apps/web/src/team/space-folder/folder-copy';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { SPACE_FOLDER_CAPABILITY } from '../packages/shared/src/index';
import { adminAuthStub } from './support/auth-stub';
import { fakeAgentValue } from './support/fake-agent';
import { aFolder, FakeProgram, FakeServer, played } from './support/fake-space-folder';
import { makeClient, makeTeam } from './team-space-fixtures';
// Loaded here: the first test does not wait for the first transform of the lazy chunks.
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/team/explorer/ExplorerShell';
import '../apps/web/src/team/space-folder/SpaceFolderEntry';
import '../apps/web/src/team/space-folder/SpaceFolderLayer';

/** The folder in the real shell of a space: its row in «Простір» and its window at the address. */

vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  ...(await import('./support/fake-space-folder')).programRequests
}));
vi.mock(
  '../apps/web/src/api/useAgentEventStream',
  async () => (await import('./support/fake-space-folder')).programStream
);
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  ...(await import('./support/fake-space-folder')).serverRequests
}));

const t = (key: FolderKey) => translateFolder('uk', key);
const PERSON = 'b2b0a3d4-91c7-4f0e-8d55-0a9e7c3f2b22';
const TEAM = makeTeam({ storageBackend: 'r2' });

function enter(search = '') {
  localStorage.setItem('wishly.active-team.v1', TEAM.id);
  window.history.replaceState(null, '', `/team/${TEAM.id}${search}`);
  const client = makeClient({
    listTeams: vi.fn().mockResolvedValue([TEAM]),
    listMaterials: vi.fn().mockResolvedValue([])
  });
  return render(
    <ToastProvider>
      <AuthContextOverride value={adminAuthStub({ user: { id: PERSON } as User })}>
        <AgentContextOverride
          value={fakeAgentValue({ capabilities: ['event-stream', SPACE_FOLDER_CAPABILITY] })}
        >
          <AgentLockProvider>
            <TeamProvider realtime={false}>
              <TeamSpace client={client} directAddMode="disabled" />
            </TeamProvider>
          </AgentLockProvider>
        </AgentContextOverride>
      </AuthContextOverride>
    </ToastProvider>
  );
}
const menu = () => screen.findByRole('button', { name: new RegExp(`^${t('teamSpaceMenu')}$`) });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  played.program = new FakeProgram();
  played.server = new FakeServer(PERSON);
  // The journal of a signed-in person opens it at once, and jsdom has none: this one never answers.
  vi.stubGlobal('indexedDB', { open: () => ({}) });
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('is turned on from the menu «Простір», and its window is in the address', async () => {
  enter();
  await waitFor(() => expect(played.server.asked).toBeGreaterThan(0));
  await userEvent.click(await menu());
  await userEvent.click(
    await screen.findByRole('menuitem', { name: new RegExp(`^${t('teamSpaceFolderOpen')}`) })
  );
  const window_ = await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  expect(window.location.search).toContain('spaceFolder=1');
  expect(await within(window_).findByText(t('teamSpaceFolderPressEnable'))).toBeTruthy();
  await userEvent.click(within(window_).getByRole('button', { name: t('teamClose') }));
  await waitFor(() => expect(window.location.search).not.toContain('spaceFolder'));
  expect(screen.queryByRole('dialog')).toBeNull();
}, 20_000);

it('opens the window that the address names', async () => {
  played.program.folders = [aFolder({ team: TEAM.id, person: PERSON })];
  enter('?spaceFolder=1');
  const window_ = await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  expect(within(window_).getByText(t('teamSpaceFolderSent'))).toBeTruthy();
}, 20_000);

it('is not in the menu nor at the address without the server’s yes', async () => {
  played.server.folder = 'no_right';
  enter('?spaceFolder=1');
  await waitFor(() => expect(played.server.asked).toBeGreaterThan(0));
  await waitFor(() => expect(window.location.search).not.toContain('spaceFolder'));
  await userEvent.click(await menu());
  await screen.findByRole('menuitem', { name: t('teamSpaceSettings') });
  expect(screen.queryByRole('menuitem', { name: new RegExp(t('teamSpaceFolderOpen')) })).toBeNull();
  // The menu itself is a nameless dialog: the window is the one with the name.
  expect(screen.queryByRole('dialog', { name: t('teamSpaceFolderTitle') })).toBeNull();
}, 20_000);
