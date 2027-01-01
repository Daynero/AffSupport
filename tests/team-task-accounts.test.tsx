// @vitest-environment jsdom
import React from 'react';
import { cleanup, render as renderRaw, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_ROLE_PERMISSIONS,
  type TeamAccountSummary,
  type TeamTaskAgentTag,
  type TeamTaskAttachmentSummary,
  type TeamTaskSummary
} from '@video-compressor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TaskCard } from '../apps/web/src/team/tasks/TaskCard';
import { TaskEditor, type TaskEditorClient } from '../apps/web/src/team/tasks/TaskEditor';
import { TaskSpace, type TaskSpaceClient } from '../apps/web/src/team/tasks/TaskSpace';
import { TaskAgentTagList } from '../apps/web/src/team/tasks/TaskAgentTags';
import { translate, type TranslationKey } from '../apps/web/src/i18n';
import { agentCountKey } from '../apps/web/src/team/accounts/plural';

const t = (key: TranslationKey, values?: Record<string, string | number>) =>
  translate('en', key, values);

/**
 * Accounts inside tasks (017, part 2): the tag row on a card, the picker and
 * the chip panel in the editor, the account scope of the list, against a
 * stubbed client.
 */

const TEAM_ID = '17000000-0000-4000-8000-000000000020';
const TASK_ID = '17000000-0000-4000-8000-000000000021';
const V31 = '17000000-0000-4000-8000-000000000031';
const V3 = '17000000-0000-4000-8000-000000000003';
const A434 = '17000000-0000-4000-8000-000000000434';
const A401 = '17000000-0000-4000-8000-000000000401';
const A211 = '17000000-0000-4000-8000-000000000211';
const STAMP = '2026-09-05T10:00:00.000Z';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function agent(id: string, accountId: string, agentId: string, note: string | null) {
  return {
    id,
    accountId,
    teamId: TEAM_ID,
    agentId,
    runs: note === null ? [] : [{ id: `${id}-run1`, note, marker: null, createdAt: STAMP }],
    labels: [],
    balance: null,
    topup: null,
    taskCount: 0,
    createdAt: STAMP,
    updatedAt: STAMP
  };
}

function accounts(): TeamAccountSummary[] {
  return [
    {
      id: V31,
      teamId: TEAM_ID,
      name: 'v31',
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: [
        agent(A434, V31, '1000098765434', 'Pro Caps | TR 02/09'),
        agent(A401, V31, '1000098765401', null)
      ]
    },
    {
      id: V3,
      teamId: TEAM_ID,
      name: 'v3',
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: [agent(A211, V3, '1000011122211', null)]
    }
  ];
}

function tagFor(agentRowId: string): TeamTaskAgentTag {
  for (const account of accounts()) {
    const found = account.agents.find(item => item.id === agentRowId);
    if (found) {
      return {
        id: `link-${agentRowId.slice(-3)}`,
        agentRowId,
        accountId: account.id,
        accountName: account.name,
        agentId: found.agentId,
        runs: found.runs
      };
    }
  }
  throw new Error(`no agent ${agentRowId}`);
}

function task(agents: TeamTaskAgentTag[] = []): TeamTaskSummary {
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
    agents,
    labels: [],
    createdBy: '17000000-0000-4000-8000-000000000099',
    createdAt: STAMP,
    updatedAt: STAMP,
    completedAt: null
  };
}

