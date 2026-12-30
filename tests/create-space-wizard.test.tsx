// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import type { DriveRootResult } from '../apps/web/src/api/team';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
// TeamSpace loads the workspace and its explorer lazily; loaded here, entering a space after its folder connects
// does not wait for the module's first transform (seconds on this machine, past the 5 s timeout).
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/team/explorer/ExplorerShell';
import { makeClient, makeTeam } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub';

const NEW_ID = '20000000-0000-4000-8000-0000000000c2';
const folder = { id: 'root-folder', name: 'Team media', driveKind: 'my_drive' as const };
/** What Google's chooser hands back (011); the chooser itself is injected. */
const picked = { id: folder.id, name: folder.name, mimeType: null, resourceKey: null };

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function wizardClient() {
  return makeClient({
    listTeams: vi.fn().mockResolvedValue([]),
    createR2Space: vi.fn().mockResolvedValue(
      makeTeam({
        id: NEW_ID,
        name: 'Media buyers',
        connectionState: 'none',
        storageBackend: 'r2'
      })
    )
  });
}

/** A Google Drive space made before, whose folder step was left unfinished. */
function resumeClient(name: string, pickFolders = vi.fn().mockResolvedValue([picked])) {
  return makeClient({
    listTeams: vi.fn().mockResolvedValue([makeTeam({ id: NEW_ID, name, connectionState: 'none' })]),
    pickFolders,
    chooseRoot: vi
      .fn()
      .mockResolvedValue({ state: 'connected', folder, syncState: 'queued' } as DriveRootResult)
  });
}

function renderSpace(client: ReturnType<typeof makeClient>) {
  const adminAuth = adminAuthStub();
  return render(
    <AuthContextOverride value={adminAuth}>
      <TeamProvider realtime={false}>
        <TeamSpace client={client} directAddMode="disabled" />
      </TeamProvider>
    </AuthContextOverride>
  );
}

describe('create space wizard', () => {
  it('explains denied creation without reporting a loading failure', async () => {
    const client = wizardClient();
    vi.mocked(client.createR2Space).mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: 'Create your first space' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(
      await screen.findByText(
        'Your current access does not allow saving this space. Check your space permissions and plan.'
      )
    ).toBeTruthy();
    expect(screen.getByLabelText(/Space name/)).toHaveProperty('value', 'My space');
    expect(screen.queryByText('Could not load this space.')).toBeNull();
  });

  it('makes a new space on Soty storage in one step: a name, no Drive folder', async () => {
    const client = wizardClient();
    const user = userEvent.setup();
    renderSpace(client);

    await user.click(await screen.findByRole('button', { name: 'Create your first space' }));
    // One step is not counted: «Step 1 of 1» with a full bar said nothing.
    expect(screen.queryByText(/^Step \d/u)).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/Google Drive/u)).toBeNull();

    // A suggested name is there, and Create is blocked only once it is cleared.
    const field = screen.getByLabelText(/Space name/) as HTMLInputElement;
    expect(field.value).toBe('My space');
    await user.clear(field);
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true);
    await user.type(field, 'Media buyers');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(client.createR2Space).toHaveBeenCalledWith(
        'Media buyers',
        expect.stringMatching(/^[0-9a-f-]{36}$/u)
      )
    );
    expect(screen.queryByRole('heading', { name: 'Connect a Google Drive folder' })).toBeNull();
  });

  it('at the limit says so, and Create stays off', async () => {
    const client = wizardClient();
    Object.assign(client, {
      r2SpaceAllowance: vi.fn().mockResolvedValue({ maxSpaces: 1, ownedSpaces: 1 })
    });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: 'Create your first space' }));
    expect(await screen.findByText('You may have at most 1 space on Soty storage.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true);
    expect(client.createR2Space).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps a resumed draft identity after Back (rename=%s)', async rename => {
    const client = resumeClient('Existing draft');
    const renameTeam = vi.fn().mockResolvedValue('Renamed draft');
    Object.assign(client, { renameTeam });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: /Existing draft/ }));
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    const field = screen.getByLabelText(/Space name/) as HTMLInputElement;
    expect(field.value).toBe('Existing draft');
    if (rename) {
      await user.clear(field);
      await user.type(field, 'Renamed draft');
    }
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('heading', { name: 'Connect a Google Drive folder' })
    ).toBeTruthy();
    expect(client.createR2Space).not.toHaveBeenCalled();
    if (rename) expect(renameTeam).toHaveBeenCalledWith(NEW_ID, 'Renamed draft');
    else expect(renameTeam).not.toHaveBeenCalled();
  });

  it('names a resumed Drive space after its folder when the suggested name was kept', async () => {
    const client = resumeClient('My space');
    // The server's list answers whatever the space is called now, as the real one does: the
    // space is entered after its folder connects and the list may be read again then.
    let name = 'My space';
    vi.mocked(client.listTeams).mockImplementation(async () => [
      makeTeam({ id: NEW_ID, name, connectionState: name === 'My space' ? 'none' : 'connected' })
    ]);
    const getConnectionStatus = client.getConnectionStatus;
    Object.assign(client, {
      renameTeam: vi.fn(async () => {
        name = 'Team media';
        return name;
      }),
      getConnectionStatus: vi.fn(async (teamId: string) => ({
        ...(await getConnectionStatus(teamId)),
        rootFolderName: 'Team media'
      }))
    });
    const user = userEvent.setup();
    renderSpace(client);

    await user.click(await screen.findByRole('button', { name: /My space/ }));
    await user.click(await screen.findByRole('button', { name: 'Connect Google Drive' }));
    await user.click(await screen.findByRole('button', { name: 'Choose folder in Google Drive' }));

    await waitFor(() =>
      expect(
        (client as unknown as { renameTeam: ReturnType<typeof vi.fn> }).renameTeam
      ).toHaveBeenCalledWith(NEW_ID, 'Team media')
    );
    expect(await screen.findByRole('heading', { name: 'Team media' })).toBeTruthy();
  });

  it('leaves a resumed setup where it was when the chooser is closed, and connects on the next pick', async () => {
    const pickFolders = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce([picked]);
    const client = resumeClient('Media buyers', pickFolders);
    const user = userEvent.setup();
    renderSpace(client);

    await user.click(await screen.findByRole('button', { name: /Media buyers/ }));
    await user.click(await screen.findByRole('button', { name: 'Connect Google Drive' }));

    // Closed without picking: still on the folder step, nothing connected.
    await user.click(await screen.findByRole('button', { name: 'Choose folder in Google Drive' }));
    await waitFor(() => expect(pickFolders).toHaveBeenCalledTimes(1));
    expect(client.chooseRoot).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Connect a Google Drive folder' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Choose folder in Google Drive' }));
    expect(await screen.findByRole('heading', { name: 'Media buyers' })).toBeTruthy();
    await waitFor(() => {
      expect(client.chooseRoot).toHaveBeenLastCalledWith(
        expect.objectContaining({ teamId: NEW_ID, folderId: 'root-folder' })
      );
    });
  });
});
