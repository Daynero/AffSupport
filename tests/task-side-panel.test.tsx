// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type TeamTaskSummary } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskSpace } from '../apps/web/src/team/tasks/TaskSpace';
import { unsentEditIsStale } from '../apps/web/src/team/tasks/unsentTaskEdits';
import {
  dropUnsentTaskEdit,
  keepUnsentTaskEdit,
  type UnsentTaskEdit
} from '../apps/web/src/team/tasks/unsentTaskEdits';

/** A task opened beside the board instead of over it (`VITE_SIDE_PANEL`). */

vi.mock('../apps/web/src/auth/AuthContext', async original => ({
  ...(await original<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => ({ user: { id: '89500000-0000-4000-8000-0000000000a1' } })
}));

const TEAM_ID = '89500000-0000-4000-8000-000000000010';
const ME = '89500000-0000-4000-8000-0000000000a1';
const ANNA = '89500000-0000-4000-8000-0000000000a2';
const BORYS = '89500000-0000-4000-8000-0000000000a3';
const STAMP = '2026-12-05T10:00:00.000Z';

function task(id: string, over: Partial<TeamTaskSummary> = {}): TeamTaskSummary {
  return {
    id,
    teamId: TEAM_ID,
    title: `Task ${id}`,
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
    createdBy: ANNA,
    createdAt: STAMP,
    updatedAt: STAMP,
    completedAt: null,
    ...over
  };
}

const TASKS = [
  task('a', { assigneeId: BORYS, assigneeLabelSnapshot: 'Borys' }),
  task('b', { assigneeId: ANNA, assigneeLabelSnapshot: 'Anna' }),
  task('c')
];

function client(over: Record<string, unknown> = {}) {
  return {
    listTasks: vi.fn(async () => TASKS),
    createTask: vi.fn(async () => TASKS[0]!),
    updateTask: vi.fn(async (_team: string, id: string, patch: Record<string, unknown>) => ({
      ...TASKS.find(item => item.id === id)!,
      ...patch
    })),
    getTask: vi.fn(async ({ taskId }: { taskId: string }) => ({
      task: TASKS.find(item => item.id === taskId) ?? task(taskId, { title: 'New task' }),
      attachments: []
    })),
    deleteTask: vi.fn().mockResolvedValue(true),
    detachTaskMaterial: vi.fn().mockResolvedValue(true),
    attachTaskMaterials: vi
      .fn()
      .mockResolvedValue({ attached: [], alreadyAttached: [], rejected: [] }),
    attachTaskLabel: vi.fn().mockResolvedValue([]),
    detachTaskLabel: vi.fn().mockResolvedValue([]),
    listTaskLabels: vi.fn().mockResolvedValue([]),
    listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMaterials: vi.fn().mockResolvedValue([]),
    listMembers: vi.fn().mockResolvedValue([
      { userId: ME, displayName: 'Me' },
      { userId: ANNA, displayName: 'Anna' },
      { userId: BORYS, displayName: 'Borys' }
    ]),
    listAccounts: vi.fn().mockResolvedValue([]),
    issueDownloadGrant: vi.fn(),
    thumbnailUrl: vi.fn(),
    ...over
  };
}

function Board({ api }: { api: ReturnType<typeof client> }) {
  return (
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
        <TaskSpace teamId={TEAM_ID} client={api as never} />
      </TeamProvider>
    </ToastProvider>
  );
}

function board(api: ReturnType<typeof client>) {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  return render(<Board api={api} />);
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  vi.stubEnv('VITE_SIDE_PANEL', 'true');
  // jsdom lays nothing out; the panel asks whether it is on the screen.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  // Words the server never took are held outside the board, and would open in the next test. They
  // are held for the person signed in, who is gone once the board is.
  dropUnsentTaskEdit('a');
  dropUnsentTaskEdit('c');
  cleanup();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const card = (id: string) => screen.getByRole('article', { name: new RegExp(`Task ${id}`) });
const title = () => document.querySelector<HTMLInputElement>('#team-task-title')?.value;

it('opens in the panel, with no window over the board, and another card changes what is in it', async () => {
  board(client());
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(card('a').getAttribute('aria-current')).toBe('true');
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(card('a').hasAttribute('aria-current')).toBe(false);
});

it('writes what was typed when another card is pressed before the pause is over', async () => {
  const api = client();
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Renamed' } });
  expect(api.updateTask).not.toHaveBeenCalled();
  fireEvent.click(card('b'));
  await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
  const call = JSON.stringify(api.updateTask.mock.calls[0]);
  expect(call).toContain('Renamed');
  expect(call).toContain('"a"');
  expect(title()).toBe('Task b');
});

it('says so when the last words did not get there', async () => {
  const updateTask = vi.fn().mockRejectedValue(new Error('offline'));
  board(client({ updateTask }));
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Renamed' } });
  fireEvent.click(card('b'));
  expect(await screen.findByText('Changes to “Renamed” were not saved.')).toBeTruthy();
});

it('shows the next task from its start, however far the last one was scrolled', async () => {
  board(client());
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  const body = document.querySelector<HTMLElement>('.ui-side-panel-body')!;
  body.scrollTop = 300;
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(body.scrollTop).toBe(0);
});

it('gives back what was typed when a task whose write failed is opened again', async () => {
  const updateTask = vi.fn().mockRejectedValue(new Error('offline'));
  const api = client({ updateTask });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Renamed' } });
  fireEvent.click(card('b'));
  expect(await screen.findByText('Changes to “Renamed” were not saved.')).toBeTruthy();
  updateTask.mockClear();
  updateTask.mockImplementation(async (_team, id, patch) => ({ ...task(id), ...patch }));
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await waitFor(() => expect(title()).toBe('Renamed'));
  await waitFor(() => expect(updateTask).toHaveBeenCalledOnce());
  expect(updateTask.mock.calls[0]).toMatchObject([TEAM_ID, 'a', { title: 'Renamed' }]);
  // Taken by the server this time: nothing is held, and the next visit sends nothing.
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(updateTask).toHaveBeenCalledOnce();
});

it('keeps what was typed when the task is left with two versions side by side', async () => {
  const updateTask = vi.fn().mockRejectedValue({ code: 'SOURCE_CHANGED' });
  const api = client({ updateTask });
  board(api);
  await screen.findByText('Task c');
  fireEvent.click(card('c'));
  await waitFor(() => expect(title()).toBe('Task c'));
  await waitFor(() => expect(api.getTask).toHaveBeenCalled());
  api.getTask.mockResolvedValue({
    task: task('c', { title: 'Theirs', updatedAt: '2026-12-05T11:00:00.000Z' }),
    attachments: []
  });
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Mine' } });
  fireEvent.blur(document.querySelector('#team-task-title')!);
  expect(await screen.findByRole('button', { name: /mine/i })).toBeTruthy();
  fireEvent.click(card('b'));
  expect(await screen.findByText('Changes to “Mine” were not saved.')).toBeTruthy();
  // Left, not decided: nothing went over the other person's version.
  expect(updateTask).toHaveBeenCalledOnce();
});

it('asks about words an earlier build kept over a task it no longer knew', async () => {
  const theirs = task('a', { title: 'Theirs', updatedAt: '2026-12-05T11:00:00.000Z' });
  const updateTask = vi.fn().mockRejectedValue({ code: 'SOURCE_CHANGED' });
  const api = client({
    updateTask,
    listTasks: vi.fn(async () => [theirs, task('b')]),
    getTask: vi.fn(async () => ({ task: theirs, attachments: [] }))
  });
  board(api);
  await screen.findByText('Theirs');
  const old = { base: { ...theirs, updatedAt: task('a').updatedAt }, patch: { title: 'Mine' } };
  keepUnsentTaskEdit({ ...old, behind: true } as UnsentTaskEdit);
  fireEvent.click(screen.getByRole('article', { name: /Theirs/u }));
  expect(await screen.findByRole('button', { name: 'Keep mine' })).toBeTruthy();
  // Refused by the server, and not sent again over the newer task without an answer.
  expect(updateTask).toHaveBeenCalledOnce();
  expect(updateTask.mock.calls[0]?.[2]).toMatchObject({ expectedUpdatedAt: old.base.updatedAt });
});

it('does not put restored text over what somebody else wrote since', () => {
  const base = task('a');
  const edit = { base, patch: { title: 'Mine' } };
  expect(unsentEditIsStale(edit, base)).toBe(false);
  expect(unsentEditIsStale(edit, { ...base, status: 'done' })).toBe(false);
  expect(unsentEditIsStale(edit, { ...base, title: 'Mine' })).toBe(false);
  expect(unsentEditIsStale(edit, { ...base, title: 'Theirs' })).toBe(true);
});

it('keeps the order when a task is left with one write on its way and more typed', async () => {
  const versions: unknown[] = [];
  const held: Array<() => void> = [];
  const updateTask = vi.fn(
    (_team: string, id: string, patch: { title?: string; expectedUpdatedAt?: string }) => {
      versions.push([patch.title, patch.expectedUpdatedAt]);
      return new Promise(resolve =>
        held.push(() => resolve(task(id, { title: patch.title, updatedAt: `v${versions.length}` })))
      );
    }
  );
  board(client({ updateTask }));
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  const field = document.querySelector('#team-task-title')!;
  fireEvent.change(field, { target: { value: 'One' } });
  await waitFor(() => expect(updateTask).toHaveBeenCalledOnce(), { timeout: 2000 });
  fireEvent.change(field, { target: { value: 'Two' } });
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(updateTask).toHaveBeenCalledOnce();
  held[0]!();
  await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(2));
  expect(versions[1]).toEqual(['Two', 'v1']);
  held[1]!();
});

it('says so when a write already on its way fails after the task was left', async () => {
  let fail: (error: Error) => void = () => undefined;
  const updateTask = vi.fn(() => new Promise((_, reject) => (fail = reject)));
  board(client({ updateTask }));
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Renamed' } });
  await waitFor(() => expect(updateTask).toHaveBeenCalledOnce(), { timeout: 2000 });
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  fail(new Error('offline'));
  expect(await screen.findByText('Changes to “Renamed” were not saved.')).toBeTruthy();
});

it('closes on Escape and gives the focus back to the card', async () => {
  board(client());
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.keyDown(document.body, { key: 'Escape' });
  await waitFor(() => expect(title()).toBeUndefined());
  expect(document.activeElement).toBe(card('a'));
});

it('takes an empty draft away when another card is pressed', async () => {
  const api = client({ createTask: vi.fn(async () => task('new', { title: 'New task' })) });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  await waitFor(() => expect(api.deleteTask).toHaveBeenCalledOnce());
  expect(JSON.stringify(api.deleteTask.mock.calls[0])).toContain('"new"');
});

it('keeps a new task the board does not list, when somebody else has filled it since', async () => {
  const api = client({
    createTask: vi.fn(async () => task('new', { title: 'New task' })),
    getTask: vi.fn(async ({ taskId }: { taskId: string }) => ({
      task: task(taskId, { title: 'New task', note: taskId === 'new' ? 'Filled elsewhere' : null }),
      attachments: []
    }))
  });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  // The board is read again without it, the way a filter leaves it out.
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(screen.queryByRole('article', { name: /New task/ })).toBeNull());
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).not.toBe('New task'));
  await act(async () => {});
  expect(api.deleteTask).not.toHaveBeenCalled();
});

