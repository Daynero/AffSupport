// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { LaunchCard } from '../apps/web/src/team/launches/LaunchCard';
import { teamApi } from '../apps/web/src/api/team';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { projectStore } from '../apps/web/src/studio/project/store';
import { makeClient, makeTeam } from './team-space-fixtures';
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/studio/StudioSection';

/*
 * 089 (US6.2): «Створити завдання» on the thing itself — a launch, a Studio project. The task
 * is named after the thing, its brief is the thing's address, and the toast offers «Open».
 */

vi.mock('../apps/web/src/studio/media/library', () => ({
  createSpaceMedia: () => ({
    facts: () => null,
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
    hold: () => undefined,
    renew: async () => {},
    subscribe: () => () => {},
    remember: () => {},
    refresh: async () => {},
    dispose: () => {}
  })
}));

// The Studio's home asks the app for the last landings; here there is no app.
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgent: () => ({ connection: 'disconnected', capabilities: [] })
}));

const SPACE = '20000000-0000-4000-8000-000000000001';
const PROJECT = '30000000-0000-4000-8000-000000000001';
let restoreDatabase = () => {};

beforeEach(() => {
  restoreDatabase = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.setItem('language', 'en');
  localStorage.setItem('wishly.feature-unlock.studio', 'true');
});
afterEach(() => {
  restoreDatabase();
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

async function keepProject(name: string) {
  await projectStore(JSON.stringify([privateCacheActor(), SPACE])).save({
    id: PROJECT,
    tool: 'inserts',
    name,
    cover: null,
    variations: 1,
    durationMs: null,
    ready: [],
    createdAt: 1,
    revision: 0,
    data: null
  });
}

function enterStudio(permissions = DEFAULT_ROLE_PERMISSIONS.owner) {
  const team = makeTeam({ storageBackend: 'r2', permissions });
  localStorage.setItem('wishly.active-team.v1', team.id);
  window.history.replaceState(null, '', `/team/${SPACE}/studio`);
  return render(
    <TeamProvider realtime={false}>
      <TeamSpace
        client={makeClient({ listTeams: vi.fn().mockResolvedValue([team]) })}
        directAddMode="disabled"
      />
    </TeamProvider>
  );
}

it('makes a task from a Studio project: its name, its address, and a way to open it', async () => {
  const user = userEvent.setup();
  const created = vi
    .spyOn(teamApi, 'createTask')
    .mockResolvedValue({ id: 'task-1', title: 'First cut' } as never);
  await keepProject('First cut');
  enterStudio();
  await user.click(
    await screen.findByRole('button', { name: 'Actions with the project “First cut”' })
  );
  await user.click(await screen.findByRole('menuitem', { name: 'Create task' }));
  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(created).toHaveBeenCalledWith({
    teamId: SPACE,
    title: 'First cut',
    note: `${window.location.origin}/team/${SPACE}/studio/inserts/${PROJECT}`
  });
  expect(await screen.findByText('Task “First cut” created')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Open' }));
  await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/tasks`));
  expect(window.location.search).toBe('?task=task-1');
}, 20_000);

it('cuts a long project name to the 160 letters a title holds', async () => {
  const user = userEvent.setup();
  const created = vi
    .spyOn(teamApi, 'createTask')
    .mockResolvedValue({ id: 'task-2', title: 'x' } as never);
  await keepProject('я'.repeat(200));
  enterStudio();
  await user.click(await screen.findByRole('button', { name: /^Actions with the project/u }));
  await user.click(await screen.findByRole('menuitem', { name: 'Create task' }));
  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect([...created.mock.calls[0]![0].title]).toHaveLength(160);
}, 20_000);

it('offers no «Create task» on a project to someone who may not edit', async () => {
  const user = userEvent.setup();
  await keepProject('First cut');
  enterStudio({ ...DEFAULT_ROLE_PERMISSIONS.owner, edit: false } as never);
  await user.click(
    await screen.findByRole('button', { name: 'Actions with the project “First cut”' })
  );
  await screen.findByRole('menuitem', { name: 'Remove' });
  expect(screen.queryByRole('menuitem', { name: 'Create task' })).toBeNull();
}, 20_000);

it('puts «Create task» in a launch card menu only when it is given', async () => {
  const user = userEvent.setup();
  const launch = {
    id: 'launch-one',
    version: '1',
    launchDate: null,
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'other',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [],
    generationState: null
  } as never;
  const make = vi.fn();
  const { rerender } = render(
    <LaunchCard value={launch} onOpen={vi.fn()} onCopyLink={vi.fn()} onCreateTask={make} />
  );
  await user.click(screen.getByRole('button', { name: 'Launch actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Create task' }));
  expect(make).toHaveBeenCalledOnce();
  rerender(<LaunchCard value={launch} onOpen={vi.fn()} onCopyLink={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Launch actions' }));
  await screen.findByRole('menuitem', { name: 'Copy link to launch' });
  expect(screen.queryByRole('menuitem', { name: 'Create task' })).toBeNull();
});
