// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS, type TeamPermissions } from '@video-compressor/shared';
import type { TeamContextSnapshot, TeamMemberSummary } from '../apps/web/src/api/team';
import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  InvitationPanel,
  type InvitationPanelClient
} from '../apps/web/src/team/members/InvitationPanel';
import { MemberList, type MemberManagementClient } from '../apps/web/src/team/members/MemberList';

/** The page offers only what the server accepts (tests/member-authority.test.ts). */
const TEAM_ID = '21000000-0000-4000-8000-000000000001';
const ME = '11000000-0000-4000-8000-000000000009';

const person = (
  n: number,
  displayName: string,
  baseRole: TeamMemberSummary['baseRole'],
  overrides: Partial<TeamPermissions> = {},
  userId = `11000000-0000-4000-8000-00000000000${n}`
): TeamMemberSummary => ({
  membershipId: `31000000-0000-4000-8000-00000000000${n}`,
  userId,
  displayName,
  email: `${displayName.toLowerCase()}@example.test`,
  role: baseRole,
  baseRole,
  permissionOverrides: overrides,
  effectivePermissions: { ...ROLE_PERMISSIONS[baseRole], ...overrides },
  joinedAt: '2026-08-01T10:00:00.000Z'
});

beforeEach(() => localStorage.setItem('wishly.active-team.v1', TEAM_ID));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function show(
  role: TeamContextSnapshot['role'],
  overrides: Partial<TeamPermissions>,
  children: React.ReactNode
) {
  const team: TeamContextSnapshot = {
    id: TEAM_ID,
    name: 'Authority',
    role,
    permissions: { ...ROLE_PERMISSIONS[role], ...overrides },
    connectionState: 'connected'
  };
  return render(
    <AuthContextOverride value={{ user: { id: ME } } as unknown as AuthContextValue}>
      <TeamProvider initialTeams={[team]} realtime={false}>
        <ToastProvider>{children}</ToastProvider>
      </TeamProvider>
    </AuthContextOverride>
  );
}
const members = (list: TeamMemberSummary[], updateMembership = vi.fn()) =>
  ({
    listMembers: vi.fn().mockResolvedValue(list),
    updateMembership,
    removeMember: vi.fn(),
    transferOwnership: vi.fn()
  }) as unknown as MemberManagementClient;
const edit = (name: string) =>
  screen.queryByRole('button', { name: `Edit permissions for ${name}` });

it('offers no change of one’s own row, nor of someone who holds more', async () => {
  const user = userEvent.setup();
  show(
    'editor',
    { manage_members: true },
    <MemberList
      teamId={TEAM_ID}
      client={members([
        person(1, 'Admin', 'admin'),
        person(2, 'Viewer', 'viewer'),
        person(3, 'Myself', 'editor', { manage_members: true }, ME)
      ])}
    />
  );
  expect(await screen.findByText('Viewer', { selector: 'strong' })).toBeTruthy();
  expect(edit('Viewer')).toBeTruthy();
  expect(edit('Myself')).toBeNull();
  expect(edit('Admin')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'More for Myself' }));
  expect(await screen.findAllByRole('menuitem')).toHaveLength(1);
});

it('offers an editor who manages members no admin role and no permission they lack', async () => {
  const user = userEvent.setup();
  show(
    'editor',
    { manage_members: true },
    <MemberList teamId={TEAM_ID} client={members([person(2, 'Viewer', 'viewer')])} />
  );
  await user.click(await screen.findByRole('button', { name: 'Edit permissions for Viewer' }));
  const dialog = screen.getByRole('dialog', { name: 'Member permissions' });
  const box = (name: string) => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement;
  expect(box('Delete space content').disabled).toBe(true);
  expect(box('Edit space content').disabled).toBe(false);
  await user.click(within(dialog).getByRole('button', { name: /Role/ }));
  expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual([
    'Editor',
    'Viewer'
  ]);
});

it('an admin without a permission names another admin without it', async () => {
  const user = userEvent.setup();
  const save = vi.fn().mockResolvedValue(person(2, 'Viewer', 'admin', { delete: false }));
  show(
    'admin',
    { delete: false },
    <MemberList teamId={TEAM_ID} client={members([person(2, 'Viewer', 'viewer')], save)} />
  );
  await user.click(await screen.findByRole('button', { name: 'Edit permissions for Viewer' }));
  await user.click(screen.getByRole('button', { name: /Role/ }));
  await user.click(await screen.findByRole('option', { name: 'Admin' }));
  await user.click(screen.getByRole('button', { name: 'Save permissions' }));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ baseRole: 'admin', permissionOverrides: { delete: false } })
  );
});

it('offers only the roles the inviter may give, whatever the last one was', async () => {
  const user = userEvent.setup();
  localStorage.setItem(`soty.inviteRole.${TEAM_ID}`, 'admin');
  const createInvitation = vi.fn().mockResolvedValue({
    id: 'i1',
    targetEmail: 'new@example.test',
    state: 'pending',
    deliveryState: 'sent',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });
  show(
    'editor',
    { manage_members: true },
    <InvitationPanel
      teamId={TEAM_ID}
      client={
        {
          listInvitations: vi.fn().mockResolvedValue([]),
          createInvitation
        } as unknown as InvitationPanelClient
      }
      canManage
    />
  );
  await user.type(await screen.findByLabelText('Email'), 'new@example.test');
  await user.click(screen.getByRole('button', { name: 'Send invitation' }));
  expect(createInvitation).toHaveBeenCalledWith(expect.objectContaining({ initialRole: 'editor' }));
});
