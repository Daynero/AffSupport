// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '@video-compressor/shared';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import * as teamModule from '../apps/web/src/api/team';
import type { TeamContextSnapshot, TeamMemberSummary } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { MemberList, type MemberManagementClient } from '../apps/web/src/team/members/MemberList';
import { useDuties } from '../apps/web/src/team/members/roles';
import { useRoleLabel } from '../apps/web/src/team/members/role-label';

const TEAM = '21000000-0000-4000-8000-0000000000c1';
const MEMBER = '11000000-0000-4000-8000-0000000000c2';

const editor: TeamMemberSummary = {
  membershipId: '31000000-0000-4000-8000-0000000000c2',
  userId: MEMBER,
  displayName: 'Dasha',
  email: 'dasha@example.test',
  role: 'editor',
  baseRole: 'editor',
  permissionOverrides: {},
  effectivePermissions: ROLE_PERMISSIONS.editor,
  joinedAt: '2026-08-01T10:00:00.000Z'
};
const manager: TeamMemberSummary = {
  ...editor,
  permissionOverrides: { delete: true },
  effectivePermissions: { ...ROLE_PERMISSIONS.editor, delete: true }
};

/** The server of the test: who is a content manager, and what was asked of it. */
let content: string[] = [];
const asked: [string, unknown][] = [];
beforeEach(() => {
  content = [];
  asked.length = 0;
  localStorage.setItem('wishly.active-team.v1', TEAM);
  vi.spyOn(teamModule, 'untypedTeamRpcIfPresent').mockImplementation(async (name, args) => {
    asked.push([name, args]);
    if (name === 'set_member_duty') content = args.p_duty === null ? [] : [String(args.p_member)];
    if (name === 'my_duties') return { present: true, data: content };
    return { present: true, data: { mine: null, members: content, invitations: [] } };
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function People({ client }: { client: MemberManagementClient }) {
  return <MemberList teamId={TEAM} client={client} duties={useDuties(TEAM, 0)} />;
}
async function open(member: TeamMemberSummary, backend: 'r2' | 'drive' = 'r2') {
  rememberSpaceBackend(TEAM, backend);
  const updateMembership = vi.fn(async (input: { permissionOverrides: object }) => {
    asked.push(['update_membership', input]);
    return {
      ...member,
      permissionOverrides: input.permissionOverrides,
      effectivePermissions: { ...ROLE_PERMISSIONS.editor, ...input.permissionOverrides }
    };
  });
  const team: TeamContextSnapshot = {
    id: TEAM,
    name: 'Space',
    role: 'owner',
    permissions: ROLE_PERMISSIONS.owner,
    connectionState: 'connected',
    storageBackend: backend
  };
  render(
    <TeamProvider initialTeams={[team]} realtime={false}>
      <ToastProvider>
        <People
          client={
            {
              listMembers: vi.fn().mockResolvedValue([member]),
              updateMembership,
              removeMember: vi.fn(),
              transferOwnership: vi.fn()
            } as unknown as MemberManagementClient
          }
        />
      </ToastProvider>
    </TeamProvider>
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Edit permissions for Dasha' }));
  return { user, updateMembership };
}
const row = () => within(screen.getByRole('list', { name: 'Members' }));
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name: /Role/u }));
  await user.click(await screen.findByRole('option', { name }));
};
const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Save permissions' }));

it('is given to an editor: the duty first, then the rights that were chosen', async () => {
  const { user } = await open(editor);
  await pick(user, 'Content manager');
  expect(box('Delete space content').checked).toBe(true);
  expect(box('Manage members').disabled).toBe(true);
  await save(user);
  await waitFor(() => expect(row().getByText('Content manager')).toBeTruthy());
  expect(
    asked.filter(([name]) => name === 'set_member_duty' || name === 'update_membership')
  ).toEqual([
    ['set_member_duty', { p_team: TEAM, p_member: MEMBER, p_duty: 'content' }],
    [
      'update_membership',
      { teamId: TEAM, userId: MEMBER, baseRole: 'editor', permissionOverrides: { delete: true } }
    ]
  ]);
  // Deleting came with the role: nothing about this person is unusual.
  expect(row().queryByText('Custom')).toBeNull();
}, 15_000);

it('is taken away with what it brought', async () => {
  content = [MEMBER];
  const { user } = await open(manager);
  await waitFor(() => expect(row().getByText('Content manager')).toBeTruthy());
  await pick(user, 'Editor');
  expect(box('Delete space content').checked).toBe(false);
  await save(user);
  await waitFor(() => expect(row().getByText('Editor')).toBeTruthy());
  expect(asked).toContainEqual([
    'set_member_duty',
    { p_team: TEAM, p_member: MEMBER, p_duty: null }
  ]);
}, 15_000);

it('is not offered in a space on Google Drive', async () => {
  const { user } = await open(editor, 'drive');
  await user.click(screen.getByRole('button', { name: /Role/u }));
  expect(await screen.findByRole('option', { name: 'Editor' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Content manager' })).toBeNull();
}, 15_000);

it('is what the person reads in their own lists, and nobody without an editor’s place is asked about', async () => {
  function Mine({ editors }: { editors: boolean }) {
    const label = useRoleLabel(editors);
    return <p>{`${label('editor', TEAM)}, ${label('editor', MEMBER)}, ${label('owner', TEAM)}`}</p>;
  }
  content = [TEAM];
  const { rerender } = render(<Mine editors={false} />);
  expect(screen.getByText('Editor, Editor, Owner')).toBeTruthy();
  expect(asked).toEqual([]);
  rerender(<Mine editors />);
  expect(await screen.findByText('Content manager, Editor, Owner')).toBeTruthy();
});
