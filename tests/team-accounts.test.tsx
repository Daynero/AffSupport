// @vitest-environment jsdom
import React from 'react';
import {
  cleanup,
  fireEvent,
  render as renderRaw,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act, renderHook } from '@testing-library/react';
import { useAccounts } from '../apps/web/src/team/accounts/useAccounts';
import { DEFAULT_ROLE_PERMISSIONS, type TeamAccountSummary } from '@video-compressor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { teamApi } from '../apps/web/src/api/team';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { persistedViewKey } from '../apps/web/src/team/persistedView';
import { AccountSpace, type AccountSpaceClient } from '../apps/web/src/team/accounts';
import { EditField, runAgeLabel } from '../apps/web/src/team/accounts/AgentRow';

/**
 * The Accounts section (017) against a stubbed client: what the list shows,
 * what the filters hide, how a run is written and cleared in place, and what a
 * viewer cannot do.
 */

const TEAM_ID = '17000000-0000-4000-8000-000000000010';
const V31 = '17000000-0000-4000-8000-000000000031';
const V3 = '17000000-0000-4000-8000-000000000003';
const V12 = '17000000-0000-4000-8000-000000000012';
const STAMP = '2026-09-05T10:00:00.000Z';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('keeps the caret in an inline field after its clear control disappears', async () => {
  function Editable() {
    const [value, setValue] = React.useState('launch draft');
    return (
      <EditField value={value} label="Launch draft" onChange={setValue} onKeyDown={() => {}} />
    );
  }
  renderRaw(<Editable />);
  const input = screen.getByRole('textbox', { name: 'Launch draft' });
  await userEvent.setup().click(screen.getByRole('button'));
  expect((input as HTMLInputElement).value).toBe('');
  expect(document.activeElement).toBe(input);
});

function holdDelete(button: HTMLElement) {
  button.focus();
  vi.useFakeTimers();
  try {
    fireEvent.keyDown(button, { key: ' ', code: 'Space' });
    act(() => vi.advanceTimersByTime(3000));
    fireEvent.keyUp(button, { key: ' ', code: 'Space' });
  } finally {
    vi.useRealTimers();
  }
}

let sequence = 0;
/** An agent with zero or one run — the fixtures' shapes; more come from the client. */
function agent(accountId: string, agentId: string, note: string | null, taskCount = 0) {
  sequence += 1;
  const id = `${accountId.slice(0, -4)}a${String(sequence).padStart(3, '0')}`;
  return {
    id,
    accountId,
    teamId: TEAM_ID,
    agentId,
    runs: note === null ? [] : [{ id: `${id}-run1`, note, marker: null, createdAt: STAMP }],
    labels: [],
    balance: null,
    topup: null,
    taskCount,
    createdAt: STAMP,
    updatedAt: STAMP
  };
}

function fixture(): TeamAccountSummary[] {
  return [
    {
      id: V31,
      teamId: TEAM_ID,
      name: 'v31',
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: [
        agent(V31, '1000098765434', 'Pro Caps | TR 02/09', 2),
        agent(V31, '1000098765401', null)
      ]
    },
    {
      id: V3,
      teamId: TEAM_ID,
      name: 'v3',
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: [agent(V3, '1000011122211', 'Slim Fit | DE 01/09')]
    },
    {
      id: V12,
      teamId: TEAM_ID,
      name: 'v12',
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: []
    }
  ];
}

function client(accounts: TeamAccountSummary[] = fixture()): AccountSpaceClient {
  return {
    listAccounts: vi.fn().mockResolvedValue(accounts),
    createAccount: vi.fn(async ({ name }) => ({
      id: '17000000-0000-4000-8000-000000000099',
      teamId: TEAM_ID,
      name,
      createdAt: STAMP,
      updatedAt: STAMP,
      agents: []
    })),
    renameAccount: vi.fn(async ({ accountId, name }) => ({
      id: accountId,
      teamId: TEAM_ID,
      name,
      createdAt: STAMP,
      updatedAt: STAMP
    })),
    deleteAccount: vi.fn().mockResolvedValue(true),
    setAccountTwoFactor: vi.fn().mockResolvedValue(undefined),
    getAccountTwoFactorCode: vi.fn().mockResolvedValue({ code: '042917', expiresInMs: 12_000 }),
    getAccountTwoFactorSeed: vi.fn().mockResolvedValue('JBSWY3DPEHPK3PXP'),
    addAccountAgent: vi.fn(async ({ accountId, agentId, note }) =>
      agent(accountId, agentId, note ?? null)
    ),
    updateAccountAgent: vi.fn(async ({ agentRowId, agentId }) => {
      const existing = accounts.flatMap(item => item.agents).find(item => item.id === agentRowId)!;
      return { ...existing, agentId, updatedAt: '2026-09-05T11:00:00.000Z' };
    }),
    deleteAccountAgent: vi.fn().mockResolvedValue(true),
    // 019 — an agent's tags and the space's dictionary.
    attachAgentLabel: vi.fn(async ({ agentRowId, labelId }) => {
      const existing = accounts.flatMap(item => item.agents).find(item => item.id === agentRowId)!;
      if (!existing.labels.some(label => label.id === labelId)) {
        existing.labels = [...existing.labels, { id: labelId, name: labelId, color: 'purple' }];
      }
      return { ...existing };
    }),
    detachAgentLabel: vi.fn(async ({ agentRowId, labelId }) => {
      const existing = accounts.flatMap(item => item.agents).find(item => item.id === agentRowId)!;
      existing.labels = existing.labels.filter(label => label.id !== labelId);
      return { ...existing };
    }),
    listTaskLabels: vi.fn().mockResolvedValue([]),
    createTaskLabel: vi.fn(),
    updateTaskLabel: vi.fn(),
    deleteTaskLabel: vi.fn().mockResolvedValue(true),
    // Runs live in the closure, so add / edit / delete / clear round-trip.
    addAgentRun: vi.fn(async ({ agentRowId, note }) => {
      const existing = accounts.flatMap(item => item.agents).find(item => item.id === agentRowId)!;
      existing.runs = [
        ...existing.runs,
        { id: `${agentRowId}-run${existing.runs.length + 1}`, note, marker: null, createdAt: STAMP }
      ];
      return { ...existing };
    }),
    updateAgentRun: vi.fn(async ({ runId, note }) => {
      const existing = accounts
        .flatMap(item => item.agents)
        .find(item => item.runs.some(run => run.id === runId))!;
      existing.runs = existing.runs.map(run => (run.id === runId ? { ...run, note } : run));
      return { ...existing };
    }),
    deleteAgentRun: vi.fn(async ({ runId }) => {
      const existing = accounts
        .flatMap(item => item.agents)
        .find(item => item.runs.some(run => run.id === runId))!;
      existing.runs = existing.runs.filter(run => run.id !== runId);
      return { ...existing };
    }),
    clearAgentRuns: vi.fn(async ({ agentRowId }) => {
      const existing = accounts.flatMap(item => item.agents).find(item => item.id === agentRowId)!;
      existing.runs = [];
      return { ...existing };
    }),
    clearAgentRunMarkers: vi.fn(async () => {
      const cleared: { runId: string; marker: 'green' | 'amber' | 'red' }[] = [];
      for (const item of accounts.flatMap(account => account.agents)) {
        item.runs = item.runs.map(run => {
          if (run.marker === null) return run;
          cleared.push({ runId: run.id, marker: run.marker });
          return { ...run, marker: null };
        });
      }
      return cleared;
    }),
    setAgentRunMarker: vi.fn(async ({ runId, marker }) => {
      const existing = accounts
        .flatMap(item => item.agents)
        .find(item => item.runs.some(run => run.id === runId))!;
      existing.runs = existing.runs.map(run => (run.id === runId ? { ...run, marker } : run));
      return { ...existing };
    })
  };
}

