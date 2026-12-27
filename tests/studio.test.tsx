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
import { featureFlags, unlockFeature } from '../apps/web/src/lib/feature-flags';
import { FeatureLockQuestion } from '../apps/web/src/components/FeatureLockDialog';
import { makeClient, makeTeam } from './team-space-fixtures';
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/studio/StudioSection';
import '../apps/web/src/inserts/InsertsPage';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { INITIAL_SETUP } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { blankData, composeKey } from '../apps/web/src/inserts/project';
import { usePublishStudioActivity } from '../apps/web/src/studio/activity';
import { AGENT_TOOL_CONTRACTS } from '@video-compressor/shared';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { rememberBegun } from '../apps/web/src/studio/project/begun';
import { projectStore } from '../apps/web/src/studio/project/store';

// The space's files are another helper's module; the studio only needs one that answers nothing.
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

/*
 * The studio (owner, 2026-12-13): auto inserts are no longer a page of their own but a tool in
 * a space's «Студія» tab, working on that space. Not a video studio: its tools say what they
 * make (video now, images and text later). Since the owner's word of 2026-12-27 it is open to
 * everyone; the question a closed tab asks stays, for the day the flag has to go back.
 */

const agentStatus = vi.hoisted(() => ({
  connection: 'disconnected' as string,
  connectedOnce: false,
  capabilities: [] as string[],
  toolContracts: {} as Record<string, number>
}));

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => agentStatus,
  useAgent: () => agentStatus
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
  agentStatus.capabilities = [];
});

afterEach(() => {
  restoreDatabase();
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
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
    expect(screenOf(`/team/${SPACE}/studio/inserts`)).toBe('team_studio');
  });

  it('has auto inserts and replace inserts as its tools, and no tool for an unknown id', () => {
    expect(STUDIO_TOOLS.map(tool => [tool.id, tool.kind])).toEqual([
      ['inserts', 'video'],
      ['reinsert', 'video']
    ]);
    expect(studioToolById('inserts')?.title).toBe('insertsPageTitle');
    expect(studioToolById('reinsert')?.title).toBe('reinsertPageTitle');
    expect(studioToolById('nope')).toBeNull();
    expect(studioToolById(null)).toBeNull();
  });
});

