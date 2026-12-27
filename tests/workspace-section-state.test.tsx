// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamProvider, useTeam } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { makeClient, makeTeam } from './team-space-fixtures';
// Prepare real lazy route transforms outside the interaction deadline.
// Component mounting and section state are still exercised through TeamSpace.
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/team/explorer/ExplorerShell';

/**
 * Leaving a section and coming back must not undo what somebody just did.
 *
 * The explorer already worked this way — mounted and hidden rather than
 * unmounted — and the reason was written down: a section change used to reset
 * the open folder and the selection. The other three sections were still
 * conditionally rendered, so a filter set in Tasks, a scroll in Accounts and a
 * half-typed invitation in Members were all discarded by a single click on
 * another tab.
 *
 * The sections are stubbed here on purpose: what is under test is the shell's
 * mounting contract, not what each section renders. A stub that counts its own
 * mounts and holds a value states that contract exactly.
 */

const mounts = { tasks: 0, accounts: 0, members: 0 };
/** How often each stub was rendered, and the props of its last render. */
const renders = { tasks: 0, accounts: 0, members: 0 };
let lastTaskProps: {
  openTaskId?: string | null;
  assignee?: string | null;
  onAssigneeApplied?: () => void;
} = {};

/** A section that remembers something, and says how often it was created. */
function stubSection(name: keyof typeof mounts) {
  return function Section(props: typeof lastTaskProps) {
    renders[name] += 1;
    if (name === 'tasks') lastTaskProps = props;
    const [value, setValue] = useState('');
    React.useEffect(() => {
      mounts[name] += 1;
    }, []);
    return (
      <div>
        <label htmlFor={`${name}-filter`}>{name} filter</label>
        <input
          id={`${name}-filter`}
          value={value}
          onChange={event => setValue(event.target.value)}
        />
        <p>{`${name} mounts: ${mounts[name]}`}</p>
      </div>
    );
  };
}

vi.mock('../apps/web/src/team/tasks/TaskSpace', () => ({ TaskSpace: stubSection('tasks') }));
vi.mock('../apps/web/src/team/launches/LaunchSpace', () => ({ LaunchSpace: () => null }));
vi.mock('../apps/web/src/team/accounts/AccountSpace', () => ({
  AccountSpace: stubSection('accounts')
}));
vi.mock('../apps/web/src/team/workspace/MembersSection', () => ({
  MembersSection: stubSection('members')
}));

const STORAGE_KEY = 'wishly.active-team.v1';

