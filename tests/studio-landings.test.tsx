// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clapperboard, Replace } from 'lucide-react';
import { StudioSection, type LandingEditorSlot } from '../apps/web/src/studio/StudioSection';
import { ToastProvider } from '../apps/web/src/components/toast';
import { projectStore } from '../apps/web/src/studio/project/store';
import type { StudioTool } from '../apps/web/src/studio/tools';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { LANDING_TOOL } from '../apps/web/src/team/routes';

/**
 * The landing editor lives in the Studio (097), and it is for everyone who had it: every member
 * of every space, whatever the space is stored on. Montages stay where they were, only on Soty
 * storage and for a person who may run tools.
 */

const access = vi.hoisted(() => ({ backend: 'r2', process: true }));
const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));

vi.mock('../apps/web/src/lib/navigation', async importOriginal => ({
  ...(await importOriginal<object>()),
  navigateTo: nav.navigateTo
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({
    teams: [
      { id: 'space', storageBackend: access.backend, permissions: { process: access.process } }
    ],
    can: () => false,
    notifyStateChanged: () => undefined
  })
}));
vi.mock('../apps/web/src/studio/landings', () => ({
  useRecentLandings: () => [
    { id: 'l1', name: 'My landing', openedAt: '2026-12-20T10:00:00.000Z', picture: null }
  ]
}));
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

const tool = (id: string, title: StudioTool['title'], icon: StudioTool['icon']): StudioTool => ({
  id,
  kind: 'video',
  title,
  icon,
  Component: () => <p>montage tool</p>,
  preload: () => {}
});
const TOOLS = [
  tool('inserts', 'insertsPageTitle', Clapperboard),
  tool('reinsert', 'reinsertPageTitle', Replace)
];

const Editor: LandingEditorSlot = ({ project }) => <p>editor {project ?? 'start'}</p>;

const routeFor = (tool: string | null, project?: string | null) =>
  tool ? `/${tool}/${project ?? ''}` : '/';

function section(
  Landing: LandingEditorSlot | null,
  tool: string | null = null,
  project: string | null = null
) {
  return (
    <ToastProvider>
      <StudioSection
        teamId="space"
        tools={TOOLS}
        Viewer={() => null}
        Landing={Landing}
        tool={tool}
        project={project}
        shown
        routeFor={routeFor}
      />
    </ToastProvider>
  );
}

/** How many times the list of montages was read from this browser's storage. */
let reads = 0;
let restore = () => {};

beforeEach(async () => {
  access.backend = 'r2';
  access.process = true;
  nav.navigateTo.mockReset();
  setPrivateCacheScope(null, `test-${Math.random()}`);
  const database = new MemoryStudioDatabase();
  restore = replaceStudioDatabase(database);
  await projectStore(JSON.stringify([privateCacheActor(), 'space'])).save({
    id: 'm1',
    tool: 'inserts',
    name: 'My montage',
    cover: null,
    variations: 1,
    durationMs: 5000,
    ready: [],
    createdAt: 1,
    revision: 0,
    data: {}
  });
  const list = database.list.bind(database);
  reads = 0;
  database.list = ((...args: Parameters<typeof list>) => {
    reads += 1;
    return list(...args);
  }) as typeof list;
});
afterEach(() => {
  restore();
  cleanup();
});

const create = () => screen.getByRole('button', { name: 'Create' });

describe('the Studio with the landing editor, on Soty storage for a person who runs tools', () => {
  it('shows montages and landings on one shelf, and offers all three from “Create”', async () => {
    const user = userEvent.setup();
    render(section(Editor));
    expect(await screen.findByRole('link', { name: 'My montage' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'My landing' }).getAttribute('href')).toBe(
      `/${LANDING_TOOL}/l1`
    );
    await user.click(create());
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => item.textContent)
    ).toEqual(['Auto inserts', 'Replace inserts', 'Landing page']);
  });
});

describe.each([
  ['a viewer of a space on Soty storage', 'r2', false],
  ['a space on Google Drive', 'drive', true]
])('the Studio with the landing editor for %s', (_name, backend, mayProcess) => {
  beforeEach(() => {
    access.backend = backend;
    access.process = mayProcess;
  });

  it('shows the landings alone, reads no montages, and “Create” opens a landing at once', async () => {
    const user = userEvent.setup();
    render(section(Editor));
    expect(await screen.findByRole('link', { name: 'My landing' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'My montage' })).toBeNull();
    expect(create().getAttribute('aria-haspopup')).toBeNull();
    await user.click(create());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(nav.navigateTo).toHaveBeenCalledWith(`/${LANDING_TOOL}/`);
    expect(reads).toBe(0);
  });

  it('opens the editor at its address', async () => {
    render(section(Editor, LANDING_TOOL, 'l1'));
    expect(await screen.findByText('editor l1')).toBeTruthy();
    expect(reads).toBe(0);
  });

  it('answers a montage’s own address as before', async () => {
    render(section(Editor, 'inserts', 'm1'));
    expect(await screen.findByText('The Studio is not available here')).toBeTruthy();
    expect(screen.queryByText('montage tool')).toBeNull();
    expect(reads).toBe(0);
  });
});

describe('the Studio in a build without the landing editor', () => {
  it('is what it was: montages only, and no landing to start', async () => {
    const user = userEvent.setup();
    render(section(null));
    expect(await screen.findByRole('link', { name: 'My montage' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'My landing' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'New project' }));
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => item.textContent)
    ).toEqual(['Auto inserts', 'Replace inserts']);
  });

  it.each([
    ['a viewer', 'r2', false, /you need the right to run tools/],
    ['a space on Google Drive', 'drive', true, /on Google Drive/]
  ])('has nothing for %s, and says why', async (_name, backend, mayProcess, why) => {
    access.backend = backend;
    access.process = mayProcess;
    render(section(null));
    expect(await screen.findByText('The Studio is not available here')).toBeTruthy();
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    expect(reads).toBe(0);
  });
});
