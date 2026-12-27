// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import {
  entryPushedFrom,
  leaveTo,
  navigateTo,
  resetNavigationForTests,
  useBrowserRoute,
  useSpaceHistory
} from '../apps/web/src/lib/navigation';
import {
  buildTeamRoute,
  emptyTeamRouteQuery,
  parseTeamRoute,
  type TeamRouteQuery
} from '../apps/web/src/team/routes';
import {
  SPACE_HISTORY_RULES,
  closedParts,
  spaceHistoryMove,
  steppedBackTo
} from '../apps/web/src/team/workspace/history-rules';

const ON = { folderEntryPushes: true };
const OFF = { folderEntryPushes: false };

function at(query: Partial<TeamRouteQuery>, section = 'explorer', spaceId = 'space-1') {
  return { spaceId, section, query: { ...emptyTeamRouteQuery(), ...query } };
}

describe('the history table of a space', () => {
  it('names a rule for every part of the address', () => {
    expect(Object.keys(SPACE_HISTORY_RULES).sort()).toEqual(
      Object.keys({ ...emptyTeamRouteQuery(), ...SPACE_HISTORY_RULES }).sort()
    );
  });

  it.each<[string, Partial<TeamRouteQuery>, Partial<TeamRouteQuery>, string]>([
    ['a folder entered', {}, { folderId: 'a' }, 'push'],
    ['a folder left for the root', { folderId: 'a' }, { folderId: null }, 'push'],
    ['a task opened', {}, { taskId: 't1' }, 'push'],
    ['another task opened', { taskId: 't1' }, { taskId: 't2' }, 'push'],
    ['a task closed', { taskId: 't1' }, {}, 'close'],
    ['a preview opened', { itemId: 'm' }, { itemId: 'm', open: true }, 'push'],
    [
      'the next file in an open preview',
      { itemId: 'm', open: true },
      { itemId: 'n', open: true },
      'replace'
    ],
    ['a preview closed', { itemId: 'm', open: true }, { itemId: 'm' }, 'close'],
    ['the settings opened', {}, { settings: true }, 'push'],
    ['a settings tab', { settings: true }, { settings: true, settingsTab: 'tags' }, 'replace'],
    ['the settings closed', { settings: true, settingsTab: 'tags' }, {}, 'close'],
    ['⌘K opened over the settings', { settings: true }, { settings: true, palette: true }, 'push'],
    ['⌘K closed', { settings: true, palette: true }, { settings: true }, 'close'],
    ['a search typed', {}, { q: 'eg' }, 'replace'],
    ['a kind chip', {}, { kinds: ['video'] }, 'replace'],
    ['tiles to rows', {}, { view: 'list' }, 'replace'],
    ['a selection', {}, { itemId: 'm' }, 'replace'],
    ['the trash left for a folder of its tree', { trash: true }, { folderId: 'a' }, 'push'],
    ['the atlas opened', {}, { knowledge: '1' }, 'push'],
    [
      'the atlas opened on a place',
      { folderId: 'a' },
      { folderId: 'a', knowledge: 'tasks' },
      'push'
    ],
    ['another article of the atlas', { knowledge: '1' }, { knowledge: 'explorer' }, 'replace'],
    ['and another', { knowledge: 'explorer' }, { knowledge: 'launches' }, 'replace'],
    ['the atlas closed', { knowledge: 'launches' }, {}, 'close'],
    ['the folder on this computer opened', {}, { spaceFolder: true }, 'push'],
    ['the folder on this computer closed', { spaceFolder: true }, {}, 'close']
  ])('%s', (_name, from, to, move) => {
    expect(spaceHistoryMove(at(from), at(to), ON)).toBe(move);
  });

  it('reads and writes the atlas in the address, and nothing it does not know (094)', () => {
    const route = (path: string) => parseTeamRoute(path);
    const read = (path: string) => {
      const parsed = route(path);
      return parsed?.kind === 'space' ? (parsed.query.knowledge ?? null) : 'not a space';
    };
    expect(read('/team/space-1?knowledge=1')).toBe('1');
    expect(read('/team/space-1/launches?knowledge=quick-launch')).toBe('quick-launch');
    // The address checks the shape only; an unknown place opens the atlas's first page.
    expect(read('/team/space-1?knowledge=Nowhere%21')).toBeNull();
    expect(read('/team/space-1?knowledge=')).toBeNull();
    expect(read('/team/space-1')).toBeNull();
    expect(
      buildTeamRoute({ spaceId: 'space-1', section: 'tasks', query: { knowledge: 'tasks' } })
    ).toBe('/team/space-1/tasks?knowledge=tasks');
    const here = at({ knowledge: 'explorer', folderId: 'a' });
    expect(closedParts(here.query, at({ folderId: 'a' }).query, ON)).toEqual(['knowledge']);
    expect(steppedBackTo(route('/team/space-1?folder=a'), here, ['knowledge'])).toBe(true);
  });

  it('reads and writes the folder on this computer by its own name in the address', () => {
    const route = buildTeamRoute({
      spaceId: 'space-1',
      section: 'tasks',
      query: { spaceFolder: true }
    });
    expect(route).toBe('/team/space-1/tasks?spaceFolder=1');
    expect(parseTeamRoute(route)).toMatchObject({ query: { spaceFolder: true } });
    // `folder` is the id of a folder in the space and never opens the window.
    expect(parseTeamRoute('/team/space-1?folder=1')).not.toMatchObject({
      query: { spaceFolder: true }
    });
  });

  it('writes a folder in place while the switch is off', () => {
    expect(spaceHistoryMove(at({}), at({ folderId: 'a' }), OFF)).toBe('replace');
  });

  it('makes another section or space an entry', () => {
    expect(spaceHistoryMove(at({ taskId: 't' }, 'tasks'), at({}, 'explorer'), ON)).toBe('push');
    expect(spaceHistoryMove(at({}), at({}, 'explorer', 'space-2'), ON)).toBe('push');
  });

  it('steps back only to the same space and section without what closes', () => {
    const here = at({ settings: true, folderId: 'a' });
    const closing = closedParts(here.query, at({ folderId: 'a' }).query, ON);
    expect(closing).toEqual(['settings']);
    const route = (path: string) => parseTeamRoute(path);
    expect(steppedBackTo(route('/team/space-1?folder=a'), here, closing)).toBe(true);
    expect(steppedBackTo(route('/team/space-1?folder=a&settings=1'), here, closing)).toBe(false);
    expect(steppedBackTo(route('/team/space-1/tasks'), here, closing)).toBe(false);
    expect(steppedBackTo(route('/team/space-2?folder=a'), here, closing)).toBe(false);
    expect(steppedBackTo(route('/team'), here, closing)).toBe(false);
  });
});

