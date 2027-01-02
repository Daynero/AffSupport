// @vitest-environment jsdom
import React from 'react';
import { cleanup, render as renderRaw, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_ROLE_PERMISSIONS,
  compareTeamTasksByLabel,
  nextTeamTaskLabelColor,
  normalizeTeamTaskLabelName,
  teamTaskLabelKey,
  type TeamTaskLabel,
  type TeamTaskLabelRef,
  type TeamTaskSummary
} from '@video-compressor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskCard } from '../apps/web/src/team/tasks/TaskCard';
import { TaskEditor, type TaskEditorClient } from '../apps/web/src/team/tasks/TaskEditor';
import { TaskSpace, type TaskSpaceClient } from '../apps/web/src/team/tasks/TaskSpace';
import { TaskLabelsSection } from '../apps/web/src/team/labels/TaskLabelsSection';
import type { TaskLabelsClient } from '../apps/web/src/team/labels/useTaskLabels';
import { en } from '../apps/web/src/locales/en';

/**
 * Tags on tasks (018): the dictionary in space settings, the chips on a card,
 * the picker in the editor, and the board's tag filter and tag order — against
 * a stubbed client.
 */

const TEAM_ID = '18000000-0000-4000-8000-000000000020';
const TASK_ID = '18000000-0000-4000-8000-000000000021';
const HOT = '18000000-0000-4000-8000-000000000031';
const UGC = '18000000-0000-4000-8000-000000000032';
const STAMP = '2026-09-06T10:00:00.000Z';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function dictionary(): TeamTaskLabel[] {
  return [
    {
      id: HOT,
      teamId: TEAM_ID,
      scope: 'task',
      name: 'Hot',
      color: 'red',
      taskCount: 2,
      createdAt: STAMP,
      updatedAt: STAMP
    },
    {
      id: UGC,
      teamId: TEAM_ID,
      scope: 'task',
      name: 'UGC',
      color: 'teal',
      taskCount: 0,
      createdAt: STAMP,
      updatedAt: STAMP
    }
  ];
}

function ref(id: string): TeamTaskLabelRef {
  const found = dictionary().find(label => label.id === id)!;
  return { id: found.id, name: found.name, color: found.color };
}

function task(labels: TeamTaskLabelRef[] = [], overrides: Partial<TeamTaskSummary> = {}) {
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
    labels,
    createdBy: '18000000-0000-4000-8000-000000000099',
    createdAt: STAMP,
    updatedAt: STAMP,
    completedAt: null,
    ...overrides
  } satisfies TeamTaskSummary;
}

