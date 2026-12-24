// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { User } from '@supabase/supabase-js';

const rpc = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track },
  startTeamOnboardingFlow: () => ({}),
  completeTeamOnboardingFlow: () => undefined
}));

vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  getSupabaseClient: () => null,
  requireSupabaseClient: () => ({ rpc })
}));

import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { adminAuthStub } from './support/auth-stub.js';
import { teamApi, TeamApiError } from '../apps/web/src/api/team';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { makeClient, makeTeam } from './team-space-fixtures';
import './support/preload-workspace';

const user = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'outside@example.com'
} as User;

const outsideUserContext: AuthContextValue = adminAuthStub({ user, isAdmin: false });

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  rpc.mockReset();
  track.mockReset();
});

const showcaseAccess = {
  mode: 'showcase',
  canCreate: false,
  pendingTariff: null,
  teams: [],
  invitations: [],
  banner: null,
  toast: null,
  showcase: {
    plans: [
      { code: 'solo', nameUk: 'Соло', nameEn: 'Solo', baseSeats: 1, sortOrder: 10 },
      { code: 'lead', nameUk: 'Лід', nameEn: 'Lead', baseSeats: 3, highlight: true, sortOrder: 20 }
    ],
    contact: { telegram: 'soty_admin', email: null },
    email: 'outside@example.com',
    request: null
  }
};

const workspaceAccess = { ...showcaseAccess, mode: 'workspace' };

function answer(access: unknown) {
  return async (name: string) =>
    name === 'get_my_space_access'
      ? { data: access, error: null }
      : name === 'can_access_team_workspace'
        ? { data: false, error: null }
        : { data: [], error: null };
}

describe('team workspace access (034 — the showcase replaces the waiting-list gate)', () => {
  it('says what it is waiting for while the access check is still pending', () => {
    rpc.mockReturnValue(new Promise(() => {}));
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([]) });

    render(
      <AuthContextOverride value={outsideUserContext}>
        <TeamProvider realtime={false}>
          <TeamSpace client={client} directAddMode="disabled" />
        </TeamProvider>
      </AuthContextOverride>
    );

    expect(screen.getByText('Checking your access…')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows plans without opening an unrelated legacy team', async () => {
    rpc.mockImplementation(answer(showcaseAccess));
    const legacyTeam = makeTeam({ name: 'A user-created legacy team' });
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([legacyTeam]) });

    render(
      <AuthContextOverride value={outsideUserContext}>
        <TeamProvider initialTeams={[legacyTeam]} realtime={false}>
          <TeamSpace client={client} directAddMode="disabled" />
        </TeamProvider>
      </AuthContextOverride>
    );

    expect(await screen.findByRole('heading', { name: 'Your workspace' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Workspace in development' })).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('space_showcase_viewed', {
        screen_identifier: 'space_showcase'
      })
    );
    expect(
      track.mock.calls.some(
        ([event, properties]) =>
          event === 'screen_viewed' && properties.screen_identifier === 'space_coming_soon'
      )
    ).toBe(false);
    expect(rpc).toHaveBeenCalledWith('get_my_space_access', {});
    expect(screen.queryByRole('heading', { name: 'Your spaces' })).toBeNull();
  });

  it('keeps the workspace mounted when the auth session object refreshes', async () => {
    rpc.mockImplementation(answer(workspaceAccess));
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([]) });
    const accessCalls = () =>
      rpc.mock.calls.filter(call => call[0] === 'get_my_space_access').length;
    const { rerender } = render(
      <AuthContextOverride value={outsideUserContext}>
        <TeamProvider realtime={false}>
          <TeamSpace client={client} directAddMode="disabled" />
        </TeamProvider>
      </AuthContextOverride>
    );

    await waitFor(() => expect(accessCalls()).toBe(1));

    // Supabase publishes a fresh context value after returning to a foreground
    // tab even though the signed-in person and their access did not change.
    rerender(
      <AuthContextOverride value={{ ...outsideUserContext }}>
        <TeamProvider realtime={false}>
          <TeamSpace client={client} directAddMode="disabled" />
        </TeamProvider>
      </AuthContextOverride>
    );

    await waitFor(() => expect(accessCalls()).toBe(1));
    expect(screen.queryByText('Checking your access…')).toBeNull();
  });
});

