// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Clapperboard, Replace } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { groupKey, inOrder, monthTitle, timeGroup } from '../apps/web/src/studio/home-order';
import type { MediaLibrary } from '../apps/web/src/studio/montage/types';
import type { StudioProjectSummary } from '../apps/web/src/studio/project/types';
import { StudioHome, type PanelPress } from '../apps/web/src/studio/StudioHome';
import type { StudioTool } from '../apps/web/src/studio/tools';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({ teams: [], can: () => true })
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('the order of the Studio’s home', () => {
  const item = (id: string, name: string, changedAt: number, createdAt = changedAt) => ({
    id,
    kind: 'fake',
    name,
    changedAt,
    createdAt
  });
  const names = (order: 'recent' | 'new' | 'name', ...items: ReturnType<typeof item>[]) =>
    inOrder(items, order).map(one => one.name);

  it('is by the last change, by the beginning, or by name with numbers read as numbers', () => {
    const items = [item('1', 'v10', 3, 1), item('2', 'v2', 1, 3), item('3', 'V1', 2, 2)];
    expect(names('recent', ...items)).toEqual(['v10', 'V1', 'v2']);
    expect(names('new', ...items)).toEqual(['v2', 'V1', 'v10']);
    expect(names('name', ...items)).toEqual(['V1', 'v2', 'v10']);
  });

  it('keeps cards of one name in one place: the later first, then by id', () => {
    const items = [item('b', 'a', 1), item('c', 'a', 2), item('a', 'a', 1)];
    const ids = (list: typeof items) => inOrder(list, 'name').map(one => one.id);
    expect(ids(items)).toEqual(['c', 'a', 'b']);
    expect(ids([...items].reverse())).toEqual(['c', 'a', 'b']);
  });

  it('tells days, the week from Monday, the rest of the month, then months', () => {
    // Wednesday.
    const now = new Date(2026, 11, 30, 15);
    const group = (...date: [number, number, number, number?]) =>
      groupKey(timeGroup(new Date(...date).getTime(), now));
    expect(group(2026, 11, 30, 0)).toBe('today');
    expect(group(2026, 11, 31, 9)).toBe('today');
    expect(group(2026, 11, 29, 23)).toBe('yesterday');
    expect(group(2026, 11, 28)).toBe('week');
    expect(group(2026, 11, 27, 23)).toBe('earlier');
    expect(group(2026, 10, 30, 23)).toBe('2026-11');
    expect(group(2025, 11, 30)).toBe('2025-12');
    // On a Sunday the week is still the one that began six days ago.
    const sunday = new Date(2026, 11, 27, 12);
    expect(timeGroup(new Date(2026, 11, 21).getTime(), sunday)).toBe('week');
    expect(timeGroup(new Date(2026, 11, 20, 23).getTime(), sunday)).toBe('earlier');
  });

  it('names a month, with the year when it is another one', () => {
    const now = new Date(2026, 11, 30);
    expect(monthTitle(new Date(2026, 10, 1), now, 'uk')).toBe('Листопад');
    expect(monthTitle(new Date(2025, 10, 1), now, 'en')).toBe('November 2025');
  });
});

const tool = (id: string, title: StudioTool['title'], icon: StudioTool['icon']): StudioTool => ({
  id,
  kind: 'video',
  title,
  icon,
  Component: () => null,
  preload: () => {},
  copy: async data => data
});
const TOOLS = [
  tool('inserts', 'insertsPageTitle', Clapperboard),
  tool('reinsert', 'reinsertPageTitle', Replace)
];
const project = (
  name: string,
  changedAt: number,
  { kind = 'inserts', createdAt = changedAt }: { kind?: string; createdAt?: number } = {}
): StudioProjectSummary => ({
  id: `${kind}-${name}`,
  tool: kind,
  name,
  cover: `cover-${name}`,
  variations: 1,
  durationMs: null,
  ready: [],
  createdAt,
  updatedAt: changedAt,
  revision: 0
});
const tile = vi.fn((_key: string) => null);
/** What the Studio's panel does with a press on it. */
const panelPress: PanelPress = { current: null };
const media = {
  facts: () => null,
  url: () => null,
  tile,
  sprite: () => null,
  peaks: async () => null,
  hold: () => undefined,
  renew: async () => {},
  subscribe: () => () => {},
  remember: () => {},
  refresh: async () => {},
  dispose: () => {}
} as unknown as MediaLibrary;

