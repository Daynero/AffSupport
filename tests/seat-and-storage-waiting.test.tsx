// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS, type TeamSeats, type TeamTariff } from '@video-compressor/shared';
import {
  teamApi,
  TeamApiError,
  type TeamContextSnapshot,
  type TeamInvitationSummary,
  type TeamMemberSummary
} from '../apps/web/src/api/team';
import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { teamErrorMessageFor } from '../apps/web/src/team/errors';
import { failedReason } from '../apps/web/src/team/explorer/uploadBatch';
import { errorCode } from '../apps/web/src/team/explorer/workspaceOperationHelpers';
import {
  InvitationList,
  type InvitationListClient
} from '../apps/web/src/team/lobby/InvitationList';
import {
  InvitationPanel,
  type InvitationPanelClient
} from '../apps/web/src/team/members/InvitationPanel';
import { MemberList, type MemberManagementClient } from '../apps/web/src/team/members/MemberList';
import { seatItem, type SeatControls } from '../apps/web/src/team/members/seats';
import { TeamProvider } from '../apps/web/src/team/TeamContext';

/** Beyond the plan's screen: who waits for a seat, and an upload that waits for room. */
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: <T,>(run: () => T) => run()
}));

const SPACE = '21000000-0000-4000-8000-000000000001';
const INVITATION = '51000000-0000-4000-8000-000000000001';
const ANNA = '11000000-0000-4000-8000-000000000002';
const TEAM: TeamContextSnapshot = {
  id: SPACE,
  name: 'Media buyers',
  role: 'owner',
  permissions: ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};
const invitation = (rest: Partial<TeamInvitationSummary> = {}): TeamInvitationSummary => ({
  id: INVITATION,
  teamId: SPACE,
  teamName: 'Media buyers',
  inviterName: 'Olena',
  targetEmail: 'me@example.test',
  initialRole: 'editor',
  state: 'pending',
  deliveryState: 'sent',
  deliveryErrorCode: null,
  expiresAt: '2027-01-20T00:00:00.000Z',
  ...rest
});
const inSpace = (children: React.ReactNode) =>
  render(
    <AuthContextOverride
      value={{ user: { id: 'me', email: 'me@example.test' } } as unknown as AuthContextValue}
    >
      <TeamProvider initialTeams={[TEAM]} realtime={false}>
        <ToastProvider>{children}</ToastProvider>
      </TeamProvider>
    </AuthContextOverride>
  );

beforeEach(() => {
  localStorage.setItem('wishly.active-team.v1', SPACE);
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('an invitation whose seat is not paid for', () => {
  const refusal = { data: null, error: { code: '22023', message: 'SEAT_AWAITS_PAYMENT' } };
  const names = () => rpc.mock.calls.map(([name]) => name);

  it('tells the owner once, with the same token, and says the seat waits', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'knock_team_seat' ? { data: 'waiting', error: null } : refusal
    );
    await expect(teamApi.acceptInvitation(INVITATION, 'secret')).rejects.toMatchObject({
      code: 'SEAT_AWAITS_PAYMENT'
    });
    expect(names()).toEqual(['accept_invitation', 'knock_team_seat']);
    expect(rpc).toHaveBeenLastCalledWith('knock_team_seat', {
      p_invitation: INVITATION,
      p_plain_token: 'secret'
    });
  });

  it('joins at once where a seat turned out to be free', async () => {
    rpc
      .mockResolvedValueOnce(refusal)
      .mockResolvedValueOnce({ data: 'free', error: null })
      .mockResolvedValueOnce({
        data: [{ ...TEAM, connection_state: TEAM.connectionState }],
        error: null
      });
    await expect(teamApi.acceptInvitation(INVITATION)).resolves.toMatchObject({ id: SPACE });
    expect(names()).toEqual(['accept_invitation', 'knock_team_seat', 'accept_invitation']);
  });

  it('keeps its own answer when the owner could not be told, and knocks for no other', async () => {
    rpc
      .mockResolvedValueOnce(refusal)
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'NO' } });
    await expect(teamApi.acceptInvitation(INVITATION)).rejects.toMatchObject({
      code: 'SEAT_AWAITS_PAYMENT'
    });
    rpc.mockReset();
    rpc.mockResolvedValue({ data: null, error: { code: '22023', message: 'SEATS_FULL' } });
    await expect(teamApi.acceptInvitation(INVITATION)).rejects.toMatchObject({
      code: 'SEATS_FULL'
    });
    expect(names()).toEqual(['accept_invitation']);
  });

  it('stays in the list as waiting, to be tried again', async () => {
    const user = userEvent.setup();
    const acceptInvitation = vi
      .fn()
      .mockRejectedValue(new TeamApiError('SEAT_AWAITS_PAYMENT', false));
    const client: InvitationListClient = {
      listMyInvitations: vi.fn().mockResolvedValue([invitation()]),
      acceptInvitation,
      declineInvitation: vi.fn(),
      readLinkedInvitation: vi.fn().mockResolvedValue({ state: 'unknown' }),
      listTeams: vi.fn().mockResolvedValue([])
    };
    inSpace(<InvitationList client={client} headingId="inbox" />);
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText("Waiting for the space owner's payment.")).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(acceptInvitation).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText("Waiting for the space owner's payment.")).toHaveLength(1);
  });
});

