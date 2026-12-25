// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clapperboard } from 'lucide-react';
import { StudioSection } from '../apps/web/src/studio/StudioSection';
import { ToastProvider } from '../apps/web/src/components/toast';
import { projectStore } from '../apps/web/src/studio/project/store';
import { stashStudioSeed, takeStudioSeed } from '../apps/web/src/studio/seed';
import { studioAvailable } from '../apps/web/src/studio/availability';
import type { StudioTool } from '../apps/web/src/studio/tools';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { buildTeamRoute, parseTeamRoute } from '../apps/web/src/team/routes';

/**
 * A video that arrives with the Studio's address (the Explorer's «Replace inserts», 088) becomes
 * one project of the tool, once.
 */

const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock('../apps/web/src/lib/navigation', async importOriginal => ({
  ...(await importOriginal<object>()),
  navigateTo: nav.navigateTo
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
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({
    teams: [{ id: 'space', storageBackend: 'r2', permissions: { process: true } }]
  })
}));

const TOOL: StudioTool = {
  id: 'fake',
  kind: 'video',
  title: 'insertsPageTitle',
  icon: Clapperboard,
  Component: () => <p>tool</p>,
  preload: () => {},
  fromVideo: async (_scope, video) => ({
    id: crypto.randomUUID(),
    tool: 'fake',
    name: video.name,
    cover: video.id,
    variations: 0,
    durationMs: null,
    ready: [],
    createdAt: 1,
    revision: 0,
    data: { video }
  })
};

const routeFor = (tool: string | null, project?: string | null) =>
  tool ? `/${tool}/${project ?? ''}` : '/';

const section = (seed: string | null, project: string | null = null) => (
  <ToastProvider>
    <StudioSection
      teamId="space"
      tools={[TOOL]}
      Viewer={() => null}
      tool="fake"
      project={project}
      seed={seed}
      shown
      routeFor={routeFor}
    />
  </ToastProvider>
);

let restore = () => {};
beforeEach(() => {
  nav.navigateTo.mockReset();
  sessionStorage.clear();
  setPrivateCacheScope(null, `test-${Math.random()}`);
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
});
afterEach(() => {
  restore();
  cleanup();
});

const scope = () => JSON.stringify([privateCacheActor(), 'space']);

describe('the seed', () => {
  it('is read once, for the space it was left for', () => {
    const key = stashStudioSeed('space', { tool: 'fake', video: { id: 'v1', name: 'a.mp4' } })!;
    expect(takeStudioSeed('other', key)).toBeNull();
    // The wrong space erased it too: nothing of it is left for anyone.
    expect(takeStudioSeed('space', key)).toBeNull();
    const again = stashStudioSeed('space', { tool: 'fake', video: { id: 'v1', name: 'a.mp4' } })!;
    expect(takeStudioSeed('space', again)).toEqual({
      tool: 'fake',
      video: { id: 'v1', name: 'a.mp4' }
    });
    expect(takeStudioSeed('space', again)).toBeNull();
  });

  it('is nothing for a key that is not one', () => {
    expect(takeStudioSeed('space', null)).toBeNull();
    expect(takeStudioSeed('space', '../x')).toBeNull();
    expect(takeStudioSeed('space', 'abcdefgh-missing')).toBeNull();
  });

  it('travels in the address of a tool with no project, and only there', () => {
    const route = buildTeamRoute({
      spaceId: 'space',
      section: 'studio',
      query: { studioTool: 'reinsert', studioSeed: 'abcdefgh-1' }
    });
    expect(route).toBe('/team/space/studio/reinsert?seed=abcdefgh-1');
    expect(parseTeamRoute(route)).toMatchObject({ query: { studioSeed: 'abcdefgh-1' } });
    const open = buildTeamRoute({
      spaceId: 'space',
      section: 'studio',
      query: { studioTool: 'reinsert', studioProject: 'p1', studioSeed: 'abcdefgh-1' }
    });
    expect(open).toBe('/team/space/studio/reinsert/p1');
  });
});

describe('the studio tab and the door share one answer', () => {
  it('wants Soty storage and the right to process', () => {
    expect(studioAvailable('r2', { process: true })).toBe(true);
    expect(studioAvailable('drive', { process: true })).toBe(false);
    expect(studioAvailable('r2', { process: false })).toBe(false);
    expect(studioAvailable('r2', null)).toBe(false);
  });
});

describe('the studio with a seed', () => {
  it('makes one project of the tool on the video and moves the address onto it', async () => {
    const key = stashStudioSeed('space', { tool: 'fake', video: { id: 'v1', name: 'Clip.mp4' } })!;
    const view = render(section(key));
    await waitFor(() => expect(nav.navigateTo).toHaveBeenCalledTimes(1));
    const list = await projectStore(scope()).list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ tool: 'fake', name: 'Clip.mp4', cover: 'v1' });
    expect(nav.navigateTo).toHaveBeenCalledWith(`/fake/${list[0]!.id}`, true);
    // Drawn again with the same address (a reload of the page, a second render): no second one.
    view.rerender(section(key));
    view.rerender(section(key));
    await act(async () => undefined);
    await act(async () => undefined);
    expect(await projectStore(scope()).list()).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  });

  it('is only the studio when the seed is gone: no project, no error', async () => {
    render(section('abcdefgh-gone'));
    await waitFor(() => expect(nav.navigateTo).toHaveBeenCalledWith('/', true));
    expect(await projectStore(scope()).list()).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
