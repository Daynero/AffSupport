// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { teamApi, type TeamContextSnapshot } from '../apps/web/src/api/team';
import { registerExplorerCommands } from '../apps/web/src/team/explorer/explorerCommands';
import { launchApi } from '../apps/web/src/api/launches';
import * as givenStore from '../apps/web/src/team/inserts/givenStore';
import { analytics } from '../apps/web/src/analytics/service';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
const preload = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/team/catalog-updater/LazyCatalogUpdaterDialog', () => ({
  preloadCatalogUpdater: preload
}));
import { PaletteHost } from '../apps/web/src/team/palette/PaletteHost';
import {
  WorkspacePalette,
  type PaletteResult
} from '../apps/web/src/team/palette/WorkspacePalette';
import { SEQUENCE_MS, keyIsFree, sectionSequence } from '../apps/web/src/team/palette/keys';
import { WORKSPACE_SHORTCUTS, shortcutKeys } from '../apps/web/src/team/palette/shortcuts';
import { timelineKey } from '../apps/web/src/studio/timeline/keys';
import { formatDayValue } from '../apps/web/src/format';
import type { TeamPermissionFlag } from '@video-compressor/shared';

/**
 * 092, US6 — from ⌘K, everything: sections, surfaces, actions and every kind of thing, in a list
 * that does not move under the reader, offered only as far as the reader's rights go; `G` then a
 * letter for the sections; one table of keys, the Studio's included; and the three events that
 * count how all of it is used, none carrying the words typed.
 */

const TEAM_ID = '26000000-0000-4000-8000-000000000092';

function space(role: TeamContextSnapshot['role'], allowed: TeamPermissionFlag[]): TeamContextValue {
  const permissions = Object.fromEntries(
    [
      'view',
      'download',
      'upload',
      'edit',
      'delete',
      'process',
      'manage_members',
      'manage_metadata'
    ].map(flag => [flag, allowed.includes(flag as TeamPermissionFlag)])
  ) as TeamContextSnapshot['permissions'];
  const activeTeam: TeamContextSnapshot = {
    id: TEAM_ID,
    name: 'Space',
    role,
    permissions,
    connectionState: 'connected',
    storageBackend: 'r2'
  };
  return {
    teams: [activeTeam],
    activeTeamId: TEAM_ID,
    activeTeam,
    permissions,
    loading: false,
    error: null,
    revision: 0,
    realtimeState: 'connected',
    realtimeConnectionState: 'connected',
    membershipLostTeamId: null,
    acknowledgeMembershipLoss: vi.fn(),
    hasEnteredSpace: true,
    setActiveTeamId: vi.fn(),
    enterSpace: vi.fn(),
    leaveSpace: vi.fn(),
    replaceTeams: vi.fn(),
    refreshTeams: vi.fn().mockResolvedValue(undefined),
    notifyStateChanged: vi.fn(),
    retryRealtime: vi.fn(),
    can: flag => allowed.includes(flag)
  } as TeamContextValue;
}

const OWNER = space('owner', [
  'view',
  'download',
  'upload',
  'edit',
  'delete',
  'process',
  'manage_members'
]);
const VIEWER = space('viewer', ['view', 'download']);

