// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clapperboard } from 'lucide-react';
import { StudioSection } from '../apps/web/src/studio/StudioSection';
import { ToastProvider } from '../apps/web/src/components/toast';
import { usePublishStudioActivity, useStudioActivity } from '../apps/web/src/studio/activity';
import { projectStore } from '../apps/web/src/studio/project/store';
import type { StudioTool, StudioToolProps } from '../apps/web/src/studio/tools';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

/** The files the mocked space has lost; every other one the shelf asks about is there. */
const space = vi.hoisted(() => ({ gone: new Set<string>(), cache: new Map<string, object>() }));

vi.mock('../apps/web/src/studio/media/library', () => ({
  createSpaceMedia: () => ({
    // One object per file and state: the hooks compare what they read by identity.
    facts: (key: string) => {
      if (!key.startsWith('v')) return null;
      const gone = space.gone.has(key);
      const at = `${key}/${gone}`;
      if (!space.cache.has(at))
        space.cache.set(at, { key, name: key, durationMs: 5000, ...(gone ? { gone: true } : {}) });
      return space.cache.get(at) ?? null;
    },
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
    teams: [{ id: 'space', storageBackend: 'r2', permissions: { process: true } }],
    can: () => true,
    notifyStateChanged: () => undefined
  })
}));

const forgetKeptMovies = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/studio/export/kept', () => ({ forgetKeptMovies }));

const mounts: string[] = [];

function Fake({ projectId, shown, teamId }: StudioToolProps) {
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  usePublishStudioActivity(
    scope,
    'inserts',
    projectId,
    projectId === 'busy' || projectId === 'rendering' ? 'Exporting' : '',
    projectId === 'rendering' ? 42 : null
  );
  useEffect(() => {
    mounts.push(projectId);
  }, [projectId]);
  return <p data-testid={projectId}>{shown ? 'on screen' : 'out of sight'}</p>;
}

const TOOL: StudioTool = {
  id: 'fake',
  kind: 'video',
  title: 'insertsPageTitle',
  icon: Clapperboard,
  Component: Fake,
  preload: () => {},
  copy: async data => ({ ...(data as object), copied: true })
};

const routeFor = (tool: string | null, project?: string | null) =>
  tool ? `/${tool}/${project}` : '/';

function section(project: string | null, shown = true, shelf: 'ready' | null = null) {
  return (
    <ToastProvider>
      <StudioSection
        teamId="space"
        tools={[TOOL]}
        Viewer={({ material }) => <p role="dialog">{material.name}</p>}
        tool={project ? 'fake' : null}
        project={project}
        shelf={shelf}
        shown={shown}
        routeFor={routeFor}
      />
    </ToastProvider>
  );
}

let restore = () => {};
beforeEach(() => {
  mounts.length = 0;
  // The home keeps the last list it read per scope; each test starts without one.
  setPrivateCacheScope(null, `test-${Math.random()}`);
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
});
afterEach(() => {
  restore();
  cleanup();
});

describe('the studio keeps a project that is working', () => {
  it('keeps it mounted, out of sight, after it was closed', async () => {
    const view = render(section('busy'));
    expect((await screen.findByTestId('busy')).textContent).toBe('on screen');
    view.rerender(section(null));
    await waitFor(() => expect(screen.getByTestId('busy').textContent).toBe('out of sight'));
    expect(mounts).toEqual(['busy']);
  });

  it('lets a project that is not working go when it is closed', async () => {
    const view = render(section('idle'));
    await screen.findByTestId('idle');
    view.rerender(section(null));
    await waitFor(() => expect(screen.queryByTestId('idle')).toBeNull());
  });

  it('keeps the open project mounted when the tab is left, and tells it so', async () => {
    const view = render(section('idle'));
    await screen.findByTestId('idle');
    view.rerender(section('idle', false));
    expect(screen.getByTestId('idle').textContent).toBe('out of sight');
    expect(mounts).toEqual(['idle']);
  });
});

// ---------------------------------------------------------------- the home

const SCOPE = JSON.stringify([privateCacheActor(), 'space']);
const summary = (id: string, name: string) => ({
  id,
  tool: 'fake',
  name,
  cover: null,
  variations: 1,
  durationMs: 65_000,
  ready: [],
  createdAt: 1,
  revision: 0,
  data: { note: name }
});

