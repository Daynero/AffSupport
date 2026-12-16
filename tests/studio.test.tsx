// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { buildTeamRoute, parseTeamRoute } from '../apps/web/src/team/routes';
import { screenOf, motionBetween } from '../apps/web/src/lib/motion-registry';
import { STUDIO_TOOLS, studioToolById } from '../apps/web/src/studio/tools';
import { unlockFeature } from '../apps/web/src/lib/feature-flags';
import { FeatureLockQuestion } from '../apps/web/src/components/FeatureLockDialog';
import { makeClient, makeTeam } from './team-space-fixtures';
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/studio/StudioSection';
import '../apps/web/src/inserts/InsertsPage';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { INITIAL_SETUP } from '../apps/web/src/inserts/job';
import { AGENT_TOOL_CONTRACTS } from '@video-compressor/shared';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { projectStore } from '../apps/web/src/studio/project/store';

// The space's files are another helper's module; the studio only needs one that answers nothing.
vi.mock('../apps/web/src/studio/media/library', () => ({
  createSpaceMedia: () => ({
    facts: () => null,
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
    renew: async () => {},
    subscribe: () => () => {},
    remember: () => {},
    refresh: async () => {},
    dispose: () => {}
  })
}));

/*
 * The studio (owner, 2026-12-13): auto inserts are no longer a page of their own but a tool in
 * a space's «Студія» tab, working on that space. Not a video studio: its tools say what they
 * make (video now, images and text later). The tab is behind the same acknowledgement the page
 * was: it is always there, and asks before it opens while this browser has not said it knows.
 */

const agentStatus = vi.hoisted(() => ({
  connection: 'disconnected' as string,
  connectedOnce: false,
  toolContracts: {} as Record<string, number>
}));

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => agentStatus
}));

const UNLOCK = 'wishly.feature-unlock.studio';
const SPACE = '20000000-0000-4000-8000-000000000001';
const PROJECT = '30000000-0000-4000-8000-000000000001';
const OPEN = `/team/${SPACE}/studio/inserts/${PROJECT}`;
let restoreDatabase = () => {};

beforeEach(() => {
  restoreDatabase = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.setItem('language', 'en');
  agentStatus.connection = 'disconnected';
  agentStatus.connectedOnce = false;
  agentStatus.toolContracts = {};
});

