// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type TeamTaskSummary } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskEditor } from '../apps/web/src/team/tasks/TaskEditor';
import { TaskSpace } from '../apps/web/src/team/tasks/TaskSpace';
import { useTaskAutosave } from '../apps/web/src/team/tasks/useTaskAutosave';

/**
 * 089, US1 — a task's edits are never held behind a write that failed.
 *
 * Production, thirty days: `tasks:task_update:INVALID_INPUT` thirty-two times, three of the four
 * people being the heaviest authors. Each had cleared a task's name to type a new one. The empty
 * name was sent, refused, and the editor then held every later edit until «Try again» — and
 * dropped them when the dialog closed.
 */

const TEAM_ID = '89000000-0000-4000-8000-000000000010';
const TASK_ID = '89000000-0000-4000-8000-000000000011';
const STAMP = '2026-12-20T10:00:00.000Z';

function task(over: Partial<TeamTaskSummary> = {}): TeamTaskSummary {
  return {
    id: TASK_ID,
    teamId: TEAM_ID,
    title: 'Pro Caps TR (104tr)',
    note: 'The brief',
    assigneeId: null,
    assigneeLabelSnapshot: null,
    status: 'todo',
    progressMax: 100,
    progressValue: 0,
    progressManuallySet: false,
    attachmentCount: 0,
    dateOn: null,
    agents: [],
    labels: [],
    createdBy: '89000000-0000-4000-8000-000000000099',
    createdAt: STAMP,
    updatedAt: STAMP,
    completedAt: null,
    ...over
  };
}

function client(over: Record<string, unknown> = {}) {
  return {
    listTasks: vi.fn(async () => [task()]),
    createTask: vi.fn(async () => task()),
    updateTask: vi.fn(async (_team: string, _id: string, patch: Record<string, unknown>) => ({
      ...task(),
      ...patch,
      updatedAt: new Date(Date.parse(STAMP) + 1_000).toISOString()
    })),
    getTask: vi.fn(async () => ({ task: task(), attachments: [] })),
    detachTaskMaterial: vi.fn().mockResolvedValue(true),
    attachTaskMaterials: vi
      .fn()
      .mockResolvedValue({ attached: [], alreadyAttached: [], rejected: [] }),
    listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMaterials: vi.fn().mockResolvedValue([]),
    listMembers: vi.fn().mockResolvedValue([]),
    deleteTask: vi.fn().mockResolvedValue(true),
    listAccounts: vi.fn().mockResolvedValue([]),
    issueDownloadGrant: vi.fn(),
    thumbnailUrl: vi.fn(),
    ...over
  };
}

function renderInSpace(children: React.ReactNode) {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  return render(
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
        {children}
      </TeamProvider>
    </ToastProvider>
  );
}

const open = (api: ReturnType<typeof client>, initialTask = task()) =>
  renderInSpace(
    <TaskEditor
      teamId={TEAM_ID}
      task={initialTask}
      members={[]}
      canEdit
      client={api as never}
      onClose={vi.fn()}
      onChanged={vi.fn()}
    />
  );

const titleField = () => document.querySelector('#team-task-title') as HTMLInputElement;
const FAILED = 'Could not save the latest task changes.';