describe('the studio tab, if the studio is ever closed again', () => {
  beforeEach(() => {
    featureFlags.studio.protected = true;
  });
  afterEach(() => {
    featureFlags.studio.protected = false;
  });

  it('is shown while locked, and asks first: not now stays where it was', async () => {
    // With the landing editor in the build the tab opens for everyone, and only a montage asks.
    vi.stubEnv('VITE_LANDING_EDITOR', 'off');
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
    vi.stubEnv('VITE_LANDING_EDITOR', 'off');
    const user = userEvent.setup();
    enter(`/team/${SPACE}`);
    await user.click(within(await sections()).getByRole('link', { name: 'Studio' }));
    await user.click(await screen.findByRole('button', { name: 'Got it, open the tool' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/studio`));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Still under construction' })).toBeNull();
    expect(localStorage.getItem(UNLOCK)).toBe('true');
  }, 15_000);

  it('stays shut on its address while locked, and opens once acknowledged', async () => {
    vi.stubEnv('VITE_LANDING_EDITOR', 'off');
    // The question itself is asked over the app (ProtectedSoty, page-transitions.test.tsx).
    enter(`/team/${SPACE}/studio`);
    await sections();
    expect(screen.queryByRole('heading', { name: 'Studio' })).toBeNull();
    act(() => unlockFeature('studio'));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
    expect(within(await sections()).getByRole('link', { name: 'Studio' })).toBeTruthy();
    expect(localStorage.getItem(UNLOCK)).toBe('true');
  }, 15_000);
});

describe('the studio tab', () => {
  it('opens from the tab at once, and asks nobody', async () => {
    const user = userEvent.setup();
    enter(`/team/${SPACE}`);
    await user.click(within(await sections()).getByRole('link', { name: 'Studio' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/studio`));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(UNLOCK)).toBeNull();
  }, 15_000);

  it('stands after Launches and leads to the studio', async () => {
    enter(`/team/${SPACE}`);
    const nav = await sections();
    const tab = within(nav).getByRole('link', { name: 'Studio' });
    expect(tab.getAttribute('href')).toBe(`/team/${SPACE}/studio`);
    const names = within(nav)
      .getAllByRole('link')
      .map(link => link.textContent);
    expect(names.indexOf('Studio')).toBe(names.indexOf('Launches') + 1);
  }, 15_000);

  it('shows the projects of the person newest first, each a link to its address', async () => {
    const store = projectStore(JSON.stringify([privateCacheActor(), SPACE]));
    const base = {
      tool: 'inserts',
      cover: null,
      variations: 1,
      durationMs: 65_000,
      ready: [],
      createdAt: 1
    };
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
    enter(`/team/${SPACE}/studio`);
    // While the list is read the button stands over it; on an empty home it is in the middle.
    await screen.findByText('Your projects will be here');
    // With two tools and a landing the button opens a menu of them.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Auto inserts' }));
    await waitFor(() =>
      expect(window.location.pathname).toMatch(
        new RegExp(`^/team/${SPACE}/studio/inserts/[0-9a-f-]{36}$`)
      )
    );
    // A new montage opens on its one step, with no app needed to look at it.
    expect(await screen.findByRole('button', { name: 'Choose a video with a voice' })).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe(`/team/${SPACE}/studio`));
  }, 15_000);

  it('deletes a project only after the question is answered', async () => {
    const user = userEvent.setup();
    const scope = JSON.stringify([privateCacheActor(), SPACE]);
    const store = projectStore(scope);
    await store.save({
      id: PROJECT,
      tool: 'inserts',
      name: 'First cut',
      cover: null,
      variations: 1,
      durationMs: null,
      ready: [],
      createdAt: 1,
      revision: 0,
      data: null
    });
    enter(`/team/${SPACE}/studio`);
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the project “First cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    expect(await screen.findByText('Delete the project “First cut”?')).toBeTruthy();
    expect(await store.list()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(0));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
  }, 15_000);
});