afterEach(() => {
  restoreDatabase();
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

function enter(route: string, team = makeTeam({ storageBackend: 'r2' })) {
  localStorage.setItem('wishly.active-team.v1', team.id);
  window.history.replaceState(null, '', route);
  const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
  return render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
      {/* The app shell's: the question a locked tab asks (ProtectedSoty). */}
      <FeatureLockQuestion />
    </TeamProvider>
  );
}

const sections = () => screen.findByRole('navigation', { name: 'Space sections' });

describe('the studio address', () => {
  it('names the open tool as a path segment and reads it back', () => {
    const route = buildTeamRoute({
      spaceId: SPACE,
      section: 'studio',
      query: { studioTool: 'inserts' }
    });
    expect(route).toBe(`/team/${SPACE}/studio/inserts`);
    expect(parseTeamRoute(route)).toMatchObject({
      kind: 'space',
      section: 'studio',
      query: { studioTool: 'inserts' }
    });
    expect(buildTeamRoute({ spaceId: SPACE, section: 'studio' })).toBe(`/team/${SPACE}/studio`);
    expect(
      buildTeamRoute({
        spaceId: SPACE,
        section: 'studio',
        query: { studioTool: 'inserts', studioProject: PROJECT }
      })
    ).toBe(OPEN);
    expect(parseTeamRoute(OPEN)).toMatchObject({
      section: 'studio',
      query: { studioTool: 'inserts', studioProject: PROJECT }
    });
    // A project without its tool names nothing.
    expect(
      buildTeamRoute({ spaceId: SPACE, section: 'studio', query: { studioProject: PROJECT } })
    ).toBe(`/team/${SPACE}/studio`);
    expect(parseTeamRoute(`/team/${SPACE}/studio`)).toMatchObject({ section: 'studio' });
  });

  it('keeps a tool only in the studio, and keeps the space’s surfaces over it', () => {
    expect(
      buildTeamRoute({ spaceId: SPACE, section: 'tasks', query: { studioTool: 'inserts' } })
    ).toBe(`/team/${SPACE}/tasks`);
    const parsedTasks = parseTeamRoute(`/team/${SPACE}/tasks/inserts`);
    expect(parsedTasks?.kind === 'space' && parsedTasks.query.studioTool).toBeFalsy();
    const settings = buildTeamRoute({
      spaceId: SPACE,
      section: 'studio',
      query: { studioTool: 'inserts', settings: true }
    });
    expect(settings).toBe(`/team/${SPACE}/studio/inserts?settings=1`);
    expect(parseTeamRoute(settings)).toMatchObject({
      section: 'studio',
      query: { studioTool: 'inserts', settings: true }
    });
  });

  it('moves into the studio as a section, and between its list and a tool as nothing', () => {
    expect(motionBetween(`/team/${SPACE}`, `/team/${SPACE}/studio`)).toBe('section');
    expect(motionBetween(`/team/${SPACE}/studio`, `/team/${SPACE}/members`)).toBe('section');
    expect(motionBetween(`/team/${SPACE}/studio`, `/team/${SPACE}/studio/inserts`)).toBe('none');
    expect(screenOf(`/team/${SPACE}/studio/inserts`)).toBe('other');
  });

  it('has auto inserts as its one tool, and no tool for an unknown id', () => {
    expect(STUDIO_TOOLS.map(tool => [tool.id, tool.kind])).toEqual([['inserts', 'video']]);
    expect(studioToolById('inserts')?.title).toBe('insertsPageTitle');
    expect(studioToolById('nope')).toBeNull();
    expect(studioToolById(null)).toBeNull();
  });
});

describe('the studio tab', () => {
  it('is shown while locked, and asks first: not now stays where it was', async () => {
    const user = userEvent.setup();
    enter(`/team/${SPACE}`);
    const nav = await sections();
    const tab = within(nav).getByRole('link', { name: 'Studio' });
    expect(tab.getAttribute('href')).toBe(`/team/${SPACE}/studio`);
    const before = window.location.pathname;
    await user.click(tab);
    expect(await screen.findByRole('heading', { name: 'Still under construction' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Still under construction' })).toBeNull()
    );
    expect(window.location.pathname).toBe(before);
    expect(screen.queryByRole('heading', { name: 'Studio' })).toBeNull();
    expect(document.querySelector('[data-section-panel="studio"]')).toBeNull();
    expect(localStorage.getItem(UNLOCK)).toBeNull();
  }, 15_000);

  it('opens once the question is answered from the tab', async () => {
    const user = userEvent.setup();
    enter(`/team/${SPACE}`);
    await user.click(within(await sections()).getByRole('link', { name: 'Studio' }));
    await user.click(await screen.findByRole('button', { name: 'Got it, open the tool' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/studio`));
    expect(await screen.findByText('Your montages will be here')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Still under construction' })).toBeNull();
    expect(localStorage.getItem(UNLOCK)).toBe('true');
  }, 15_000);

  it('stands after Launches once acknowledged and leads to the studio', async () => {
    localStorage.setItem(UNLOCK, 'true');
    enter(`/team/${SPACE}`);
    const nav = await sections();
    const tab = within(nav).getByRole('link', { name: 'Studio' });
    expect(tab.getAttribute('href')).toBe(`/team/${SPACE}/studio`);
    const names = within(nav)
      .getAllByRole('link')
      .map(link => link.textContent);
    expect(names.indexOf('Studio')).toBe(names.indexOf('Launches') + 1);
  }, 15_000);

  it('stays shut on its address while locked, and opens once acknowledged', async () => {
    // The question itself is asked over the app (ProtectedSoty, page-transitions.test.tsx).
    enter(`/team/${SPACE}/studio`);
    await sections();
    expect(screen.queryByRole('heading', { name: 'Studio' })).toBeNull();
    act(() => unlockFeature('studio'));
    expect(await screen.findByText('Your montages will be here')).toBeTruthy();
    expect(within(await sections()).getByRole('link', { name: 'Studio' })).toBeTruthy();
    expect(localStorage.getItem(UNLOCK)).toBe('true');
  }, 15_000);

  it('shows the projects of the person newest first, each a link to its address', async () => {
    localStorage.setItem(UNLOCK, 'true');
    const store = projectStore(JSON.stringify([privateCacheActor(), SPACE]));
    const base = { tool: 'inserts', cover: null, variations: 1, durationMs: 65_000, createdAt: 1 };
    await store.save({ ...base, id: PROJECT, name: 'First cut', revision: 0, data: null });
    await new Promise(resolve => setTimeout(resolve, 5));
    await store.save({ ...base, id: 'other', name: 'Second cut', revision: 0, data: null });
    enter(`/team/${SPACE}/studio`);
    const links = await screen.findAllByRole('link', { name: /cut$/ });
    expect(links.map(link => link.textContent)).toEqual(['Second cut', 'First cut']);
    expect(links[1]?.getAttribute('href')).toBe(OPEN);
    expect(screen.getAllByText('1:05')).toHaveLength(2);
  }, 15_000);

  it('starts a project on a new address, and the home is one step back', async () => {
    const user = userEvent.setup();
    localStorage.setItem(UNLOCK, 'true');
    enter(`/team/${SPACE}/studio`);
    await user.click(await screen.findByRole('button', { name: 'New edit' }));
    await waitFor(() =>
      expect(window.location.pathname).toMatch(
        new RegExp(`^/team/${SPACE}/studio/inserts/[0-9a-f-]{36}$`)
      )
    );
    expect(
      await screen.findByText(
        'Open Soty on this computer: it reads the video and renders the result.'
      )
    ).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/studio`));
  }, 15_000);

  it('deletes a project only after the question is answered', async () => {
    const user = userEvent.setup();
    localStorage.setItem(UNLOCK, 'true');
    const scope = JSON.stringify([privateCacheActor(), SPACE]);
    const store = projectStore(scope);
    await store.save({
      id: PROJECT,
      tool: 'inserts',
      name: 'First cut',
      cover: null,
      variations: 1,
      durationMs: null,
      createdAt: 1,
      revision: 0,
      data: null
    });
    enter(`/team/${SPACE}/studio`);
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the montage “First cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    expect(await screen.findByText('Delete the montage “First cut”?')).toBeTruthy();
    expect(await store.list()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(0));
    expect(await screen.findByText('Your montages will be here')).toBeTruthy();
  }, 15_000);
});

describe('auto inserts inside the studio', () => {
  it('work on the space of the tab, with no space of their own to choose', async () => {
    localStorage.setItem(UNLOCK, 'true');
    enter(OPEN);
    // Soty is not on this computer: the tool says what it needs, as the home tile did.
    expect(
      await screen.findByText(
        'Open Soty on this computer: it reads the video and renders the result.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Space' })).toBeNull();
  }, 15_000);

  it('ask for an update when the local app cannot make inserts', async () => {
    localStorage.setItem(UNLOCK, 'true');
    agentStatus.connection = 'connected';
    agentStatus.connectedOnce = true;
    enter(OPEN);
    expect(await screen.findByText('Update Soty on this computer to make inserts.')).toBeTruthy();
  }, 15_000);

  it('say so in a space where they cannot run', async () => {
    localStorage.setItem(UNLOCK, 'true');
    enter(OPEN, makeTeam({ storageBackend: 'drive' }));
    expect(await screen.findByText('Auto inserts are not available here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Choose a video/ })).toBeNull();
  }, 15_000);

  it('keep a saved edit waiting for the click: opening the studio starts no work', async () => {
    localStorage.setItem(UNLOCK, 'true');
    agentStatus.connection = 'connected';
    agentStatus.connectedOnce = true;
    agentStatus.toolContracts = { ...AGENT_TOOL_CONTRACTS };
    localStorage.setItem(
      'soty.studio.v1.' + JSON.stringify([privateCacheActor(), SPACE]),
      JSON.stringify({
        setup: {
          ...INITIAL_SETUP,
          voice: { id: 'voice', name: 'voice.mp4' },
          folders: [
            {
              id: 'f',
              name: 'Clips',
              capped: false,
              groups: [{ id: 'g', path: ['Clips'], clips: 3, description: '', off: false }]
            }
          ]
        },
        versions: {},
        plans: [{ placements: [] }],
        edits: {},
        variation: '0',
        planKey: ''
      })
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    enter(OPEN);
    const restore = await screen.findByRole('button', { name: 'Restore edit' });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/inserts'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Restore edit' })).toBe(restore);
  }, 15_000);
});
