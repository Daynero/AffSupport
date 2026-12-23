// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BackgroundReach, {
  REACH_EVERY_MS,
  REACH_START_MS
} from '../apps/web/src/team/catalog-updater/BackgroundReach';

interface Scope {
  actorId: string;
  spaceIds: string[];
  openSpaceId: () => string | null;
  isCurrent: () => boolean;
  manySpaces: boolean;
}
const space = (id: string, process = true, storageBackend: 'drive' | 'r2' = 'drive') => ({
  id,
  permissions: { process },
  storageBackend
});
const state = vi.hoisted(() => ({
  walk: vi.fn(),
  route: '/compressor',
  connection: 'connected',
  capabilities: [] as string[],
  teamWorkspace: 3,
  actor: 'person' as string | null,
  active: null as string | null,
  teams: [] as unknown[]
}));
vi.mock('../apps/web/src/AgentContext', () => ({
  useOptionalAgent: () => ({
    connection: state.connection,
    capabilities: state.capabilities,
    toolContracts: { teamWorkspace: state.teamWorkspace },
    lastKnownAgent: { instanceId: 'computer' }
  })
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () =>
    state.actor
      ? { status: 'authenticated', user: { id: state.actor } }
      : { status: 'anonymous', user: null }
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useOptionalTeam: () => ({ teams: state.teams, activeTeamId: state.active })
}));
vi.mock('../apps/web/src/lib/navigation', () => ({ useBrowserRoute: () => state.route }));
vi.mock('../apps/web/src/team/storage/spaceSignals', () => ({
  spaceOnR2: (_id: string, value: { storageBackend?: string }) => value.storageBackend === 'r2'
}));
vi.mock('../apps/web/src/team/catalog-updater/backgroundSetupAnalytics', () => ({
  observeBackgroundSetup: vi.fn()
}));
vi.mock('../apps/web/src/team/catalog-updater/walkBackgroundSpaces', () => ({
  reachBackgroundSpaces: (scope: unknown) => state.walk(scope)
}));
const scope = (n = 0) => state.walk.mock.calls[n]![0] as Scope;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(state, {
    route: '/compressor',
    connection: 'connected',
    capabilities: ['team-background-recovery', 'team-background-recovery-actor-bound'],
    teamWorkspace: 3,
    actor: 'person',
    active: null,
    teams: [space('a'), space('viewer-only', false), space('b', true, 'r2')]
  });
  state.walk.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.walk.mockReset();
});

it('walks the spaces where the person may process files from any page, again and again', async () => {
  const { container } = render(<BackgroundReach />);
  expect(container.innerHTML).toBe('');
  await pass(REACH_START_MS - 1);
  expect(state.walk).not.toHaveBeenCalled();
  await pass(1);
  expect(scope()).toMatchObject({ actorId: 'person', spaceIds: ['a', 'b'], manySpaces: false });
  await pass(REACH_EVERY_MS);
  expect(state.walk).toHaveBeenCalledTimes(2);
});

it('leaves a space to itself only while it is on the screen', async () => {
  state.active = 'a';
  const view = render(<BackgroundReach />);
  await pass(REACH_START_MS);
  // Behind a tool nothing else looks after the last space.
  expect(scope().openSpaceId()).toBeNull();
  state.route = '/team/a';
  view.rerender(<BackgroundReach />);
  expect(scope().openSpaceId()).toBe('a');
});

it('waits for a person, a computer and spaces, and stops with any of them', async () => {
  state.connection = 'offline';
  const view = render(<BackgroundReach />);
  await pass(REACH_START_MS);
  expect(state.walk).not.toHaveBeenCalled();
  state.connection = 'connected';
  view.rerender(<BackgroundReach />);
  await pass(REACH_START_MS);
  expect(state.walk).toHaveBeenCalledTimes(1);
  state.actor = null;
  view.rerender(<BackgroundReach />);
  expect(scope().isCurrent()).toBe(false);
  await pass(REACH_EVERY_MS);
  expect(state.walk).toHaveBeenCalledTimes(1);
});

it('says how many spaces this Soty keeps, and spares an old one the R2 spaces', async () => {
  state.teamWorkspace = 2;
  state.capabilities = [...state.capabilities, 'team-background-recovery-many-spaces'];
  render(<BackgroundReach />);
  await pass(REACH_START_MS);
  expect(scope()).toMatchObject({ spaceIds: ['a'], manySpaces: true });
});