describe('an upload the space has no room for', () => {
  const key = (name: string) => name;
  const refused = (expansion?: string) =>
    new TeamApiError('STORAGE_QUOTA_EXCEEDED', false, {
      needBytes: '10',
      freeBytes: '0',
      ...(expansion ? { expansion } : {})
    });
  const WORDS = {
    waiting: 'teamSeatAwaitsPayment',
    over_budget: 'teamSeatsBudget',
    plan_limit: 'teamSeatsBudget',
    group_limit: 'teamGroupLimit'
  };

  it('says whom it waits for, at once and from the record of the file', () => {
    for (const [expansion, words] of Object.entries(WORDS)) {
      expect(teamErrorMessageFor(refused(expansion), key)).toBe(words);
      const failed = { state: 'failed', errorCode: errorCode(refused(expansion)) };
      expect(failedReason({ items: [failed, failed] }, key)).toBe(words);
    }
  });

  it('says what it said before where the space does not grow, or the word is unknown', () => {
    for (const cause of [refused(), refused('something_new')]) {
      expect(teamErrorMessageFor(cause, key)).toBe('spaceStorageErrorQuota');
      expect(errorCode(cause)).toBe('STORAGE_QUOTA_EXCEEDED');
    }
    expect(errorCode(new TeamApiError('NAME_CONFLICT', false, { expansion: 'waiting' }))).toBe(
      'NAME_CONFLICT'
    );
  });
});

describe('the people of a space that grows', () => {
  const seats = (rest: Partial<TeamSeats> = {}): SeatControls => ({
    seats: {
      buyers: { total: 1, used: 1 },
      helpers: { total: 1, used: 1 },
      members: { [ANNA]: 'helper' },
      invitations: {},
      expands: true,
      awaiting: [],
      ...rest
    },
    move: vi.fn()
  });
  const full: TeamTariff = {
    state: 'active',
    planCode: 'lead',
    planNameUk: 'Команда',
    planNameEn: 'Team',
    seatsTotal: 2,
    seatsUsed: 2,
    pendingInvites: 0,
    canInvite: true,
    endsOn: '2027-01-14',
    endsAt: '2027-01-14T21:59:59Z',
    graceUntil: null,
    daysLeft: 20,
    isOwner: true,
    updaterPausedByTariff: false
  };
  const panel = (controls: SeatControls, client: Partial<InvitationPanelClient> = {}) =>
    inSpace(
      <InvitationPanel
        teamId={SPACE}
        canManage
        seats={controls}
        client={{
          listInvitations: vi.fn().mockResolvedValue([]),
          createInvitation: vi.fn(),
          getTeamTariff: vi.fn().mockResolvedValue(full),
          ...client
        }}
      />
    );
  const t = (name: string) => name;

  it('invites over the paid seats, and asks which kind', async () => {
    const user = userEvent.setup();
    const createInvitation = vi.fn().mockResolvedValue(invitation());
    panel(seats(), { createInvitation });
    await screen.findByText(/Buyers 1\/1/u);
    await user.type(screen.getByLabelText('Email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: /Seat/u }));
    await user.click(await screen.findByRole('option', { name: 'Helper' }));
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new@example.test', seatKind: 'helper' })
      )
    );
  });

  it('says the owner has to decide when the budget does not take the seat', async () => {
    const user = userEvent.setup();
    panel(seats(), {
      createInvitation: vi.fn().mockRejectedValue(new TeamApiError('SEATS_BUDGET', false))
    });
    await user.type(await screen.findByLabelText('Email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText("The space owner's decision is needed.")).toBeTruthy();
  });

  it('still closes a full space that does not grow', async () => {
    panel(seats({ expands: false }));
    await screen.findByText(/Buyers 1\/1/u);
    expect(screen.queryByRole('button', { name: 'Send invitation' })).toBeNull();
  });

  it('lets a helper become a buyer past the paid seats', () => {
    expect(seatItem(seats(), 'helper', { user: ANNA }, t).disabled).toBeFalsy();
    expect(seatItem(seats({ expands: false }), 'helper', { user: ANNA }, t).disabled).toBe(true);
  });

  it('marks who waits for the payment, among the invited and the members', async () => {
    panel(seats({ awaiting: [INVITATION] }), {
      listInvitations: vi
        .fn()
        .mockResolvedValue([
          invitation(),
          invitation({ id: 'other', targetEmail: 'other@example.test' })
        ])
    });
    await screen.findByText(/other@example\.test/u);
    expect(screen.getAllByText(/· Waiting/u)).toHaveLength(1);
    expect(screen.getByText(/· Waiting/u).className).toContain('ui-color-warning');
    cleanup();

    const member = (userId: string, displayName: string): TeamMemberSummary => ({
      membershipId: `membership-${displayName}`,
      userId,
      displayName,
      email: `${displayName.toLowerCase()}@example.test`,
      role: 'editor',
      baseRole: 'editor',
      permissionOverrides: {},
      effectivePermissions: ROLE_PERMISSIONS.editor,
      joinedAt: '2026-08-01T10:00:00.000Z'
    });
    inSpace(
      <MemberList
        teamId={SPACE}
        seats={seats({ awaiting: [ANNA] })}
        client={
          {
            listMembers: vi
              .fn()
              .mockResolvedValue([
                member(ANNA, 'Anna'),
                member('11000000-0000-4000-8000-000000000003', 'Borys')
              ])
          } as unknown as MemberManagementClient
        }
      />
    );
    expect(await screen.findByText('Borys', { selector: 'strong' })).toBeTruthy();
    expect(screen.getAllByText('Waiting')).toHaveLength(1);
  });
});