it('keeps a new task that was named and left before the name was saved', async () => {
  let save!: (value: TeamTaskSummary) => void;
  const api = client({
    createTask: vi.fn(async () => task('new', { title: 'New task' })),
    updateTask: vi.fn(() => new Promise(resolve => (save = resolve)))
  });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Named' } });
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(api.updateTask).toHaveBeenCalledOnce();
  expect(api.deleteTask).not.toHaveBeenCalled();
  // Until the name is saved the page asks before it unloads, in the next test as well.
  await act(async () => save(task('new', { title: 'Named' })));
});

it('keeps a new task that was changed from its card on the board, not in the panel', async () => {
  const api = client({
    createTask: vi.fn(async () => task('new', { title: 'New task' })),
    updateTask: vi.fn(() => new Promise(() => undefined))
  });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  const made = screen.getByRole('article', { name: /New task/ });
  fireEvent.click(within(made).getByRole('button', { name: 'In progress' }));
  await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(api.deleteTask).not.toHaveBeenCalled();
});

it('keeps a new task that was left while its first file was on the way', async () => {
  let done!: (value: { materialId: string }) => void;
  const uploadFile = vi.fn(() => new Promise(resolve => (done = resolve)));
  const api = client({
    createTask: vi.fn(async () => task('new', { title: 'New task' })),
    ensureTaskDropFolder: vi.fn(async () => ({ materialId: 'drop', name: 'Task attachments' })),
    uploadFile
  });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
  fireEvent.drop(document.querySelector('.team-task-attachments-heading')!, {
    dataTransfer: { types: ['Files'], files: [file], items: [] }
  });
  await waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(api.deleteTask).not.toHaveBeenCalled();
  // Until the file is in the page asks before it unloads, in the next test as well.
  await act(async () => done({ materialId: 'clip' }));
});