function home(
  projects: readonly StudioProjectSummary[],
  { landings = [], teamId = 'space' }: { landings?: string[]; teamId?: string } = {}
) {
  const nothing = () => undefined;
  const node = (list: readonly StudioProjectSummary[]) => (
    <StudioHome
      teamId={teamId}
      tools={TOOLS}
      Viewer={() => null}
      projects={list}
      landings={{
        items: landings.map(name => ({
          id: `landing-${name}`,
          name,
          openedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
          savedAt: Date.now() - 40 * DAY,
          picture: null
        })),
        href: id => `/landing/${id}`,
        onCreate: nothing
      }}
      failed={false}
      media={media}
      work={new Map()}
      shelf="projects"
      readyChecked
      routeFor={(kind, id) => `/${kind}/${id}`}
      onShelf={nothing}
      onCreate={nothing}
      onRename={nothing}
      onDuplicate={nothing}
      onRemove={nothing}
      acts={{ copy: async () => '', remove: async () => {} } as never}
      panelPress={panelPress}
      onRetry={nothing}
    />
  );
  const view = render(node(projects), { wrapper: ToastProvider });
  return { ...view, show: (list: readonly StudioProjectSummary[]) => view.rerender(node(list)) };
}
const cards = () =>
  [...document.querySelectorAll('.studio-project .studio-project-link')].map(link =>
    link.getAttribute('aria-label')
  );
const groups = () => screen.queryAllByRole('heading', { level: 3 }).map(one => one.textContent);
const kinds = () =>
  within(screen.getByRole('radiogroup', { name: 'What to show' }))
    .getAllByRole('radio')
    .map(one => one.textContent);
