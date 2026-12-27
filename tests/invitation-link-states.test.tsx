// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TeamApiError,
  type LinkedInvitation,
  type TeamContextSnapshot,
  type TeamInvitationSummary
} from '../apps/web/src/api/team';
import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { takeAccountChoice, withAccountChoice } from '../apps/web/src/auth/account-choice';
import { ToastProvider } from '../apps/web/src/components/toast';
import {
  InvitationList,
  type InvitationListClient
} from '../apps/web/src/team/lobby/InvitationList';
import {
  InvitationPanel,
  type InvitationPanelClient
} from '../apps/web/src/team/members/InvitationPanel';
import { TeamProvider, useOptionalTeam } from '../apps/web/src/team/TeamContext';
import { makeTeam } from './team-space-fixtures';

/** No link to an invitation ends in an empty card, whatever has become of it. */
const LINKED = '51000000-0000-4000-8000-000000000001';
const SPACE = '21000000-0000-4000-8000-000000000001';

const waiting = (extra: Partial<TeamInvitationSummary> = {}): TeamInvitationSummary => ({
  id: LINKED,
  teamId: SPACE,
  teamName: 'Media buyers',
  inviterName: 'Olena',
  targetEmail: 'me@example.test',
  initialRole: 'editor',
  state: 'pending',
  deliveryState: 'sent',
  deliveryErrorCode: null,
  expiresAt: '2027-01-01T00:00:00.000Z',
  ...extra
});
const client = (
  list: TeamInvitationSummary[],
  link?: LinkedInvitation,
  extra: Partial<InvitationListClient> = {}
): InvitationListClient => ({
  listMyInvitations: vi.fn().mockResolvedValue(list),
  acceptInvitation: vi.fn().mockResolvedValue(undefined),
  declineInvitation: vi.fn().mockResolvedValue(undefined),
  readLinkedInvitation: vi.fn().mockResolvedValue(link ?? { state: 'unknown' }),
  listTeams: vi.fn().mockResolvedValue([]),
  ...extra
});
const signOut = vi.fn().mockResolvedValue(undefined);

function Spaces() {
  return (
    <output>
      {useOptionalTeam()
        ?.teams.map(team => team.id)
        .join(',')}
    </output>
  );
}
function open(value: InvitationListClient, teams: TeamContextSnapshot[] = []) {
  history.replaceState(null, '', `/account?invitation=${LINKED}`);
  return render(
    <AuthContextOverride
      value={
        { user: { id: 'u', email: 'me@example.test' }, signOut } as unknown as AuthContextValue
      }
    >
      <TeamProvider initialTeams={teams} realtime={false}>
        <ToastProvider>
          <InvitationList client={value} headingId="inbox" linkedInvitationId={LINKED} />
          <Spaces />
        </ToastProvider>
      </TeamProvider>
    </AuthContextOverride>
  );
}