function render(
  api: AccountSpaceClient,
  role: 'admin' | 'editor' | 'viewer' = 'admin',
  focusAgentId: string | null = null
) {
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
        <AccountSpace teamId={TEAM_ID} client={api} focusAgentId={focusAgentId} />
      </TeamProvider>
    </ToastProvider>
  );
}

/** The account sections, in list order. */
function groups(): HTMLElement[] {
  return screen.getAllByRole('rowgroup').filter(region => region.hasAttribute('data-account-id'));
}

function groupNames(): (string | null)[] {
  return groups().map(group => group.querySelector('.team-account-name')?.textContent ?? null);
}

/** Every agent row on screen (editors excluded). */
function rows(): HTMLElement[] {
  return screen.getAllByRole('row').filter(row => row.hasAttribute('data-agent-row-id'));
}

/** The agent's own actions sit behind the row's "…"; this opens it. */
async function openAgentMenu(user: ReturnType<typeof userEvent.setup>, row: HTMLElement) {
  await user.click(within(row).getByRole('button', { name: /^More actions for/ }));
}

async function waitForGroups() {
  await waitFor(() => expect(groups().length).toBeGreaterThan(0));
}

describe('reading the list', () => {
  it('shows accounts in natural order with the tail of each id and the free ones marked', async () => {
    render(client());
    await waitForGroups();
    expect(groupNames()).toEqual(['v3', 'v12', 'v31']);

    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    const agentRows = within(v31)
      .getAllByRole('row')
      .filter(row => row.hasAttribute('data-agent-row-id'));
    expect(agentRows).toHaveLength(2);
    // Free first: the question the tab is opened with is where to start.
    expect(agentRows[0]?.getAttribute('data-free')).toBe('true');
    expect(agentRows[1]?.getAttribute('data-free')).toBe('false');
    // The tag, never the bare tail: an agent must not read like a second account.
    expect(agentRows[1]?.textContent).toContain('v31-434');
    expect(agentRows[1]?.textContent).not.toContain('1000098765434');
    // The full id is in the row's "…", beside the press that copies it (070, T045).
    fireEvent.click(
      within(agentRows[1]!).getByRole('button', { name: /^More actions for v31-434/ })
    );
    expect(
      (await screen.findByRole('menuitem', { name: /^Copy full ID v31-434/ })).textContent
    ).toContain('1000098765434');
    // The state is a word of its own, not only a colour.
    expect(within(agentRows[0]!).getByText('Free')).toBeTruthy();
    expect(within(agentRows[1]!).getByText('Busy')).toBeTruthy();
  });

  it('counts agents on the filter chips', async () => {
    render(client());
    await waitForGroups();
    expect(chip('Show ad accounts', /^All/).textContent).toBe('All3');
    expect(chip('Show ad accounts', /^Free/).textContent).toBe('Free1');
    expect(chip('Show ad accounts', /^Busy/).textContent).toBe('Busy2');
  });

  it('says so when there are no accounts, and offers to add one', async () => {
    render(client([]));
    expect(await screen.findByText('No accounts yet')).toBeTruthy();
    // One invitation, not two (024, FR-092): the heading's button and the empty
    // state's were the same press, and there is no toolbar of zeros over it.
    expect(screen.getAllByRole('button', { name: 'Add account' })).toHaveLength(1);
    expect(document.querySelector('.team-accounts-toolbar')).toBeNull();
  });
});

describe('handing an id over', () => {
  it('copies the full id from the row menu and says so', async () => {
    // fireEvent, not userEvent: userEvent installs its own clipboard stub.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(client());
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('v31-434'))!;
    fireEvent.click(within(row).getByRole('button', { name: /^More actions for v31-434/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Copy full ID v31-434/ }));
    expect(writeText).toHaveBeenCalledWith('1000098765434');
    expect(await screen.findByText('Full ID of v31-434 copied')).toBeTruthy();
    // Still the tail on screen: copying does not reveal.
    expect(row.textContent).not.toContain('1000098765434');
  });

  it('reveals the full id and says so when the clipboard refuses', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(client());
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('v31-434'))!;
    fireEvent.click(within(row).getByRole('button', { name: /^More actions for v31-434/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Copy full ID v31-434/ }));
    // The id is text beside the copy now, so the row is where it shows up.
    await waitFor(() => expect(row.textContent).toContain('1000098765434'));
    expect(screen.getByText('Could not copy — the full ID is shown instead.')).toBeTruthy();
  });
});

describe('a task from an agent (092, W5)', () => {
  it('makes a task named by the agent, tagged with it, and offers it open', async () => {
    const create = vi
      .spyOn(teamApi, 'createTask')
      .mockResolvedValue({ id: 'task-1', title: 'v31-434' } as never);
    const attach = vi.spyOn(teamApi, 'attachTaskAgent').mockResolvedValue([]);
    render(client());
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('v31-434'))!;
    fireEvent.click(within(row).getByRole('button', { name: /^More actions for v31-434/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Create task v31-434/ }));
    await waitFor(() => expect(attach).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: TEAM_ID, title: 'v31-434' })
    );
    expect(attach).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      taskId: 'task-1',
      agentRowId: row.getAttribute('data-agent-row-id')
    });
    expect(await screen.findByRole('button', { name: 'Open' })).toBeTruthy();
  });

  it('is not offered to a viewer', async () => {
    render(client(), 'viewer');
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('v31-434'))!;
    fireEvent.click(within(row).getByRole('button', { name: /^More actions for v31-434/ }));
    await screen.findByRole('menuitem', { name: /^Copy full ID/ });
    expect(screen.queryByRole('menuitem', { name: /^Create task/ })).toBeNull();
  });
});

