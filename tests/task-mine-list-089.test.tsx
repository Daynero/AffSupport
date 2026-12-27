// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type TeamTaskSummary } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskSpace } from '../apps/web/src/team/tasks/TaskSpace';
import { TaskNoteEditor } from '../apps/web/src/team/tasks/TaskNoteEditor';

/**
 * 089, US4/US5 — "Mine" and the person filter, the list view, who made a task, and the brief's
 * counter. The person filter is the server's (`assigneeId` / `unassigned`), remembered per space
 * and per person; the list is the same tasks, the same actions, one line each.
 */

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
      task: TASKS.find(item => item.id === taskId)!,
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

const lastCall = (api: ReturnType<typeof client>) =>
  (api.listTasks.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('whose tasks the board shows', () => {
  it('asks the server for my tasks when "Mine" is pressed, and again for everyone when it is lifted', async () => {
    const user = userEvent.setup();
    const api = client();
    board(api);
    await screen.findByText('Task a');
    expect(lastCall(api).assigneeId).toBeFalsy();

    await user.click(screen.getByRole('button', { name: 'Mine' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBe(ME));
    expect(lastCall(api).unassigned).toBeFalsy();
    expect(screen.getByRole('button', { name: 'Mine' }).getAttribute('aria-pressed')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Mine' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBeFalsy());
  });

  it('remembers the choice through a remount', async () => {
    const user = userEvent.setup();
    const api = client();
    const first = board(api);
    await screen.findByText('Task a');
    await user.click(screen.getByRole('button', { name: 'Mine' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBe(ME));
    first.unmount();

    const again = client();
    board(again);
    await screen.findByText('Task a');
    expect(lastCall(again).assigneeId).toBe(ME);
    expect(screen.getByRole('button', { name: 'Mine' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('is one state in the row and in the Filters panel, and the panel offers a member and "nobody"', async () => {
    const user = userEvent.setup();
    const api = client();
    board(api);
    await screen.findByText('Task a');
    await user.click(screen.getByRole('button', { name: 'Mine' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBe(ME));

    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    const field = await screen.findByRole('button', { name: 'Assignee' });
    expect(within(field).getByText('Mine')).toBeTruthy();

    await user.click(field);
    await user.click(await screen.findByRole('menuitemradio', { name: 'Borys' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBe(BORYS));
    expect(screen.getByRole('button', { name: 'Mine' }).getAttribute('aria-pressed')).toBe('false');

    await user.click(screen.getByRole('button', { name: 'Assignee' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'No assignee' }));
    await waitFor(() => expect(lastCall(api).unassigned).toBe(true));
    expect(lastCall(api).assigneeId).toBeFalsy();

    await user.click(screen.getByRole('button', { name: 'Assignee' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Mine' }));
    await waitFor(() => expect(lastCall(api).assigneeId).toBe(ME));
    expect(screen.getByRole('button', { name: 'Mine', pressed: true })).toBeTruthy();
  });

  it('quietly goes back to everyone when the person chosen is no longer in the space', async () => {
    localStorage.setItem(
      `soty.team-view.v1:${TEAM_ID}:tasks.assignee:${ME}`,
      JSON.stringify('member:89500000-0000-4000-8000-0000000000ff')
    );
    const api = client();
    board(api);
    await screen.findByText('Task a');
    await waitFor(() => expect(lastCall(api).assigneeId).toBeFalsy());
    expect(lastCall(api).unassigned).toBeFalsy();
    expect(
      JSON.parse(localStorage.getItem(`soty.team-view.v1:${TEAM_ID}:tasks.assignee:${ME}`)!)
    ).toBe('all');
  });

  it('says the filter is the reason when it leaves nothing', async () => {
    const user = userEvent.setup();
    const api = client({ listTasks: vi.fn(async () => []) });
    board(api);
    await user.click(await screen.findByRole('button', { name: 'Mine' }));
    expect(await screen.findByText('No tasks match the current filter.')).toBeTruthy();
  });
});

describe('who made a task', () => {
  it('shows author → assignee on a card when they differ, and the assignee alone when they do not', async () => {
    board(client());
    await screen.findByText('Task a');
    const [a, b, c] = screen.getAllByRole('article');
    expect(a!.querySelector('.team-task-author')?.textContent).toBe('Anna');
    expect(a!.querySelector('.team-task-people-arrow')).toBeTruthy();
    expect(within(a!).getByText('Borys')).toBeTruthy();
    // Anna made it and has it.
    expect(b!.querySelector('.team-task-author')).toBeNull();
    expect(within(b!).getByText('Anna')).toBeTruthy();
    // Nobody has it: no line.
    expect(c!.querySelector('.team-task-assignee')).toBeNull();
  });

  it('shows the same on a row of the list', async () => {
    const user = userEvent.setup();
    board(client());
    await screen.findByText('Task a');
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const [a, b] = screen.getAllByRole('article');
    expect(a!.className).toContain('team-task-row');
    expect(a!.querySelector('.team-task-author')?.textContent).toBe('Anna');
    expect(b!.querySelector('.team-task-author')).toBeNull();
  });

  it('puts the author, muted, before the assignee in the open task', async () => {
    const user = userEvent.setup();
    board(client());
    await user.click(await screen.findByText('Task a'));
    const panel = await screen.findByRole('complementary', { name: 'Task details' });
    expect(panel.querySelector('.team-task-editor-author .team-task-author')?.textContent).toBe(
      'Anna'
    );
  });
});

describe('the list view', () => {
  it('is cards until chosen, shows the same tasks as lines, and is remembered', async () => {
    const user = userEvent.setup();
    const api = client();
    const first = board(api);
    await screen.findByText('Task a');
    expect(document.querySelector('.team-task-grid')).toBeTruthy();
    expect(document.querySelector('.team-task-list')).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'List' }));
    expect(document.querySelector('.team-task-list')).toBeTruthy();
    expect(screen.getAllByRole('article').map(row => row.getAttribute('data-task-id'))).toEqual([
      'a',
      'b',
      'c'
    ]);
    first.unmount();

    board(client());
    await screen.findByText('Task a');
    expect(document.querySelector('.team-task-list')).toBeTruthy();
  });

  it('opens the task from a row', async () => {
    const user = userEvent.setup();
    board(client());
    await screen.findByText('Task a');
    await user.click(screen.getByRole('radio', { name: 'List' }));
    await user.click(screen.getByText('Task b'));
    const panel = await screen.findByRole('complementary', { name: 'Task details' });
    // The row that was pressed, beside the list it is in.
    expect(within(panel).getByDisplayValue('Task b')).toBeTruthy();
    expect(document.querySelector('[data-task-id="b"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('sets a status with one press in the row', async () => {
    const user = userEvent.setup();
    const api = client();
    board(api);
    await screen.findByText('Task a');
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const row = screen.getAllByRole('article')[0]!;
    await user.click(within(row).getByRole('button', { name: 'In progress' }));
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        'a',
        expect.objectContaining({ status: 'in_progress' })
      )
    );
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('selects, ranges and bulk-acts as the cards do', async () => {
    const user = userEvent.setup();
    board(client());
    await screen.findByText('Task a');
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const rows = screen.getAllByRole('article');
    await user.click(within(rows[0]!).getByLabelText(/^Select /));
    expect(screen.getByText('Selected: 1')).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();

    await user.keyboard('{Shift>}');
    await user.click(screen.getByText('Task c'));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('Selected: 3')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Do to all' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete task' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Selected: 3')).toBeNull());
  });

  it('keeps the card actions in the row menu, with duplicate among them', async () => {
    const user = userEvent.setup();
    board(client({ copyTasks: vi.fn() }));
    await screen.findByText('Task a');
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const row = screen.getAllByRole('article')[0]!;
    await user.click(within(row).getByRole('button', { name: /^Actions for/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Duplicate task' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Copy a link to the task' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Delete task' })).toBeTruthy();
  });
});

describe("the brief's counter", () => {
  function Field({ initial, max = 100 }: { initial: string; max?: number }) {
    const [value, setValue] = useState(initial);
    return (
      <TaskNoteEditor
        teamId={TEAM_ID}
        label="Description"
        value={value}
        maxLength={max}
        onChange={setValue}
      />
    );
  }
  const counter = () => document.querySelector('.task-note-counter') as HTMLElement;

  it('is silent below nine tenths of the limit and shows the number from there', () => {
    const { rerender } = render(<Field initial={'x'.repeat(89)} />);
    expect(counter().textContent).toBe('');
    expect(counter().getAttribute('aria-live')).toBe('polite');
    cleanup();
    render(<Field initial={'x'.repeat(90)} />);
    expect(counter().textContent).toBe('90 / 100');
    expect(counter().hasAttribute('data-limit')).toBe(false);
    void rerender;
  });

  it('writes the number with the interface language’s thousands separator', () => {
    render(<Field initial={'x'.repeat(9240)} max={10_000} />);
    expect(counter().textContent).toBe('9,240 / 10,000');
  });

  it('goes to the limit state when a paste does not fit, and keeps what fits', () => {
    render(<Field initial={'x'.repeat(95)} />);
    const field = screen.getByRole('textbox', { name: 'Description' });
    field.focus();
    fireEvent.paste(field, { clipboardData: { getData: () => 'y'.repeat(30) } });
    expect(counter().textContent).toBe('100 / 100');
    expect(counter().hasAttribute('data-limit')).toBe(true);
    expect(field.textContent).toHaveLength(100);
  });
});