/** A client whose tag state lives in a closure, so writes round-trip. */
function client(options: { labels?: TeamTaskLabel[]; onTask?: TeamTaskLabelRef[] } = {}) {
  let removed: TeamTaskLabel[] = [];
  let available = options.labels ?? dictionary();
  let onTask = options.onTask ?? [];
  const current = () => task(onTask);
  const listTasks = vi.fn(async () => [current()]);
  return {
    listTasks,
    dictionary: () => available,
    createTask: vi.fn(async () => current()),
    updateTask: vi.fn(async () => current()),
    getTask: vi.fn(async () => ({ task: current(), attachments: [] })),
    detachTaskMaterial: vi.fn().mockResolvedValue(true),
    attachTaskMaterials: vi
      .fn()
      .mockResolvedValue({ attached: [], alreadyAttached: [], rejected: [] }),
    listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMembers: vi.fn().mockResolvedValue([
      {
        membershipId: 'm1',
        userId: 'u-anna',
        displayName: 'Анна',
        email: 'anna@example.test',
        role: 'editor',
        baseRole: 'editor',
        permissionOverrides: {},
        effectivePermissions: DEFAULT_ROLE_PERMISSIONS.editor,
        joinedAt: STAMP
      },
      {
        membershipId: 'm2',
        userId: 'u-bogdan',
        displayName: 'Богдан',
        email: 'bogdan@example.test',
        role: 'viewer',
        baseRole: 'viewer',
        permissionOverrides: {},
        effectivePermissions: DEFAULT_ROLE_PERMISSIONS.viewer,
        joinedAt: STAMP
      }
    ]),
    deleteTask: vi.fn().mockResolvedValue(true),
    listAccounts: vi.fn(async () => []),
    attachTaskAgent: vi.fn(async () => []),
    detachTaskAgent: vi.fn(async () => []),
    addAgentRun: vi.fn(),
    updateAgentRun: vi.fn(),
    deleteAgentRun: vi.fn(),
    listTaskLabels: vi.fn(async () => available),
    createTaskLabel: vi.fn(async ({ name, color }) => {
      const created: TeamTaskLabel = {
        id: `new-${name}`,
        teamId: TEAM_ID,
        scope: 'task',
        name,
        color,
        taskCount: 0,
        createdAt: STAMP,
        updatedAt: STAMP
      };
      available = [...available, created];
      return created;
    }),
    updateTaskLabel: vi.fn(async ({ labelId, name, color }) => {
      available = available.map(label =>
        label.id === labelId ? { ...label, name, color } : label
      );
      return available.find(label => label.id === labelId)!;
    }),
    deleteTaskLabel: vi.fn(async ({ labelId }) => {
      removed = [...available.filter(label => label.id === labelId), ...removed];
      available = available.filter(label => label.id !== labelId);
      return true as const;
    }),
    listRemovedTaskLabels: vi.fn(async () => removed),
    restoreTaskLabel: vi.fn(async ({ labelId }) => {
      available = [...available, ...removed.filter(label => label.id === labelId)];
      removed = removed.filter(label => label.id !== labelId);
      return true as const;
    }),
    eraseTaskLabel: vi.fn(async ({ labelId }) => {
      removed = removed.filter(label => label.id !== labelId);
      return true as const;
    }),
    attachTaskLabel: vi.fn(async ({ labelId }) => {
      if (!onTask.some(label => label.id === labelId)) onTask = [...onTask, ref(labelId)];
      return onTask;
    }),
    detachTaskLabel: vi.fn(async ({ labelId }) => {
      onTask = onTask.filter(label => label.id !== labelId);
      return onTask;
    }),
    issueDownloadGrant: vi.fn(),
    thumbnailUrl: vi.fn()
  } as unknown as TaskSpaceClient &
    TaskEditorClient & { dictionary: () => TeamTaskLabel[]; listTasks: ReturnType<typeof vi.fn> };
}

function wrap(ui: React.ReactElement, role: 'admin' | 'editor' | 'viewer' = 'editor') {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  const team = {
    id: TEAM_ID,
    name: 'Media buyers',
    role,
    permissions: DEFAULT_ROLE_PERMISSIONS[role],
    connectionState: 'connected' as const
  };
  return renderRaw(
    <ToastProvider>
      <TeamProvider initialTeams={[team]} realtime={false}>
        {ui}
      </TeamProvider>
    </ToastProvider>
  );
}

/**
 * 024 moved the tag, assignee and order controls behind one "Filters" trigger
 * (FR-077). Opening it is a step a person takes, so these take it too.
 */
async function openMoreFilters(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Filters/ }));
}

describe('the contract', () => {
  it('normalizes a name and refuses one that is blank or too long', () => {
    expect(normalizeTeamTaskLabelName('  Hot   sale ')).toBe('Hot sale');
    expect(normalizeTeamTaskLabelName('   ')).toBeNull();
    expect(normalizeTeamTaskLabelName('x'.repeat(25))).toBeNull();
  });

  it('offers the colour the space uses least', () => {
    expect(nextTeamTaskLabelColor([])).toBe('purple');
    expect(nextTeamTaskLabelColor([{ color: 'purple' }])).toBe('blue');
  });

  it('orders by first tag and sinks the untagged, whatever their date', () => {
    const tagged = task([ref(UGC)], { id: 'b', createdAt: '2026-09-01T10:00:00.000Z' });
    const untagged = task([], { id: 'c', createdAt: '2026-09-06T10:00:00.000Z' });
    const hot = task([ref(HOT)], { id: 'a', createdAt: '2026-09-02T10:00:00.000Z' });
    expect(teamTaskLabelKey(untagged)).toBeNull();
    expect([untagged, tagged, hot].sort(compareTeamTasksByLabel).map(item => item.id)).toEqual([
      'a',
      'b',
      'c'
    ]);
  });
});