/** The occupancy chips share their names with the marker menu; this says which. */
function chip(group: 'Show ad accounts', name: RegExp) {
  // One answer out of three: the inventory's segmented control (070, T044).
  return within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name });
}

/** The marker filter is a menu behind one trigger; this opens it. */
async function openMarkers(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Markers/ }));
  return within(await screen.findByRole('menu', { name: 'Filter ad accounts by run marker' }));
}

describe('filtering', () => {
  it('keeps only free agents and drops accounts that have none', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    await user.click(chip('Show ad accounts', /^Free/));
    // v12 has no agents at all, which is as free as it gets; v3 is fully busy.
    expect(groupNames()).toEqual(['v12', 'v31']);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.getAttribute('data-free')).toBe('true');
  });

  it('keeps only busy agents the other way round', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    await user.click(chip('Show ad accounts', /^Busy/));
    expect(groupNames()).toEqual(['v3', 'v31']);
    expect(rows()).toHaveLength(2);
    expect(rows().every(row => row.getAttribute('data-free') === 'false')).toBe(true);
  });

  it('searches by name, id and run, and names an empty result', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const search = screen.getByRole('searchbox', { name: 'Search accounts' });
    await user.type(search, 'slim');
    expect(groupNames()).toEqual(['v3']);
    // The chips count what the search left, not the whole space.
    expect(chip('Show ad accounts', /^All/).textContent).toBe('All1');
    expect(chip('Show ad accounts', /^Busy/).textContent).toBe('Busy1');
    await user.clear(search);
    await user.type(search, '765401');
    expect(rows()).toHaveLength(1);
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(screen.getByText('Nothing found for “zzz”.')).toBeTruthy();
  });
});

describe('marking a note', () => {
  const markButton = () => screen.getByRole('button', { name: /^Mark the note: Pro Caps/ });
  /** The colour is chosen from the dot's own menu (owner, beta 25.11), never by pressing the line. */
  const mark = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(markButton());
    await user.click(await screen.findByRole('menuitemradio', { name }));
  };

  it('colours a note from its dot, and a press on the note itself changes nothing', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const note = () => document.querySelector<HTMLElement>('.team-agent-run.is-note')!;
    await user.click(note().querySelector('.team-agent-run-text')!);
    expect(api.setAgentRunMarker).not.toHaveBeenCalled();

    for (const [name, marker] of [
      ['Green', 'green'],
      ['Amber', 'amber'],
      ['Red', 'red'],
      ['No marker', null]
    ] as const) {
      await mark(user, name);
      await waitFor(() =>
        expect(api.setAgentRunMarker).toHaveBeenLastCalledWith(expect.objectContaining({ marker }))
      );
    }
    expect(api.setAgentRunMarker).toHaveBeenCalledTimes(4);
    // The dot says what the colour is and that it is a control, before the press.
    expect(markButton().getAttribute('aria-haspopup')).toBe('menu');
    expect(markButton().getAttribute('title')).toBe(
      'Marker: No marker. Press to change the colour'
    );
  });

  it('choosing the colour a note already has writes nothing', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await mark(user, 'No marker');
    expect(api.setAgentRunMarker).not.toHaveBeenCalled();
  });

  it('paints the run and counts it in the marker menu, which appears with the first marker', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    // No run carries a marker: there is nothing to filter by, so no filter (024, FR-092).
    expect(screen.queryByRole('button', { name: /^Markers/ })).toBeNull();
    await mark(user, 'Green');
    await waitFor(() =>
      expect(document.querySelector('.team-agent-run[data-marker="green"]')).toBeTruthy()
    );
    expect(
      (await openMarkers(user)).getByRole('menuitemradio', { name: /^Green/ }).textContent
    ).toBe('Green1');
  });

  it('keeps only the agents carrying that colour when a colour is chosen', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    await mark(user, 'Green');
    await waitFor(() =>
      expect(document.querySelector('.team-agent-run[data-marker="green"]')).toBeTruthy()
    );
    await user.click((await openMarkers(user)).getByRole('menuitemradio', { name: /^Green/ }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('Pro Caps');
    // And back: "All" is the whole list again.
    await user.click((await openMarkers(user)).getByRole('menuitemradio', { name: /^All/ }));
    expect(rows().length).toBeGreaterThan(1);
  });

  it('clears every marker in the space from the menu, and offers to put them back', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await mark(user, 'Green');
    await waitFor(() =>
      expect(document.querySelector('.team-agent-run[data-marker="green"]')).toBeTruthy()
    );
    await user.click(
      (await openMarkers(user)).getByRole('menuitem', { name: 'Clear all markers' })
    );
    await waitFor(() =>
      expect(document.querySelector('.team-agent-run[data-marker="green"]')).toBeNull()
    );
    expect(await screen.findByText('Markers cleared: 1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(api.setAgentRunMarker).toHaveBeenLastCalledWith(
        expect.objectContaining({ marker: 'green' })
      )
    );
    await waitFor(() =>
      expect(document.querySelector('.team-agent-run[data-marker="green"]')).toBeTruthy()
    );
  });

  it('gives a viewer no marker to press and nothing to clear', async () => {
    render(client(), 'viewer');
    await waitForGroups();
    expect(screen.queryByRole('button', { name: /^Mark the note/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Markers/ })).toBeNull();
  });
});

