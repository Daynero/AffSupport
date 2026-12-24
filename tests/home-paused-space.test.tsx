// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SpaceAccess, SpaceAccessTeam } from '@video-compressor/shared';

vi.mock('../apps/web/src/App.js', () => ({
  default: () => null,
  Header: () => null,
  Onboarding: () => null
}));
vi.mock('../apps/web/src/AgentContext.js', () => ({
  useAgent: () => ({
    connection: 'connected',
    capabilities: [],
    connectedOnce: true,
    toolAvailable: () => true,
    toolAvailability: () => 'ready',
    reason: null,
    attempt: null,
    reconnect: vi.fn()
  }),
  useOptionalAgent: () => null,
  useOptionalAgentStatus: () => null
}));
vi.mock('../apps/web/src/agent-lock/AgentLockProvider.js', () => ({
  useAgentLock: () => ({ mode: 'none', locked: false, explain: vi.fn() })
}));
vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import HomePage from '../apps/web/src/HomePage';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { fallbackSpaceAccess, teamApi, type TeamContextSnapshot } from '../apps/web/src/api/team';

/**
 * The owner, 2026-12-23: a paused space was an empty violet strip on the home screen — no scene,
 * no bee, no word of what happened and nothing to press. It reads as a page that failed to load.
 */
const OWNED = '11111111-1111-4111-8111-111111111111';
const JOINED = '22222222-2222-4222-8222-222222222222';

function paused(teamId: string, name: string, role: string, ownerName: string): SpaceAccessTeam {
  return {
    teamId,
    name,
    role,
    accessState: 'blocked',
    ownerName,
    tariff: { state: 'blocked', isOwner: role === 'owner', endsOn: '2026-12-18' }
  } as unknown as SpaceAccessTeam;
}

async function home(paused: SpaceAccessTeam[], teams: TeamContextSnapshot[] = []) {
  const access: SpaceAccess = { ...fallbackSpaceAccess(true), teams: paused };
  vi.spyOn(teamApi, 'getMySpaceAccess').mockResolvedValue(access);
  const navigate = vi.fn();
  render(
    <TeamProvider initialTeams={teams} realtime={false}>
      <HomePage navigate={navigate} />
    </TeamProvider>
  );
  const link = await screen.findByRole('link', { name: paused[0]!.name });
  return { navigate, tile: link.closest('li')! };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  vi.spyOn(teamApi, 'listMyInvitations').mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('draws a paused space in the same scene, says why it stands and leads to its screen', async () => {
  const { navigate, tile } = await home([paused(OWNED, 'Media', 'owner', 'Me')]);
  expect(tile.querySelector('.home-tile-bee')).not.toBeNull();
  expect(within(tile).getByText('Paused')).toBeTruthy();
  expect(within(tile).getByText(/The plan ended on .*18.*Everything is kept/u)).toBeTruthy();
  expect(within(tile).getByText('How to restore')).toBeTruthy();
  fireEvent.click(within(tile).getByRole('link', { name: 'Media' }));
  expect(navigate).toHaveBeenCalledWith(expect.stringContaining(OWNED));
});

it('does not say a plan ended in a space that has none', async () => {
  const space = paused(OWNED, 'Media', 'owner', 'Me');
  const { tile } = await home([
    { ...space, tariff: { ...space.tariff, state: 'none', endsOn: null } } as SpaceAccessTeam
  ]);
  expect(within(tile).getByText(/One plan opens one space/u)).toBeTruthy();
  expect(within(tile).queryByText(/The plan ended/u)).toBeNull();
});

it('tells a member who can restore it, not to write to us', async () => {
  const { tile } = await home([paused(JOINED, 'Studio', 'editor', 'Olha')]);
  expect(within(tile).getByText(/Its owner, Olha, can restore access/u)).toBeTruthy();
  expect(within(tile).queryByText(/write to us/u)).toBeNull();
});

it('shows every paused space, also beside a working one', async () => {
  const working = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Working',
    role: 'owner',
    permissions: {},
    connectionState: 'connected'
  } as unknown as TeamContextSnapshot;
  await home(
    [paused(OWNED, 'Media', 'owner', 'Me'), paused(JOINED, 'Studio', 'editor', 'Olha')],
    [working]
  );
  for (const name of ['Working', 'Media', 'Studio'])
    expect(screen.getByRole('link', { name })).toBeTruthy();
});