it('takes the first empty draft away when another new task is made', async () => {
  let made = 0;
  const api = client({
    createTask: vi.fn(async () => task(`new${++made}`)),
    getTask: vi.fn(async ({ taskId }: { taskId: string }) => ({
      task: task(taskId),
      attachments: []
    }))
  });
  board(api);
  await screen.findByText('Task a');
  // Found once: a search by role through the open editor takes jsdom seconds.
  const add = screen.getByRole('button', { name: 'Add' });
  fireEvent.click(add);
  await waitFor(() => expect(title()).toBe('Task new1'));
  fireEvent.click(add);
  await waitFor(() => expect(title()).toBe('Task new2'));
  await waitFor(() => expect(api.deleteTask).toHaveBeenCalledOnce());
  expect(JSON.stringify(api.deleteTask.mock.calls[0])).toContain('"new1"');
}, 15_000);

it('keeps a new task the board still shows empty, when somebody else has filled it since', async () => {
  const api = client({ createTask: vi.fn(async () => task('new', { title: 'New task' })) });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  await waitFor(() => expect(api.getTask).toHaveBeenCalled());
  await act(async () => {});
  api.getTask.mockImplementation(async ({ taskId }: { taskId: string }) => ({
    task: task(taskId, { title: 'New task', note: 'Filled elsewhere' }),
    attachments: []
  }));
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).not.toBe('New task'));
  await act(async () => {});
  expect(api.deleteTask).not.toHaveBeenCalled();
});