function popped() {
  return new Promise<void>(resolve =>
    window.addEventListener('popstate', () => resolve(), { once: true })
  );
}

let seen: ReturnType<typeof useSpaceHistory> | null = null;
function Probe({ teamId }: { teamId: string }) {
  useBrowserRoute();
  seen = useSpaceHistory(teamId);
  return null;
}

describe('useSpaceHistory', () => {
  beforeEach(() => {
    resetNavigationForTests();
    window.history.replaceState(null, '', '/team');
    seen = null;
  });
  afterEach(() => {
    cleanup();
    resetNavigationForTests();
  });

  it('knows nothing before an entry it did not write', () => {
    window.history.replaceState(null, '', '/team/space-1');
    render(<Probe teamId="space-1" />);
    expect(seen).toMatchObject({ canGoBack: false, canGoForward: false });
  });

  it('walks back and forward inside one space, and not out of it', async () => {
    window.history.replaceState(null, '', '/');
    render(<Probe teamId="space-1" />);
    act(() => navigateTo('/team/space-1', { motion: 'none' }));
    // The first entry of the space: Back would leave it.
    expect(seen).toMatchObject({ canGoBack: false, canGoForward: false });
    act(() => navigateTo('/team/space-1?folder=a', { motion: 'none' }));
    act(() => navigateTo('/team/space-1?folder=b', { motion: 'none' }));
    expect(seen).toMatchObject({ canGoBack: true, canGoForward: false });
    // A replace keeps the position.
    act(() => navigateTo('/team/space-1?folder=b&q=x', { replace: true, motion: 'none' }));
    expect(seen).toMatchObject({ canGoBack: true, canGoForward: false });

    let pop = popped();
    act(() => seen!.goBack());
    await act(() => pop);
    expect(window.location.search).toBe('?folder=a');
    expect(seen).toMatchObject({ canGoBack: true, canGoForward: true });

    pop = popped();
    act(() => seen!.goBack());
    await act(() => pop);
    expect(window.location.search).toBe('');
    expect(seen).toMatchObject({ canGoBack: false, canGoForward: true });
    // At the space's first entry Back is not offered, and pressing it does nothing.
    act(() => seen!.goBack());
    expect(window.location.pathname).toBe('/team/space-1');

    pop = popped();
    act(() => seen!.goForward());
    await act(() => pop);
    expect(window.location.search).toBe('?folder=a');
  });

  it('goes back from a person’s tasks to Members, the request replaced and not stacked', async () => {
    const ID = '11000000-0000-4000-8000-000000000002';
    window.history.replaceState(null, '', '/');
    render(<Probe teamId="space-1" />);
    act(() => navigateTo('/team/space-1/members', { motion: 'none' }));
    const before = window.history.length;
    act(() =>
      navigateTo(
        buildTeamRoute({ spaceId: 'space-1', section: 'tasks', query: { assignee: ID } }),
        { motion: 'none' }
      )
    );
    expect(window.location.search).toBe(`?assignee=${ID}`);
    // The board answered the request: the address loses it by a replacement.
    act(() =>
      navigateTo(buildTeamRoute({ spaceId: 'space-1', section: 'tasks' }), {
        replace: true,
        motion: 'none'
      })
    );
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe('/team/space-1/tasks');
    const pop = popped();
    act(() => seen!.goBack());
    await act(() => pop);
    expect(window.location.pathname).toBe('/team/space-1/members');
  });

  it('forgets the entries after one a new entry is written over', async () => {
    window.history.replaceState(null, '', '/team/space-1');
    render(<Probe teamId="space-1" />);
    act(() => navigateTo('/team/space-1?folder=a', { motion: 'none' }));
    act(() => navigateTo('/team/space-1?folder=b', { motion: 'none' }));
    const pop = popped();
    act(() => seen!.goBack());
    await act(() => pop);
    act(() => navigateTo('/team/space-1?folder=c', { motion: 'none' }));
    expect(seen).toMatchObject({ canGoBack: true, canGoForward: false });
  });

  it('does not offer Forward into another space', async () => {
    window.history.replaceState(null, '', '/team/space-1');
    render(<Probe teamId="space-1" />);
    act(() => navigateTo('/team/space-1?folder=a', { motion: 'none' }));
    act(() => navigateTo('/team/space-2', { motion: 'none' }));
    const pop = popped();
    act(() => window.history.back());
    await act(() => pop);
    expect(seen).toMatchObject({ canGoBack: true, canGoForward: false });
  });
});

describe('leaveTo', () => {
  beforeEach(() => {
    resetNavigationForTests();
    window.history.replaceState(null, '', '/team/space-1');
  });
  afterEach(() => {
    cleanup();
    resetNavigationForTests();
  });

  it('steps back over a surface this tab opened', async () => {
    render(<Probe teamId="space-1" />);
    act(() => navigateTo('/team/space-1?settings=1', { motion: 'none' }));
    expect(entryPushedFrom()).toBe('/team/space-1');
    const length = window.history.length;
    const pop = popped();
    act(() => leaveTo('/team/space-1'));
    await act(() => pop);
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(length);
  });

  it('replaces a deep-linked surface instead of writing an entry', () => {
    window.history.replaceState(null, '', '/team/space-1?settings=1');
    render(<Probe teamId="space-1" />);
    const length = window.history.length;
    act(() => leaveTo('/team/space-1'));
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(length);
  });
});
