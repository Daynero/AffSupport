// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type TeamTaskSummary } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { analytics } from '../apps/web/src/analytics/service';
import { TaskEditor } from '../apps/web/src/team/tasks/TaskEditor';
import { TaskSpace } from '../apps/web/src/team/tasks/TaskSpace';
import { dropUnsentTaskEdit, unsentTaskEdit } from '../apps/web/src/team/tasks/unsentTaskEdits';

/**
 * T079 — the editor saves itself (024, US3).
 *
 * Four mechanisms went to make this true: a staged attachment, a draft in
 * sessionStorage, a dirty flag, and a dialog in the doorway. All four existed
 * to protect work the product could simply have kept, and all four taught the
 * reader that this dialog was different from the status control sitting inside
 * it, which had always saved on change.
 *
 * What is pinned here is the promise, not the mechanism: a field commits, no
 * Save button exists, closing asks nothing, and a teammate's edit is a choice
 * rather than a snap-back.
 */

const TEAM_ID = '24000000-0000-4000-8000-000000000010';
const TASK_ID = '24000000-0000-4000-8000-000000000011';
const STAMP = '2026-09-05T10:00:00.000Z';

function task(over: Partial<TeamTaskSummary> = {}): TeamTaskSummary {
  return {
    id: TASK_ID,
    teamId: TEAM_ID,
    title: 'Pro Caps | TR 05/09',
    note: null,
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
    createdBy: '24000000-0000-4000-8000-000000000099',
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

const inSpace = (children: React.ReactNode) => (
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

function open(api: ReturnType<typeof client>, onClose = vi.fn(), initialTask = task()) {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  const editor = (shown: TeamTaskSummary) =>
    inSpace(
      <TaskEditor
        teamId={TEAM_ID}
        task={shown}
        members={[]}
        canEdit
        client={api as never}
        onClose={onClose}
        onChanged={vi.fn()}
      />
    );
  const { rerender } = render(editor(initialTask));
  /** The board read the task again. */
  const again = (newer: TeamTaskSummary) => rerender(editor(newer));
  return { onClose, again };
}

beforeEach(() => localStorage.setItem('language', 'en'));
it('serializes a status choice behind an in-flight text save using the returned version', async () => {
  let finish!: (value: TeamTaskSummary) => void;
  const updatedAt = '2026-09-05T10:01:00.000Z';
  const api = client({
    updateTask: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<TeamTaskSummary>(resolve => {
            finish = resolve;
          })
      )
      .mockImplementationOnce(async (_team, _id, patch) =>
        task({ title: 'Named', ...patch, updatedAt: '2026-09-05T10:02:00.000Z' })
      )
  });
  open(api);
  await act(async () => {});
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Named' } });
  fireEvent.blur(document.querySelector('#team-task-title')!);
  await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
  expect(api.updateTask).toHaveBeenCalledTimes(1);
  await act(async () => finish(task({ title: 'Named', updatedAt })));
  await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(2));
  expect(api.updateTask).toHaveBeenLastCalledWith(
    TEAM_ID,
    TASK_ID,
    expect.objectContaining({ status: 'in_progress', expectedUpdatedAt: updatedAt })
  );
  expect(screen.getByRole('button', { name: 'In progress' }).getAttribute('aria-pressed')).toBe(
    'true'
  );
});

afterEach(() => {
  cleanup();
  // Words the server never took are held outside the editor, and would open in the next test.
  dropUnsentTaskEdit(TASK_ID);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the task editor saves itself', () => {
  const taggedTask = () =>
    task({
      agents: [
        {
          id: 'link',
          agentRowId: 'agent',
          accountId: 'account',
          accountName: 'g10',
          agentId: '542',
          runs: []
        }
      ],
      labels: [{ id: 'label', name: 'Feed', color: 'teal' }]
    });

  it.each(['title', 'status', 'progress'] as const)(
    'keeps accounts and tags visible after saving %s',
    async field => {
      const initial = taggedTask();
      const api = client({ getTask: vi.fn(async () => ({ task: initial, attachments: [] })) });
      open(api, vi.fn(), initial);
      await screen.findByText('Feed');
      await waitFor(() => expect(api.getTask).toHaveBeenCalledOnce());
      if (field === 'title') {
        fireEvent.change(document.querySelector('#team-task-title')!, {
          target: { value: 'Named' }
        });
        fireEvent.blur(document.querySelector('#team-task-title')!);
        await screen.findByText('Saved');
      } else if (field === 'status') {
        fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
      } else {
        fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
      }
      await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
      await waitFor(() => {
        expect(screen.getByText('Feed')).toBeTruthy();
        expect(screen.getByText('g10-542')).toBeTruthy();
      });
    }
  );

  it('does not restore a removed tag when an older opening read arrives', async () => {
    const initial = taggedTask();
    let finish!: (value: { task: TeamTaskSummary; attachments: [] }) => void;
    const api = client({
      getTask: vi.fn(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      ),
      detachTaskLabel: vi.fn(async () => [])
    });
    open(api, vi.fn(), initial);
    fireEvent.click(await screen.findByRole('button', { name: 'Take «Feed» off this task' }));
    await waitFor(() => expect(screen.queryByText('Feed')).toBeNull());
    await act(async () => finish({ task: initial, attachments: [] }));
    expect(screen.queryByText('Feed')).toBeNull();
  });

  it.each(['title', 'status'] as const)(
    'keeps newer account and tag changes while saving %s',
    async field => {
      const initial = taggedTask();
      let finish!: (value: TeamTaskSummary) => void;
      const api = client({
        getTask: vi.fn(async () => ({ task: initial, attachments: [] })),
        updateTask: vi.fn(
          () =>
            new Promise<TeamTaskSummary>(resolve => {
              finish = resolve;
            })
        ),
        detachTaskLabel: vi.fn(async () => []),
        detachTaskAgent: vi.fn(async () => [])
      });
      open(api, vi.fn(), initial);
      await act(async () => {});
      if (field === 'title') {
        fireEvent.change(document.querySelector('#team-task-title')!, {
          target: { value: 'Named' }
        });
        fireEvent.blur(document.querySelector('#team-task-title')!);
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
      }
      await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Take «Feed» off this task' }));
      fireEvent.click(screen.getByRole('button', { name: /^g10-542/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove from the task' }));
      await waitFor(() => {
        expect(screen.queryByText('Feed')).toBeNull();
        expect(screen.queryByText('g10-542')).toBeNull();
      });
      await act(async () => finish(task({ title: 'Named', status: 'in_progress' })));
      expect(screen.queryByText('Feed')).toBeNull();
      expect(screen.queryByText('g10-542')).toBeNull();
    }
  );

  it('has no Save button, and no prompt standing in the doorway', async () => {
    const api = client({ listTaskLabels: vi.fn().mockResolvedValue([]) });
    localStorage.setItem('wishly.active-team.v1', TEAM_ID);
    // From its card: the way out is the head of the panel the task opens in.
    render(inSpace(<TaskSpace teamId={TEAM_ID} client={api as never} />));
    fireEvent.click(await screen.findByRole('article', { name: /Pro Caps/ }));
    const panel = await screen.findByRole('complementary', { name: 'Task details' });

    expect(within(panel).queryByRole('button', { name: 'Save task' })).toBeNull();

    fireEvent.change(document.querySelector('#team-task-title') as HTMLInputElement, {
      target: { value: 'A different name' }
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('heading', { name: 'You have unsaved changes' })).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    // And the half-typed word went with it rather than being dropped.
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ title: 'A different name' })
      )
    );
  });

  it('writes a picked value at once — the gesture is the decision', async () => {
    const api = client();
    const user = userEvent.setup();
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    await user.click(await screen.findByRole('button', { name: /^Date: / }));
    await user.click(screen.getByRole('button', { name: /September 18, 2026/ }));

    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ dateOn: '2026-09-18' })
      )
    );
  });

  it('says so quietly when a write lands', async () => {
    const api = client();
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    fireEvent.change(document.querySelector('#team-task-title') as HTMLInputElement, {
      target: { value: 'Named' }
    });
    fireEvent.blur(document.querySelector('#team-task-title') as HTMLInputElement);
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('keeps the words on screen and offers the retry when a write fails', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('DRIVE_UNAVAILABLE'))
      .mockResolvedValue(task({ title: 'Still here' }));
    const api = client({ updateTask: write });
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    const title = document.querySelector('#team-task-title') as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Still here' } });
    fireEvent.blur(title);

    const failure = await screen.findByText('Could not save the latest task changes.');
    const retry = within(failure).getByRole('button', { name: 'Try again' });
    expect(retry).toBeTruthy();
    // The value the person typed is not rolled back under them.
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe(
      'Still here'
    );
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[2]).toMatchObject({
      title: 'Still here',
      expectedUpdatedAt: STAMP
    });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('applies every reviewed server field when choosing Take their version', async () => {
    const theirs = task({
      title: 'Peer title',
      note: 'Peer brief',
      status: 'in_progress',
      assigneeId: 'peer',
      assigneeLabelSnapshot: 'Peer member',
      dateOn: '2026-09-18',
      progressMax: 50,
      progressValue: 5,
      updatedAt: '2026-09-05T11:00:00.000Z'
    });
    const api = client({
      updateTask: vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED')),
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockResolvedValue({ task: theirs, attachments: [] })
    });
    const user = userEvent.setup();
    open(api);
    const title = await screen.findByDisplayValue(task().title);
    fireEvent.change(title, { target: { value: 'My draft' } });
    fireEvent.blur(title);
    await screen.findByRole('heading', { name: 'Somebody else changed this task' });
    await user.click(
      within(screen.getByRole('dialog', { name: 'Somebody else changed this task' })).getByRole(
        'button',
        { name: 'Take their version' }
      )
    );
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe(
      'Peer title'
    );
    expect(document.querySelector('#team-task-description')!.textContent).toBe('Peer brief');
    expect(screen.getByRole('button', { name: 'In progress' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(screen.getByLabelText('Assignee').textContent).toContain('Peer member');
    expect(screen.getByRole('button', { name: /^Date: / }).getAttribute('aria-label')).toContain(
      '18'
    );
    expect((document.querySelector('#team-task-progress-max') as HTMLInputElement).value).toBe(
      '50'
    );
    expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('5');
    expect(api.updateTask).toHaveBeenCalledOnce();
  });

  it('retries local edits against the explicitly reviewed newer version when choosing Keep mine', async () => {
    const theirs = task({ title: 'Peer title', updatedAt: '2026-09-05T11:00:00.000Z' });
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('SOURCE_CHANGED'))
      .mockImplementation(async (_team: string, _id: string, patch: Record<string, unknown>) => {
        if (patch.expectedUpdatedAt !== theirs.updatedAt) throw new Error('SOURCE_CHANGED');
        return task({ title: String(patch.title), updatedAt: '2026-09-05T11:01:00.000Z' });
      });
    const api = client({
      updateTask: write,
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockResolvedValue({ task: theirs, attachments: [] })
    });
    const user = userEvent.setup();
    open(api);
    const title = await screen.findByDisplayValue(task().title);
    fireEvent.change(title, { target: { value: 'My draft' } });
    fireEvent.blur(title);
    await screen.findByRole('heading', { name: 'Somebody else changed this task' });
    await user.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[2]).toMatchObject({
      title: 'My draft',
      expectedUpdatedAt: theirs.updatedAt
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Somebody else changed this task' })).toBeNull()
    );
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe('My draft');
  });

  it('preserves another concurrency check after choosing Keep mine', async () => {
    const signals: Array<{ event: string; step: unknown }> = [];
    vi.spyOn(analytics, 'track').mockImplementation((event, props) => {
      signals.push({ event, step: props && 'flow_step' in props ? props.flow_step : null });
    });
    const theirs = task({ title: 'Peer first', updatedAt: '2026-09-05T11:00:00.000Z' });
    const newest = task({ title: 'Peer second', updatedAt: '2026-09-05T12:00:00.000Z' });
    const write = vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED'));
    const api = client({
      updateTask: write,
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockResolvedValueOnce({ task: theirs, attachments: [] })
        .mockResolvedValue({ task: newest, attachments: [] })
    });
    const user = userEvent.setup();
    open(api);
    const title = await screen.findByDisplayValue(task().title);
    fireEvent.change(title, { target: { value: 'My draft' } });
    fireEvent.blur(title);
    await screen.findByRole('heading', { name: 'Somebody else changed this task' });
    await user.click(screen.getByRole('button', { name: 'Keep mine' }));
    await screen.findByText('Peer second');
    expect(write.mock.calls[1]?.[2]).toMatchObject({
      title: 'My draft',
      expectedUpdatedAt: theirs.updatedAt
    });
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe('My draft');
  });

  it('preserves the draft when the reviewed server version could not be read', async () => {
    const api = client({
      updateTask: vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED')),
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockRejectedValue(new Error('NETWORK_FAILED'))
    });
    const user = userEvent.setup();
    open(api);
    const title = await screen.findByDisplayValue(task().title);
    fireEvent.change(title, { target: { value: 'My draft' } });
    fireEvent.blur(title);
    const dialog = await screen.findByRole('dialog', { name: 'Somebody else changed this task' });
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Take their version'
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (within(dialog).getByRole('button', { name: 'Keep mine' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(
      within(dialog).getByText('Could not refresh this task. Nothing you typed was lost.')
    ).toBeTruthy();
    api.getTask.mockResolvedValue({
      task: task({ title: 'Peer title', updatedAt: '2026-09-05T11:00:00.000Z' }),
      attachments: []
    });
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByText('Peer title')).toBeTruthy();
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe('My draft');
    expect(api.updateTask).toHaveBeenCalledOnce();
  });

  it('is not answered by the keys of a sentence still being typed, and Escape keeps the words', async () => {
    const theirs = task({ title: 'Peer title', updatedAt: '2026-09-05T11:00:00.000Z' });
    const api = client({
      updateTask: vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED')),
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockResolvedValue({ task: theirs, attachments: [] })
    });
    const user = userEvent.setup();
    const { onClose } = open(api);
    const title = await screen.findByDisplayValue(task().title);
    fireEvent.change(title, { target: { value: 'My draft' } });
    fireEvent.blur(title);
    const dialog = await screen.findByRole('dialog', { name: 'Somebody else changed this task' });
    await within(dialog).findByText('Peer title');
    await user.keyboard(' {Enter}');
    fireEvent.pointerDown(dialog.parentElement!);
    expect(screen.getByRole('dialog', { name: 'Somebody else changed this task' })).toBe(dialog);
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe('My draft');
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
    expect(unsentTaskEdit(TASK_ID)?.patch).toEqual({ title: 'My draft' });
    expect(api.updateTask).toHaveBeenCalledOnce();
  });

  it('writes a new scale once, when its number is finished, and moves the value with it', async () => {
    const scaled = task({ progressMax: 10, progressValue: 4 });
    const api = client({ getTask: vi.fn(async () => ({ task: scaled, attachments: [] })) });
    open(api, vi.fn(), scaled);
    await screen.findByRole('heading', { name: 'Task details' });
    const max = document.querySelector('#team-task-progress-max') as HTMLInputElement;
    for (const value of ['1', '10', '100']) fireEvent.change(max, { target: { value } });
    expect(api.updateTask).not.toHaveBeenCalled();
    fireEvent.keyDown(max, { key: 'Enter' });
    fireEvent.blur(max);
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
    expect(api.updateTask.mock.calls[0]?.[2]).toEqual({ progressValue: 40, progressMax: 100 });
    expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('40');
  });

  it('writes a scale typed right before the task was left, and keeps it when that fails', async () => {
    const scaled = task({ progressMax: 10, progressValue: 4 });
    const api = client({
      getTask: vi.fn(async () => ({ task: scaled, attachments: [] })),
      updateTask: vi.fn().mockRejectedValue(new Error('NETWORK_FAILED'))
    });
    open(api, vi.fn(), scaled);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(document.querySelector('#team-task-progress-max')!, {
      target: { value: '50' }
    });
    cleanup();
    expect(api.updateTask).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(unsentTaskEdit(TASK_ID)?.patch).toEqual({ progressValue: 20, progressMax: 50 })
    );
  });

  it('has the page ask before it closes over the last write of a task already left', async () => {
    let refuse!: (reason: Error) => void;
    const updateTask = vi.fn(() => new Promise((_resolve, reject) => (refuse = reject)));
    open(client({ updateTask }));
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Named' } });
    cleanup();
    expect(updateTask).toHaveBeenCalledOnce();
    const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(asks()).toBe(true);
    await act(async () => refuse(new Error('NETWORK_FAILED')));
    // Refused: the words are held for the tab, and there is nothing left to wait for.
    await waitFor(() => expect(unsentTaskEdit(TASK_ID)?.patch).toEqual({ title: 'Named' }));
    expect(asks()).toBe(false);
  });

  it('sends a scale that failed again with the next edit, and not over a version', async () => {
    const scaled = task({ progressMax: 10, progressValue: 4 });
    const updateTask = vi
      .fn()
      .mockRejectedValueOnce(new Error('NETWORK_FAILED'))
      .mockImplementation(async (_team: string, _id: string, patch: object) => ({
        ...scaled,
        ...patch,
        updatedAt: '2026-09-05T12:00:00.000Z'
      }));
    const api = client({
      updateTask,
      getTask: vi.fn(async () => ({ task: scaled, attachments: [] }))
    });
    open(api, vi.fn(), scaled);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight', code: 'ArrowRight' });
    // Said out loud, with a way to send it again.
    await screen.findByRole('button', { name: 'Try again' });
    expect(updateTask.mock.calls[0]?.[2]).toEqual({ progressValue: 5, progressMax: 10 });

    const title = document.querySelector('#team-task-title')!;
    fireEvent.change(title, { target: { value: 'Named' } });
    fireEvent.blur(title);
    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(2));
    expect(updateTask.mock.calls[1]?.[2]).toMatchObject({
      title: 'Named',
      progressValue: 5,
      progressMax: 10
    });
  });

  it('keeps every number set before the task was left, when the first write fails behind it', async () => {
    const scaled = task({ progressMax: 10, progressValue: 4 });
    let fail: (error: Error) => void = () => undefined;
    const api = client({
      getTask: vi.fn(async () => ({ task: scaled, attachments: [] })),
      updateTask: vi.fn(() => new Promise<TeamTaskSummary>((_yes, no) => (fail = no)))
    });
    open(api, vi.fn(), scaled);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.change(document.querySelector('#team-task-progress-max')!, {
      target: { value: '100' }
    });
    cleanup();
    await act(async () => fail(new Error('NETWORK_FAILED')));
    expect(unsentTaskEdit(TASK_ID)?.patch).toEqual({ progressValue: 50, progressMax: 100 });
  });

  /** A server that holds a teammate's name at 11:00 and refuses a write made over an older copy. */
  const changedByAPeer = () => {
    let held = task({ title: 'Theirs', updatedAt: '2026-09-05T11:00:00.000Z' });
    const updateTask = vi.fn(async (_team: string, _id: string, patch: Record<string, unknown>) => {
      const { expectedUpdatedAt, ...fields } = patch;
      if (expectedUpdatedAt && expectedUpdatedAt !== held.updatedAt)
        throw new Error('SOURCE_CHANGED');
      const updatedAt = new Date(Date.parse(held.updatedAt) + 60_000).toISOString();
      held = { ...held, ...fields, updatedAt };
      return held;
    });
    return { updateTask, title: () => held.title, read: () => ({ task: held, attachments: [] }) };
  };
  const titleField = () => document.querySelector('#team-task-title') as HTMLInputElement;
  const moveProgress = () =>
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight', code: 'ArrowRight' });

  it("shows a teammate's words that came back with the progress, so the next letter is typed over them", async () => {
    const server = changedByAPeer();
    const api = client({
      updateTask: server.updateTask,
      getTask: vi.fn(async () => ({ task: task({ title: 'Old' }), attachments: [] }))
    });
    open(api, vi.fn(), task({ title: 'Old' }));
    await screen.findByRole('heading', { name: 'Task details' });
    expect(titleField().value).toBe('Old');
    moveProgress();
    await waitFor(() => expect(titleField().value).toBe('Theirs'));
    fireEvent.change(titleField(), { target: { value: 'Theirs!' } });
    fireEvent.blur(titleField());
    await waitFor(() => expect(server.title()).toBe('Theirs!'));
  });

  it("does not let the progress carry typed words over a teammate's", async () => {
    const server = changedByAPeer();
    const api = client({
      updateTask: server.updateTask,
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task({ title: 'Old' }), attachments: [] })
        .mockImplementation(async () => server.read())
    });
    open(api, vi.fn(), task({ title: 'Old' }));
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(titleField(), { target: { value: 'Mine' } });
    moveProgress();
    await waitFor(() => expect(server.updateTask).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.blur(titleField());
    expect(
      await screen.findByRole('heading', { name: 'Somebody else changed this task' })
    ).toBeTruthy();
    expect(server.title()).toBe('Theirs');
    expect(titleField().value).toBe('Mine');
  });

  it("does not call one's own progress somebody else's change", async () => {
    const server = changedByAPeer();
    const api = client({
      updateTask: server.updateTask,
      getTask: vi.fn(async () => server.read())
    });
    open(api, vi.fn(), server.read().task);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(titleField(), { target: { value: 'Mine' } });
    moveProgress();
    await waitFor(() => expect(server.updateTask).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.blur(titleField());
    await waitFor(() => expect(server.title()).toBe('Mine'));
    expect(screen.queryByRole('heading', { name: 'Somebody else changed this task' })).toBeNull();
  });

  /** A server whose copy is `now`, and an editor that opened over `then`. */
  const openOver = async (then: TeamTaskSummary, now: Partial<TeamTaskSummary>) => {
    let held = { ...then, ...now, updatedAt: '2026-09-05T11:00:00.000Z' };
    const lost = { next: false };
    const updateTask = vi.fn(async (_team: string, _id: string, patch: Record<string, unknown>) => {
      const { expectedUpdatedAt, ...fields } = patch;
      if (expectedUpdatedAt && expectedUpdatedAt !== held.updatedAt)
        throw new Error('SOURCE_CHANGED');
      const updatedAt = new Date(Date.parse(held.updatedAt) + 60_000).toISOString();
      held = { ...held, ...fields, updatedAt };
      held.title = held.title.trim();
      if (lost.next) {
        lost.next = false;
        throw new Error('NETWORK_FAILED');
      }
      return held;
    });
    const api = client({
      updateTask,
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: then, attachments: [] })
        .mockImplementation(async () => ({ task: held, attachments: [] }))
    });
    open(api, vi.fn(), then);
    await screen.findByRole('heading', { name: 'Task details' });
    await waitFor(() => expect(api.getTask).toHaveBeenCalledOnce());
    await act(async () => {});
    const rename = (title: string) => {
      const updatedAt = new Date(Date.parse(held.updatedAt) + 60_000).toISOString();
      held = { ...held, title, updatedAt };
    };
    return { updateTask, server: Object.assign(() => held, { rename }), lost };
  };
  const conflict = () => screen.queryByRole('heading', { name: 'Somebody else changed this task' });

  it('asks nothing when somebody else changed another field, and keeps both changes', async () => {
    const { updateTask, server } = await openOver(task({ title: 'Old' }), { note: 'Their brief' });
    fireEvent.change(titleField(), { target: { value: 'Mine' } });
    fireEvent.blur(titleField());
    await waitFor(() => expect(server().title).toBe('Mine'));
    expect(server().note).toBe('Their brief');
    expect(updateTask).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(document.querySelector('#team-task-description')!.textContent).toBe('Their brief')
    );
    expect(conflict()).toBeNull();
  });

  it("does not call one's own write, whose answer was lost, somebody else's change", async () => {
    const then = task({ title: 'Old' });
    const { server, lost } = await openOver(then, {});
    // The version here is older than the server's; the first write settles that.
    fireEvent.change(titleField(), { target: { value: 'First' } });
    fireEvent.blur(titleField());
    await waitFor(() => expect(server().title).toBe('First'));
    await act(async () => {});
    lost.next = true;
    fireEvent.change(titleField(), { target: { value: 'Second' } });
    fireEvent.blur(titleField());
    await waitFor(() => expect(server().title).toBe('Second'));
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    await waitFor(() => expect(server().status).toBe('in_progress'));
    expect(server().title).toBe('Second');
    expect(conflict()).toBeNull();
  });

  it('still asks when what is on the screen, though not in the write, is over a newer name', async () => {
    const { server } = await openOver(task({ title: 'Old' }), { title: 'Theirs' });
    fireEvent.change(titleField(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    await waitFor(() => expect(conflict()).toBeTruthy());
    expect(server()).toMatchObject({ title: 'Theirs', status: 'todo' });
  });

  it('asks when the board brought their words before the refusal was read', async () => {
    const then = task({ title: 'Old', note: 'Brief' });
    const theirs = { ...then, note: 'Theirs', updatedAt: '2026-09-05T11:00:00.000Z' };
    let answer!: () => void;
    const updateTask = vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED'));
    const api = client({
      updateTask,
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: then, attachments: [] })
        .mockImplementation(
          () => new Promise(resolve => (answer = () => resolve({ task: theirs, attachments: [] })))
        )
    });
    const { again } = open(api, vi.fn(), then);
    await screen.findByRole('heading', { name: 'Task details' });
    await act(async () => {});
    // A letter typed and taken back: what is sent is what the task said when it was read.
    const field = document.querySelector<HTMLElement>('#team-task-description')!;
    for (const text of ['Briefs', 'Brief']) {
      field.textContent = text;
      fireEvent.input(field);
    }
    fireEvent.blur(field);
    await waitFor(() => expect(answer).toBeTruthy());
    again(theirs);
    await act(async () => answer());
    await waitFor(() => expect(conflict()).toBeTruthy());
    expect(updateTask).toHaveBeenCalledOnce();
    expect(field.textContent).toBe('Brief');
  });

  it('shows a new name in place of one that differs from the old by a space', async () => {
    const { server } = await openOver(task({ title: 'Report' }), {});
    fireEvent.change(titleField(), { target: { value: 'Report ' } });
    fireEvent.blur(titleField());
    await screen.findByText('Saved');
    expect(titleField().value).toBe('Report ');
    server.rename('Report for June');
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    await waitFor(() => expect(server().status).toBe('in_progress'));
    await waitFor(() => expect(titleField().value).toBe('Report for June'));
    expect(server().title).toBe('Report for June');
    expect(conflict()).toBeNull();
  });

  it('can be closed by a button while the newer version cannot be read', async () => {
    const api = client({
      updateTask: vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED')),
      getTask: vi
        .fn()
        .mockResolvedValueOnce({ task: task(), attachments: [] })
        .mockRejectedValue(new Error('NETWORK_FAILED'))
    });
    const { onClose } = open(api);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(titleField(), { target: { value: 'My draft' } });
    fireEvent.blur(titleField());
    const dialog = await screen.findByRole('dialog', { name: 'Somebody else changed this task' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
    expect(unsentTaskEdit(TASK_ID)?.patch).toEqual({ title: 'My draft' });
  });

  it('gives in a scale still being typed, and asks, when the page is closed', async () => {
    const scaled = task({ progressMax: 10, progressValue: 4 });
    const api = client({
      getTask: vi.fn(async () => ({ task: scaled, attachments: [] })),
      updateTask: vi.fn(() => new Promise(() => undefined))
    });
    open(api, vi.fn(), scaled);
    await screen.findByRole('heading', { name: 'Task details' });
    fireEvent.change(document.querySelector('#team-task-progress-max')!, {
      target: { value: '50' }
    });
    const closing = new Event('beforeunload', { cancelable: true });
    act(() => void window.dispatchEvent(closing));
    expect(api.updateTask).toHaveBeenCalledOnce();
    expect(closing.defaultPrevented).toBe(true);
  });

  it('offers a choice rather than a snap-back when somebody else got there first', async () => {
    const theirs = task({ title: 'What they called it', updatedAt: '2026-09-05T11:00:00.000Z' });
    const api = client({
      updateTask: vi.fn().mockRejectedValue(new Error('SOURCE_CHANGED')),
      getTask: vi.fn(async () => ({ task: theirs, attachments: [] }))
    });
    open(api);
    await screen.findByRole('heading', { name: 'Task details' });

    const title = document.querySelector('#team-task-title') as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'What I called it' } });
    fireEvent.blur(title);

    expect(
      await screen.findByRole('heading', { name: 'Somebody else changed this task' })
    ).toBeTruthy();
    expect(screen.getByText('What they called it')).toBeTruthy();
    // Mine is still in the field while I decide.
    expect((document.querySelector('#team-task-title') as HTMLInputElement).value).toBe(
      'What I called it'
    );
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take their version' })).toBeTruthy();
  });
});