describe('the studio home', () => {
  it('has one action while there is nothing to show: to start a montage', async () => {
    render(section(null));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['New project']);
  });

  it('shows what a project is doing on its card, in place of the date', async () => {
    await projectStore(SCOPE).save(summary('busy', 'Busy cut'));
    await projectStore(SCOPE).save(summary('idle', 'Idle cut'));
    const busy = render(section('busy'));
    await screen.findByTestId('busy');
    busy.rerender(section(null));
    const card = (await screen.findByRole('link', { name: 'Busy cut' })).closest('li')!;
    expect(within(card).getByText('Exporting')).toBeTruthy();
    const other = screen.getByRole('link', { name: 'Idle cut' }).closest('li')!;
    expect(within(other).queryByText('Exporting')).toBeNull();
  });

  it('shows an export that can tell how far it is as a bar and its percent, without words', async () => {
    await projectStore(SCOPE).save(summary('rendering', 'Rendering cut'));
    const open = render(section('rendering'));
    await screen.findByTestId('rendering');
    open.rerender(section(null));
    const card = (await screen.findByRole('link', { name: 'Rendering cut' })).closest('li')!;
    expect(within(card).getByText('42%')).toBeTruthy();
    expect(within(card).queryByText('Exporting')).toBeNull();
  });

  it('makes a copy named “Copy of …” with the data its tool copies, and leaves the original', async () => {
    const store = projectStore(SCOPE);
    await store.save(summary('idle', 'Idle cut'));
    const user = userEvent.setup();
    render(section(null));
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the project “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(2));
    const names = (await store.list()).map(project => project.name).sort();
    expect(names).toEqual(['Copy of Idle cut', 'Idle cut']);
    const copy = (await store.list()).find(project => project.name === 'Copy of Idle cut')!;
    expect((await store.open(copy.id))?.data).toEqual({ note: 'Idle cut', copied: true });
    expect((await store.open('idle'))?.data).toEqual({ note: 'Idle cut' });
  });

  it('asks before removing, keeps the project on “Cancel”, and takes it away on “Remove”', async () => {
    const store = projectStore(SCOPE);
    await store.save(summary('idle', 'Idle cut'));
    const user = userEvent.setup();
    render(section(null));
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the project “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    expect(await screen.findByText('Delete the project “Idle cut”?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await store.list()).toHaveLength(1);
    expect(forgetKeptMovies).not.toHaveBeenCalled();
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the project “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(0));
    // With the finished videos this computer keeps of it.
    await waitFor(() => expect(forgetKeptMovies.mock.calls).toEqual([['idle']]));
    expect(await screen.findByText('Your projects will be here')).toBeTruthy();
  });
});

