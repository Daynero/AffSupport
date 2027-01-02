// @vitest-environment jsdom
/** One window at a time: the welcome waits while the address keeps another window open. */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { windowInAddress } from '../apps/web/src/lib/window-in-address';
import { buildTeamRoute, parseTeamRoute } from '../apps/web/src/team/routes';

/** The shell's neighbours are not what is asked here: each is its children, or nothing. */
const h = vi.hoisted(() => ({
  through: ({ children }: { children?: unknown }) => children ?? null,
  none: () => null
}));
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<object>()),
  AgentProvider: h.through,
  useAgentStatus: () => ({ connection: 'connected', settledConnection: 'connected' })
}));
vi.mock('../apps/web/src/agent-lock/AgentLockProvider', () => ({ AgentLockProvider: h.through }));
vi.mock('../apps/web/src/App', () => ({ Header: h.none }));
vi.mock('../apps/web/src/auth/AuthScreens', () => ({
  ProfileOnboarding: () => <p>the welcome</p>
}));
vi.mock('../apps/web/src/HomePage', () => ({ default: h.none }));
vi.mock('../apps/web/src/components/ReleaseTesterGate', () => ({ ReleaseTesterGate: h.through }));
vi.mock('../apps/web/src/components/NextChannelBadge', () => ({ NextChannelBadge: h.none }));
vi.mock('../apps/web/src/knowledge/KnowledgeBoot', () => ({ KnowledgeBoot: h.none }));
vi.mock('../apps/web/src/lib/power', () => ({ PowerProvider: h.through }));
vi.mock('../apps/web/src/updates/AutoReload', () => ({ AutoReload: h.none }));
vi.mock('../apps/web/src/updates/UpdateCenter', () => ({ UpdateCenter: h.through }));
vi.mock('../apps/web/src/updates/whats-new/WhatsNewBoot', () => ({ WhatsNewBoot: h.none }));
vi.mock('../apps/web/src/team/TeamContext', () => ({ TeamProvider: h.through }));
vi.mock('../apps/web/src/team/space-folder/FolderSignOut', () => ({ FolderSignOut: h.none }));
vi.mock('../apps/web/src/team/catalog-updater/BackgroundReach', () => ({ default: h.none }));
vi.mock('../apps/web/src/tools/ToolDeck', () => ({ ToolDeck: h.none }));
const { default: ProtectedSoty } = await import('../apps/web/src/ProtectedSoty');

afterEach(cleanup);

const SPACE = '10000000-0000-4000-8000-0000000000a1';

it.each([
  ['the settings', { settings: true, settingsTab: 'inserts' as const }],
  ['the background work', { updater: true }],
  ['the history', { history: true }],
  ['the palette', { palette: true }],
  ['a processing', { process: true }],
  ['the folder on this computer', { spaceFolder: true }]
])('sees %s in the address', (_, query) => {
  expect(windowInAddress(buildTeamRoute({ spaceId: SPACE, section: 'explorer', query }))).toBe(
    true
  );
});

it('sees a task, the quick launch and the short address of the settings', () => {
  const task = buildTeamRoute({ spaceId: SPACE, section: 'tasks', query: { taskId: SPACE } });
  const quick = buildTeamRoute({ spaceId: SPACE, section: 'launches', query: { quick: true } });
  const short = `/team/${SPACE}/settings`;
  expect(parseTeamRoute(short)).toMatchObject({ query: { settings: true } });
  expect([task, quick, short].map(windowInAddress)).toEqual([true, true, true]);
});

it('sees none on a page', () => {
  const launch = { launchId: SPACE, launchTab: 'settings' as const };
  expect(
    [
      '/',
      '/account',
      '/compressor',
      buildTeamRoute({ spaceId: SPACE, section: 'explorer', query: { q: 'settings' } }),
      buildTeamRoute({ spaceId: SPACE, section: 'tasks' }),
      buildTeamRoute({ spaceId: SPACE, section: 'launches', query: launch })
    ].map(windowInAddress)
  ).toEqual([false, false, false, false, false, false]);
});

it('comes once the settings the address opened are closed', () => {
  const path = '/compressor';
  const { rerender } = render(<ProtectedSoty path={path} route={`${path}?settings=1`} />);
  expect(screen.queryByText('the welcome')).toBeNull();
  rerender(<ProtectedSoty path={path} route={path} />);
  expect(screen.getByText('the welcome')).toBeTruthy();
});