describe('the dictionary in settings', () => {
  it('makes a tag, renames it, and deletes it once the confirmation names the cost', async () => {
    const user = userEvent.setup();
    const api = client();
    wrap(<TaskLabelsSection teamId={TEAM_ID} client={api} />);

    await screen.findByText('Hot');
    // Escape empties the name first; the window around it does not hear that one.
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    await user.type(screen.getByLabelText('Name'), 'Warm');
    outside.mockClear();
    await user.keyboard('{Escape}');
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('');
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outside);
    await user.type(screen.getByLabelText('Name'), 'Cold');
    await user.click(screen.getByRole('radio', { name: 'Blue' }));
    await user.click(screen.getByRole('button', { name: /Add tag/u }));
    await waitFor(() =>
      expect(api.createTaskLabel).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        name: 'Cold',
        color: 'blue',
        scope: 'task'
      })
    );
    // The field empties: a dictionary is written several tags at a time.
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');

    await user.click(screen.getByRole('button', { name: 'Edit the tag: Hot' }));
    // The row's field is named for the row, not just "Name": the create form
    // carries that label already.
    const field = screen.getByRole('textbox', { name: 'Name: Hot' });
    await user.clear(field);
    await user.type(field, 'Warm');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.updateTaskLabel).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        labelId: HOT,
        name: 'Warm',
        color: 'red'
      })
    );

    await user.click(await screen.findByRole('button', { name: 'Delete the tag: Warm' }));
    // The confirmation says what it costs — two tasks lose the tag, and keep
    // everything else. (The row behind it says "2 tasks" too, hence the scope.)
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/2 tasks/u)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Delete the tag' }));
    await waitFor(() =>
      expect(api.deleteTaskLabel).toHaveBeenCalledWith({ teamId: TEAM_ID, labelId: HOT })
    );
  });

  it('keeps a removed tag within reach, and erases it only for who may delete', async () => {
    const user = userEvent.setup();
    const api = client();
    const remove = async () => {
      await user.click(await screen.findByRole('button', { name: 'Delete the tag: Hot' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Delete the tag' }));
    };
    const editor = wrap(<TaskLabelsSection teamId={TEAM_ID} client={api} />);
    await remove();
    await user.click(await screen.findByRole('button', { name: 'Removed tags: 1' }));
    expect(screen.queryByRole('button', { name: 'Delete for good: Hot' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Put back: Hot' }));
    expect(await screen.findByRole('button', { name: 'Delete the tag: Hot' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Removed tags/ })).toBeNull();
    editor.unmount();

    wrap(<TaskLabelsSection teamId={TEAM_ID} client={api} />, 'admin');
    await remove();
    await user.click(await screen.findByRole('button', { name: 'Removed tags: 1' }));
    await user.click(screen.getByRole('button', { name: 'Delete for good: Hot' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete for good' }));
    await waitFor(() =>
      expect((api as unknown as TaskLabelsClient).eraseTaskLabel).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        labelId: HOT
      })
    );
  });

  it('says why a tag did not come back, and drops the row somebody else already took', async () => {
    const user = userEvent.setup();
    const api = client();
    const labels = api as unknown as TaskLabelsClient;
    wrap(<TaskLabelsSection teamId={TEAM_ID} client={api} />);
    await user.click(await screen.findByRole('button', { name: 'Delete the tag: Hot' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete the tag' }));
    await user.click(await screen.findByRole('button', { name: 'Removed tags: 1' }));

    // Another tab erased it for good in the meantime.
    await labels.eraseTaskLabel?.({ teamId: TEAM_ID, labelId: HOT });
    (labels.restoreTaskLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' })
    );
    await user.click(screen.getByRole('button', { name: 'Put back: Hot' }));
    expect(await screen.findByText(en.teamErrorNotFound)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Removed tags/ })).toBeNull());
  });

  it('says a duplicate name in the tags\u2019 own words, not the file copy', async () => {
    const user = userEvent.setup();
    const api = client();
    (api.createTaskLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('NAME_CONFLICT'), { code: 'NAME_CONFLICT' })
    );
    wrap(<TaskLabelsSection teamId={TEAM_ID} client={api} />);

    await screen.findByText('Hot');
    await user.type(screen.getByLabelText('Name'), 'Hot');
    await user.click(screen.getByRole('button', { name: /Add tag/u }));
    expect(await screen.findByText('This space already has a tag by that name.')).toBeTruthy();
    // The panel says the outcome on its title line, and what was typed stays to correct (070).
    expect((await screen.findByText('Could not save')).getAttribute('role')).toBe('alert');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Hot');
  });

  it('shows a viewer the tags and none of the controls', async () => {
    wrap(<TaskLabelsSection teamId={TEAM_ID} client={client()} />, 'viewer');
    await screen.findByText('Hot');
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete the tag/u })).toBeNull();
  });
});

describe('a card', () => {
  it('shows the tags it carries and folds the rest into a "+N"', () => {
    const many: TeamTaskLabelRef[] = [
      { id: '1', name: 'Alpha', color: 'purple' },
      { id: '2', name: 'Beta', color: 'blue' },
      { id: '3', name: 'Gamma', color: 'teal' },
      { id: '4', name: 'Delta', color: 'green' }
    ];
    wrap(<TaskCard task={task(many)} canEdit onOpen={() => {}} onUpdate={vi.fn()} />);
    // Natural order, not the order they arrived in: the fourth to read is the
    // one that folds away.
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Delta')).toBeTruthy();
    expect(screen.queryByText('Gamma')).toBeNull();
    expect(screen.getByLabelText('Gamma')).toBeTruthy();
    expect(screen.getByText('+1')).toBeTruthy();
  });
});

describe('the editor', () => {
  it('hangs a tag the moment it is pressed, and takes it off with the chip’s ×', async () => {
    const user = userEvent.setup();
    const api = client();
    const onLabelsChange = vi.fn();
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task()}
        members={[]}
        canEdit
        client={api}
        labels={dictionary()}
        onClose={() => {}}
        onChanged={() => {}}
        onLabelsChange={onLabelsChange}
      />
    );

    await user.click(await screen.findByRole('button', { name: 'Tag' }));
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Hot/u }));
    await waitFor(() =>
      expect(api.attachTaskLabel).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        labelId: HOT
      })
    );
    expect(onLabelsChange).toHaveBeenCalledWith([ref(HOT)]);
    // The pick closes the list (024).
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(await screen.findByRole('button', { name: 'Take «Hot» off this task' }));
    await waitFor(() =>
      expect(api.detachTaskLabel).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        labelId: HOT
      })
    );
    // Taking one off offers to put it back: the press is one gesture and the
    // tag is not on screen to find again.
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('makes the first tag of an empty space from the task, typing where the tag goes (024)', async () => {
    const user = userEvent.setup();
    const api = client();
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task()}
        members={[]}
        canEdit
        client={api}
        labels={[]}
        onClose={() => {}}
        onChanged={() => {}}
        onLabelsChange={() => {}}
      />
    );

    await user.click(await screen.findByRole('button', { name: 'Tag' }));
    // Focus is in the tag field, not left on the task's title: typing names a tag.
    const field = await screen.findByRole('searchbox', { name: 'Find or create a tag' });
    await waitFor(() => expect(document.activeElement).toBe(field));
    await user.keyboard('Launch');
    expect(await screen.findByRole('button', { name: /Launch/u })).toBeTruthy();
  });

  it('sends a viewer no way to change the tags', async () => {
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task([ref(HOT)])}
        members={[]}
        canEdit={false}
        client={client()}
        labels={dictionary()}
        onClose={() => {}}
        onChanged={() => {}}
      />,
      'viewer'
    );
    expect(await screen.findByText('Hot')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Take «Hot» off/u })).toBeNull();
  });
});