describe('the studio home: names, shelves, search, a list that cannot be read', () => {
  const store = () => projectStore(SCOPE);
  const menuOf = (name: string) =>
    screen.findByRole('button', { name: `Actions with the project “${name}”` });

  it('renames a montage in place: Enter keeps the name, Escape leaves it', async () => {
    await store().save(summary('a', 'First cut'));
    const user = userEvent.setup();
    render(section(null));
    const rename = async () => {
      await user.click(await menuOf('First cut'));
      await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
      const field = await screen.findByRole('textbox', { name: 'Rename' });
      // It takes the focus once the menu has given it back.
      await waitFor(() => expect(document.activeElement).toBe(field));
    };
    await rename();
    await user.keyboard('{Escape}');
    expect((await store().open('a'))?.name).toBe('First cut');
    expect(await screen.findByRole('link', { name: 'First cut' })).toBeTruthy();

    await rename();
    await user.keyboard('{Control>}a{/Control}Final cut{Enter}');
    await waitFor(async () => expect((await store().open('a'))?.name).toBe('Final cut'));
    expect((await store().open('a'))?.revision).toBe(2);
    expect(await screen.findByRole('link', { name: 'Final cut' })).toBeTruthy();
  });

  it('shows the full name to a reader whatever is drawn, and a switch only with a finished video', async () => {
    await store().save(summary('a', 'A very long name of a montage that cannot fit in two lines'));
    render(section(null));
    const link = await screen.findByRole('link', {
      name: 'A very long name of a montage that cannot fit in two lines'
    });
    expect(link.querySelector('[title]')?.getAttribute('title')).toContain('A very long name');
    expect(screen.queryByRole('radio', { name: 'Finished videos' })).toBeNull();
  });

  it('lists the finished videos of every project, newest first, without the ones the space lost', async () => {
    await store().save({
      ...summary('a', 'Cut A'),
      ready: [
        { id: 'v1', name: 'Old.mp4', at: 10 },
        { id: 'v2', name: 'Lost.mp4', at: 30 }
      ]
    });
    await store().save({
      ...summary('b', 'Cut B'),
      ready: [{ id: 'v3', name: 'New.mp4', at: 20 }]
    });
    space.gone.add('v2');
    const view = render(section(null, true, 'ready'));
    await screen.findByRole('link', { name: 'New.mp4' });
    const names = screen
      .getAllByRole('link')
      .map(link => link.textContent ?? '')
      .filter(text => text.endsWith('.mp4'));
    expect(names.map(text => text.replace(/\.mp4.*/u, '.mp4'))).toEqual(['New.mp4', 'Old.mp4']);
    expect(screen.queryByText('Lost.mp4')).toBeNull();
    // The switch is there, on the shelf the address names.
    expect(screen.getByRole('radio', { name: 'Finished videos' })).toBeTruthy();
    view.rerender(section(null, true, null));
    expect(await screen.findByRole('link', { name: 'Cut A' })).toBeTruthy();
    space.gone.clear();
  });

  it('starts a launch from a finished video, and the way back is the shelf it left (092, W5)', async () => {
    await store().save({
      ...summary('a', 'Cut A'),
      ready: [{ id: 'v1', name: 'Old.mp4', at: 10 }]
    });
    window.history.replaceState(null, '', '/team/space/studio?shelf=ready');
    const user = userEvent.setup();
    render(section(null, true, 'ready'));
    const card = (await screen.findByRole('link', { name: 'Old.mp4' })).closest('li')!;
    await user.click(within(card).getByRole('button', { name: /Old\.mp4/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Launch' }));
    await waitFor(() => expect(window.location.pathname).toBe('/team/space/launches'));
    expect(window.location.search).toContain('launch=new');
    expect(window.location.search).toContain('launchSeed=');
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/team/space/studio'));
    expect(window.location.search).toContain('shelf=ready');
  });

  it('has a search from nine cards on, without case or layout, and says when nothing matches', async () => {
    for (let n = 1; n <= 8; n++) await store().save(summary(`p${n}`, `Cut ${n}`));
    const user = userEvent.setup();
    const view = render(section(null));
    await screen.findByRole('link', { name: 'Cut 1' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    await store().save(summary('p9', 'Banner draft'));
    const box = await screen.findByRole('searchbox', { name: 'Find by name' });
    await user.type(box, 'BANNER');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Cut 1' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Banner draft' })).toBeTruthy();
    // The same letters on the other keyboard layout.
    await user.clear(box);
    await user.type(box, 'ифттук');
    expect(await screen.findByRole('link', { name: 'Banner draft' })).toBeTruthy();
    await user.clear(box);
    await user.type(box, 'zzzz');
    expect(await screen.findByText('No matching results')).toBeTruthy();
    view.unmount();
  });

  it('says the list could not be read and reads it again on “Repeat”', async () => {
    const broken = new MemoryStudioDatabase();
    const list = broken.list.bind(broken);
    let failing = true;
    broken.list = ((...args: Parameters<typeof list>) =>
      failing ? Promise.reject(new Error('STUDIO_STORAGE')) : list(...args)) as typeof list;
    restore();
    restore = replaceStudioDatabase(broken);
    await projectStore(SCOPE).save(summary('a', 'Kept cut'));
    const user = userEvent.setup();
    render(section(null));
    expect(await screen.findByText('Could not read the list of projects')).toBeTruthy();
    expect(screen.queryByText('Your projects will be here')).toBeNull();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findByRole('link', { name: 'Kept cut' })).toBeTruthy();
  });
});

// ---------------------------------------------------------------- what the tab is told

describe('what a project says about its work', () => {
  it('carries the percent with the label, and lets go of both when the work ends', () => {
    const publish = (label: string, percent?: number | null) =>
      renderHook(
        (props: { label: string; percent?: number | null }) => {
          usePublishStudioActivity(SCOPE, 'inserts', 'p1', props.label, props.percent);
          return useStudioActivity('space');
        },
        { initialProps: { label, percent } }
      );
    const { result, rerender, unmount } = publish('Exporting', 12);
    expect(result.current).toMatchObject({ label: 'Exporting', percent: 12, projectId: 'p1' });
    rerender({ label: 'Exporting', percent: 13 });
    expect(result.current.percent).toBe(13);
    // Work that cannot say how far it is has a label and no percent.
    rerender({ label: 'Listening', percent: undefined });
    expect(result.current).toMatchObject({ label: 'Listening', percent: null });
    rerender({ label: '', percent: null });
    expect(result.current.label).toBe('');
    act(() => unmount());
  });
});