/** A client whose tag state lives in a closure, so attach/detach round-trip. */
function client(
  initial: TeamTaskAgentTag[] = []
): TaskSpaceClient & { tags: () => TeamTaskAgentTag[] } {
  let tags = initial;
  const current = () => task(tags);
  return {
    tags: () => tags,
    listTasks: vi.fn(async () => [current()]),
    createTask: vi.fn(async () => current()),
    updateTask: vi.fn(async () => current()),
    getTask: vi.fn(async () => ({ task: current(), attachments: [] })),
    detachTaskMaterial: vi.fn().mockResolvedValue(true),
    attachTaskMaterials: vi
      .fn()
      .mockResolvedValue({ attached: [], alreadyAttached: [], rejected: [] }),
    listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listMembers: vi.fn().mockResolvedValue([]),
    deleteTask: vi.fn().mockResolvedValue(true),
    listAccounts: vi.fn(async () => accounts()),
    attachTaskAgent: vi.fn(async ({ agentRowId }) => {
      if (!tags.some(tag => tag.agentRowId === agentRowId)) tags = [...tags, tagFor(agentRowId)];
      return tags;
    }),
    detachTaskAgent: vi.fn(async ({ agentRowId }) => {
      tags = tags.filter(tag => tag.agentRowId !== agentRowId);
      return tags;
    }),
    // Runs live in the closure, so add / edit / delete round-trip through the tags.
    addAgentRun: vi.fn(async ({ agentRowId, note }) => {
      const tag = tags.find(item => item.agentRowId === agentRowId)!;
      const runs = [
        ...tag.runs,
        { id: `${agentRowId}-run${tag.runs.length + 1}`, note, marker: null, createdAt: STAMP }
      ];
      tags = tags.map(item => (item.agentRowId === agentRowId ? { ...item, runs } : item));
      return { ...agent(agentRowId, tag.accountId, tag.agentId, null), runs };
    }),
    updateAgentRun: vi.fn(async ({ runId, note }) => {
      const tag = tags.find(item => item.runs.some(run => run.id === runId))!;
      const runs = tag.runs.map(run => (run.id === runId ? { ...run, note } : run));
      tags = tags.map(item => (item.id === tag.id ? { ...item, runs } : item));
      return { ...agent(tag.agentRowId, tag.accountId, tag.agentId, null), runs };
    }),
    deleteAgentRun: vi.fn(async ({ runId }) => {
      const tag = tags.find(item => item.runs.some(run => run.id === runId))!;
      const runs = tag.runs.filter(run => run.id !== runId);
      tags = tags.map(item => (item.id === tag.id ? { ...item, runs } : item));
      return { ...agent(tag.agentRowId, tag.accountId, tag.agentId, null), runs };
    }),
    // Attachment tiles reach for these only when a tile is rendered; none is here.
    issueDownloadGrant: vi.fn(),
    thumbnailUrl: vi.fn()
  } as unknown as TaskSpaceClient & { tags: () => TeamTaskAgentTag[] };
}

function wrap(ui: React.ReactElement, role: 'editor' | 'viewer' = 'editor') {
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
 * 024 put the board's filters behind two surfaces: the quick ranges are
 * presets inside the calendar, and account, assignee, tag and sort sit behind
 * one "Filters" trigger. Opening them is a real step a person takes, so the
 * tests take it too rather than reaching past the chrome.
 */
async function openQuickRanges(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Open calendar' }));
}

async function openMoreFilters(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Filters/ }));
}

