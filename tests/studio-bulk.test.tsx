// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Clapperboard } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { StudioSection } from '../apps/web/src/studio/StudioSection';
import { projectStore } from '../apps/web/src/studio/project/store';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import type { StudioTool } from '../apps/web/src/studio/tools';
import { privateCacheActor, setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

const createTask = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<object>()),
  teamApi: { createTask }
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
    teams: [{ id: 'space', storageBackend: 'r2', permissions: { process: true } }],
    can: () => true,
    notifyStateChanged: () => undefined
  })
}));

const TOOL: StudioTool = {
  id: 'fake',
  kind: 'video',
  title: 'insertsPageTitle',
  icon: Clapperboard,
  Component: () => null,
  preload: () => {},
  copy: async data => data
};
const SCOPE = JSON.stringify([privateCacheActor(), 'space']);
const store = () => projectStore(SCOPE);
const project = (id: string, name: string) => ({
  id,
  tool: 'fake',
  name,
  cover: null,
  variations: 1,
  durationMs: null,
  ready: [],
  createdAt: 1,
  revision: 0,
  data: { note: name }
});

let restore = () => {};
let database: MemoryStudioDatabase;
beforeEach(() => {
  setPrivateCacheScope(null, `test-${Math.random()}`);
  database = new MemoryStudioDatabase();
  restore = replaceStudioDatabase(database);
  createTask.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  cleanup();
  restore();
});

/** The home with these projects on it, the last one first, as the shelf draws them. */
async function home(...names: string[]) {
  const now = vi.spyOn(Date, 'now');
  for (const [index, name] of names.entries()) {
    now.mockReturnValue(1_000 * (names.length - index));
    await store().save(project(name.toLowerCase(), name));
  }
  now.mockRestore();
  render(
    <ToastProvider>
      <StudioSection
        teamId="space"
        tools={[TOOL]}
        Viewer={() => null}
        tool={null}
        project={null}
        shelf={null}
        shown
        routeFor={(tool, id) => (tool ? `/${tool}/${id}` : '/')}
      />
    </ToastProvider>
  );
  await screen.findByRole('link', { name: names[0] });
  return userEvent.setup();
}
const card = (name: string) => screen.getByRole('link', { name }).closest('li')!;
const press = (name: string, keys: object = {}) =>
  fireEvent.click(screen.getByRole('link', { name }), keys);
const selected = () =>
  [...document.querySelectorAll('li[data-selected] a')].map(link =>
    link.getAttribute('aria-label')
  );
const bar = () => screen.getByRole('toolbar');
const left = async () => (await store().list()).map(one => one.name).sort();