/** Past the autosave's pause, on the clock the test owns: what follows asserts nothing was sent. */
const debouncePasses = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(900);
  });

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the editor', () => {
  it('does not send a name cleared to be typed again, and saves the one typed after it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = client();
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    fireEvent.change(titleField(), { target: { value: '' } });
    await debouncePasses();
    expect(api.updateTask).not.toHaveBeenCalled();
    expect(screen.queryByText(FAILED)).toBeNull();

    fireEvent.change(titleField(), { target: { value: '   ' } });
    await debouncePasses();
    expect(api.updateTask).not.toHaveBeenCalled();

    fireEvent.change(titleField(), { target: { value: 'Urofarm MA f62' } });
    fireEvent.blur(titleField());
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ title: 'Urofarm MA f62' })
      )
    );
    expect(api.updateTask).toHaveBeenCalledOnce();
  });

  it('puts the saved name back when the field is left empty', async () => {
    const api = client();
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    fireEvent.change(titleField(), { target: { value: '' } });
    fireEvent.blur(titleField());

    await waitFor(() => expect(titleField().value).toBe('Pro Caps TR (104tr)'));
    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it('drops the half-typed name from a write that was waiting when it is cleared', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = client();
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    fireEvent.change(titleField(), { target: { value: 'Half a na' } });
    fireEvent.change(titleField(), { target: { value: '' } });
    fireEvent.blur(titleField());
    await debouncePasses();

    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it('sends what a failed write carried together with the next edit', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('DRIVE_UNAVAILABLE'))
      .mockImplementation(async (_team: string, _id: string, patch: Record<string, unknown>) => ({
        ...task(),
        ...patch
      }));
    const api = client({ updateTask: write });
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    fireEvent.change(titleField(), { target: { value: 'Renamed' } });
    fireEvent.blur(titleField());
    expect(await screen.findByText(FAILED)).toBeTruthy();

    // No «Try again»: the person simply goes on working.
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[2]).toMatchObject({ title: 'Renamed', status: 'in_progress' });
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
  });

  it('opens a task that exists without putting the caret in its name', async () => {
    const api = client({ listTaskLabels: vi.fn().mockResolvedValue([]) });
    renderInSpace(<TaskSpace teamId={TEAM_ID} client={api as never} />);
    const card = await screen.findByRole('article', { name: /Pro Caps/ });
    await userEvent.click(card);
    await screen.findByRole('heading', { name: 'Task details' });
    expect(titleField().value).toBe('Pro Caps TR (104tr)');
    expect(document.activeElement).not.toBe(titleField());
    // The task stands beside the board: the card keeps the focus, and the arrows go on from it.
    expect(document.activeElement).toBe(card);
  });

  it('opens a new task in its name', async () => {
    open(client(), task({ title: 'New task', note: null }));
    await screen.findByRole('heading', { name: 'Task details' });
    expect(document.activeElement).toBe(titleField());
  });
});

describe('the autosave', () => {
  const summary = task();

  it('makes one more attempt on close when the last write failed', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('DRIVE_UNAVAILABLE'))
      .mockResolvedValue(summary);
    const { result, unmount } = renderHook(() =>
      useTaskAutosave({ write, read: async () => summary, onSaved: vi.fn() })
    );

    await act(async () => result.current.save({ title: 'Renamed' }));
    await waitFor(() => expect(result.current.state).toBe('failed'));
    act(() => result.current.saveSoon({ note: 'typed after the failure' }));
    unmount();

    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[0]).toEqual({
      title: 'Renamed',
      note: 'typed after the failure'
    });
  });

  it('tries again by itself when the failure is one that passes', async () => {
    vi.useFakeTimers();
    const passing = Object.assign(new Error('TEAM_TRANSPORT_UNAVAILABLE'), { retryable: true });
    const write = vi.fn().mockRejectedValueOnce(passing).mockResolvedValue(summary);
    const onSaved = vi.fn();
    const { result } = renderHook(() =>
      useTaskAutosave({ write, read: async () => summary, onSaved })
    );

    await act(async () => {
      result.current.save({ note: 'kept' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toBe('failed');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[0]).toEqual({ note: 'kept' });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('does not try again by itself when the server said no', async () => {
    vi.useFakeTimers();
    const write = vi.fn().mockRejectedValue(new Error('PERMISSION_DENIED'));
    const { result } = renderHook(() =>
      useTaskAutosave({ write, read: async () => summary, onSaved: vi.fn() })
    );

    await act(async () => {
      result.current.save({ note: 'kept' });
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(write).toHaveBeenCalledOnce();
    expect(result.current.state).toBe('failed');
  });

  it('still waits for the person on a conflict', async () => {
    vi.useFakeTimers();
    const write = vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED'));
    const { result } = renderHook(() =>
      useTaskAutosave({ write, read: async () => summary, onSaved: vi.fn() })
    );

    await act(async () => {
      result.current.save({ title: 'Mine' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toBe('conflict');
    await act(async () => {
      result.current.save({ note: 'typed while deciding' });
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(write).toHaveBeenCalledOnce();
  });
});
