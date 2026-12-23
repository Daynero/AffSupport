// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { makeClient, makeTeam } from './team-space-fixtures';
import { spaceReadiness } from '../apps/web/src/team/lobby/SpaceCard';
// Prepare real lazy route transforms outside the interaction deadline.
// Component mounting and section state are still exercised through TeamSpace.
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/team/explorer/ExplorerShell';

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

function renderSpace(client: ReturnType<typeof makeClient>) {
  return render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
}

describe('team space lobby', () => {
  it('opens the editor’s old address on its tab, in the space the entry picks (097)', async () => {
    history.replaceState(null, '', '/team?to=landing-editor');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([makeTeam()]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    renderSpace(client);
    await waitFor(() => expect(location.pathname).toBe(`/team/${makeTeam().id}/landing-editor`));
  });

  it('asks which space first where nothing answers it, and then opens that tab (097)', async () => {
    history.replaceState(null, '', '/team?to=landing-editor');
    const other = makeTeam({ id: '20000000-0000-4000-8000-000000000002', name: 'DreamTeam' });
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([makeTeam(), other]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: /DreamTeam/ }));
    await waitFor(() => expect(location.pathname).toBe(`/team/${other.id}/landing-editor`));
  });

  it('keeps missing-root recovery limited to the owner', () => {
    for (const role of ['admin', 'editor', 'viewer'] as const) {
      expect(spaceReadiness(makeTeam({ role, connectionState: 'root_missing' }))).toBe('preparing');
    }
    expect(spaceReadiness(makeTeam({ role: 'editor', connectionState: 'pending' }))).toBe(
      'preparing'
    );
    expect(spaceReadiness(makeTeam({ connectionState: 'none' }))).toBe('setup_incomplete');
  });

  it('never leaves an owner outside their own space (2026-11-25)', () => {
    // An expired Google sign-in, a folder Google cannot reach, a connection left half-made:
    // the owner goes in, where the controls that fix it are.
    for (const connectionState of ['needs_reauth', 'unavailable', 'pending'] as const) {
      expect(spaceReadiness(makeTeam({ connectionState }))).toBe('ready');
    }
    // Signing in again is the owner's to do, but the indexed catalog stays readable (011, FR-033).
    expect(spaceReadiness(makeTeam({ role: 'viewer', connectionState: 'needs_reauth' }))).toBe(
      'ready'
    );
  });

  it('gives a member of a space still being set up a way out', async () => {
    history.replaceState(null, '', '/team?all=1');
    // The server forgets the membership once it is left, as the real one does.
    let left = false;
    const client = makeClient({
      listTeams: vi.fn(async () =>
        left ? [] : [makeTeam({ role: 'editor', connectionState: 'pending' })]
      ),
      leaveTeam: vi.fn(async () => {
        left = true;
        return { ok: true as const, warningCode: 'EXTERNAL_DRIVE_ACCESS_REMAINS' };
      })
    });
    const user = userEvent.setup();
    renderSpace(client);
    expect(await screen.findByText('This space is still being set up.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Space actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Leave space…' }));
    expect(await screen.findByRole('dialog', { name: 'Leave “Media buyers”?' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Leave this space' }));
    expect(client.leaveTeam).toHaveBeenCalledWith('20000000-0000-4000-8000-000000000001');
    // Off the list at once: the resolver must not send them back into the space they left.
    await waitFor(() => expect(screen.queryByText('This space is still being set up.')).toBeNull());
  });

  it('sends an owner with people in the space to the transfer, not to a delete', async () => {
    history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([makeTeam({ connectionState: 'needs_reauth' })]),
      getSpaceRemovalPreview: vi.fn().mockResolvedValue({
        role: 'owner',
        otherMembers: 2,
        pendingInvitations: 0,
        files: 4,
        catalogs: 0,
        tasks: 0,
        launches: 0,
        accounts: 0,
        storedVideos: 0,
        tariff: false,
        driveFolder: 'Media',
        purgeAfter: '2026-12-31T12:00:00Z'
      })
    });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: 'Space actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete space…' }));
    expect(await screen.findByRole('dialog', { name: 'Transfer ownership first' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete space' })).toBeNull();
    expect(client.deleteSpace).not.toHaveBeenCalled();
  });

  it('lists what an owner alone loses and what stays before the five-second hold', async () => {
    history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([makeTeam({ connectionState: 'pending' })]),
      getSpaceRemovalPreview: vi.fn().mockResolvedValue({
        role: 'owner',
        otherMembers: 0,
        pendingInvitations: 1,
        files: 11,
        catalogs: 2,
        tasks: 0,
        launches: 0,
        accounts: 0,
        storedVideos: 0,
        tariff: true,
        driveFolder: 'Media',
        purgeAfter: '2026-12-31T12:00:00Z'
      })
    });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: 'Space actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete space…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete “Media buyers”?' });
    expect(dialog.textContent).toContain('Files in the space’s catalog11');
    expect(dialog.textContent).toContain('Product catalogs2');
    expect(dialog.textContent).not.toContain('Tasks');
    expect(dialog.textContent).toContain(
      'The “Media” folder and every file in your Google Drive stay'
    );
    expect(dialog.textContent).toContain('You can bring the space back until December 31.');
    expect(dialog.textContent).toContain('it waits for this space or a new one');
    // Its catalogs read a sheet and videos in the person's own Drive: nothing ends there.
    expect(dialog.textContent).not.toContain('Facebook');
    // A click is not a decision.
    await user.click(screen.getByRole('button', { name: 'Delete space' }));
    expect(client.deleteSpace).not.toHaveBeenCalled();
  });

  it('says until when Facebook reads the catalogs of a space on Soty storage', async () => {
    history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi
        .fn()
        .mockResolvedValue([makeTeam({ connectionState: 'needs_reauth', storageBackend: 'r2' })]),
      getSpaceRemovalPreview: vi.fn().mockResolvedValue({
        role: 'owner',
        otherMembers: 0,
        pendingInvitations: 0,
        files: 11,
        catalogs: 2,
        tasks: 0,
        launches: 0,
        accounts: 0,
        storedVideos: 2,
        tariff: false,
        driveFolder: null,
        purgeAfter: '2026-12-31T12:00:00Z'
      })
    });
    const user = userEvent.setup();
    renderSpace(client);
    await user.click(await screen.findByRole('button', { name: 'Space actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete space…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete “Media buyers”?' });
    expect(dialog.textContent).toContain('keep working in Facebook until December 31.');
    expect(dialog.textContent).not.toContain('Google Drive');
  });

  it('brings a deleted space back, also when no other is left', async () => {
    history.replaceState(null, '', '/team?all=1');
    const removed = {
      id: '20000000-0000-4000-8000-000000000009',
      name: 'Old buyers',
      purgeAfter: '2026-12-31T12:00:00Z'
    };
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockResolvedValue([removed]),
      restoreSpace: vi
        .fn()
        .mockRejectedValueOnce(new TeamApiError('SPACE_LIMIT_REACHED', false))
        .mockResolvedValue(true)
    });
    const user = userEvent.setup();
    renderSpace(client);
    const list = await screen.findByRole('region', { name: 'Deleted spaces' });
    expect(list.textContent).toContain('Old buyers');
    expect(list.textContent).toContain('Gone for good on December 31');
    const back = within(list).getByRole('button', { name: 'Bring back' });
    await user.click(back);
    expect(await screen.findByText(/as many spaces on Soty storage/)).toBeTruthy();
    const reads = vi.mocked(client.listTeams).mock.calls.length;
    await user.click(back);
    expect(client.restoreSpace).toHaveBeenLastCalledWith(removed.id);
    await waitFor(() => expect(screen.queryByText('Old buyers')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(client.listTeams).mock.calls.length).toBeGreaterThan(reads)
    );
  });

  it('says nothing of deleted spaces when the question gets no answer', async () => {
    history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockRejectedValue(new TeamApiError('UNKNOWN', true))
    });
    renderSpace(client);
    await waitFor(() => expect(client.listRemovedSpaces).toHaveBeenCalled());
    expect(screen.queryByText('Deleted spaces')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lets the owner enter an existing space with a missing Drive root for recovery', async () => {
    history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([makeTeam({ connectionState: 'root_missing' })])
    });
    renderSpace(client);
    expect(await screen.findByText(/The owner can restore the folder/)).toBeTruthy();
    expect(screen.queryByText('Being set up')).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: /Media buyers/ }));
    expect(await screen.findByRole('heading', { name: 'Media buyers' })).toBeTruthy();
    expect(screen.queryByText('This space is still being set up.')).toBeNull();
  });

  it('shows the lobby with space cards and enters the chosen space', async () => {
    const other = makeTeam({ id: '20000000-0000-4000-8000-0000000000aa', name: 'Archive team' });
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([makeTeam(), other]) });
    const user = userEvent.setup();
    renderSpace(client);

    // Lobby first: both spaces listed, no workspace heading yet.
    expect(await screen.findByRole('heading', { name: 'Your spaces' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Media buyers/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Archive team/ })).toBeTruthy();

    // Enter a space → its workspace shell opens.
    await user.click(screen.getByRole('button', { name: /Media buyers/ }));
    expect(await screen.findByRole('heading', { name: 'Media buyers' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Your spaces' })).toBeNull();

    // Changing space now hangs off the space name itself: open the switcher and
    // take the "all spaces" way back to the lobby.
    await user.click(screen.getByRole('button', { name: /Media buyers/ }));
    await user.click(await screen.findByRole('link', { name: 'All spaces' }));
    expect(await screen.findByRole('heading', { name: 'Your spaces' })).toBeTruthy();
  });

  it('offers public plans without granting space creation', async () => {
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([]) });
    renderSpace(client);

    expect(await screen.findByRole('heading', { name: 'Your workspace' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Get a plan' })).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Speed up development' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create your first space' })).toBeNull();
  });
});