describe('the board', () => {
  it('narrows to the chosen tags and asks the server for them', async () => {
    const user = userEvent.setup();
    const api = client();
    wrap(<TaskSpace teamId={TEAM_ID} client={api} />);

    await openMoreFilters(user);
    await user.click(await screen.findByRole('button', { name: 'Only tasks carrying these tags' }));
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Hot/u }));
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(expect.objectContaining({ labelIds: [HOT] }))
    );
    // The pill says which tag is in force, and offers the way back out.
    expect(screen.getByRole('button', { name: 'Show tasks with any tag' })).toBeTruthy();
  });

  it('puts the sliders away from the view options, and remembers the choice', async () => {
    const user = userEvent.setup();
    const api = client();
    const { unmount } = wrap(<TaskSpace teamId={TEAM_ID} client={api} />);

    await screen.findByRole('article');
    expect(screen.getAllByRole('slider').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.click(await screen.findByRole('switch', { name: 'Slider on cards' }));
    expect(screen.queryAllByRole('slider')).toHaveLength(0);

    // The choice is this browser's, and it survives leaving the section.
    unmount();
    wrap(<TaskSpace teamId={TEAM_ID} client={api} />);
    await screen.findByRole('article');
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
  });

  it.each([{ kind: 'member', userId: 'u-anna' }, { kind: 'unassigned' }])(
    'ignores the retired $kind assignee scope stored by an older board',
    async legacyScope => {
      const user = userEvent.setup();
      const api = client();
      localStorage.setItem(
        `soty.team-view.v1:${TEAM_ID}:tasks.assignee`,
        JSON.stringify(legacyScope)
      );
      const rows = [
        task([], { id: 'anna-task', title: 'Anna task', assigneeId: 'u-anna' }),
        task([], { id: 'bogdan-task', title: 'Bogdan task', assigneeId: 'u-bogdan' }),
        task([], { id: 'unassigned-task', title: 'Unassigned task', assigneeId: null })
      ];
      // A hidden legacy scope would narrow the server response, not merely a
      // caption. Keep all three assignments observable through the real board.
      api.listTasks.mockImplementation(
        async (input: { assigneeId?: string | null; unassigned?: boolean }) =>
          rows.filter(
            row =>
              (!input.assigneeId || row.assigneeId === input.assigneeId) &&
              (!input.unassigned || row.assigneeId === null)
          )
      );
      wrap(<TaskSpace teamId={TEAM_ID} client={api} />);
      await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3));
      for (const row of rows) expect(screen.getByText(row.title)).toBeTruthy();
      await openMoreFilters(user);
      expect(screen.queryByRole('button', { name: 'Only one person’s tasks' })).toBeNull();
      expect(screen.queryByRole('option', { name: 'Nobody yet' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show everyone’s tasks' })).toBeNull();
      expect(api.listTasks).toHaveBeenCalled();
      for (const [input] of api.listTasks.mock.calls) {
        expect(input).not.toHaveProperty('assigneeId');
        expect(input).not.toHaveProperty('unassigned');
      }
      expect(screen.getAllByRole('article')).toHaveLength(3);
    }
  );

  it('asks the server to order by tag when the board is switched to it', async () => {
    const user = userEvent.setup();
    const api = client();
    wrap(<TaskSpace teamId={TEAM_ID} client={api} />);

    await openMoreFilters(user);
    // The order is a segmented control (024): one radio per option.
    await user.click(await screen.findByRole('radio', { name: 'By tag' }));
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(expect.objectContaining({ sort: 'label' }))
    );
  });
});