describe('the studio tab, around the files', () => {
  it('builds no explorer for a space opened straight in the studio, and builds it once it is entered', async () => {
    const user = userEvent.setup();
    enter(`/team/${SPACE}/studio`);
    await screen.findByText('Your projects will be here');
    expect(document.querySelector('[data-section-panel="explorer"]')).toBeNull();
    await user.click(within(await sections()).getByRole('link', { name: 'Explorer' }));
    await waitFor(() =>
      expect(document.querySelector('[data-section-panel="explorer"]')).not.toBeNull()
    );
    await user.click(within(await sections()).getByRole('link', { name: 'Studio' }));
    await screen.findByText('Your projects will be here');
    // Gone to and from, it is still there: what was built is not thrown away.
    expect(document.querySelector('[data-section-panel="explorer"]')).not.toBeNull();
  }, 15_000);

  it('starts a project of the second tool on its own address, from the same button', async () => {
    const user = userEvent.setup();
    enter(`/team/${SPACE}/studio`);
    await screen.findByText('Your projects will be here');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Replace inserts' }));
    await waitFor(() =>
      expect(window.location.pathname).toMatch(
        new RegExp(`^/team/${SPACE}/studio/reinsert/[0-9a-f-]{36}$`)
      )
    );
    expect(await screen.findByRole('button', { name: 'Choose a finished video' })).toBeTruthy();
  }, 15_000);

  it('has one action on an empty home: the one that starts a montage', async () => {
    enter(`/team/${SPACE}/studio`);
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
    const panel = document.querySelector<HTMLElement>('[data-section-panel="studio"]')!;
    expect(
      within(panel)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Create']);
  }, 15_000);

  describe('work done in a project that is not on screen', () => {
    const scope = JSON.stringify([privateCacheActor(), SPACE]);
    function Working({ percent }: { percent: number | null }) {
      usePublishStudioActivity(scope, 'inserts', PROJECT, 'Exporting', percent);
      return null;
    }
    const withWork = (percent: number | null) => (
      <>
        <Working percent={percent} />
      </>
    );

    it('shows a ring with its percent on the Studio tab while another tab is open', async () => {
      enter(`/team/${SPACE}`);
      const nav = await sections();
      expect(within(nav).queryByRole('progressbar')).toBeNull();
      const work = render(withWork(40));
      const ring = await within(nav).findByRole('progressbar', { name: 'Exporting' });
      expect(ring.getAttribute('aria-valuenow')).toBe('40');
      work.rerender(withWork(65));
      await waitFor(() =>
        expect(
          within(nav).getByRole('progressbar', { name: 'Exporting' }).getAttribute('aria-valuenow')
        ).toBe('65')
      );
    }, 15_000);

    it('shows a spinner instead when the work cannot tell how far it is, and nothing once it ends', async () => {
      enter(`/team/${SPACE}`);
      const nav = await sections();
      const work = render(withWork(null));
      expect(await within(nav).findByRole('status', { name: 'Exporting' })).toBeTruthy();
      expect(within(nav).queryByRole('progressbar')).toBeNull();
      work.unmount();
      await waitFor(() =>
        expect(within(nav).queryByRole('status', { name: 'Exporting' })).toBeNull()
      );
    }, 15_000);
  });
});

describe('auto inserts inside the studio', () => {
  const scope = JSON.stringify([privateCacheActor(), SPACE]);

  it('work on the space of the tab, with no space of their own to choose', async () => {
    // A montage that was just begun here: an empty one, not a link to a project that is gone.
    rememberBegun(PROJECT);
    enter(OPEN);
    expect(await screen.findByRole('button', { name: 'Choose a video with a voice' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Space' })).toBeNull();
  }, 15_000);

  it('ask for an update in the export window when the local app cannot make inserts', async () => {
    const user = userEvent.setup();
    agentStatus.connection = 'connected';
    agentStatus.connectedOnce = true;
    agentStatus.capabilities = ['native-app-updates-v1'];
    // A montage that is made and listened to: nothing is left to read, so only the export needs the app.
    const recipe = { ...INITIAL_SETUP, voice: { id: 'voice', name: 'voice.mp4' } };
    await projectStore(scope).save({
      id: PROJECT,
      tool: 'inserts',
      name: 'voice',
      cover: null,
      variations: 1,
      durationMs: 20_000,
      ready: [],
      createdAt: 1,
      revision: 0,
      data: {
        ...blankData(recipe),
        composed: composeKey(recipe),
        voice: {
          id: 'voice',
          contentId: null,
          fromTranscript: false,
          analysis: {
            durationMs: 20_000,
            width: 1080,
            height: 1920,
            frameRate: 30,
            hasAudio: true,
            language: 'en',
            words: []
          }
        },
        docs: [blankDoc()]
      }
    });
    enter(OPEN);
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    expect(await screen.findByText('Update Soty on this computer to make inserts.')).toBeTruthy();
  }, 15_000);

  it('say so in a space where they cannot run', async () => {
    enter(OPEN, makeTeam({ storageBackend: 'drive' }));
    expect(await screen.findByText('The Studio is not available here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Choose a video/ })).toBeNull();
  }, 15_000);

  it('turn the draft saved before projects into a project, and start no work by opening the studio', async () => {
    agentStatus.connection = 'connected';
    agentStatus.connectedOnce = true;
    agentStatus.toolContracts = { ...AGENT_TOOL_CONTRACTS };
    localStorage.setItem(
      'soty.studio.v1.' + scope,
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
    enter(`/team/${SPACE}/studio`);
    const link = await screen.findByRole('link', { name: 'voice' });
    expect(link.getAttribute('href')).toMatch(new RegExp(`^/team/${SPACE}/studio/inserts/draft-`));
    await new Promise(resolve => setTimeout(resolve, 300));
    // Nothing was deleted: the old key is only renamed, and nothing was asked of the server.
    expect(localStorage.getItem('soty.studio.v1.' + scope)).toBeNull();
    expect(localStorage.getItem('soty.studio.v1.adopted.' + scope)).not.toBeNull();
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/inserts'))).toEqual([]);
  }, 15_000);
});