beforeEach(() => {
  localStorage.setItem('language', 'en');
  vi.spyOn(teamApi, 'listFolderTree').mockResolvedValue([
    { id: 'f1', driveFileId: 'drive-f1', name: 'Creatives', parentFolderId: null } as never,
    // «bc» typed on a Ukrainian layout is «ис»: this folder answers only that way.
    { id: 'f2', driveFileId: 'drive-f2', name: 'судини-система', parentFolderId: null } as never
  ]);
  vi.spyOn(teamApi, 'listTasks').mockResolvedValue([
    { id: 't1', title: 'Creative for TR', note: null, status: 'todo' } as never
  ]);
  vi.spyOn(teamApi, 'listAccounts').mockResolvedValue([
    { id: 'a1', name: 'Creative Team' } as never
  ]);
  vi.spyOn(teamApi, 'listMembers').mockResolvedValue([]);
  vi.spyOn(launchApi, 'list').mockResolvedValue({
    items: [
      {
        id: 'l1',
        offer: 'Creative offer',
        creativeAlias: 'clip',
        social: 'fb',
        launchDate: '2026-12-20'
      } as never,
      {
        id: 'l2',
        offer: 'TR',
        creativeAlias: 'bc-clip-b',
        social: 'fb',
        launchDate: '2026-12-12'
      } as never
    ],
    nextCursor: null
  });
  vi.spyOn(teamApi, 'searchCatalog').mockResolvedValue({
    items: [
      {
        id: 'm1',
        teamId: TEAM_ID,
        name: 'bc-clip-a.mp4',
        parentFolderId: 'drive-f1',
        kind: 'file',
        category: 'video'
      }
    ],
    total: 1
  } as never);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function palette(value: TeamContextValue | null = OWNER, openedBy?: 'key' | 'button') {
  const host = (
    <ToastProvider>
      <PaletteHost teamId={TEAM_ID} onClose={vi.fn()} onShortcuts={vi.fn()} openedBy={openedBy} />
    </ToastProvider>
  );
  // Signed in: «Quick launch» is offered only to someone who is (it names its sender).
  const signedIn = (
    <AuthContextOverride value={{ user: { id: 'user-092' } } as never}>{host}</AuthContextOverride>
  );
  return render(
    value ? <TeamContextOverride value={value}>{signedIn}</TeamContextOverride> : signedIn
  );
}

const headings = () =>
  Array.from(document.querySelectorAll('.workspace-palette-heading')).map(node => node.textContent);
const names = () =>
  screen
    .getAllByRole('option')
    .map(node => node.querySelector('.workspace-palette-name')?.textContent);

describe('what the palette reaches (092, FR-007)', () => {
  it('offers the sections, each with its key, then the actions, on an empty field', () => {
    palette();
    expect(headings()).toEqual(['Sections', 'Actions']);
    expect(names().slice(0, 6)).toEqual([
      'Explorer',
      'Tasks',
      'Launches',
      'Studio',
      'Accounts',
      'Members'
    ]);
    expect(names()).toContain('New task');
    // Surfaces wait to be asked for.
    expect(names()).not.toContain('Space settings');
    const tasks = screen.getByRole('option', { name: /Tasks/ });
    expect(Array.from(tasks.querySelectorAll('kbd')).map(cap => cap.textContent)).toEqual([
      'G',
      'T'
    ]);
  });

  it('names each Studio tool by itself, and says "New project" only as its hint (W3.2)', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'new project');
    const rows = screen
      .getAllByRole('option')
      .map(node => node.querySelector('.workspace-palette-name')?.textContent);
    // Two rows that read alike are told apart by name, not by a hint on the side.
    expect(rows).toContain('Auto inserts');
    expect(rows).toContain('Replace inserts');
    expect(rows).not.toContain('New project');
    // The studio word finds them too.
    await user.clear(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox'), 'studio');
    const byStudio = screen
      .getAllByRole('option')
      .map(node => node.querySelector('.workspace-palette-name')?.textContent);
    expect(byStudio).toContain('Auto inserts');
  });

  it('offers Uploads, with G U, only where its tab is (087)', () => {
    const space = (uploads: boolean) => ({
      sectionHref: (section: string) => `/team/${TEAM_ID}/${section}`,
      surfaceHref: () => `/team/${TEAM_ID}`,
      hereHref: () => `/team/${TEAM_ID}`,
      browsable: true,
      readOnly: false,
      storage: false,
      uploads
    });
    const draw = (uploads: boolean) =>
      render(
        <TeamContextOverride value={OWNER}>
          <ToastProvider>
            <PaletteHost
              teamId={TEAM_ID}
              onClose={vi.fn()}
              onShortcuts={vi.fn()}
              space={space(uploads)}
            />
          </ToastProvider>
        </TeamContextOverride>
      );
    draw(false);
    expect(names()).not.toContain('Uploads');
    cleanup();
    draw(true);
    expect(names().slice(0, 7)).toContain('Uploads');
    const uploads = screen.getByRole('option', { name: /Uploads/ });
    expect(Array.from(uploads.querySelectorAll('kbd')).map(cap => cap.textContent)).toEqual([
      'G',
      'U'
    ]);
  });

  it('puts up to five things opened lately first on an empty field (092)', () => {
    const recent = Array.from({ length: 7 }, (_, index) => ({
      kind: 'task',
      id: `r${index}`,
      name: `Remembered ${index}`,
      at: Date.now() - index
    }));
    localStorage.setItem(`soty.palette.recent.${TEAM_ID}`, JSON.stringify(recent));
    palette();
    const shown = names().filter(name => name?.startsWith('Remembered'));
    expect(shown).toHaveLength(5);
    expect(headings()[0]).not.toBe('Sections');
  });

  it('says a launch’s day as the launches’ cards do', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'bc-clip-b');
    const row = await screen.findByRole('option', { name: /TR · bc-clip-b/ });
    expect(row.querySelector('small')?.textContent).toBe(formatDayValue('2026-12-12', 'en-US'));
  });

  it('puts what answers only in the other layout after the literal answers (bc → ис)', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'bc');
    await screen.findByRole('option', { name: /bc-clip-b/ });
    const order = headings();
    expect(order[0]).toBe('Launches');
    expect(order.indexOf('Folders')).toBeGreaterThan(order.indexOf('Launches'));
  });

  it('groups what it finds, the server’s files last, below everything already known', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'creative');
    await waitFor(() => expect(headings()).toContain('Files'));
    expect(headings()).toEqual(['Folders', 'Tasks', 'Launches', 'Accounts', 'Files']);
    expect(headings().at(-1)).toBe('Files');
  });

  it('answers «launch» with the section, the actions and the launches by name', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'launch');
    const list = screen.getByRole('listbox');
    expect(within(list).getByRole('option', { name: /^Launches/ })).toBeTruthy();
    expect(within(list).getByRole('option', { name: /New launch/ })).toBeTruthy();
    expect(headings().slice(0, 2)).toEqual(['Sections', 'Actions']);
  });

  it('finds a file by the start of its name (bc → bc-clip-a.mp4)', async () => {
    const user = userEvent.setup();
    palette();
    await user.type(screen.getByRole('combobox'), 'bc');
    expect(await screen.findByRole('option', { name: /bc-clip-a\.mp4/ })).toBeTruthy();
  });

  it('opens the space’s surfaces and the settings’ tabs by name', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', `/team/${TEAM_ID}?palette=1`);
    palette();
    await user.type(screen.getByRole('combobox'), 'tags');
    await user.click(screen.getByRole('option', { name: /Tags.*Space settings/ }));
    expect(window.location.search).toContain('settings=1');
    expect(window.location.search).toContain('tab=tags');
  });

  it('finds the catalogs by their name, and offers none to a content manager', async () => {
    const user = userEvent.setup();
    const { unmount } = palette();
    await user.type(screen.getByRole('combobox'), 'catalogs');
    await waitFor(() => expect(names()).toContain('Catalogs'));
    unmount();
    vi.spyOn(givenStore, 'useGivenInserts').mockReturnValue({
      team: true,
      manage: true,
      content: true,
      resume: false,
      folders: [],
      sources: []
    });
    palette();
    await user.type(screen.getByRole('combobox'), 'catalogs');
    await waitFor(() => expect(names()).not.toContain('Catalogs'));
  });

  it('offers only the actions the reader may take', async () => {
    const user = userEvent.setup();
    palette(VIEWER);
    await user.type(screen.getByRole('combobox'), 'new');
    expect(screen.queryByRole('option', { name: /New task/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /New launch/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /New folder/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /History/ })).toBeNull();
    cleanup();

    palette(OWNER);
    await user.type(screen.getByRole('combobox'), 'new');
    expect(screen.getByRole('option', { name: /New task/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /New launch/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /New folder/ })).toBeTruthy();
  });

  it('takes the palette’s own entry, so Back returns to where ⌘K was pressed (FR-005)', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', `/team/${TEAM_ID}/members`);
    window.history.pushState(null, '', `/team/${TEAM_ID}/members?palette=1`);
    const onClose = vi.fn();
    render(
      <TeamContextOverride value={OWNER}>
        <ToastProvider>
          <PaletteHost teamId={TEAM_ID} onClose={onClose} onShortcuts={vi.fn()} />
        </ToastProvider>
      </TeamContextOverride>
    );
    await user.type(screen.getByRole('combobox'), 'creative for');
    await user.click(await screen.findByRole('option', { name: /Creative for TR/ }));
    expect(onClose).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe(
      `/team/${TEAM_ID}/tasks?task=t1`
    );
    window.history.back();
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(`/team/${TEAM_ID}/members`)
    );
  });

  it('warms the catalog manager once when its row is highlighted, and still opens it by address', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', `/team/${TEAM_ID}/tasks?palette=1`);
    preload.mockClear();
    palette();
    await user.type(screen.getByRole('combobox'), 'catalogs');
    // Two rows are called «Catalogs»: the manager first, then the settings tab with its hint.
    const rows = await screen.findAllByRole('option', { name: /^Catalogs/ });
    expect(rows[1]?.textContent).toMatch(/settings/i);
    await user.hover(rows[0]!);
    await waitFor(() => expect(preload).toHaveBeenCalledTimes(1));
    await user.keyboard('{Enter}');
    expect(window.location.search).toContain('updater=1');
    expect(preload).toHaveBeenCalledTimes(1);
  });

  it('starts a new launch at the address the launches’ button uses', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', `/team/${TEAM_ID}/tasks?palette=1`);
    palette();
    await user.type(screen.getByRole('combobox'), 'new launch');
    await user.keyboard('{Enter}');
    expect(window.location.pathname).toBe(`/team/${TEAM_ID}/launches`);
    expect(window.location.search).toContain('launch=new');
  });
});