it('keeps a new task whose first tag is still being made when it is left', async () => {
  const createTaskLabel = vi.fn(() => new Promise(() => undefined));
  const api = client({
    createTask: vi.fn(async () => task('new', { title: 'New task' })),
    createTaskLabel
  });
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(title()).toBe('New task'));
  fireEvent.click(await screen.findByRole('button', { name: 'Tag' }));
  const field = await screen.findByRole('searchbox', { name: 'Find or create a tag' });
  fireEvent.change(field, { target: { value: 'Urgent' } });
  fireEvent.click(await screen.findByRole('button', { name: /Urgent/u }));
  await waitFor(() => expect(createTaskLabel).toHaveBeenCalledOnce());
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  await act(async () => {});
  expect(api.deleteTask).not.toHaveBeenCalled();
});

it('gives the words back when the task they were lost from is open again already', async () => {
  let fail!: (cause: Error) => void;
  const updateTask = vi.fn(
    (_team: string, _id: string, _patch: Record<string, unknown>) =>
      new Promise<TeamTaskSummary>((_yes, no) => (fail = no))
  );
  board(client({ updateTask }));
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  fireEvent.change(document.querySelector('#team-task-title')!, { target: { value: 'Renamed' } });
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  await act(async () => fail(new Error('offline')));
  updateTask.mockImplementation(async (_team, id, patch) => ({ ...task(id), ...patch }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await waitFor(() => expect(title()).toBe('Renamed'));
  await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(2));
  expect(updateTask.mock.calls[1]).toMatchObject([TEAM_ID, 'a', { title: 'Renamed' }]);
});

it('asks before the page unloads until a dropped file is in, whichever task is open', async () => {
  let done!: (value: { materialId: string }) => void;
  const uploadFile = vi.fn(() => new Promise(resolve => (done = resolve)));
  const api = client({
    ensureTaskDropFolder: vi.fn(async () => ({ materialId: 'drop', name: 'Task attachments' })),
    uploadFile
  });
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  board(api);
  await screen.findByText('Task a');
  fireEvent.click(card('a'));
  await waitFor(() => expect(title()).toBe('Task a'));
  expect(unload()).toBe(false);
  fireEvent.drop(document.querySelector('.team-task-attachments-heading')!, {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })],
      items: []
    }
  });
  await waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
  fireEvent.click(card('b'));
  await waitFor(() => expect(title()).toBe('Task b'));
  expect(unload()).toBe(true);
  await act(async () => done({ materialId: 'clip' }));
  await waitFor(() => expect(unload()).toBe(false));
});
