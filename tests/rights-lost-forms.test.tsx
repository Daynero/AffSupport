// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS, type TeamTaskSummary } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';
import { InvitationPanel } from '../apps/web/src/team/members/InvitationPanel';
import { SpaceHistory } from '../apps/web/src/team/workspace/HistoryDialog';
import { TaskEditor } from '../apps/web/src/team/tasks/TaskEditor';
import { dropUnsentTaskEdit, keepUnsentTaskEdit } from '../apps/web/src/team/tasks/unsentTaskEdits';

/** A right taken away mid-way: what was typed stays and says why, what was private closes. */

const TEAM_ID = '24000000-0000-4000-8000-000000000010';
const TASK_ID = '24000000-0000-4000-8000-000000000011';

vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me' } }),
  useOptionalAuth: () => ({ user: { id: 'me' } })
}));

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  dropUnsentTaskEdit(TASK_ID);
});

describe('the invitation form', () => {
  it('keeps the address and only cannot be sent', async () => {
    const client = { listInvitations: vi.fn(async () => []), createInvitation: vi.fn() };
    const tree = (canManage: boolean) => (
      <ToastProvider>
        <InvitationPanel teamId={TEAM_ID} client={client} canManage={canManage} />
      </ToastProvider>
    );
    const view = render(tree(true));
    await act(async () => {});
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'new@buyer.test' } });
    view.rerender(tree(false));
    await act(async () => {});
    expect(screen.getByRole('textbox')).toBe(field);
    expect(field).toHaveProperty('value', 'new@buyer.test');
    expect(document.querySelector('button[type="submit"]')).toHaveProperty('disabled', true);
    expect(screen.getByText(/no longer have the right to manage members/)).toBeTruthy();
  });
});

describe('the space history', () => {
  it('is not drawn for another role, and says why when the role is lost while open', async () => {
    const client = { listAuditEvents: vi.fn(async () => []) };
    const onClose = vi.fn();
    const tree = (allowed: boolean) => (
      <ToastProvider>
        <SpaceHistory allowed={allowed} teamId={TEAM_ID} client={client} onClose={onClose} />
      </ToastProvider>
    );
    const view = render(tree(false));
    expect(client.listAuditEvents).not.toHaveBeenCalled();
    expect(screen.queryByText(/history was closed/)).toBeNull();
    view.rerender(tree(true));
    await act(async () => {});
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(tree(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/history was closed/)).toBeTruthy();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('words typed into a task that may no longer be edited', () => {
  it('come back, are said to be unsaved, and are not sent', async () => {
    const task = {
      id: TASK_ID,
      teamId: TEAM_ID,
      title: 'Old name',
      note: null,
      assigneeId: null,
      status: 'todo',
      progressMax: 100,
      progressValue: 0,
      attachmentCount: 0,
      dateOn: null,
      agents: [],
      labels: [],
      createdAt: '2026-09-05T10:00:00.000Z',
      updatedAt: '2026-09-05T10:00:00.000Z'
    } as unknown as TeamTaskSummary;
    keepUnsentTaskEdit({ base: task, patch: { title: 'Half a new na' } });
    const client = {
      updateTask: vi.fn(),
      getTask: vi.fn(async () => ({ task, attachments: [] })),
      listTaskAttachmentCleanup: vi.fn(async () => [])
    };
    await act(async () => {
      render(
        <TeamContextOverride
          value={
            {
              activeTeam: { id: TEAM_ID, permissions: ROLE_PERMISSIONS.viewer },
              revision: 0,
              can: () => false
            } as unknown as TeamContextValue
          }
        >
          <ToastProvider>
            <TaskEditor
              teamId={TEAM_ID}
              task={task}
              members={[]}
              canEdit={false}
              client={client as never}
              onClose={vi.fn()}
              onChanged={vi.fn()}
            />
          </ToastProvider>
        </TeamContextOverride>
      );
    });
    expect(document.querySelector('#team-task-title')).toHaveProperty('value', 'Half a new na');
    expect(screen.getByText(/What you typed is not saved/)).toBeTruthy();
    expect(client.updateTask).not.toHaveBeenCalled();
  });
});