describe('Quick launch has an address (096)', () => {
  it('opens the quick form through the address, pressing no button', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', `/team/${TEAM_ID}?palette=1`);
    palette();
    await user.type(screen.getByRole('combobox'), 'quick launch');
    await user.keyboard('{Enter}');
    expect(window.location.pathname).toBe(`/team/${TEAM_ID}/launches`);
    expect(window.location.search).toContain('quick=1');
  });
});

describe('Upload and New folder go through the explorer’s own command (096)', () => {
  it.each([
    ['Upload', 'upload'],
    ['New folder', 'new-folder']
  ] as const)(
    '%s asks the explorer first, then takes the person there',
    async (action, command) => {
      const user = userEvent.setup();
      const handler = vi.fn().mockReturnValue(true);
      const unregister = registerExplorerCommands(handler);
      window.history.replaceState(null, '', `/team/${TEAM_ID}/tasks?palette=1`);
      palette();
      await user.type(screen.getByRole('combobox'), action.toLowerCase());
      await user.click(screen.getByRole('option', { name: new RegExp(action) }));
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(command);
      expect(window.location.pathname).toBe(`/team/${TEAM_ID}`);
      unregister();
    }
  );

  it('only takes the person there when the explorer refuses', async () => {
    const user = userEvent.setup();
    const handler = vi.fn().mockReturnValue(false);
    const unregister = registerExplorerCommands(handler);
    window.history.replaceState(null, '', `/team/${TEAM_ID}/tasks?palette=1`);
    palette();
    await user.type(screen.getByRole('combobox'), 'upload');
    await user.click(screen.getByRole('option', { name: /Upload/ }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(`/team/${TEAM_ID}`);
    expect(screen.queryByRole('alert')).toBeNull();
    unregister();
  });
});

describe('a list that stays still (092, FR-007)', () => {
  const row = (id: string, kind: PaletteResult['kind'] = 'task'): PaletteResult => ({
    id,
    kind,
    name: id,
    run: vi.fn()
  });

  function mount(results: PaletteResult[], loading = false, query = 'x') {
    return render(
      <ToastProvider>
        <WorkspacePalette
          query={query}
          onQueryChange={vi.fn()}
          results={results}
          loading={loading}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
  }

  it('adds what arrives later below, and keeps the highlight on its row', async () => {
    const user = userEvent.setup();
    const { rerender } = mount([row('task-b'), row('task-c')]);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'task-c' }).getAttribute('aria-selected')).toBe(
      'true'
    );

    // A task that would sort first, and the server's files, arrive for the same words.
    rerender(
      <ToastProvider>
        <WorkspacePalette
          query="x"
          onQueryChange={vi.fn()}
          results={[row('task-a'), row('task-b'), row('task-c'), row('file-1', 'material')]}
          loading={false}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
    expect(names()).toEqual(['task-b', 'task-c', 'task-a', 'file-1']);
    expect(screen.getByRole('option', { name: 'task-c' }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('says «Nothing found» once, and only when nothing is left to wait for', () => {
    const { rerender } = mount([], true);
    expect(screen.queryByText('Nothing found')).toBeNull();
    rerender(
      <ToastProvider>
        <WorkspacePalette
          query="x"
          onQueryChange={vi.fn()}
          results={[]}
          loading={false}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
    expect(screen.getAllByText('Nothing found')).toHaveLength(1);
  });
});

describe('reading the space (092, US2)', () => {
  it('asks the server nothing the second time it opens', async () => {
    const user = userEvent.setup();
    const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
    setPrivateCacheScope('user-092', 'scope-092');
    const tasks = vi.mocked(teamApi.listTasks);
    const launches = vi.mocked(launchApi.list);
    const first = palette();
    await waitFor(() => expect(launches).toHaveBeenCalledTimes(1));
    expect(tasks).toHaveBeenCalledTimes(1);
    first.unmount();

    palette();
    // What was read is there in the first frame, before any answer could arrive.
    await user.type(screen.getByRole('combobox'), 'creative for');
    expect(screen.getByRole('option', { name: /Creative for TR/ })).toBeTruthy();
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(launches).toHaveBeenCalledTimes(1);
    setPrivateCacheScope(null, '');
  });
});

describe('G, then a section’s letter (092, FR-008)', () => {
  const key = (code: string, init: Partial<KeyboardEventInit> = {}) =>
    new KeyboardEvent('keydown', { code, key: code.slice(3).toLowerCase(), ...init });

  it('goes by the key’s place, so a Ukrainian layout works too', () => {
    const read = sectionSequence();
    expect(read(key('KeyG', { key: 'п' }))).toBeNull();
    expect(read(key('KeyT', { key: 'е' }))).toBe('tasks');
    for (const [letter, section] of [
      ['E', 'explorer'],
      ['L', 'launches'],
      ['S', 'studio'],
      ['U', 'uploads'],
      ['A', 'accounts'],
      ['M', 'members']
    ] as const) {
      read(key('KeyG'));
      expect(read(key(`Key${letter}`))).toBe(section);
    }
  });

  it('waits for the second key about a second, and not with a modifier held', () => {
    let now = 0;
    const read = sectionSequence(() => now);
    read(key('KeyG'));
    now = SEQUENCE_MS + 1;
    expect(read(key('KeyT'))).toBeNull();
    read(key('KeyG'));
    expect(read(key('KeyT', { metaKey: true }))).toBeNull();
    read(key('KeyG', { shiftKey: true }));
    expect(read(key('KeyT'))).toBeNull();
  });

  it('leaves a field, an editable block and an open dialog alone', () => {
    const field = document.createElement('input');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.append(field, editable);
    expect(keyIsFree(field)).toBe(false);
    expect(keyIsFree(editable)).toBe(false);
    expect(keyIsFree(document.body)).toBe(true);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(keyIsFree(document.body)).toBe(false);
    field.remove();
    editable.remove();
    dialog.remove();
  });
});

describe('one table of keys (092, FR-008)', () => {
  it('groups the sheet as the space is: space, Explorer, Tasks, Launches, Studio', () => {
    const scopes = [...new Set(WORKSPACE_SHORTCUTS.map(shortcut => shortcut.scope))];
    expect(scopes).toEqual(['workspace', 'explorer', 'task', 'launch', 'studio']);
  });

  it('lists the Studio’s timeline keys as the timeline reads them', () => {
    // Each listed Studio key, pressed on a timeline with a clip selected, is one the timeline acts on.
    const codes: Record<string, string> = {
      space: 'Space',
      s: 'KeyS',
      r: 'KeyR',
      m: 'KeyM',
      delete: 'Delete',
      '=': 'Equal',
      '-': 'Minus',
      '0': 'Digit0',
      escape: 'Escape'
    };
    for (const shortcut of WORKSPACE_SHORTCUTS.filter(entry => entry.scope === 'studio')) {
      const single = codes[shortcut.keys];
      if (single) expect(timelineKey({ code: single }, 0), shortcut.id).not.toBeNull();
    }
    expect(timelineKey({ code: 'KeyD', metaKey: true }, 0)?.kind).toBe('duplicate');
    expect(timelineKey({ code: 'KeyZ', metaKey: true }, 0)?.kind).toBe('undo');
    expect(timelineKey({ code: 'KeyZ', metaKey: true, shiftKey: true }, 0)?.kind).toBe('redo');
  });

  it('draws a sequence as its keys in order', () => {
    expect(shortcutKeys('g e', true)).toEqual(['G', 'E']);
    expect(shortcutKeys('shift+leftright', true)).toEqual(['⇧', '←', '→']);
  });
});

describe('counting it (092, FR-010)', () => {
  it('says how the palette was opened and what kind of row was chosen — never the words', async () => {
    const user = userEvent.setup();
    const track = vi.spyOn(analytics, 'track');
    window.history.replaceState(null, '', `/team/${TEAM_ID}?palette=1`);
    palette(OWNER, 'key');
    expect(track).toHaveBeenCalledWith('team_palette_opened', { source_kind: 'key' });
    await user.type(screen.getByRole('combobox'), 'creative for');
    await user.click(await screen.findByRole('option', { name: /Creative for TR/ }));
    const chosen = track.mock.calls.find(([name]) => name === 'team_palette_chosen');
    expect(chosen?.[1]).toEqual({ source_kind: 'task', result_position: 1, input_method: 'typed' });
    expect(JSON.stringify(track.mock.calls)).not.toContain('creative');
  });

  it('counts a section chosen from an empty field as such', async () => {
    const user = userEvent.setup();
    const track = vi.spyOn(analytics, 'track');
    window.history.replaceState(null, '', `/team/${TEAM_ID}?palette=1`);
    palette();
    await user.click(screen.getByRole('option', { name: /Members/ }));
    expect(track).toHaveBeenCalledWith('team_palette_chosen', {
      source_kind: 'section',
      result_position: 6,
      input_method: 'empty'
    });
    expect(window.location.pathname).toBe(`/team/${TEAM_ID}/members`);
  });
});