describe('a card', () => {
  it('duplicates from the compact shortcut without opening the task and hides it for viewers', async () => {
    const onOpen = vi.fn();
    const onDuplicate = vi.fn();
    const user = userEvent.setup();
    const { rerender } = wrap(
      <TaskCard
        task={task()}
        canEdit
        onOpen={onOpen}
        onUpdate={vi.fn()}
        onDuplicate={onDuplicate}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Duplicate task' }));
    expect(onDuplicate).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
    rerender(
      <TaskCard
        task={task()}
        canEdit={false}
        onOpen={onOpen}
        onUpdate={vi.fn()}
        onDuplicate={onDuplicate}
      />
    );
    expect(screen.queryByRole('button', { name: 'Duplicate task' })).toBeNull();
  });

  it('folds a long brief behind "More" and unfolds it in place without opening the task', async () => {
    // jsdom has no layout: stand in for a clamped paragraph by hand.
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(150);
    const onOpen = vi.fn();
    const user = userEvent.setup();
    const long = {
      ...task(),
      note: Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n')
    };
    wrap(<TaskCard task={long} canEdit onOpen={onOpen} onUpdate={vi.fn()} />);

    const more = await screen.findByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(screen.getByRole('button', { name: 'Less' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('article').classList.contains('is-expanded')).toBe(true);
    // The fold is the card's own control: pressing it did not open the editor.
    expect(onOpen).not.toHaveBeenCalled();
    scroll.mockRestore();
    client.mockRestore();
  });

  it('folds the accounts past the second into a "+N" chip that names the rest', () => {
    wrap(
      <TaskCard
        task={task([tagFor(A434), tagFor(A401), tagFor(A211)])}
        canEdit
        onOpen={() => {}}
        onUpdate={vi.fn()}
      />
    );
    const row = screen.getByLabelText('Ad accounts');
    expect(row.querySelectorAll('.team-task-agent-chip:not(.is-more)')).toHaveLength(2);
    expect(row.querySelector('.is-more')?.textContent).toBe('+1');
    expect(row.querySelector('.is-more')?.getAttribute('aria-label')).toBe('v31-434');
  });

  it('shows the tags with the agent state, and nothing when there are none', () => {
    const tagged = task([tagFor(A434), tagFor(A401)]);
    const { unmount } = wrap(
      <TaskCard task={tagged} canEdit onOpen={() => {}} onUpdate={vi.fn()} />
    );
    const row = screen.getByLabelText('Ad accounts');
    expect(row.textContent).toBe('v31-401v31-434');
    // Natural order: …401 before …434; the free one is marked, the busy one names its run.
    const chips = row.querySelectorAll('.team-task-agent-chip');
    // Each chip is the way to its agent's row in Accounts (070, T048).
    expect(chips[0]?.tagName).toBe('A');
    expect(chips[0]?.getAttribute('href')).toMatch(/\/accounts\?agent=/u);
    expect(chips[0]?.classList.contains('is-free')).toBe(true);
    expect(chips[1]?.classList.contains('is-free')).toBe(false);
    // The tooltip spells out what the chip abbreviates: account, full id, runs.
    expect(chips[1]?.getAttribute('title')).toBe(
      'Account: v31\nID: 1000098765434\nNote: Pro Caps | TR 02/09\nBusy'
    );
    unmount();

    wrap(<TaskCard task={task()} canEdit onOpen={() => {}} onUpdate={vi.fn()} />);
    expect(screen.queryByLabelText('Ad accounts')).toBeNull();
  });
});

describe('a chip on a card', () => {
  // 070, T048: the chip is the way to the agent's row in Accounts, not a press on the card.
  it('leads to the agent in Accounts without opening the task', async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    wrap(<TaskCard task={task([tagFor(A434)])} canEdit onOpen={onOpen} onUpdate={vi.fn()} />);
    await user.click(screen.getByRole('link', { name: 'v31-434 — open in Accounts' }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(location.pathname).toContain('/accounts');
    expect(new URLSearchParams(location.search).get('agent')).toBe(A434);
    history.replaceState(null, '', '/');
  });

  it('is only a label where no space is open to lead into', () => {
    renderRaw(<TaskAgentTagList tags={[tagFor(A434)]} />);
    const chip = document.querySelector('.team-task-agent-chip')!;
    expect(chip.tagName).toBe('SPAN');
    expect(chip.textContent).toBe('v31-434');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says when the agent is held by launches, and reads an unconfirmed state as busy', () => {
    const unknown: TeamTaskAgentTag = {
      ...tagFor(A401),
      availability: { status: 'unknown', assignmentCount: 0, legacyCount: 0 }
    };
    const assigned: TeamTaskAgentTag = {
      ...tagFor(A211),
      availability: { status: 'busy', assignmentCount: 2, legacyCount: 0 }
    };
    renderRaw(<TaskAgentTagList tags={[unknown, assigned]} />);
    expect(screen.getByText('v31-401').getAttribute('title')).toBe(
      'Account: v31\nID: 1000098765401\nBusy'
    );
    expect(screen.getByText('v3-211').getAttribute('title')).toBe(
      'Account: v3\nID: 1000011122211\nBusy\nCurrent launch assignments: 2'
    );
  });
});

describe('the editor', () => {
  function openEditor(api: TaskEditorClient, tags: TeamTaskAgentTag[] = []) {
    const onTagsChange = vi.fn();
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task(tags)}
        members={[]}
        canEdit
        client={api}
        onClose={() => {}}
        onChanged={() => {}}
        onTagsChange={onTagsChange}
      />
    );
    return onTagsChange;
  }

  it('tags a task through the picker: account, then agents, one press', async () => {
    const api = client();
    const user = userEvent.setup();
    const onTagsChange = openEditor(api);
    // Nothing is written when nothing is chosen: the button beside the empty
    // row says both that it is empty and what to do about it.
    expect(screen.queryByText('No ad account chosen yet')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Ad account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ad account' });
    // Step one: the accounts with what is inside them.
    // By the name element, not a text prefix: "v3" + "1 agent" also reads "v31…".
    const v31Row = within(dialog).getByText('v31', { selector: 'strong' }).closest('button')!;
    expect(v31Row.textContent).toContain('2 ad accounts');
    expect(v31Row.textContent).toContain('1 free');
    await user.click(v31Row);

    // Step two: the agents, free ones marked; "Free" narrows to them.
    expect(within(dialog).getByText('v31-434')).toBeTruthy();
    expect(within(dialog).getByText('v31-401')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: 'Free' }));
    expect(within(dialog).queryByText('v31-434')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /v31-401/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Only tag (1)' }));

    await waitFor(() =>
      expect(api.attachTaskAgent).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        agentRowId: A401
      })
    );
    await waitFor(() => expect(onTagsChange).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: /^v31-401/ })).toBeTruthy();
  });

  it('tags and writes the run in one press, and leaves plain tagging alongside', async () => {
    const api = client();
    const user = userEvent.setup();
    openEditor(api);

    await user.click(screen.getByRole('button', { name: 'Ad account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ad account' });
    await user.click(within(dialog).getByText('v31', { selector: 'strong' }).closest('button')!);
    await user.click(within(dialog).getByRole('button', { name: /v31-401/ }));
    // The old way out is still there for an edit or a re-cut, which launched nothing.
    expect(within(dialog).getByRole('button', { name: 'Only tag (1)' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Launch on it (1)' }));

    await waitFor(() =>
      expect(api.attachTaskAgent).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        agentRowId: A401
      })
    );
    // The run carries the task's own title, the same note the field prefills with.
    await waitFor(() =>
      expect(api.addAgentRun).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        agentRowId: A401,
        note: 'Pro Caps | TR 05/09'
      })
    );
  });

  it('adds a run prefilled with the task title, from the chip', async () => {
    const api = client([tagFor(A401)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A401)]);

    await user.click(screen.getByRole('button', { name: /^v31-401/ }));
    expect(screen.getByText('This ad account is free.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add a run' }));
    const field = screen.getByRole('textbox', { name: 'Run to write onto the ad account' });
    // Prefilled with the task's title: that is usually what launched.
    expect((field as HTMLInputElement).value).toBe('Pro Caps | TR 05/09');
    expect(document.activeElement).toBe(field);
    await user.keyboard('{Enter}');

    await waitFor(() =>
      expect(api.addAgentRun).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        agentRowId: A401,
        note: 'Pro Caps | TR 05/09'
      })
    );
    await waitFor(() => expect(screen.getByText('Notes:')).toBeTruthy());
    expect(screen.getByText('Run written onto v31-401')).toBeTruthy();
    // The chip's dot follows: no longer free.
    expect(screen.getByRole('button', { name: /^v31-401/ }).classList.contains('is-free')).toBe(
      false
    );
    // Focus goes back to the plus that opened the field.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a run' }))
    );
  });

  it('lists several runs, edits one with the pencil, deletes one with the bin (undo)', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434)]);
    await user.click(screen.getByRole('button', { name: /^v31-434/ }));
    const panel = screen.getByRole('region', { name: 'v31-434' });
    expect(within(panel).getByText('Pro Caps | TR 02/09')).toBeTruthy();

    await user.click(within(panel).getByRole('button', { name: 'Add a run' }));
    const field = screen.getByRole('textbox', { name: 'Run to write onto the ad account' });
    await user.clear(field);
    await user.type(field, 'Keto | PL 06/09{Enter}');
    await waitFor(() => expect(within(panel).getByText('Keto | PL 06/09')).toBeTruthy());
    expect(within(panel).getByText('Pro Caps | TR 02/09')).toBeTruthy();

    await user.click(
      within(panel).getByRole('button', { name: 'Edit the note: Pro Caps | TR 02/09' })
    );
    const edit = screen.getByRole('textbox', { name: 'Run to write onto the ad account' });
    expect((edit as HTMLInputElement).value).toBe('Pro Caps | TR 02/09');
    await user.clear(edit);
    await user.type(edit, 'Pro Caps | TR 03/09{Enter}');
    await waitFor(() =>
      expect(api.updateAgentRun).toHaveBeenCalledWith(
        expect.objectContaining({ note: 'Pro Caps | TR 03/09' })
      )
    );
    await waitFor(() => expect(within(panel).getByText('Pro Caps | TR 03/09')).toBeTruthy());

    await user.click(
      within(panel).getByRole('button', { name: 'Delete the note: Keto | PL 06/09' })
    );
    await waitFor(() => expect(within(panel).queryByText('Keto | PL 06/09')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(within(panel).getByText('Keto | PL 06/09')).toBeTruthy());
  });

  it('removes a tag from the panel with undo, without saving the form', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434)]);

    await user.click(screen.getByRole('button', { name: /^v31-434/ }));
    await user.click(screen.getByRole('button', { name: 'Remove from the task' }));
    await waitFor(() =>
      expect(api.detachTaskAgent).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        agentRowId: A434
      })
    );
    expect(screen.queryByRole('button', { name: /^v31-434/ })).toBeNull();
    // Removing a tag is not saving the form: the editor stays open, untouched.
    expect(screen.getByRole('heading', { name: 'Task details' })).toBeTruthy();
    expect(api.updateTask).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^v31-434/ })).toBeTruthy());
  });

  it('closes the run field on Escape without closing the editor', async () => {
    const api = client([tagFor(A401)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A401)]);
    await user.click(screen.getByRole('button', { name: /^v31-401/ }));
    await user.click(screen.getByRole('button', { name: 'Add a run' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Run to write onto the ad account' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Task details' })).toBeTruthy();
    expect(api.addAgentRun).not.toHaveBeenCalled();
    // Focus goes back to the button that opened the field.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a run' }))
    );
  });

  it('does not let a slow first read wipe what was typed meanwhile', async () => {
    const api = client();
    type TaskRead = { task: TeamTaskSummary; attachments: TeamTaskAttachmentSummary[] };
    let release: (() => void) | null = null;
    // The read resolves only when the test says so — the slow backend.
    api.getTask = vi.fn(
      () =>
        new Promise<TaskRead>(resolve => {
          release = () => resolve({ task: task(), attachments: [] });
        })
    );
    const user = userEvent.setup();
    openEditor(api);
    const title = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'Keto | PL 07/09');
    release!();
    // The server's copy arrives after the typing: the typing wins.
    await waitFor(() => expect(api.getTask).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((title as HTMLInputElement).value).toBe('Keto | PL 07/09');
  });

  it('names the agent the panel is about', async () => {
    const api = client([tagFor(A434), tagFor(A401)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434), tagFor(A401)]);
    await user.click(screen.getByRole('button', { name: /^v31-401/ }));
    const panel = screen.getByRole('region', { name: 'v31-401' });
    expect(within(panel).getByText('v31-401')).toBeTruthy();
    expect(within(panel).getByText('This ad account is free.')).toBeTruthy();
  });

  it('offers the Free switch before an account is opened and drops fully busy accounts', async () => {
    const api = client();
    const user = userEvent.setup();
    openEditor(api);
    await user.click(screen.getByRole('button', { name: 'Ad account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ad account' });
    await user.click(within(dialog).getByRole('radio', { name: 'Free' }));
    // v31 has a free agent, v3 has one too — both stay; a fully busy one would go.
    expect(within(dialog).getByText('v31', { selector: 'strong' })).toBeTruthy();
    expect(within(dialog).getByText('v3', { selector: 'strong' })).toBeTruthy();
  });

  it('shows a viewer the tags and none of the controls', () => {
    const api = client([tagFor(A434)]);
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task([tagFor(A434)])}
        members={[]}
        canEdit={false}
        client={api}
        onClose={() => {}}
        onChanged={() => {}}
      />,
      'viewer'
    );
    expect(screen.getByText('v31-434')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ad account' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^v31-434/ })).toBeNull();
  });

  it('names the agent state in the panel and leads to the agent in Accounts', async () => {
    const unknown: TeamTaskAgentTag = {
      ...tagFor(A401),
      availability: { status: 'unknown', assignmentCount: 0, legacyCount: 0 }
    };
    const assigned: TeamTaskAgentTag = {
      ...tagFor(A211),
      availability: { status: 'busy', assignmentCount: 3, legacyCount: 0 }
    };
    const api = client([unknown, assigned]);
    const user = userEvent.setup();
    openEditor(api, [unknown, assigned]);

    await user.click(screen.getByRole('button', { name: 'v31-401 — Busy' }));
    expect(within(screen.getByRole('region', { name: 'v31-401' })).getByText('Busy')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /^v3-211/ }));
    const panel = screen.getByRole('region', { name: 'v3-211' });
    expect(within(panel).getByText('Current launch assignments: 3')).toBeTruthy();
    await user.click(within(panel).getByRole('link', { name: 'In Accounts' }));
    expect(new URLSearchParams(location.search).get('agent')).toBe(A211);
    history.replaceState(null, '', '/');
  });

  it('writes the run onto every agent chosen, and says how many', async () => {
    const api = client();
    const user = userEvent.setup();
    const onTagsChange = openEditor(api);
    await user.click(screen.getByRole('button', { name: 'Ad account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ad account' });
    await user.click(within(dialog).getByText('v31', { selector: 'strong' }).closest('button')!);
    await user.click(within(dialog).getByRole('button', { name: /v31-434/ }));
    await user.click(within(dialog).getByRole('button', { name: /v31-401/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Launch on it (2)' }));

    await waitFor(() => expect(api.addAgentRun).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(
        t('teamTaskRunsWritten', { agents: t(agentCountKey('en', 2), { count: 2 }) })
      )
    ).toBeTruthy();
    expect(onTagsChange).toHaveBeenCalledTimes(2);
  });
});

describe('the editor, when a write does not land', () => {
  const unknownError = () => t('teamErrorUnknown');

  function openEditor(api: TaskEditorClient, tags: TeamTaskAgentTag[]) {
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task(tags)}
        members={[]}
        canEdit
        client={api}
        onClose={() => {}}
        onChanged={() => {}}
        onTagsChange={vi.fn()}
      />
    );
  }

  it('says so when tagging fails, and keeps the row as it was', async () => {
    const api = client();
    vi.mocked(api.attachTaskAgent).mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    openEditor(api, []);
    await user.click(screen.getByRole('button', { name: 'Ad account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ad account' });
    await user.click(within(dialog).getByText('v31', { selector: 'strong' }).closest('button')!);
    await user.click(within(dialog).getByRole('button', { name: /v31-401/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Only tag (1)' }));
    expect(await screen.findByText(unknownError())).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^v31-401/ })).toBeNull();
  });

  it('says so when undoing a removed tag fails', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434)]);
    await user.click(screen.getByRole('button', { name: /^v31-434/ }));
    await user.click(screen.getByRole('button', { name: 'Remove from the task' }));
    vi.mocked(api.attachTaskAgent).mockRejectedValueOnce(new Error('offline'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(unknownError())).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^v31-434/ })).toBeNull();
  });

  it('says so when undoing a deleted run fails', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434)]);
    await user.click(screen.getByRole('button', { name: /^v31-434/ }));
    const panel = screen.getByRole('region', { name: 'v31-434' });
    await user.click(
      within(panel).getByRole('button', { name: 'Delete the note: Pro Caps | TR 02/09' })
    );
    await waitFor(() => expect(within(panel).queryByText('Pro Caps | TR 02/09')).toBeNull());
    vi.mocked(api.addAgentRun).mockRejectedValueOnce(new Error('offline'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(unknownError())).toBeTruthy();
    expect(within(panel).queryByText('Pro Caps | TR 02/09')).toBeNull();
  });

  it('refuses an empty run and keeps the field when a save fails', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    openEditor(api, [tagFor(A434)]);
    await user.click(screen.getByRole('button', { name: /^v31-434/ }));
    const panel = screen.getByRole('region', { name: 'v31-434' });
    await user.click(
      within(panel).getByRole('button', { name: 'Edit the note: Pro Caps | TR 02/09' })
    );
    const field = screen.getByRole('textbox', { name: 'Run to write onto the ad account' });
    await user.clear(field);
    await user.keyboard('{Enter}');
    expect(await screen.findByText(t('teamAgentNoteInvalid'))).toBeTruthy();
    expect(api.updateAgentRun).not.toHaveBeenCalled();

    vi.mocked(api.updateAgentRun).mockRejectedValueOnce(new Error('offline'));
    await user.type(field, 'Pro Caps | TR 04/09{Enter}');
    expect(await screen.findByText(unknownError())).toBeTruthy();
    // Still open with what was typed: nothing is lost to a failed write.
    expect(
      (
        screen.getByRole('textbox', {
          name: 'Run to write onto the ad account'
        }) as HTMLInputElement
      ).value
    ).toBe('Pro Caps | TR 04/09');
  });
});