describe('writing a run', () => {
  it('adds a run from the plus and saves on Enter', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const freeRow = rows().find(row => row.getAttribute('data-free') === 'true')!;
    await user.click(within(freeRow).getByRole('button', { name: 'Add a note to v31-401' }));

    const field = screen.getByRole('textbox', { name: /^Note,/ });
    expect(document.activeElement).toBe(field);
    // The id is not editable on this path: the quick path is the run alone.
    expect(screen.queryByRole('textbox', { name: 'Full ad account ID' })).toBeNull();
    await user.type(field, 'Keto | PL 05/09{Enter}');

    await waitFor(() =>
      expect(api.addAgentRun).toHaveBeenCalledWith(
        expect.objectContaining({
          agentRowId: freeRow.getAttribute('data-agent-row-id'),
          note: 'Keto | PL 05/09'
        })
      )
    );
    await waitFor(() => expect(screen.getByText('Keto | PL 05/09')).toBeTruthy());
    expect(rows().every(row => row.getAttribute('data-free') === 'false')).toBe(true);
    // Focus comes back to the button that opened the field, not to the page —
    // which now says "Add a run", the agent no longer being free.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Add a note to v31-401')
    );
  });

  it('keeps several runs on one agent, edits one and deletes one with undo', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const busyRow = rows().find(row => row.textContent?.includes('Pro Caps'))!;
    await user.click(within(busyRow).getByRole('button', { name: 'Add a note to v31-434' }));
    await user.type(screen.getByRole('textbox', { name: /^Note,/ }), 'Keto | PL 06/09{Enter}');
    await waitFor(() => expect(within(busyRow).getByText('Keto | PL 06/09')).toBeTruthy());
    expect(within(busyRow).getByText('Pro Caps | TR 02/09')).toBeTruthy();

    // A run's edit and delete are in the row's "…" (070, T041), under the run's own heading.
    await user.click(within(busyRow).getByRole('button', { name: /^More actions for/ }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Edit the note: Pro Caps | TR 02/09' })
    );
    const field = screen.getByRole('textbox', { name: /^Note,/ });
    await user.clear(field);
    await user.type(field, 'Pro Caps | TR 03/09{Enter}');
    await waitFor(() =>
      expect(api.updateAgentRun).toHaveBeenCalledWith(
        expect.objectContaining({ note: 'Pro Caps | TR 03/09' })
      )
    );

    await user.click(within(busyRow).getByRole('button', { name: /^More actions for/ }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Delete the note: Keto | PL 06/09' })
    );
    await waitFor(() => expect(api.deleteAgentRun).toHaveBeenCalled());
    expect(within(busyRow).queryByText('Keto | PL 06/09')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(within(busyRow).getByText('Keto | PL 06/09')).toBeTruthy());
  });

  it('edits and deletes a note from its own line, and the undo brings its colour back', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const busyRow = rows().find(row => row.textContent?.includes('Pro Caps'))!;
    const note = () => busyRow.querySelector<HTMLElement>('.team-agent-run.is-note')!;
    // A note is told apart from a launch: it carries a colour dot, and says it is a note.
    expect(note().querySelector('.team-agent-run-text')?.getAttribute('title')).toBe(
      'Hand-written note: Pro Caps | TR 02/09'
    );

    await user.click(within(note()).getByRole('button', { name: /^Mark the note: Pro Caps/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Red' }));
    await waitFor(() => expect(note().dataset.marker).toBe('red'));

    await user.click(
      within(note()).getByRole('button', { name: 'Edit the note: Pro Caps | TR 02/09' })
    );
    const field = screen.getByRole('textbox', { name: /^Note,/ });
    expect(document.activeElement).toBe(field);
    await user.keyboard('{Escape}');

    await user.click(
      within(note()).getByRole('button', { name: 'Delete the note: Pro Caps | TR 02/09' })
    );
    await waitFor(() => expect(api.deleteAgentRun).toHaveBeenCalled());
    expect(await screen.findByText('Note deleted: Pro Caps | TR 02/09')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(api.setAgentRunMarker).toHaveBeenLastCalledWith(
        expect.objectContaining({ marker: 'red' })
      )
    );
    await waitFor(() => expect(note().dataset.marker).toBe('red'));
  }, 20_000);

  it('says "+ Note" in words where an agent with nothing on it would show its notes', async () => {
    render(client());
    await waitForGroups();
    const freeRow = rows().find(row => row.getAttribute('data-free') === 'true')!;
    const add = within(freeRow).getByRole('button', { name: 'Add a note to v31-401' });
    expect(add.textContent).toBe('Note');
    expect(add.closest('.team-agent-runs')).toBeTruthy();
  });

  it('frees a busy agent with one press', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const busyRow = rows().find(row => row.textContent?.includes('Pro Caps'))!;
    await user.click(within(busyRow).getByRole('button', { name: /^Make free/ }));
    await waitFor(() =>
      expect(api.clearAgentRuns).toHaveBeenCalledWith(
        expect.objectContaining({ agentRowId: busyRow.getAttribute('data-agent-row-id') })
      )
    );
    await waitFor(() => expect(screen.getByText('v31-434 is free')).toBeTruthy());
    expect(busyRow.getAttribute('data-free')).toBe('true');
  });

  it('offers to undo a release, and puts the runs back', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const busyRow = rows().find(row => row.textContent?.includes('Pro Caps'))!;
    await user.click(within(busyRow).getByRole('button', { name: /^Make free/ }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(api.addAgentRun).toHaveBeenCalledWith(
        expect.objectContaining({ note: 'Pro Caps | TR 02/09' })
      )
    );
    await waitFor(() => expect(within(busyRow).getByText('Pro Caps | TR 02/09')).toBeTruthy());
  });

  it('refuses to open a second editor over unsaved typing, and says so', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const freeRow = rows().find(row => row.getAttribute('data-free') === 'true')!;
    await user.click(within(freeRow).getByRole('button', { name: 'Add a note to v31-401' }));
    await user.type(screen.getByRole('textbox', { name: /^Note,/ }), 'half a thou');
    const busyRow = rows().find(row => row.textContent?.includes('Slim Fit'))!;
    await openAgentMenu(user, busyRow);
    await user.click(screen.getByRole('menuitem', { name: /^Edit ad account/ }));
    // Still one editor, still holding the typing, now with the reason.
    expect(screen.getAllByRole('textbox', { name: /^Note,/ })).toHaveLength(1);
    expect((screen.getByRole('textbox', { name: /^Note,/ }) as HTMLInputElement).value).toBe(
      'half a thou'
    );
    expect(
      screen
        .getAllByRole('status')
        .some(status => status.textContent?.includes('Finish this one first'))
    ).toBe(true);
    // Letting go (Escape in the field, or its cancel mark) frees the way.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await openAgentMenu(user, busyRow);
    await user.click(screen.getByRole('menuitem', { name: /^Edit ad account/ }));
    expect(screen.getByRole('textbox', { name: 'Full ad account ID' })).toBeTruthy();
  });

  it('abandons the run field on Escape without saving', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const freeRow = rows().find(row => row.getAttribute('data-free') === 'true')!;
    await user.click(within(freeRow).getByRole('button', { name: 'Add a note to v31-401' }));
    await user.type(screen.getByRole('textbox', { name: /^Note,/ }), 'oops{Escape}');
    expect(screen.queryByRole('textbox', { name: /^Note,/ })).toBeNull();
    expect(api.addAgentRun).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Add a note to v31-401')
    );
  });
});