const show = (name: RegExp) => userEvent.click(screen.getByRole('radio', { name }));
const order = async (from: string, to: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Sort by: ${from}` }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: to }));
};
const selected = () =>
  [...document.querySelectorAll('li[data-selected] .studio-project-link')].map(link =>
    link.getAttribute('aria-label')
  );
const some = () => {
  const now = Date.now();
  return [
    project('v10', now, { createdAt: now - 400 * DAY }),
    project('v2', now - 1, { kind: 'reinsert', createdAt: now }),
    project('v1', now - 500 * DAY)
  ];
};

describe('the view of the Studio’s home', () => {
  beforeEach(() => {
    localStorage.clear();
    setPrivateCacheScope('one', 'test');
    tile.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers the kinds there are, each with its count, and narrows to one', async () => {
    const { show: redraw } = home(some(), { landings: ['page'] });
    expect(kinds()).toEqual(['Everything4', 'Auto inserts2', 'Replace inserts1', 'Landing pages1']);
    await show(/Landing pages/);
    expect(cards()).toEqual(['page']);
    await show(/Replace inserts/);
    expect(cards()).toEqual(['v2']);
    // The last of the kind went: the home shows everything instead of an empty kind.
    redraw(some().filter(one => one.tool !== 'reinsert'));
    expect(kinds()).toEqual(['Everything3', 'Auto inserts2', 'Landing pages1']);
    expect(cards()).toHaveLength(3);
  });

  it('does not ask which kind when there is one', () => {
    home([project('a', 1), project('b', 2)]);
    expect(screen.queryByRole('radiogroup', { name: 'What to show' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sort by: Recent' })).toBeTruthy();
  });

  it('groups by the moment of the order, and by name has no groups', async () => {
    home(some(), { landings: ['page'] });
    expect(cards()).toEqual(['v10', 'v2', 'page', 'v1']);
    expect(groups()[0]).toBe('Today');
    expect(groups()).toHaveLength(3);
    await order('Recent', 'Newest');
    expect(cards()).toEqual(['v2', 'page', 'v10', 'v1']);
    expect(groups()).toHaveLength(4);
    await order('Newest', 'Name');
    expect(cards()).toEqual(['page', 'v1', 'v2', 'v10']);
    expect(groups()).toEqual([]);
  });

  it('remembers both for the person in the space, and for nobody else', async () => {
    home(some());
    await show(/Auto inserts/);
    await order('Recent', 'Name');
    cleanup();
    home(some());
    expect(cards()).toEqual(['v1', 'v10']);
    cleanup();
    home(some(), { teamId: 'another' });
    expect(cards()).toEqual(['v10', 'v2', 'v1']);
    cleanup();
    setPrivateCacheScope('two', 'test');
    home(some());
    expect(cards()).toEqual(['v10', 'v2', 'v1']);
  });

  it('searches within the kind and the order, and keeps the search when they change', async () => {
    const now = Date.now();
    home([
      ...Array.from({ length: 9 }, (_, index) => project(`spring ${index + 2}`, now - index)),
      project('spring 1', now - 20, { kind: 'reinsert' }),
      project('autumn', now - 30, { kind: 'reinsert' })
    ]);
    const field = screen.getByRole('searchbox', { name: 'Find by name' });
    fireEvent.change(field, { target: { value: 'spring' } });
    await waitFor(() =>
      expect(kinds()).toEqual(['Everything10', 'Auto inserts9', 'Replace inserts1'])
    );
    await show(/Replace inserts/);
    expect(cards()).toEqual(['spring 1']);
    await show(/Everything/);
    await order('Recent', 'Name');
    expect((field as HTMLInputElement).value).toBe('spring');
    expect(cards().slice(0, 2)).toEqual(['spring 1', 'spring 2']);
    expect(cards().at(-1)).toBe('spring 10');
  });

  it('selects by what is seen: Shift along the order, ⌘A within the kind', async () => {
    const now = Date.now();
    home([
      project('v10', now - 1),
      project('v2', now - 3),
      project('other', now - 2, { kind: 'reinsert' }),
      project('v1', now - 4)
    ]);
    const press = (name: string, keys: object) =>
      fireEvent.click(screen.getByRole('link', { name }), keys);
    await order('Recent', 'Name');
    press('v1', { metaKey: true });
    press('v10', { shiftKey: true });
    expect(selected()).toEqual(['v1', 'v2', 'v10']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await show(/Auto inserts/);
    fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    expect(selected()).toEqual(['v1', 'v2', 'v10']);
    await show(/Everything/);
    // What was hidden was not taken.
    expect(selected()).not.toContain('other');
  });

  it('takes with a rectangle what is seen under it, in the order it is seen', async () => {
    const now = Date.now();
    home([
      project('c', now - 1),
      project('a', now - 2),
      project('b', now - 3, { kind: 'reinsert' }),
      project('d', now - 4)
    ]);
    await show(/Auto inserts/);
    await order('Recent', 'Name');
    const seen = [...document.querySelectorAll<HTMLElement>('.studio-project')];
    seen.forEach((card, index) => {
      card.getBoundingClientRect = () => new DOMRect(100 * index, 100, 90, 90);
    });
    const at = (clientX: number, clientY: number) => ({
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX,
      clientY
    });
    const panel = document.body;
    const press = (event: Event) => {
      const { clientX, clientY } = event as MouseEvent;
      panelPress.current!({
        ...at(clientX, clientY),
        target: panel,
        currentTarget: panel
      } as never);
    };
    panel.addEventListener('pointerdown', press, { once: true });
    fireEvent.pointerDown(panel, at(5, 250));
    fireEvent.pointerMove(window, at(150, 120));
    fireEvent.pointerUp(window, at(150, 120));
    expect(selected()).toEqual(['a', 'c']);
    // The one of another kind, between them by time and by name, was not taken.
    await show(/Everything/);
    expect(selected()).not.toContain('b');
  });

  it('asks for a picture only when its card comes near', () => {
    let near: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof near) {
          near = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const now = Date.now();
    home(Array.from({ length: 60 }, (_, index) => project(`p${index}`, now - index)));
    const asked = () => new Set(tile.mock.calls.map(([key]) => key));
    expect(asked().has('cover-p0')).toBe(true);
    expect(asked().has('cover-p59')).toBe(false);
    const last = screen.getByText('p59').closest('li')!;
    React.act(() => near([{ isIntersecting: true, target: last }]));
    expect(asked().has('cover-p59')).toBe(true);
    expect(asked().has('cover-p58')).toBe(false);
    expect(screen.getByRole('link', { name: 'p59' })).toBeTruthy();
    // Gone far again, it is a frame and a name, still in its place and still selectable by ⌘A.
    const whole = screen.getByRole('link', { name: 'p59' }).closest('li')!;
    React.act(() => near([{ isIntersecting: false, target: whole }]));
    expect(screen.queryByRole('link', { name: 'p59' })).toBeNull();
    expect(screen.getByText('p59').closest('li')!.dataset.projectId).toBe('inserts-p59');
  });
});