describe('the list', () => {
  it('narrows to an agent through the filter and reports the scope', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    const onScopeChange = vi.fn();
    wrap(
      <TaskSpace
        teamId={TEAM_ID}
        client={api}
        scope={{ kind: 'all' }}
        onScopeChange={onScopeChange}
      />
    );
    await screen.findByText('v31-434');
    await openMoreFilters(user);
    await user.click(
      await screen.findByRole('button', { name: 'Only tasks of a social account or ad account' })
    );
    // The inventory's menu (070, T079): an account and each of its agents are answers.
    const list = await screen.findByRole('menu');
    expect(within(list).getByRole('menuitemradio', { name: 'v31' })).toBeTruthy();
    await user.click(within(list).getByRole('menuitemradio', { name: /v31-434/ }));
    expect(onScopeChange).toHaveBeenCalledWith({ kind: 'agent', agentRowId: A434 });
  });

  it('shows the task date and lets the editor move it to another day', async () => {
    // A day of another year is written with the year.
    vi.setSystemTime(new Date('2026-09-20T09:00:00Z'));
    const api = client();
    const user = userEvent.setup();
    // Created on the 5th; the card shows that day until someone says otherwise.
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={task()}
        members={[]}
        canEdit
        client={api}
        onClose={() => {}}
        onChanged={() => {}}
      />
    );
    const trigger = await screen.findByRole('button', { name: /^Date: / });
    expect(trigger.textContent).toBe('Sep 5');
    expect(trigger.classList.contains('is-custom')).toBe(false);

    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: /September 18, 2026/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Date: / }).textContent).toBe('Sep 18')
    );
    // A date of its own, and it commits on the press: picking a day *is* the
    // decision, and there is no Save button left to hold it behind (024).
    expect(screen.getByRole('button', { name: /^Date: / }).classList.contains('is-custom')).toBe(
      true
    );
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ dateOn: '2026-09-18' })
      )
    );
  });

  it('puts the date back to the day the task was created', async () => {
    // A day of another year is written with the year.
    vi.setSystemTime(new Date('2026-09-20T09:00:00Z'));
    const api = client();
    const dated = { ...task(), dateOn: '2026-09-18' };
    // The read has to agree with what was opened, or the refresh legitimately
    // puts the server's own (unset) date back.
    api.getTask = vi.fn(async () => ({ task: dated, attachments: [] }));
    const user = userEvent.setup();
    wrap(
      <TaskEditor
        teamId={TEAM_ID}
        task={dated}
        members={[]}
        canEdit
        client={api}
        onClose={() => {}}
        onChanged={() => {}}
      />
    );
    await user.click(await screen.findByRole('button', { name: /^Date: / }));
    await user.click(screen.getByRole('button', { name: /^Day it was created/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Date: / }).textContent).toBe('Sep 5')
    );
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ dateOn: null })
      )
    );
  });

  it('unfolds every brief on the board at once, and folds them back', async () => {
    const api = client([tagFor(A434)]);
    // Only a board with a brief on it offers to unfold (024): nothing to open, no button.
    vi.mocked(api.listTasks).mockResolvedValue([{ ...task([tagFor(A434)]), note: 'Brief' }]);
    const user = userEvent.setup();
    wrap(
      <TaskSpace teamId={TEAM_ID} client={api} scope={{ kind: 'all' }} onScopeChange={vi.fn()} />
    );
    await screen.findByText('v31-434');

    // A view switch, with the order and the filters (024).
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.click(await screen.findByRole('switch', { name: 'Briefs unfolded' }));
    const cards = screen.getAllByRole('article');
    expect(cards.every(card => card.classList.contains('is-expanded'))).toBe(true);

    await user.click(screen.getByRole('switch', { name: 'Briefs unfolded' }));
    expect(
      screen.getAllByRole('article').some(card => card.classList.contains('is-expanded'))
    ).toBe(false);
  });

  it('re-reads the board when a date moves a task out of the range on screen', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    wrap(
      <TaskSpace teamId={TEAM_ID} client={api} scope={{ kind: 'all' }} onScopeChange={vi.fn()} />
    );
    await screen.findByText('v31-434');
    // "Today" sits beside the calendar, one press away.
    await user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(screen.getAllByRole('article').length).toBeGreaterThan(0));

    // The server answers the new range: dated the 18th, it is not today's.
    const moved = { ...task(), dateOn: '2026-09-18' };
    api.updateTask = vi.fn().mockResolvedValue(moved);
    api.getTask = vi.fn(async () => ({ task: moved, attachments: [] }));
    api.listTasks = vi.fn().mockResolvedValue([]);

    await user.click(screen.getAllByRole('article')[0]!);
    // The card behind the dialog carries a date control of its own, so both
    // triggers answer the name. The editor's is the one that just opened, and
    // the popover it raised is the last in the document.
    const triggers = await screen.findAllByRole('button', { name: /^Date: / });
    await user.click(triggers.at(-1)!);
    const days = await screen.findAllByRole('button', { name: /September 18, 2026/ });
    await user.click(days.at(-1)!);

    await waitFor(() => expect(api.listTasks).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryAllByRole('article').length).toBe(0));
  });

  it('offers Yesterday beside the calendar and takes it off on a second press', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    wrap(
      <TaskSpace teamId={TEAM_ID} client={api} scope={{ kind: 'all' }} onScopeChange={vi.fn()} />
    );
    await screen.findByText('v31-434');
    const yesterday = screen.getByRole('button', { name: 'Yesterday' });
    await user.click(yesterday);
    const day = new Date();
    day.setDate(day.getDate() - 1);
    const value = [
      day.getFullYear(),
      String(day.getMonth() + 1).padStart(2, '0'),
      String(day.getDate()).padStart(2, '0')
    ].join('-');
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(
        expect.objectContaining({ dayFrom: value, dayTo: value })
      )
    );
    expect(yesterday.getAttribute('aria-pressed')).toBe('true');
    await user.click(yesterday);
    await waitFor(() => expect(yesterday.getAttribute('aria-pressed')).toBe('false'));
  });

  it('asks for a day range by the date a task is for, not the day it was made', async () => {
    const api = client([tagFor(A434)]);
    const user = userEvent.setup();
    wrap(
      <TaskSpace teamId={TEAM_ID} client={api} scope={{ kind: 'all' }} onScopeChange={vi.fn()} />
    );
    await screen.findByText('v31-434');

    await openQuickRanges(user);
    // The calendar's own preset — the last "Today" in the document, after the inline one.
    await user.click(screen.getAllByRole('button', { name: 'Today' }).at(-1)!);
    const now = new Date();
    const today = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ].join('-');
    // The instants stay (they are what a task with no date of its own is
    // judged by); the plain days ride along for the tasks that have one.
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(
        expect.objectContaining({
          dayFrom: today,
          dayTo: today,
          createdFrom: expect.any(String),
          createdTo: expect.any(String)
        })
      )
    );
  });

  it('asks the server for the scoped page and names the scope on the pill', async () => {
    const api = client([tagFor(A434)]);
    wrap(
      <TaskSpace
        teamId={TEAM_ID}
        client={api}
        scope={{ kind: 'agent', agentRowId: A434 }}
        onScopeChange={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenCalledWith(
        expect.objectContaining({ agentRowId: A434, accountId: null })
      )
    );
    // 024 put the pill behind "Filters" and the answer in front of it: a chip
    // in the bar names what the board is narrowed to, and taking it off is one
    // press. A filter you cannot see is a filter you blame the data for.
    const remove = await screen.findByRole('button', { name: 'Remove the filter v31-434' });
    expect(remove.closest('.task-filter-chip')?.textContent).toContain('v31-434');
  });
});