describe('accounts and agents', () => {
  it('names a new account and goes straight to its first agent', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await user.click(screen.getByRole('button', { name: 'Add account' }));
    await user.type(screen.getByRole('textbox', { name: /^Account name/ }), 'v40{Enter}');
    // Enter on the name offers the optional 2FA key instead of creating yet.
    const seedField = await screen.findByRole('textbox', { name: /^Social account 2FA key/ });
    expect(document.activeElement).toBe(seedField);
    expect(api.createAccount).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(api.createAccount).toHaveBeenCalledWith({ teamId: TEAM_ID, name: 'v40' })
    );
    expect(api.setAccountTwoFactor).not.toHaveBeenCalled();
    // The agent editor is already open inside the new account.
    const idField = await screen.findByRole('textbox', { name: 'Full ad account ID' });
    expect(document.activeElement).toBe(idField);
    await user.type(idField, '2000000000777{Enter}');
    await waitFor(() =>
      expect(api.addAccountAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: '2000000000777',
          note: null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        })
      )
    );
    const v40 = screen.getByRole('rowgroup', { name: 'v40' });
    expect(within(v40).getByLabelText('v40-777')).toBeTruthy();
    // The editor stays open, emptied, for the next agent; the toast is the receipt.
    expect(
      (screen.getByRole('textbox', { name: 'Full ad account ID' }) as HTMLInputElement).value
    ).toBe('');
    expect(screen.getByText('v40-777 added')).toBeTruthy();
  });

  it('saves the 2FA key offered after the name, then opens the agent editor', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await user.click(screen.getByRole('button', { name: 'Add account' }));
    await user.type(screen.getByRole('textbox', { name: /^Account name/ }), 'v40');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const seedField = await screen.findByRole('textbox', { name: /^Social account 2FA key/ });
    expect(document.activeElement).toBe(seedField);
    await user.type(seedField, 'JBSWY3DPEHPK3PXP{Enter}');
    await waitFor(() =>
      expect(api.setAccountTwoFactor).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: '17000000-0000-4000-8000-000000000099' })
      )
    );
    const idField = await screen.findByRole('textbox', { name: 'Full ad account ID' });
    expect(document.activeElement).toBe(idField);
  });

  it('keeps a freshly named account on screen while a filter would hide it', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await user.click(chip('Show ad accounts', /^Busy/));
    await user.click(screen.getByRole('button', { name: 'Add account' }));
    await user.type(screen.getByRole('textbox', { name: /^Account name/ }), 'v40{Enter}{Enter}');
    // No ad accounts yet, so the filter alone would drop it — but its editor is open.
    expect(await screen.findByRole('textbox', { name: 'Full ad account ID' })).toBeTruthy();
    expect(screen.getByRole('rowgroup', { name: 'v40' })).toBeTruthy();
  });

  it('explains a duplicate name in the row rather than losing the typing', async () => {
    const api = client();
    api.createAccount = vi.fn().mockRejectedValue(
      Object.assign(new Error('NAME_CONFLICT'), {
        code: 'NAME_CONFLICT'
      })
    );
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    await user.click(screen.getByRole('button', { name: 'Add account' }));
    await user.type(screen.getByRole('textbox', { name: /^Account name/ }), 'v31{Enter}{Enter}');
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'This space already has that account.'
    );
    expect((screen.getByRole('textbox', { name: /^Account name/ }) as HTMLInputElement).value).toBe(
      'v31'
    );
  });

  it('refuses an id with a space before asking the server', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const v12 = screen.getByRole('rowgroup', { name: 'v12' });
    await user.click(within(v12).getByRole('button', { name: 'Add ad account' }));
    await user.type(screen.getByRole('textbox', { name: 'Full ad account ID' }), '10 00{Enter}');
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'An ID is 1–64 characters without spaces.'
    );
    expect(api.addAccountAgent).not.toHaveBeenCalled();
  });

  it('gives a viewer the code of an account and nothing that holds the key', async () => {
    const api = client();
    const known = await api.listAccounts(TEAM_ID);
    api.listAccounts = vi.fn(async () =>
      known.map(account => ({ ...account, hasTwoFactor: account.name === 'v31' }))
    );
    const user = userEvent.setup();
    const copied = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(api, 'viewer');
    await waitForGroups();
    const codes = screen.getAllByRole('button', { name: /^2FA/ });
    expect(codes).toHaveLength(1);
    await user.click(codes[0]!);
    await waitFor(() => expect(copied).toHaveBeenCalledWith('042917'));
    expect(api.getAccountTwoFactorCode).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      accountId: V31
    });
    expect(api.getAccountTwoFactorSeed).not.toHaveBeenCalled();
  });

  it('asks for the key only when an account is edited, and leaves it alone unless changed', async () => {
    const api = client();
    const known = await api.listAccounts(TEAM_ID);
    api.listAccounts = vi.fn(async () =>
      known.map(account => ({ ...account, hasTwoFactor: true }))
    );
    const user = userEvent.setup();
    render(api, 'editor');
    await waitForGroups();
    expect(api.getAccountTwoFactorSeed).not.toHaveBeenCalled();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    await user.click(within(v31).getByRole('button', { name: 'More actions for v31' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename account: v31' }));
    const key = await screen.findByRole('textbox', { name: /^Social account 2FA key/ });
    await waitFor(() => expect((key as HTMLInputElement).value).toBe('JBSWY3DPEHPK3PXP'));
    const name = screen.getByRole('textbox', { name: /^Account name/ });
    await user.clear(name);
    await user.type(name, 'v32{Enter}');
    await waitFor(() => expect(api.renameAccount).toHaveBeenCalled());
    expect(api.setAccountTwoFactor).not.toHaveBeenCalled();
  });

  it('leaves an editor the archive and no way to delete for good', async () => {
    const user = userEvent.setup();
    render(client(), 'editor');
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    await user.click(within(v31).getByRole('button', { name: 'More actions for v31' }));
    expect(await screen.findByRole('menuitem', { name: 'Rename account: v31' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^Delete account/ })).toBeNull();
  });

  it('asks before deleting an account and names what goes with it', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    // Renaming and deleting are in the head's "…" (070, T041).
    await user.click(within(v31).getByRole('button', { name: 'More actions for v31' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete account: v31' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete v31?')).toBeTruthy();
    expect(
      within(dialog).getByText(/all their financial history will be permanently deleted/)
    ).toBeTruthy();
    holdDelete(within(dialog).getByRole('button', { name: 'Delete the account' }));
    await waitFor(() =>
      expect(api.deleteAccount).toHaveBeenCalledWith({ teamId: TEAM_ID, accountId: V31 })
    );
    await waitFor(() => expect(screen.queryByRole('rowgroup', { name: 'v31' })).toBeNull());
    // The section's buttons are gone; focus lands on the one that is always there.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add account'));
  });

  it('starts a delete dialog on Cancel, so a second Enter does not delete', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    // Renaming and deleting are in the head's "…" (070, T041).
    await user.click(within(v31).getByRole('button', { name: 'More actions for v31' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete account: v31' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    );
  });

  it('folds an account and remembers the fold', async () => {
    const api = client();
    const user = userEvent.setup();
    const first = render(api);
    await waitForGroups();
    await user.click(screen.getByRole('button', { name: 'Collapse v31' }));
    expect(within(screen.getByRole('rowgroup', { name: 'v31' })).queryByText('v31-434')).toBeNull();
    first.unmount();

    render(api);
    await waitForGroups();
    expect(screen.getByRole('button', { name: 'Expand v31' })).toBeTruthy();
  });
});

describe('when a run was written', () => {
  const day = (offset: number) => {
    const at = new Date();
    at.setDate(at.getDate() + offset);
    at.setHours(12, 0, 0, 0);
    return at.toISOString();
  };

  it('says the time for today, so a launch marked a minute ago says when', () => {
    expect(runAgeLabel(day(0), 'en')).toMatch(/\d{1,2}:\d{2}/);
  });

  it('names the day inside the week and dates what is older', () => {
    expect(runAgeLabel(day(-1), 'en')).toBe('yesterday');
    expect(runAgeLabel(day(-3), 'en')).toBe('3 days ago');
    expect(runAgeLabel(day(-30), 'en')).toMatch(/^\d{2}\/\d{2}$/);
  });

  it('says nothing for a stamp it cannot use', () => {
    expect(runAgeLabel(day(2), 'en')).toBeNull();
    expect(runAgeLabel('not a date', 'en')).toBeNull();
  });
});

describe('the row menu', () => {
  it('opens onto its first item, walks with the arrows and closes on Escape', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('Pro Caps'))!;
    const trigger = within(row).getByRole('button', { name: /^More actions for/ });

    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    // One registry, in reading order (070, T042): what anyone may do first, the runs
    // under their own headings, the agent, and the deletion last.
    const copy = screen.getByRole('menuitem', { name: /^Copy full ID/ });
    const items = screen.getAllByRole('menuitem');
    const remove = screen.getByRole('menuitem', { name: /^Delete ad account/ });
    expect(items[0]).toBe(copy);
    expect(items.at(-1)).toBe(remove);
    expect(screen.getByRole('menuitem', { name: /^Edit ad account/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /^Edit the note: Pro Caps/ })).toBeTruthy();
    expect(document.activeElement).toBe(copy);

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(remove);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(copy);

    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    // The focus goes back to the "…" that opened it, not to the page.
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('keeps one menu open across the whole list, and closes on a press outside', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const [first] = rows();
    await user.click(within(first!).getByRole('button', { name: /^More actions for/ }));
    // One menu, one expanded trigger. While it is open the rest of the list
    // is set aside (024, T117), so a second "…" cannot be reached until the
    // first menu has given way: two menus claiming `aria-expanded` cannot
    // happen at all, rather than being prevented by a module-level register.
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^More actions for/ })).toBeNull();

    await user.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      screen
        .getAllByRole('button', { name: /^More actions for/ })
        .filter(button => button.getAttribute('aria-expanded') === 'true')
    ).toHaveLength(0);
  });

  it('hands focus back to the "…" after the delete dialog is dismissed', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('Pro Caps'))!;
    const trigger = within(row).getByRole('button', { name: /^More actions for/ });
    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: /^Delete ad account/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('deleting an agent', () => {
  it('removes it and leaves the focus somewhere in the account it was in', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const row = rows().find(item => item.textContent?.includes('Pro Caps'))!;
    const rowId = row.getAttribute('data-agent-row-id');
    await user.click(within(row).getByRole('button', { name: /^More actions for/ }));
    await user.click(screen.getByRole('menuitem', { name: /^Delete ad account/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete v31-434?')).toBeTruthy();
    holdDelete(within(dialog).getByRole('button', { name: 'Delete ad account' }));

    await waitFor(() =>
      expect(api.deleteAccountAgent).toHaveBeenCalledWith(
        expect.objectContaining({ agentRowId: rowId })
      )
    );
    await waitFor(() => expect(screen.getByText('Ad account deleted')).toBeTruthy());
    // The row and its dialog went together, so the focus must be handed on
    // rather than left on the body with the whole list to tab through again.
    await waitFor(() => {
      const active = document.activeElement;
      expect(active).not.toBe(document.body);
      expect(screen.getByRole('rowgroup', { name: 'v31' }).contains(active)).toBe(true);
    });
  });
});

describe('how many tasks name an agent', () => {
  it("sits under the agent's state, and is nothing at all when there are none", async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const busy = rows().find(item => item.textContent?.includes('Pro Caps'))!;
    const link = within(busy).getByRole('link', { name: '2 tasks' });
    // Under the state, the same place on every row (024): on a run's line it pushed that
    // run's age out of line with the others.
    expect(link.closest('.team-agent-status')).not.toBeNull();
    expect(link.closest('.team-agent-run')).toBeNull();

    // An agent no task names says nothing. It used to say "—", and the owner
    // read that dash as a delete mark and pressed it.
    const free = rows().find(row => row.getAttribute('data-free') === 'true')!;
    expect(within(free).queryByRole('link', { name: /task/ })).toBeNull();
    expect(free.textContent).not.toContain('—');

    await user.click(chip('Show ad accounts', /^Free/));
    expect(screen.queryAllByRole('link', { name: '2 tasks' })).toHaveLength(0);
  });
});

describe('an editor a filter would close over', () => {
  it('keeps the row being written, and not the neighbours the filter hides', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const search = screen.getByRole('searchbox', { name: 'Search accounts' });
    await user.type(search, '434');

    const row = rows().find(item => item.textContent?.includes('v31-434'))!;
    await user.click(within(row).getByRole('button', { name: /^More actions for/ }));
    await user.click(screen.getByRole('menuitem', { name: /^Edit ad account/ }));
    expect(screen.getByRole('textbox', { name: 'Full ad account ID' })).toBeTruthy();

    // Narrowing the search under an open editor drops the account it is in.
    // It is held back on screen — but only with the row under the caret, in
    // the list's own order, not with every agent the account happens to own.
    await user.clear(search);
    await user.type(search, 'zzz');
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    expect(within(v31).getByRole('textbox', { name: 'Full ad account ID' })).toBeTruthy();
    expect(v31.textContent).not.toContain('v31-401');
  });
});

