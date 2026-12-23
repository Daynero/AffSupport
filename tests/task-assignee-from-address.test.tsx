// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskSpace } from '../apps/web/src/team/tasks/TaskSpace';

vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));
vi.mock('../apps/web/src/auth/AuthContext', async original => ({
  ...(await original<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => ({ user: { id: ME } })
}));

/**
 * «Tasks» from a person's row in Members asks the board for that person once: the filter is the
 * one the board's own menu sets, and the address is cleaned by the owner of the request.
 */

const TEAM_ID = '25000000-0000-4000-8000-000000000010';
const ME = '25000000-0000-4000-8000-0000000000a1';
const OTHER = '25000000-0000-4000-8000-0000000000a2';
const GONE = '25000000-0000-4000-8000-0000000000a3';

function member(userId: string, displayName: string) {
  return {
    membershipId: `m-${userId}`,
    userId,
    displayName,
    email: `${displayName}@example.test`,
    role: 'editor',
    baseRole: 'editor',
    permissionOverrides: {},
    effectivePermissions: DEFAULT_ROLE_PERMISSIONS.editor,
    joinedAt: '2026-08-01T11:00:00.000Z'
  };
}

function client() {
  return {
    listTasks: vi.fn(async () => []),
    listTaskLabels: vi.fn().mockResolvedValue([]),
    listMembers: vi.fn().mockResolvedValue([member(ME, 'Me'), member(OTHER, 'Olena')]),
    listAccounts: vi.fn().mockResolvedValue([]),
    listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMaterials: vi.fn().mockResolvedValue([]),
    thumbnailUrl: vi.fn(),
    issueDownloadGrant: vi.fn()
  };
}

function board(api: ReturnType<typeof client>, assignee: string | null, applied = vi.fn()) {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  render(
    <ToastProvider>
      <TeamProvider
        initialTeams={[
          {
            id: TEAM_ID,
            name: 'Media buyers',
            role: 'editor',
            permissions: DEFAULT_ROLE_PERMISSIONS.editor,
            connectionState: 'connected' as const
          }
        ]}
        realtime={false}
      >
        <TaskSpace
          teamId={TEAM_ID}
          client={api as never}
          assignee={assignee}
          onAssigneeApplied={applied}
        />
      </TeamProvider>
    </ToastProvider>
  );
  return applied;
}

function lastAssigneeAsked(api: ReturnType<typeof client>) {
  const calls = api.listTasks.mock.calls as unknown as Array<[{ assigneeId?: string }]>;
  return calls[calls.length - 1]?.[0]?.assigneeId;
}

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the board asked for a person by the address', () => {
  it('shows a member of the space, and hands the request back once', async () => {
    const api = client();
    const applied = board(api, OTHER);
    await waitFor(() => expect(lastAssigneeAsked(api)).toBe(OTHER));
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it('shows my own tasks as «mine»', async () => {
    const api = client();
    const applied = board(api, ME);
    await waitFor(() => expect(lastAssigneeAsked(api)).toBe(ME));
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it('leaves the filter as it was for a person the space does not have', async () => {
    const api = client();
    const applied = board(api, GONE);
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    expect(api.listMembers).toHaveBeenCalled();
    expect(lastAssigneeAsked(api)).toBeUndefined();
  });

  it('does nothing without a request, and keeps the saved filter', async () => {
    const api = client();
    const applied = board(api, null);
    await waitFor(() => expect(api.listTasks).toHaveBeenCalled());
    expect(applied).not.toHaveBeenCalled();
    expect(lastAssigneeAsked(api)).toBeUndefined();
  });
});