describe('a deleted space can be brought back from wherever its owner lands', () => {
  const removed = {
    id: '20000000-0000-4000-8000-000000000009',
    name: 'Old buyers',
    purgeAfter: '2026-12-31T12:00:00Z'
  };
  const pendingTariff = {
    planCode: 'solo',
    planNameUk: 'Соло',
    planNameEn: 'Solo',
    endsOn: '2027-01-31'
  };

  function show(client: ReturnType<typeof makeClient>) {
    return render(
      <AuthContextOverride value={outsideUserContext}>
        <TeamProvider client={client} realtime={false}>
          <TeamSpace client={client} directAddMode="disabled" />
        </TeamProvider>
      </AuthContextOverride>
    );
  }
  const calls = (name: string) => rpc.mock.calls.filter(call => call[0] === name).length;

  it.each([
    ['the list of spaces', '/team?all=1', workspaceAccess],
    ['the plans, with no plan left', '/team', showcaseAccess],
    [
      'the wizard a free plan opens',
      '/team',
      { ...workspaceAccess, canCreate: true, pendingTariff }
    ]
  ])('%s', async (_where, address, access) => {
    history.replaceState(null, '', address);
    rpc.mockImplementation(answer(access));
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockResolvedValue([removed]),
      restoreSpace: vi
        .fn()
        .mockRejectedValueOnce(new TeamApiError('SPACE_LIMIT_REACHED', false))
        .mockResolvedValue({ open: true })
    });
    const user = userEvent.setup();
    show(client);
    const list = await screen.findByRole('region', { name: 'Deleted spaces' });
    expect(list.textContent).toContain('Old buyers');
    expect(list.textContent).toContain('Gone for good on December 31');
    const back = within(list).getByRole('button', { name: 'Bring back' });
    // A refusal is said, and the space stays where it can be brought back.
    await user.click(back);
    expect(await screen.findByText(/delete another one on Soty storage first/)).toBeTruthy();
    const reads = vi.mocked(client.listTeams).mock.calls.length;
    const asked = calls('get_my_space_access');
    await user.click(back);
    expect(client.restoreSpace).toHaveBeenLastCalledWith(removed.id);
    await waitFor(() => expect(screen.queryByText('Old buyers')).toBeNull());
    // Both the list and what this person may open are read anew.
    await waitFor(() => {
      expect(vi.mocked(client.listTeams).mock.calls.length).toBeGreaterThan(reads);
      expect(calls('get_my_space_access')).toBeGreaterThan(asked);
    });
  });

  it('opens the address of a space that came back with no plan', async () => {
    history.replaceState(null, '', '/team?all=1');
    rpc.mockImplementation(answer(workspaceAccess));
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockResolvedValue([removed]),
      restoreSpace: vi.fn().mockResolvedValue({ open: false })
    });
    show(client);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(location.pathname).toContain(removed.id));
    expect(await screen.findByText('“Old buyers” is back. It needs a plan to open.')).toBeTruthy();
  });

  it('asks again when the answer got lost, and believes the second one', async () => {
    history.replaceState(null, '', '/team?all=1');
    rpc.mockImplementation(answer(workspaceAccess));
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockResolvedValueOnce([removed]).mockResolvedValue([]),
      restoreSpace: vi
        .fn()
        .mockRejectedValueOnce(new TeamApiError('DRIVE_UNAVAILABLE', true))
        .mockResolvedValue({ open: false })
    });
    show(client);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Bring back' }));
    expect(await screen.findByText('“Old buyers” is back. It needs a plan to open.')).toBeTruthy();
    expect(client.restoreSpace).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(location.pathname).toContain(removed.id));
  });

  it('reads from the server whether the space opened', async () => {
    const reply = (data: unknown) => rpc.mockResolvedValueOnce({ data, error: null });
    reply([{ ok: true, workspace_open: false }]);
    expect(await teamApi.restoreSpace(removed.id)).toEqual({ open: false });
    reply([{ ok: true, workspace_open: true }]);
    expect(await teamApi.restoreSpace(removed.id)).toEqual({ open: true });
    reply([]);
    await expect(teamApi.restoreSpace(removed.id)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    });
  });

  describe('a space of theirs that no plan opens', () => {
    const closed = {
      teamId: removed.id,
      name: removed.name,
      role: 'owner',
      accessState: 'blocked',
      ownerName: 'Me',
      tariff: { state: 'none', isOwner: true, endsOn: null }
    };

    it('says at its address that it has no plan, not that one ended', async () => {
      history.replaceState(null, '', `/team/${removed.id}`);
      rpc.mockImplementation(answer({ ...showcaseAccess, teams: [closed] }));
      show(makeClient({ listTeams: vi.fn().mockResolvedValue([]) }));
      expect(await screen.findByRole('heading', { name: '“Old buyers” has no plan' })).toBeTruthy();
      expect(screen.getByText(/One plan opens one space/)).toBeTruthy();
      expect(screen.queryByText(/The plan ended/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open with your plan' })).toBeNull();
      // The plans stay below it.
      expect(screen.getAllByRole('radio')).toHaveLength(2);
    });

    it('is offered above the wizard, and opens with the plan that waits', async () => {
      history.replaceState(null, '', '/team');
      rpc.mockImplementation(
        answer({ ...workspaceAccess, canCreate: true, pendingTariff, teams: [closed] })
      );
      const client = makeClient({
        listTeams: vi.fn().mockResolvedValue([]),
        restoreSpace: vi
          .fn()
          .mockResolvedValueOnce({ open: false })
          .mockResolvedValue({ open: true })
      });
      const user = userEvent.setup();
      show(client);
      const open = await screen.findByRole('button', { name: 'Open with your plan' });
      expect(screen.getByText(/Your plan waits for a space/)).toBeTruthy();
      await user.click(open);
      expect(await screen.findByText(/did not open with this plan/)).toBeTruthy();
      expect(location.pathname).not.toContain(removed.id);
      const asked = calls('get_my_space_access');
      await user.click(await screen.findByRole('button', { name: 'Open with your plan' }));
      expect(client.restoreSpace).toHaveBeenLastCalledWith(removed.id);
      await waitFor(() => expect(location.pathname).toContain(removed.id));
      expect(calls('get_my_space_access')).toBeGreaterThan(asked);
    });

    it('is offered once the space that held the plan is deleted', async () => {
      history.replaceState(null, '', '/team?all=1');
      const other = makeTeam({ name: 'New buyers', connectionState: 'pending' });
      let deleted = false;
      rpc.mockImplementation((name: string) =>
        answer({
          ...workspaceAccess,
          teams: [closed],
          pendingTariff: deleted ? pendingTariff : null
        })(name)
      );
      const client = makeClient({
        listTeams: vi.fn(async () => (deleted ? [] : [other])),
        getSpaceRemovalPreview: vi.fn().mockResolvedValue({
          role: 'owner',
          otherMembers: 0,
          pendingInvitations: 0,
          files: 1,
          catalogs: 0,
          tasks: 0,
          launches: 0,
          accounts: 0,
          storedVideos: 0,
          storedPictures: 0,
          sharedLinks: 0,
          tariff: true,
          driveFolder: null,
          purgeAfter: removed.purgeAfter
        }),
        deleteSpace: vi.fn(async (): Promise<true> => (deleted = true))
      });
      const user = userEvent.setup();
      show(client);
      await user.click(await screen.findByRole('button', { name: 'Space actions' }));
      expect(screen.queryByRole('button', { name: 'Open with your plan' })).toBeNull();
      await user.click(await screen.findByRole('menuitem', { name: 'Delete space…' }));
      const hold = await screen.findByRole('button', { name: 'Delete space' });
      hold.focus();
      vi.useFakeTimers();
      fireEvent.keyDown(hold, { key: ' ', code: 'Space' });
      await act(() => vi.advanceTimersByTimeAsync(5000));
      vi.useRealTimers();
      expect(await screen.findByRole('button', { name: 'Open with your plan' })).toBeTruthy();
    });
  });

  it('believes the list when the answer to bringing back got lost', async () => {
    history.replaceState(null, '', '/team?all=1');
    rpc.mockImplementation(answer(workspaceAccess));
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockResolvedValueOnce([removed]).mockResolvedValue([]),
      restoreSpace: vi.fn().mockRejectedValue(new TeamApiError('DRIVE_UNAVAILABLE', true))
    });
    show(client);
    const back = await screen.findByRole('button', { name: 'Bring back' });
    const reads = vi.mocked(client.listTeams).mock.calls.length;
    await userEvent.setup().click(back);
    await waitFor(() => expect(screen.queryByText('Old buyers')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(client.listTeams).mock.calls.length).toBeGreaterThan(reads)
    );
  });

  it('says nothing when the question gets no answer', async () => {
    history.replaceState(null, '', '/team?all=1');
    rpc.mockImplementation(answer(workspaceAccess));
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listRemovedSpaces: vi.fn().mockRejectedValue(new TeamApiError('DRIVE_UNAVAILABLE', true))
    });
    show(client);
    await waitFor(() => expect(client.listRemovedSpaces).toHaveBeenCalled());
    expect(screen.queryByText('Deleted spaces')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