describe('searching', () => {
  it('marks matching run notes while leaving social and RK names plain', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    await user.type(screen.getByRole('searchbox', { name: 'Search accounts' }), 'pro caps');

    const row = rows().find(item => item.textContent?.includes('Pro Caps'))!;
    expect(within(row).getByText('Pro Caps', { selector: 'mark' })).toBeTruthy();
    // Identity names stay plain even when they answer the search.
    await user.clear(screen.getByRole('searchbox', { name: 'Search accounts' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search accounts' }), 'v31');
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    expect(within(v31).getByRole('heading', { name: 'v31' })).toBeTruthy();
    expect(v31.querySelector('.team-account-title mark, .team-agent-id mark')).toBeNull();
    expect(v31.querySelector('.team-agent-tail')).toBeNull();
    await user.clear(screen.getByRole('searchbox', { name: 'Search accounts' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search accounts' }), 'pro caps');
  });

  it('says how many agents of an account are on screen', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    await user.type(screen.getByRole('searchbox', { name: 'Search accounts' }), '765434');
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    expect(within(v31).getByText('1 of 2 ad accounts')).toBeTruthy();
  });
});

describe('folding an account', () => {
  it('folds from anywhere on its head, and not from the buttons on it', async () => {
    const api = client();
    const user = userEvent.setup();
    render(api);
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    const head = v31.querySelector('.team-account-head') as HTMLElement;

    // The name, not the chevron: pressing the account is what a hand does.
    await user.click(within(v31).getByRole('heading', { name: 'v31' }));
    expect(within(v31).queryByText('v31-434')).toBeNull();
    await user.click(head);
    expect(within(v31).getByLabelText('v31-434')).toBeTruthy();

    // Its own buttons do their own work and leave the fold alone.
    await user.click(within(v31).getByRole('button', { name: 'Add ad account' }));
    expect(await screen.findByRole('textbox', { name: 'Full ad account ID' })).toBeTruthy();
    expect(within(v31).getByLabelText('v31-434')).toBeTruthy();
  });
});

describe('the head of an account', () => {
  it('says how it stands whether it is open or folded', async () => {
    const user = userEvent.setup();
    render(client());
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    expect(within(v31).getByText('1 free')).toBeTruthy();
    expect(within(v31).getByText('1 busy')).toBeTruthy();

    // Folded, the summary is the only thing left — and it is still there.
    await user.click(within(v31).getByRole('button', { name: 'Collapse v31' }));
    expect(within(v31).getByText('1 free')).toBeTruthy();
    expect(within(v31).getByText('1 busy')).toBeTruthy();
  });

  it('says its counts once, in the chips and the heads, with no totals line under the title', async () => {
    render(client());
    await waitForGroups();
    expect(screen.queryByText('3 accounts')).toBeNull();
    expect(document.querySelector('.team-accounts-summary')).toBeNull();
  });
});

describe('a viewer', () => {
  it('sees the list but none of the controls', async () => {
    render(client(), 'viewer');
    await waitForGroups();
    expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add ad account' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add a note to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add a note to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Make free/ })).toBeNull();
    // Copying stays: a viewer still needs the id — the row's "…" holds that and nothing
    // that writes (070, T049).
    const menus = screen.getAllByRole('button', { name: /^More actions for/ });
    expect(menus).toHaveLength(3);
    fireEvent.click(menus[0]!);
    expect(await screen.findByRole('menuitem', { name: /^Copy full ID/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^(Edit|Delete|Move)/ })).toBeNull();
  });
});

/**
 * The tags on an agent (019). The undated money cell that used to sit beside
 * them is gone (027): money is dated now and lives in the Finance view, so the
 * operational row carries no figure and no footer that copies or clears one.
 */
describe('the tags on an agent', () => {
  it('shows no undated money on the row, and no footer that copies or clears it', async () => {
    const accounts = fixture();
    // An old build's figures are still on the summary (the legacy read
    // contract); the row must not resurrect them as editable fields.
    accounts[0]!.agents[0]!.balance = 300;
    accounts[0]!.agents[0]!.topup = 50;
    render(client(accounts));
    await waitForGroups();

    expect(screen.queryByRole('textbox', { name: /^(Left|Add) / })).toBeNull();
    expect(screen.queryByRole('button', { name: /money and balances$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Copy with (names|IDs)$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Clear (the top-ups|what is left)$/ })).toBeNull();
    expect(document.querySelector('.team-agent-money, .team-accounts-footer')).toBeNull();
  });

  it('closes the tag list on the choice itself', async () => {
    const user = userEvent.setup();
    const api = client();
    // The agent half of the dictionary, so the popover has something to offer.
    api.listTaskLabels = vi.fn(async (_teamId: string, scope?: 'task' | 'agent') =>
      scope === 'agent'
        ? [
            {
              id: 'l-2',
              teamId: TEAM_ID,
              name: '#2',
              color: 'purple' as const,
              scope: 'agent' as const,
              taskCount: 0,
              createdAt: STAMP,
              updatedAt: STAMP
            }
          ]
        : []
    );
    render(api);
    await waitForGroups();

    await user.click(screen.getByRole('button', { name: 'Tag the ad account v31-434' }));
    const menu = await screen.findByRole('listbox', { name: 'Ad account tags' });
    await user.click(within(menu).getByRole('option', { name: /#2/ }));

    await waitFor(() => expect(api.attachAgentLabel).toHaveBeenCalled());
    // No second press into empty space: choosing the tag put the list away.
    await waitFor(() =>
      expect(screen.queryByRole('listbox', { name: 'Ad account tags' })).toBeNull()
    );
  });

  it('says how many of an account’s agents carry each tag', async () => {
    const accounts = fixture();
    accounts[0]!.agents[0]!.labels = [{ id: 'l-2', name: '#2', color: 'purple' }];
    accounts[0]!.agents[1]!.labels = [
      { id: 'l-2', name: '#2', color: 'purple' },
      { id: 'l-5', name: '#5', color: 'teal' }
    ];
    render(client(accounts));
    await waitForGroups();

    // v31 is the account the labels went on; the list sorts naturally, so it
    // is not the first one on screen.
    const head = groups()
      .map(group => group.querySelector('.team-account-meta') as HTMLElement)
      .find(meta => meta.textContent?.includes('#2'))!;
    expect(within(head).getByTitle('2 ad accounts tagged #2').textContent).toContain('#2');
    expect(within(head).getByTitle('2 ad accounts tagged #2').textContent).toContain('2');
    expect(within(head).getByTitle('1 ad accounts tagged #5').textContent).toContain('#5');
  });
});

/**
 * A list read that started before a write must not put the old figure back.
 *
 * Every write also fires a realtime event, and the re-read it schedules can
 * overtake the write it was fired by. In the browser this showed as a figure
 * typed into a row reverting a second later, and correcting itself
 * only on the next change — the kind of thing that reads as "it did not
 * save" and is impossible to reproduce on purpose.
 */
describe('a stale list read', () => {
  it('keeps canonical manual order and private metadata when an older mutation reply omits them', async () => {
    const accounts = fixture();
    const account = accounts[0]!;
    const first = account.agents[0]!;
    const second = account.agents[1]!;
    first.sortRank = 0;
    first.nameColor = 4;
    first.nameColorVersion = '12';
    first.lifecycleVersion = '3';
    second.sortRank = 1;
    const api = client(accounts);
    const legacy = structuredClone(first);
    delete legacy.sortRank;
    delete legacy.nameColor;
    delete legacy.nameColorVersion;
    delete legacy.lifecycleVersion;
    legacy.runs = [];
    vi.mocked(api.clearAgentRuns).mockResolvedValue(legacy);
    const view = renderHook(() => useAccounts({ teamId: TEAM_ID, client: api }));
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    await act(async () => {
      await view.result.current.clearRuns(first);
    });
    const result = view.result.current.accounts.find(item => item.id === account.id)!;
    expect(result.agents.map(agent => agent.id)).toEqual([first.id, second.id]);
    expect(result.agents[0]).toMatchObject({
      sortRank: 0,
      nameColor: 4,
      nameColorVersion: '12',
      lifecycleVersion: '3',
      runs: []
    });
  });
  it('does not undo a newer write', async () => {
    const accounts = fixture();
    const api = client(accounts);
    let settle: ((value: TeamAccountSummary[]) => void) | null = null;
    (api.listAccounts as ReturnType<typeof vi.fn>).mockImplementation(
      () =>
        new Promise<TeamAccountSummary[]>(resolve => {
          settle = resolve;
        })
    );

    const view = renderHook(props => useAccounts(props), {
      initialProps: { teamId: TEAM_ID, revision: 0, client: api }
    });
    await act(async () => {});
    // The first read lands: the list is on screen.
    await act(async () => {
      settle!(structuredClone(accounts));
    });
    expect(view.result.current.accounts).toHaveLength(3);

    // A second read starts (a teammate's change, say) and does not land yet.
    view.rerender({ teamId: TEAM_ID, revision: 1, client: api });
    await act(async () => {});
    const stale = view.result.current.accounts[0]!.agents[0]!;
    // What that read will answer with: the rows as they are *now*, before the
    // write below. Snapshotted here, because the stub writes into the array.
    const answerFromBefore = structuredClone(accounts);

    // A tag is hung on the agent while that read is in flight…
    await act(async () => {
      await view.result.current.attachLabel(stale, 'l-9');
    });
    // …and the read finally answers with the row as it was before it.
    await act(async () => {
      settle!(answerFromBefore);
    });

    const agentNow = view.result.current.accounts
      .flatMap(account => account.agents)
      .find(item => item.id === stale.id)!;
    expect(agentNow.labels.map(label => label.id)).toContain('l-9');
  });
});

/**
 * Every count is pressable and a tag can be searched and kept (070, T046/T047): typing a tag
 * finds its batch, the toolbar's tag menu keeps it, and a tag's count on an account head is
 * the same press.
 */
describe('tags and counts as filters', () => {
  function tagged() {
    const accounts = fixture();
    accounts[0]!.agents[0]!.labels = [{ id: 'l-2', name: 'Hot', color: 'purple' }];
    return accounts;
  }
  function withDictionary(api: ReturnType<typeof client>) {
    api.listTaskLabels = vi.fn(async (_teamId: string, scope?: 'task' | 'agent') =>
      scope === 'agent'
        ? [
            {
              id: 'l-2',
              teamId: TEAM_ID,
              name: 'Hot',
              color: 'purple' as const,
              scope: 'agent' as const,
              taskCount: 1,
              createdAt: STAMP,
              updatedAt: STAMP
            }
          ]
        : []
    );
    return api;
  }

  it('finds an agent by its tag in the search', async () => {
    const user = userEvent.setup();
    render(client(tagged()));
    await waitForGroups();
    await user.type(screen.getByRole('searchbox', { name: 'Search accounts' }), 'hot');
    expect(groupNames()).toEqual(['v31']);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('v31-434');
  });

  it('keeps one tag from the toolbar, and from the count on the account head', async () => {
    const user = userEvent.setup();
    render(withDictionary(client(tagged())));
    await waitForGroups();
    await user.click(await screen.findByRole('button', { name: 'Tag' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Hot/ }));
    expect(rows()).toHaveLength(1);
    expect(chip('Show ad accounts', /^All/).textContent).toBe('All1');

    await user.click(screen.getByRole('button', { name: 'Hot' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'All tags' }));
    expect(rows().length).toBeGreaterThan(1);

    // The head's count is the same press, and does not fold the account it sits on.
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    await user.click(within(v31).getByRole('button', { name: /^Hot/ }));
    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Collapse v31' })).toBeTruthy();
  });

  it('says the head’s free count as a quiet mark — a dot and a number, the word for a reader', async () => {
    render(client());
    await waitForGroups();
    const v31 = screen.getByRole('rowgroup', { name: 'v31' });
    // Not a control (owner, beta 25.11): filtering by occupancy is the toolbar's job.
    expect(within(v31).queryByRole('button', { name: /^1 free/ })).toBeNull();
    const mark = v31.querySelector('.team-account-occupancy.is-free');
    expect(mark?.querySelector('.team-account-occupancy-dot')).toBeTruthy();
    expect(mark?.getAttribute('title')).toBe('1 free');
    expect(within(v31).getByText('1 free').className).toContain('visually-hidden');
  });
});

describe('arriving from a task’s chip', () => {
  it('lets go of a filter that hides the agent, unfolds its account and marks its row', async () => {
    const accounts = fixture();
    const target = accounts[0]!.agents[0]!;
    localStorage.setItem(persistedViewKey(TEAM_ID, 'accounts.occupancy'), JSON.stringify('free'));
    render(client(accounts), 'editor', target.id);
    await waitFor(() =>
      expect(
        rows()
          .find(row => row.getAttribute('data-agent-row-id') === target.id)
          ?.getAttribute('aria-selected')
      ).toBe('true')
    );
    expect(chip('Show ad accounts', /^All/).getAttribute('aria-checked')).toBe('true');
  });
});