beforeEach(() => signOut.mockClear());
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('an opened invitation link', () => {
  it('sent to another address: says who is signed in and offers another account', async () => {
    const user = userEvent.setup();
    open(client([], { state: 'other_account' }));
    expect(
      await screen.findByText(
        'This invitation was sent to another email. You are signed in as me@example.test.'
      )
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Change account' }));
    expect(signOut).toHaveBeenCalledOnce();
    expect(takeAccountChoice()).toBe(true);
    expect(takeAccountChoice()).toBe(false);
  });

  it('past its date: says so, and what to do', async () => {
    open(client([], { state: 'expired' }));
    expect(await screen.findByText('This invitation has expired. Ask for a new one.')).toBeTruthy();
    expect(screen.queryByText('No invitations waiting for an answer.')).toBeNull();
  });

  it('already accepted: opens the space', async () => {
    const user = userEvent.setup();
    open(client([], { state: 'member', teamId: SPACE, teamName: 'Media buyers' }));
    expect(await screen.findByText('You are already in “Media buyers”.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(location.pathname).toBe(`/team/${SPACE}`));
  });

  it('withdrawn or declined: says it no longer works', async () => {
    open(client([], { state: 'closed' }));
    expect(
      await screen.findByText('This invitation no longer works. Ask for a new one.')
    ).toBeTruthy();
  });

  it('a server that cannot tell: names the address signed in with', async () => {
    open(client([]));
    expect(
      await screen.findByText(/There is no such invitation for me@example\.test/)
    ).toBeTruthy();
    cleanup();
    open(client([waiting({ state: 'expired' })]));
    expect(await screen.findByText(/has expired/)).toBeTruthy();
  });

  it('a question without an answer: offers to ask again, and blames nobody', async () => {
    const user = userEvent.setup();
    const readLinkedInvitation = vi
      .fn()
      .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
      .mockResolvedValue({ state: 'closed' });
    open(client([], undefined, { readLinkedInvitation }));
    expect(await screen.findByText('Could not load invitations.')).toBeTruthy();
    expect(screen.queryByText(/There is no such invitation/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findByText(/no longer works/)).toBeTruthy();
  });

  it('an old link beside a new invitation to the same space: only the new one', async () => {
    const value = client([waiting({ id: '51000000-0000-4000-8000-000000000002' })], {
      state: 'expired',
      teamId: SPACE,
      teamName: 'Media buyers'
    });
    open(value);
    expect(await screen.findByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(value.readLinkedInvitation).toHaveBeenCalledOnce();
    expect(screen.queryByText(/has expired/)).toBeNull();
  });

  it('accepted elsewhere meanwhile: goes into the space', async () => {
    const user = userEvent.setup();
    open(
      client(
        [waiting()],
        { state: 'member', teamId: SPACE, teamName: 'Media buyers' },
        {
          acceptInvitation: vi.fn().mockRejectedValue(new TeamApiError('EXPIRED', false))
        }
      )
    );
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(location.pathname).toBe(`/team/${SPACE}`));
  });

  it('withdrawn meanwhile: the row goes, and the reason stays', async () => {
    const user = userEvent.setup();
    open(
      client(
        [waiting()],
        { state: 'closed', teamId: SPACE, teamName: 'Media buyers' },
        {
          acceptInvitation: vi.fn().mockRejectedValue(new TeamApiError('EXPIRED', false))
        }
      )
    );
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull());
    expect(
      screen.getAllByText('The invitation to “Media buyers” no longer works. Ask for a new one.')
        .length
    ).toBeGreaterThan(0);
  });

  it('no free seat: says whom to write to, and keeps the invitation', async () => {
    const user = userEvent.setup();
    open(
      client([waiting()], undefined, {
        acceptInvitation: vi.fn().mockRejectedValue(new TeamApiError('SEATS_FULL', false))
      })
    );
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(
      await screen.findByText(
        'Every seat in the space is taken. Write to the person who invited you.'
      )
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
  });

  it('a list that did not load: offers to read it again', async () => {
    const user = userEvent.setup();
    const listMyInvitations = vi
      .fn()
      .mockRejectedValueOnce(new TeamApiError('INVALID_RESPONSE', true))
      .mockResolvedValue([waiting()]);
    open(client([], undefined, { listMyInvitations }));
    expect(await screen.findByText('Could not load invitations.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findByText('Media buyers')).toBeTruthy();
  });

  it('waiting: accepts without the token, and knows the space before it goes there', async () => {
    const user = userEvent.setup();
    const teams: string[] = [];
    const value = client([waiting()], undefined, {
      listTeams: vi.fn(async () => {
        // Still on this page while the list is read: no "this space is not available" between.
        teams.push(location.pathname);
        return [makeTeam({ id: SPACE })];
      })
    });
    open(value);
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(location.pathname).toBe(`/team/${SPACE}`));
    expect(value.acceptInvitation).toHaveBeenCalledWith(LINKED);
    expect(value.readLinkedInvitation).not.toHaveBeenCalled();
    expect(teams).toEqual(['/account']);
    expect(document.querySelector('output')!.textContent).toBe(SPACE);
  });
});

it('asks Google for the account after "Change account"', () => {
  const url = new URL(withAccountChoice('https://accounts.google.com/o/oauth2/v2/auth?state=a'));
  expect(url.searchParams.get('prompt')).toBe('select_account');
  expect(url.searchParams.get('state')).toBe('a');
});

describe('a waiting invitation in the members page', () => {
  const panel = (extra: Partial<TeamInvitationSummary>) =>
    render(
      <ToastProvider>
        <InvitationPanel
          teamId={SPACE}
          canManage
          client={
            {
              listInvitations: vi.fn().mockResolvedValue([waiting(extra)]),
              createInvitation: vi.fn(),
              resendInvitation: vi.fn(),
              revokeInvitation: vi.fn()
            } as unknown as InvitationPanelClient
          }
        />
      </ToastProvider>
    );

  it('hands over its link at any time', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    panel({});
    await user.click(await screen.findByRole('button', { name: 'Copy link: me@example.test' }));
    const link = new URL(String(writeText.mock.calls[0]?.[0]));
    expect(link.pathname).toBe('/account');
    expect(link.searchParams.get('invitation')).toBe(LINKED);
    // The secret stays out of it: the server lets in only the address it was sent to.
    expect([...link.searchParams.keys()]).toEqual(['invitation']);
  });

  it('shows the link when the clipboard does not take it', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    panel({});
    await user.click(await screen.findByRole('button', { name: 'Copy link: me@example.test' }));
    const field = (await screen.findByLabelText('Invitation link')) as HTMLInputElement;
    expect(field.value).toContain(`invitation=${LINKED}`);
  });

  it('is not a failure where no mail is ever sent', async () => {
    const user = userEvent.setup();
    vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
    panel({ deliveryState: 'failed', deliveryErrorCode: 'DELIVERY_UNAVAILABLE' });
    expect(await screen.findByText('Pending')).toBeTruthy();
    expect(screen.queryByText('Delivery failed')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More for me@example.test' }));
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual([
      'Revoke'
    ]);
  });

  it('is a failure where mail was to be sent', async () => {
    panel({ deliveryState: 'failed', deliveryErrorCode: 'DELIVERY_UNAVAILABLE' });
    expect(await screen.findByText('Delivery failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resend: me@example.test' })).toBeTruthy();
  });
});