describe('selecting projects on the Studio’s home', () => {
  it('adds and takes away with ⌘/Ctrl, takes a run with Shift, and does not open them', async () => {
    await home('A', 'B', 'C', 'D');
    const address = window.location.href;
    press('A', { metaKey: true });
    expect(selected()).toEqual(['A']);
    press('C', { shiftKey: true });
    expect(selected()).toEqual(['A', 'B', 'C']);
    press('B', { ctrlKey: true });
    expect(selected()).toEqual(['A', 'C']);
    expect(within(bar()).getByText('Selected: 2')).toBeTruthy();
    expect(window.location.href).toBe(address);
  });

  it('opens a project on a plain press, selected or not', async () => {
    await home('A', 'B');
    press('A', { metaKey: true });
    press('B');
    expect(window.location.pathname).toBe('/fake/b');
    expect(selected()).toEqual(['A']);
    window.history.replaceState(null, '', '/');
  });

  it('selects by the tick, all with ⌘A, and lets go with Escape', async () => {
    const user = await home('A', 'B', 'C');
    await user.click(screen.getByRole('checkbox', { name: 'Select “B”' }));
    expect(selected()).toEqual(['B']);
    fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    expect(selected()).toEqual(['A', 'B', 'C']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(selected()).toEqual([]);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('selects what a rectangle from the margin of the panel touches', async () => {
    await home('A', 'B', 'C');
    ['A', 'B', 'C'].forEach((name, index) => {
      card(name).getBoundingClientRect = () => new DOMRect(100 * index, 100, 90, 90);
    });
    const panel = document.querySelector('.team-panel')!;
    const mouse = { button: 0, pointerId: 1, pointerType: 'mouse' };
    fireEvent.pointerDown(panel, { ...mouse, clientX: 5, clientY: 250 });
    fireEvent.pointerMove(window, { ...mouse, clientX: 150, clientY: 120 });
    expect(selected()).toEqual(['A', 'B']);
    fireEvent.pointerUp(window, { ...mouse, clientX: 150, clientY: 120 });
    expect(selected()).toEqual(['A', 'B']);
  });

  it('begins with a finger held on a card; then a tap selects, and the hold opens nothing', async () => {
    await home('A', 'B');
    const address = window.location.href;
    vi.useFakeTimers();
    const touch = { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 };
    const link = (name: string) => screen.getByRole('link', { name });
    fireEvent.pointerDown(link('A'), touch);
    act(() => void vi.advanceTimersByTime(600));
    expect(selected()).toEqual(['A']);
    fireEvent.pointerUp(link('A'), touch);
    press('A');
    expect(selected()).toEqual(['A']);
    fireEvent.pointerDown(link('B'), touch);
    fireEvent.pointerUp(link('B'), touch);
    press('B');
    expect(selected()).toEqual(['A', 'B']);
    expect(window.location.href).toBe(address);
  });

  it('is not begun by a finger that scrolls', async () => {
    await home('A');
    vi.useFakeTimers();
    const link = screen.getByRole('link', { name: 'A' });
    fireEvent.pointerDown(link, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(link, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 60 });
    act(() => void vi.advanceTimersByTime(600));
    expect(selected()).toEqual([]);
  });

  it('counts only what a search shows', async () => {
    const names = Array.from({ length: 9 }, (_, index) => `Cut ${index}`);
    const user = await home(...names);
    await user.type(screen.getByRole('searchbox'), 'Cut 1');
    fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    expect(selected()).toEqual(['Cut 1']);
  });
});

describe('what is done to the selected projects', () => {
  it('deletes them after one question, and leaves the others', async () => {
    const user = await home('A', 'B', 'C');
    press('A', { metaKey: true });
    press('B', { metaKey: true });
    await user.click(within(bar()).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete 2 projects?' });
    expect(within(dialog).getByText(/This cannot be undone/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await left()).toEqual(['C']));
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
    // Another tab that still has one of them open does not bring it back with its save.
    const { state } = await store().save({ ...project('a', 'A'), revision: 1 });
    expect(state).toBe('stale');
    expect(await left()).toEqual(['C']);
  });

  it('asks on Delete, by name for one, and nothing goes on “Cancel”', async () => {
    const user = await home('A', 'B');
    press('A', { metaKey: true });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    const dialog = await screen.findByRole('dialog', { name: 'Delete the project “A”?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await left()).toEqual(['A', 'B']);
    expect(selected()).toEqual(['A']);
  });

  it('keeps selected what could not be deleted, and says how many and why', async () => {
    const user = await home('A', 'B', 'C');
    const update = database.update.bind(database);
    vi.spyOn(database, 'update').mockImplementation(async (at, key, change) => {
      if (key.endsWith('/b')) throw new Error('disk');
      return update(at, key, change);
    });
    fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    await user.click(within(bar()).getByRole('button', { name: 'Remove' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' })
    );
    expect(
      await screen.findByText('1 of 3 not deleted: the browser could not write the change')
    ).toBeTruthy();
    await waitFor(() => expect(selected()).toEqual(['B']));
    expect(await left()).toEqual(['B']);
  });

  it('copies once however fast it is pressed, and selects the copies', async () => {
    await home('A', 'B', 'C');
    press('A', { metaKey: true });
    press('B', { metaKey: true });
    const copy = within(bar()).getByRole('button', { name: 'Make a copy' });
    fireEvent.click(copy);
    fireEvent.click(copy);
    await waitFor(() => expect(selected().sort()).toEqual(['Copy of A', 'Copy of B']));
    expect(await left()).toEqual(['A', 'B', 'C', 'Copy of A', 'Copy of B']);
  });

  it('makes one task of several, every address in its brief', async () => {
    createTask.mockResolvedValue({ id: 'task', title: 'A and 1 more' });
    const user = await home('A', 'B');
    press('A', { metaKey: true });
    press('B', { metaKey: true });
    await user.click(within(bar()).getByRole('button', { name: 'Do to all' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    const origin = window.location.origin;
    expect(createTask.mock.calls[0]![0]).toMatchObject({
      title: 'A and 1 more',
      note: `${origin}/fake/a\n${origin}/fake/b`
    });
    await waitFor(() => expect(selected()).toEqual([]));
  });

  it('acts on all of them from the right button on one, and on one from any other card', async () => {
    await home('A', 'B', 'C');
    press('A', { metaKey: true });
    press('B', { metaKey: true });
    fireEvent.contextMenu(card('A'));
    const many = await screen.findByRole('menu', { name: 'Do to all' });
    expect(within(many).queryByRole('menuitem', { name: 'Rename' })).toBeNull();
    fireEvent.keyDown(many, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.contextMenu(card('C'));
    const one = await screen.findByRole('menu', { name: 'Actions with the project “C”' });
    expect(within(one).getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
  });
});