beforeEach(() => {
  mounts.tasks = 0;
  mounts.accounts = 0;
  mounts.members = 0;
  renders.tasks = renders.accounts = renders.members = 0;
  lastTaskProps = {};
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function enterSpace() {
  const team = makeTeam();
  const client = makeClient({
    listTeams: vi.fn().mockResolvedValue([team]),
    listMaterials: vi.fn().mockResolvedValue([])
  });
  localStorage.setItem(STORAGE_KEY, team.id);
  render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
  expect(await screen.findByRole('heading', { name: 'Media buyers' })).toBeTruthy();
  return { team, user: userEvent.setup() };
}

const tab = (name: 'Explorer' | 'Tasks' | 'Accounts' | 'Members') =>
  screen.getByRole('link', { name });

/**
 * A section is built out of sight when its tab is pressed and shown once it is ready (058), so
 * "it exists" is not "it is on screen": wait for the one that is shown.
 */
const shown = (label: string) =>
  waitFor(() => {
    const field = screen.getByLabelText(label);
    expect(field.closest('[hidden]')).toBeNull();
    return field;
  });

describe('switching workspace sections', () => {
  it('keeps what was typed in a section after a trip to another one', async () => {
    const { user } = await enterSpace();

    await user.click(tab('Tasks'));
    const filter = await shown('tasks filter');
    await user.type(filter, 'geo:ua');
    expect((filter as HTMLInputElement).value).toBe('geo:ua');

    await user.click(tab('Accounts'));
    await shown('accounts filter');

    await user.click(tab('Tasks'));
    // The same element, with the same value: nothing was thrown away and
    // nothing had to be restored.
    expect((screen.getByLabelText('tasks filter') as HTMLInputElement).value).toBe('geo:ua');
    expect(mounts.tasks).toBe(1);
  });

  it('creates each section once, however often the tabs are used', async () => {
    const { user } = await enterSpace();

    for (const name of ['Tasks', 'Accounts', 'Members'] as const) await user.click(tab(name));
    for (const name of ['Explorer', 'Tasks', 'Accounts', 'Members'] as const)
      await user.click(tab(name));
    await shown('members filter');

    expect(mounts).toEqual({ tasks: 1, accounts: 1, members: 1 });
  });

  it('does not build a section nobody has opened', async () => {
    await enterSpace();

    // The explorer is the landing section; paying to load the other three for
    // somebody who never leaves it is the cost this mounting rule avoids.
    expect(mounts).toEqual({ tasks: 0, accounts: 0, members: 0 });
  });

  it('builds the other sections out of sight once the space is idle', async () => {
    await enterSpace();
    expect(mounts).toEqual({ tasks: 0, accounts: 0, members: 0 });

    // A tab pressed after that finds its board already there (058).
    await waitFor(() => expect(mounts).toEqual({ tasks: 1, accounts: 1, members: 1 }), {
      timeout: 9_000,
      interval: 200
    });
    for (const label of ['tasks filter', 'accounts filter', 'members filter'])
      expect(screen.getByLabelText(label).closest('[hidden]')).toBeTruthy();
  }, 12_000);

  it('hides the sections that are not being looked at', async () => {
    const { user } = await enterSpace();

    await user.click(tab('Tasks'));
    await shown('tasks filter');
    await user.click(tab('Accounts'));
    await shown('accounts filter');

    // Still mounted, but out of the page: not visible, and not announced.
    expect(screen.getByLabelText('tasks filter').closest('[hidden]')).toBeTruthy();
    expect(screen.getByLabelText('accounts filter').closest('[hidden]')).toBeNull();
  });

  it('hands the person a link asked for to Tasks once, and replaces the address without it', async () => {
    const { team } = await enterSpace();
    const person = '11000000-0000-4000-8000-000000000002';
    window.history.pushState(null, '', `/team/${team.id}/tasks?assignee=${person}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await shown('tasks filter');
    expect(lastTaskProps.assignee).toBe(person);

    const pushState = vi.spyOn(window.history, 'pushState');
    const length = window.history.length;
    act(() => lastTaskProps.onAssigneeApplied?.());
    expect(window.location.pathname).toBe(`/team/${team.id}/tasks`);
    expect(window.location.search).toBe('');
    expect(pushState).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
    await waitFor(() => expect(lastTaskProps.assignee).toBeNull());
  });

  it('brings the task filter back with the tab that owns it', async () => {
    const { team, user } = await enterSpace();

    // A filter that lives in the address rather than in a component: leaving
    // the section used to drop it, because the tab link was rebuilt empty.
    window.history.pushState(null, '', `/team/${team.id}/tasks?account=acc-7`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await shown('tasks filter');
    expect(window.location.search).toBe('?account=acc-7');

    await user.click(tab('Accounts'));
    await shown('accounts filter');
    expect(window.location.search).toBe('');

    await user.click(tab('Tasks'));
    expect(window.location.search).toBe('?account=acc-7');
  });
});

it('discards mounted workspace content when authoritative view permission is revoked', async () => {
  const team = makeTeam();
  const client = makeClient({
    listTeams: vi.fn().mockResolvedValue([team]),
    listMaterials: vi.fn().mockResolvedValue([])
  });
  localStorage.setItem(STORAGE_KEY, team.id);
  function PermissionControl() {
    const { replaceTeams } = useTeam();
    return (
      <>
        <button
          onClick={() =>
            replaceTeams([{ ...team, permissions: { ...team.permissions, view: false } }])
          }
        >
          Revoke view
        </button>
        <button onClick={() => replaceTeams([team])}>Restore view</button>
      </>
    );
  }
  render(
    <TeamProvider realtime={false}>
      <PermissionControl />
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Media buyers' });
  await user.click(tab('Tasks'));
  await user.type(await shown('tasks filter'), 'private retained draft');
  await user.click(screen.getByRole('button', { name: 'Revoke view' }));
  expect(screen.queryByLabelText('tasks filter')).toBeNull();
  expect(screen.getByText(/permission|дозвол/i)).toBeTruthy();
  // A terminus with a way out (070, T030), not a red sentence alone on the page.
  expect(screen.getByRole('button', { name: /my spaces|моїх просторів/i })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Restore view' }));
  expect(((await shown('tasks filter')) as HTMLInputElement).value).toBe('');
});

it('brings the launch open beside its board back with the tab, and forgets one that was closed', async () => {
  vi.stubEnv('VITE_SIDE_PANEL', 'true');
  const { team, user } = await enterSpace();
  const go = (search: string) =>
    act(() => {
      window.history.pushState(null, '', `/team/${team.id}/launches${search}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

  go('?launch=launch-3');
  await user.click(tab('Members'));
  await shown('members filter');
  const launches = screen.getByRole('link', { name: 'Launches' });
  await user.click(launches);
  await waitFor(() => expect(window.location.search).toBe('?launch=launch-3'));

  go('');
  await user.click(tab('Members'));
  await shown('members filter');
  await user.click(launches);
  await waitFor(() => expect(window.location.pathname).toBe(`/team/${team.id}/launches`));
  expect(window.location.search).toBe('');
});

describe('a tab press renders what it shows once', () => {
  it('does not render a section again when the shell renders without changing what it is given', async () => {
    const { user } = await enterSpace();

    await user.click(tab('Tasks'));
    await shown('tasks filter');
    await user.click(tab('Members'));
    await shown('members filter');
    const settled = renders.tasks;
    await user.click(tab('Accounts'));
    await shown('accounts filter');
    await user.click(tab('Members'));
    await shown('members filter');

    // Tasks left the screen with nothing open: no press after that reaches it.
    expect(renders.tasks).toBe(settled);
  });

  it('tells a section that left the screen by closing what it had open', async () => {
    const { team, user } = await enterSpace();

    window.history.pushState(null, '', `/team/${team.id}/tasks?task=task-9`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await shown('tasks filter');
    await waitFor(() => expect(lastTaskProps.openTaskId).toBe('task-9'));

    await user.click(tab('Members'));
    await shown('members filter');
    expect(lastTaskProps.openTaskId).toBeNull();
  });
});
