// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UNSAFE_PortalProvider } from 'react-aria/PortalProvider';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { AgentLockProvider } from '../apps/web/src/agent-lock/AgentLockProvider';
import { analytics } from '../apps/web/src/analytics/service';
import { spaceStorageApi } from '../apps/web/src/api/space-storage';
import {
  teamApi,
  type CatalogRegistryRow,
  type TeamContextSnapshot
} from '../apps/web/src/api/team';
import { FOLDER_COMPUTER } from '../apps/web/src/auth/sign-out-gate';
import { ToastProvider } from '../apps/web/src/components/toast';
import { popupHost } from '../apps/web/src/lib/layerHost';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';
import type { CatalogReinsertWindowProps } from '../apps/web/src/team/catalog-updater/reinsert/CatalogReinsertWindow';
import { translateFolder, type FolderKey } from '../apps/web/src/team/space-folder/folder-copy';
import { SpaceFolderEntry } from '../apps/web/src/team/space-folder/SpaceFolderEntry';
import type { SpaceFolderMenu } from '../apps/web/src/team/space-folder/folder-menu';
import { SpaceHeader } from '../apps/web/src/team/workspace/SpaceHeader';
import {
  SPACE_FOLDER_CAPABILITY,
  SPACE_FOLDER_FILES,
  type SpaceFolder,
  type SpaceFolderNoticeEntry
} from '../packages/shared/src/index';
import { fakeAgentValue } from './support/fake-agent';
import { aFolder, FakeProgram, FakeServer, GB, played } from './support/fake-space-folder';
import { makeTeam } from './team-space-fixtures';
// Loaded here: the first test does not wait for the first transform of the lazy chunk.
import '../apps/web/src/team/space-folder/SpaceFolderLayer';

/**
 * «Відкрити як папку»: what a person sees of it in a space. The program and the server are played by
 * `support/fake-space-folder.ts` through the contract; everything between them is the real page.
 */

const program = () => played.program;
const server = () => played.server;

vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  ...(await import('./support/fake-space-folder')).programRequests
}));
vi.mock(
  '../apps/web/src/api/useAgentEventStream',
  async () => (await import('./support/fake-space-folder')).programStream
);
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  ...(await import('./support/fake-space-folder')).serverRequests
}));
vi.mock('../apps/web/src/team/catalog-updater/reinsert/LazyCatalogReinsertWindow', () => ({
  LazyCatalogReinsertWindow: ({ targets, catalogName, onChanged }: CatalogReinsertWindowProps) => (
    <div role="dialog" aria-label="swap">
      {targets.map(({ catalogId, videoId, replacement }) => (
        <button key={catalogId} onClick={() => onChanged?.({ catalogId, state: 'replacing' })}>
          {`${catalogName(catalogId)} ${videoId} ${replacement?.materialId}`}
        </button>
      ))}
    </div>
  )
}));

const t = (key: FolderKey, params?: Record<string, string | number>) =>
  translateFolder('uk', key, params);

const PERSON = 'b2b0a3d4-91c7-4f0e-8d55-0a9e7c3f2b22';
const OTHER = 'c3c1b4e5-a2d8-4a1f-9e66-1bae8d4a3c33';
const ITEM = '0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e33';
const NEW_ITEM = '1d0e9f80-7b6c-4d4e-9f20-3b4c5d6e7f44';
const CATALOG = '2e1fa091-8c7d-4e5f-a031-4c5d6e7f8055';
const TEAM = makeTeam({ storageBackend: 'r2' });
const mine = (about: Partial<SpaceFolder> = {}) =>
  aFolder({ team: TEAM.id, person: PERSON }, about);
const file = (id: string, problem: string | null = null, fraction: number | null = null) => ({
  id,
  name: `${id}.mp4`,
  fraction,
  problem
});
const entry = (about: Partial<SpaceFolderNoticeEntry>): SpaceFolderNoticeEntry => ({
  item: ITEM,
  name: 'old.mp4',
  reason: 'inUse',
  names: [],
  newItem: null,
  newName: null,
  ...about
});

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
function on(platform: string, userAgent: string) {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

const serves = (overrides: Partial<AgentContextValue> = {}) =>
  fakeAgentValue({ capabilities: ['event-stream', SPACE_FOLDER_CAPABILITY], ...overrides });
const missing = () =>
  fakeAgentValue({
    connection: 'not_installed_or_not_running',
    connectedOnce: false,
    toolAvailable: () => false,
    toolAvailability: () => 'disconnected',
    teamWorkspaceAvailable: false,
    teamWorkspaceAvailability: 'disconnected'
  });

function teamContext(): TeamContextValue {
  return {
    teams: [],
    activeTeamId: TEAM.id,
    activeTeam: null,
    permissions: null,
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
    can: () => false
  } as TeamContextValue;
}

const went = vi.fn();
const storage = vi.fn();

function Space({ team, address }: { team: TeamContextSnapshot; address: boolean }) {
  const [open, setOpen] = useState(address);
  const [menu, setMenu] = useState<SpaceFolderMenu>();
  return (
    <>
      <SpaceHeader
        activeTeam={null}
        teams={[]}
        health={null}
        onFind={vi.fn()}
        menu={{
          onSettings: vi.fn(),
          onUpdater: vi.fn(),
          onTrash: vi.fn(),
          onShortcuts: vi.fn(),
          folder: menu
        }}
      />
      <SpaceFolderEntry
        team={team}
        person={PERSON}
        open={open}
        onOpenChange={setOpen}
        onSpaceStorage={storage}
        onGo={went}
        onMenu={setMenu}
      />
      <output aria-label="address">{open ? 'spaceFolder=1' : ''}</output>
    </>
  );
}

function enter({
  team = TEAM,
  agent = serves(),
  address = false
}: { team?: TeamContextSnapshot; agent?: AgentContextValue; address?: boolean } = {}) {
  const tree = (next: { team: TeamContextSnapshot; agent: AgentContextValue }) => (
    // As in Root.tsx: a menu and a window share one place, or the open menu hides the window.
    <UNSAFE_PortalProvider getContainer={popupHost}>
      <ToastProvider>
        <AgentContextOverride value={next.agent}>
          <AgentLockProvider>
            <TeamContextOverride value={teamContext()}>
              <Space team={next.team} address={address} />
            </TeamContextOverride>
          </AgentLockProvider>
        </AgentContextOverride>
      </ToastProvider>
    </UNSAFE_PortalProvider>
  );
  const view = render(tree({ team, agent }));
  return {
    again: (next: { team?: TeamContextSnapshot; agent?: AgentContextValue }) =>
      view.rerender(tree({ team, agent, ...next }))
  };
}

/** The answers of the server and the first word of the program have come. */
const settle = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 20))));
const address = () => screen.getByLabelText('address').textContent;
// The rest of the page is hidden from assistive technology while a menu or a window is open.
const menuButton = () =>
  screen.getByRole('button', { name: new RegExp(`^${t('teamSpaceMenu')}`), hidden: true });
const dialog = () => screen.getByRole('dialog', { name: t('teamSpaceFolderTitle') });
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull();
const row = (name: string) => screen.queryByRole('menuitem', { name: new RegExp(`^${name}`) });
const press = async (name: string, within_: HTMLElement = dialog()) =>
  userEvent.click(within(within_).getByRole('button', { name }));

async function openMenu() {
  await userEvent.click(menuButton());
  await screen.findByRole('menuitem', { name: t('teamSpaceSettings') });
}
async function choose(name: string) {
  await openMenu();
  const item = row(name);
  if (!item) throw new Error(`no row «${name}»`);
  await userEvent.click(item);
}
/** Not one word of the folder: neither in the menu nor over the space. */
async function nothingSaid() {
  noDialog();
  await openMenu();
  expect(row(t('teamSpaceFolderOpen'))).toBeNull();
  expect(row(t('teamSpaceFolderTitle'))).toBeNull();
  expect(document.body.textContent).not.toMatch(/папк[аиу] на цьому|як папку|Finder/iu);
  expect(menuButton().getAttribute('aria-label')).toBeNull();
  expect(document.querySelector('.sf-count')).toBeNull();
}

const tracked = vi.fn();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  played.program = new FakeProgram();
  played.server = new FakeServer(PERSON);
  on('MacIntel', MAC);
  went.mockReset();
  storage.mockReset();
  tracked.mockReset();
  vi.spyOn(analytics, 'track').mockImplementation(((event: string, properties: object) =>
    tracked(event, properties)) as typeof analytics.track);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('who hears of the folder', () => {
  it.each([
    ['no right to it', 'no_right'],
    ['the feature off, or files that lie in another storage', 'off'],
    ['a plan that has run out, with no folder here', 'blocked'],
    ['an answer of another version', 'soon']
  ])('says nothing with %s', async (_, answer) => {
    server().folder = answer;
    enter({ address: true });
    await settle();
    await nothingSaid();
    if (answer !== 'soon') expect(address()).toBe('');
  });

  it('says nothing when the server did not answer, even with the folder on this Mac', async () => {
    server().folder = new Error('down');
    program().folders = [mine({ unsent: 2, files: [file('a', 'QUOTA'), file('b', 'QUOTA')] })];
    enter({ address: true });
    await settle();
    expect(server().asked).toBeGreaterThan(0);
    await nothingSaid();
  });

  it('says nothing until the server has answered', async () => {
    let say: (answer: { data: unknown; error: null }) => void = () => undefined;
    const answer = new Promise(resolve => (say = resolve));
    Object.assign(server(), { invoke: () => answer });
    program().folders = [mine()];
    enter({ address: true });
    await settle();
    await nothingSaid();
    await act(async () => say({ data: { folder: 'available' }, error: null }));
    expect(await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') })).toBeTruthy();
  });

  it.each([
    ['Windows', 'Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'],
    ['a phone', 'iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)']
  ])('says nothing on %s and does not ask the server', async (_, platform, userAgent) => {
    on(platform, userAgent);
    enter({ agent: missing(), address: true });
    await settle();
    await nothingSaid();
    expect(address()).toBe('');
    expect(server().asked).toBe(0);
  });

  it('shows nobody the folder of another person', async () => {
    program().folders = [aFolder({ team: TEAM.id, person: OTHER }, { unsent: 3 })];
    program().aside = [{ team: TEAM.id, person: OTHER, files: 3 }];
    enter();
    await settle();
    expect(menuButton().getAttribute('aria-label')).toBeNull();
    expect(screen.queryByText(/не надіслано/u)).toBeNull();
    await openMenu();
    expect(row(t('teamSpaceFolderOpen'))).toBeTruthy();
    expect(row(t('teamSpaceFolderTitle'))).toBeNull();
  });

  it('takes every word back when the right is taken with the window open', async () => {
    program().folders = [mine({ unsent: 1, files: [file('a', 'QUOTA')] })];
    enter({ address: true });
    await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
    server().folder = 'no_right';
    program().aside = [{ team: TEAM.id, person: PERSON, files: 1 }];
    program().leaves();
    await waitFor(noDialog);
    await settle();
    // What did not go up is still this person's, and it is on this Mac.
    expect(screen.getByText('1 файл не надіслано, він на цьому Mac')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('teamSpaceFolderAsideShow') }));
    expect(program().asked('show-aside')).toHaveLength(1);
    await nothingSaid();
    expect(address()).toBe('');
  });

  describe('when another person has signed in on this Mac', () => {
    const LEFT = 'Папку прибрано з цього Mac: у Soty увійшла інша людина.';
    const SAFE = `${LEFT} Файли цілі, вони в Soty.`;
    // The line keeps its words while it closes, out of reach.
    const closed = () => expect(screen.getByText(SAFE).closest('[inert]')).toBeTruthy();
    const open = () => expect(screen.getByText(SAFE).closest('[inert]')).toBeNull();
    const gone = (about: { person?: string; safe?: boolean } = {}) => ({
      team: TEAM.id,
      person: PERSON,
      why: 'other-person' as const,
      safe: true,
      ...about
    });

    it('says why the folder has left, and brings it back at one press', async () => {
      program().gone = [gone()];
      enter();
      expect(await screen.findByText(SAFE)).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: t('teamSpaceFolderOpen') }));
      expect(await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') })).toBeTruthy();
      await waitFor(() => expect(program().connected).toHaveLength(1));
      await waitFor(closed);
    });

    it('does not call the files safe when some were not sent', async () => {
      program().gone = [gone({ safe: false })];
      program().aside = [{ team: TEAM.id, person: PERSON, files: 2 }];
      enter();
      expect(await screen.findByText(LEFT)).toBeTruthy();
      expect(screen.getByText('2 файли не надіслано, вони на цьому Mac')).toBeTruthy();
    });

    it('goes once it is read, and comes back when the program did not take it', async () => {
      program().gone = [gone()];
      program().refuses.set('close-gone', 'SPACE_FOLDER_FAILED');
      enter();
      await screen.findByText(SAFE);
      const close = () => screen.getByRole('button', { name: t('teamClose') });
      await userEvent.click(close());
      await settle();
      await waitFor(open);
      await userEvent.click(close());
      await waitFor(closed);
      expect(program().asked('close-gone')).toHaveLength(2);
      // Another time is another word.
      program().gone = [gone()];
      program().speak();
      await waitFor(open);
    });

    it('says nothing to anybody else, nor while the folder is here', async () => {
      program().gone = [gone({ person: OTHER })];
      enter();
      await settle();
      expect(screen.queryByText(SAFE)).toBeNull();
      program().gone = [gone()];
      program().folders = [mine()];
      program().speak();
      await settle();
      expect(screen.queryByText(SAFE)).toBeNull();
    });

    it('tells it in the window while the folder is on its way out', async () => {
      program().folders = [mine({ phase: 'leaving', why: 'other-person' })];
      enter({ address: true });
      const why = 'Прибираємо папку: у Soty увійшла інша людина';
      expect(await screen.findByText(why)).toBeTruthy();
      expect(screen.queryByText('Вимикаємо папку')).toBeNull();
    });
  });

  it('asks again when the rights have changed, and believes the new answer', async () => {
    const view = enter();
    await settle();
    server().folder = 'no_right';
    view.again({ team: { ...TEAM, role: 'viewer' } });
    await settle();
    await nothingSaid();
  });

  it('keeps the folder that is here when the plan has run out', async () => {
    server().folder = 'blocked';
    program().folders = [
      mine({ connection: 'hold', unsent: 3, files: [file('a'), file('b'), file('c')] })
    ];
    enter({ address: true });
    expect(await screen.findByText('Тариф скінчився, 3 файли чекають')).toBeTruthy();
  });
});

describe('«Відкрити як папку»', () => {
  it('says that Soty is needed when there is no program', async () => {
    enter({ agent: missing() });
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText(t('agentLockDialogTitle'))).toBeTruthy();
    expect(server().mounts).toEqual([]);
  });

  it('says to update when the program does not know folders, until one that does has come', async () => {
    const old = fakeAgentValue({ capabilities: ['event-stream'] });
    const view = enter({ agent: old, address: true });
    // The address asks the same and is then gone.
    expect(await screen.findByText(t('localAppUpdateTitle'))).toBeTruthy();
    expect(address()).toBe('');
    expect(program().prepared).toEqual([]);
    view.again({ agent: serves() });
    await waitFor(noDialog);
  });

  it('turns the folder on at one press, step by step', async () => {
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    const window_ = await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
    expect(address()).toBe('spaceFolder=1');
    expect(await within(window_).findByText(t('teamSpaceFolderPressEnable'))).toBeTruthy();
    expect(server().mounts).toEqual([
      {
        team: TEAM.id,
        installation: 'mac-0001',
        hostHash: 'a'.repeat(64),
        tokenHash: 'b'.repeat(64)
      }
    ]);
    // By this the server ends the folder when the person signs out and the program is not there.
    expect(JSON.parse(localStorage.getItem(FOLDER_COMPUTER) ?? 'null')).toEqual({
      installation: 'mac-0001',
      hostHash: 'a'.repeat(64)
    });
    expect(program().connected).toEqual([
      {
        team: TEAM.id,
        person: PERSON,
        space: TEAM.name,
        expiresAt: '2030-01-01T00:00:00.000Z'
      }
    ]);
    program().goes({ phase: 'listing', listed: 1200, total: 2400 });
    expect(within(window_).getByText(t('teamSpaceFolderListing'))).toBeTruthy();
    expect(within(window_).getByText(/^1\s200 з 2\s400$/u)).toBeTruthy();
    program().goes({ phase: 'on' });
    expect(within(window_).getByText(t('teamSpaceFolderSent'))).toBeTruthy();
    // The program opens the folder by itself: the page does not open it a second time.
    expect(program().commands).toEqual([]);
  });

  it('opens the folder that is on at once, with no window', async () => {
    program().folders = [mine()];
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    expect(program().commands).toEqual([{ team: TEAM.id, person: PERSON, action: 'show' }]);
    noDialog();
    await choose(t('teamSpaceFolderTitle'));
    expect(await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') })).toBeTruthy();
  });

  it('opens it as well when the program has not said yet that it is on', async () => {
    program().folders = [mine()];
    program().silent = true;
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    await waitFor(() => expect(program().asked('show')).toHaveLength(1), { timeout: 5_000 });
    expect(server().mounts).toEqual([]);
  }, 10_000);

  it.each<[string, () => void, 'any' | 'no-room']>([
    [
      'the server refused',
      () => void server().refuses.push({ code: 'INTERNAL', status: 500 }),
      'any'
    ],
    [
      'the program refused',
      () => void program().refuses.set('prepare', 'SPACE_FOLDER_FAILED'),
      'any'
    ],
    ['the system refused', () => void (program().takes = 'system'), 'any'],
    ['the disk is full', () => void (program().takes = 'no-room'), 'no-room']
  ])('says so when %s, and the same button tries again', async (_, breaks, why) => {
    enter();
    await settle();
    breaks();
    await choose(t('teamSpaceFolderOpen'));
    const text = t(why === 'any' ? 'teamSpaceFolderFailed' : 'teamSpaceFolderFailedNoRoom');
    expect(await screen.findByText(text)).toBeTruthy();
    program().takes = 'enable';
    await press(t('teamSpaceFolderOpen'));
    expect(await screen.findByText(t('teamSpaceFolderPressEnable'))).toBeTruthy();
    // The words stay in the line while it closes, and the line is closed.
    expect(screen.getByText(text).closest('[inert]')).toBeTruthy();
  });

  it('stays ended when the program refuses before it answers the request', async () => {
    let answer = () => {};
    program().answersAfter = new Promise<void>(resolve => (answer = resolve));
    program().takes = 'system';
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    expect(await screen.findByText(t('teamSpaceFolderFailed'))).toBeTruthy();
    answer();
    await settle();
    // `inert` and not absence: the button keeps its place while the steps are shown.
    const again = screen.getByRole('button', { name: t('teamSpaceFolderOpen') });
    expect(again.closest('[inert]')).toBeNull();
  });

  it('makes another secret once when the server has seen the first', async () => {
    server().refuses.push({ code: 'TOKEN_USED', status: 409 });
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    expect(await screen.findByText(t('teamSpaceFolderPressEnable'))).toBeTruthy();
    expect(program().prepared.map(({ fresh }) => fresh)).toEqual([undefined, true]);
    expect(server().mounts.map(({ tokenHash }) => tokenHash)).toEqual([
      'b'.repeat(64),
      'c'.repeat(64)
    ]);
  });

  it('never gives the pass of one person to the folder of another', async () => {
    played.server = new FakeServer(OTHER);
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    expect(await screen.findByText(t('teamSpaceFolderFailed'))).toBeTruthy();
    expect(program().connected).toEqual([]);
    expect(localStorage.getItem(FOLDER_COMPUTER)).toBeNull();
  });

  it('takes the row away when the server says no in the middle of it', async () => {
    enter();
    await settle();
    server().refuses.push({ code: 'RIGHT_LOST', status: 403 });
    server().folder = 'no_right';
    await choose(t('teamSpaceFolderOpen'));
    await waitFor(() => expect(server().asked).toBe(2));
    await settle();
    await nothingSaid();
    expect(address()).toBe('');
  });

  it('asks for a new pass by itself when the old one is over', async () => {
    program().folders = [mine({ connection: 'sign-in' })];
    enter();
    await waitFor(() => expect(program().connected).toHaveLength(1));
    expect(server().mounts).toHaveLength(1);
    noDialog();
  });
});

describe('the number beside «Простір»', () => {
  it('counts what will not go up by itself', async () => {
    program().folders = [mine({ unsent: 5, files: [file('a', 'QUOTA'), file('b'), file('c')] })];
    enter();
    await settle();
    expect(menuButton().getAttribute('aria-label')).toBe('Простір, не надіслано 1 файл');
    await openMenu();
    expect(row(t('teamSpaceFolderTitle'))?.textContent).toContain('1');
    program().goes({ files: [] });
    await waitFor(() => expect(menuButton().getAttribute('aria-label')).toBeNull());
  });

  it('counts every file at once when the plan has run out', async () => {
    program().folders = [mine({ connection: 'hold', unsent: 3, files: [file('a')] })];
    enter();
    await settle();
    expect(menuButton().getAttribute('aria-label')).toBe('Простір, не надіслано 3 файли');
  });

  it('counts the files with a problem past the rows the program sends', async () => {
    const files = Array.from({ length: SPACE_FOLDER_FILES }, (_, at) => file(`f${at}`, 'GONE'));
    program().folders = [mine({ unsent: 80, problems: 73, files })];
    enter({ address: true });
    await screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
    expect(menuButton().getAttribute('aria-label')).toBe('Простір, не надіслано 73 файли');
    expect(within(dialog()).getByText('Не надіслано 73 файли')).toBeTruthy();
  });

  it('counts files without a connection only after an hour', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    program().folders = [mine({ connection: 'offline', unsent: 3, files: [file('a')] })];
    enter();
    await act(() => vi.advanceTimersByTimeAsync(59 * 60_000));
    expect(menuButton().getAttribute('aria-label')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(menuButton().getAttribute('aria-label')).toBe('Простір, не надіслано 3 файли');
  });
});

describe('the window of a folder that works', () => {
  const open = async (about: Partial<SpaceFolder> = {}, team = TEAM) => {
    program().folders = [mine(about)];
    enter({ address: true, team });
    return screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  };

  it.each<[string, Partial<SpaceFolder>]>([
    ['Усе надіслано', {}],
    ['Надсилається 3 файли', { unsent: 3, files: [file('a', null, 0.5), file('b')] }],
    ['Немає мережі, 3 файли чекають', { connection: 'offline', unsent: 3 }],
    ['Немає мережі, 1 файл чекає', { connection: 'offline', unsent: 1 }],
    ['Soty не відповідає, 3 файли чекають', { connection: 'offline', down: true, unsent: 3 }],
    ['Тариф скінчився', { connection: 'hold' }],
    ['Під’єднуємо папку', { connection: 'sign-in' }],
    ['Потрібна нова версія Soty', { connection: 'update' }],
    ['Чекає живлення', { power: true, storage: { ...mine().storage, whole: true, used: 20 * GB } }],
    ['Завантажується 20 з 64 ГБ', { storage: { ...mine().storage, whole: true, used: 20 * GB } }]
  ])('says «%s»', async (text, about) => {
    program().acts = false;
    server().refuses.push({ code: 'INTERNAL', status: 500 });
    const window_ = await open(about);
    expect(within(window_).getAllByText(text).length).toBeGreaterThan(0);
  });

  it('keeps what to do under everything there is to tell', async () => {
    const window_ = await open({ unsent: 2, files: [file('a'), file('b', 'TOO_LARGE')] });
    const scrolls = window_.querySelector<HTMLElement>('.ui-modal-body');
    expect(within(scrolls!).getAllByText('b.mp4').length).toBeGreaterThan(0);
    const under = (name: string) => {
      const buttons = within(window_).getAllByRole('button', { name });
      return buttons.filter(button => !scrolls?.contains(button) && !button.closest('[inert]'));
    };
    expect(under(t('teamSpaceFolderShow'))).toHaveLength(1);
    await userEvent.click(under(t('teamSpaceFolderTurnOff'))[0]);
    expect(under(t('teamSpaceFolderWait'))).toHaveLength(1);
    expect(under(t('teamSpaceFolderKeepHere'))).toHaveLength(1);
  });

  it('gives each problem its reason and the one thing that helps', async () => {
    const window_ = await open({
      unsent: 5,
      files: [
        file('full', 'QUOTA'),
        file('big', 'TOO_LARGE'),
        file('open', 'STILL_OPEN'),
        file('odd', 'CHECKSUM')
      ]
    });
    expect(within(window_).getByText('Не надіслано 4 файли')).toBeTruthy();
    const problems = within(
      within(window_).getByRole('list', { name: t('teamSpaceFolderNotSentList') })
    );
    const at = (index: number) => within(problems.getAllByRole('listitem')[index]);
    expect(at(0).getByText(t('teamSpaceFolderNoRoom'))).toBeTruthy();
    await userEvent.click(at(0).getByRole('button', { name: t('spaceStorageTitle') }));
    expect(storage).toHaveBeenCalledTimes(1);
    await userEvent.click(at(1).getByRole('button', { name: t('teamSpaceFolderShow') }));
    expect(at(2).queryByRole('button')).toBeNull();
    await userEvent.click(at(3).getByRole('button', { name: t('teamSpaceFolderAgain') }));
    expect(program().commands).toEqual([
      { team: TEAM.id, person: PERSON, action: 'show', file: 'big' },
      { team: TEAM.id, person: PERSON, action: 'retry', file: 'odd' }
    ]);
  });

  it('tells an editor who frees the room, with no button that would not help', async () => {
    const window_ = await open(
      { unsent: 1, files: [file('full', 'QUOTA')] },
      { ...TEAM, role: 'editor' }
    );
    expect(within(window_).getByText(t('teamSpaceFolderWhoFrees'))).toBeTruthy();
    expect(within(window_).queryByRole('button', { name: t('spaceStorageTitle') })).toBeNull();
  });

  it('sets the limit and frees room', async () => {
    const window_ = await open();
    await press(t('teamSpaceFolderLimitIs', { limit: t('teamSpaceFolderLimitAuto') }));
    await userEvent.click(
      await screen.findByRole('menuitemradio', {
        name: t('teamSpaceFolderGigabytes', { size: '50' })
      })
    );
    expect(program().asked('limit')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'limit', limit: '50' }
    ]);
    expect(await within(window_).findByRole('button', { name: 'Межа: 50 ГБ' })).toBeTruthy();
    await press(t('teamSpaceFolderFreeUp'));
    expect(program().asked('free-up')).toHaveLength(1);
  });

  it('puts the switch back and says why when the whole space does not fit', async () => {
    const window_ = await open();
    program().acts = false;
    const whole = within(window_).getByRole('switch');
    await userEvent.click(whole);
    expect(program().asked('keep-whole')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'keep-whole', on: true }
    ]);
    expect((whole as HTMLInputElement).checked).toBe(true);
    program().goes({
      storage: { ...mine().storage, refused: { need: 640 * GB, free: 200 * GB } }
    });
    await waitFor(() => expect((whole as HTMLInputElement).checked).toBe(false));
    expect(within(window_).getByText('Потрібно 640 ГБ, вільно 200 ГБ')).toBeTruthy();
  });

  it('says that a command was not taken, and shows things as they are', async () => {
    const window_ = await open();
    program().refuses.set('keep-whole', 'SPACE_FOLDER_FAILED');
    await userEvent.click(within(window_).getByRole('switch'));
    expect(await screen.findByText(t('teamSpaceFolderActFailed'))).toBeTruthy();
    expect((within(window_).getByRole('switch') as HTMLInputElement).checked).toBe(false);
  });
});

describe('turning the folder off', () => {
  const open = async (about: Partial<SpaceFolder> = {}) => {
    program().folders = [mine(about)];
    enter({ address: true });
    return screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  };

  it('is one press when everything has been sent', async () => {
    const window_ = await open();
    await press(t('teamSpaceFolderTurnOff'));
    expect(program().asked('turn-off')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'turn-off', when: 'sent' }
    ]);
    expect(
      await within(window_).findByRole('button', { name: t('teamSpaceFolderOpen') })
    ).toBeTruthy();
  });

  it.each([
    ['on', 'true'],
    ['leaving', 'false']
  ] as const)('has the steps behind the closed block while it is %s: %s', async (phase, on) => {
    // They would flash when it opens for the button of a folder that is off.
    const window_ = await open({ phase });
    expect(within(window_).queryByRole('button', { name: t('teamSpaceFolderOpen') })).toBeNull();
    expect(window_.querySelector<HTMLElement>('.sf-start-steps')?.dataset.on).toBe(on);
  });

  it('asks about files that have not gone up, and «Назад» changes nothing', async () => {
    const window_ = await open({ unsent: 2, files: [file('a', null, 0.4), file('b')] });
    await press(t('teamSpaceFolderTurnOff'));
    expect(within(window_).getByText('Ще не надіслано 2 файли')).toBeTruthy();
    await press(t('previous'));
    expect(within(window_).getByText('Надсилається 2 файли')).toBeTruthy();
    expect(program().commands).toEqual([]);
  });

  it('waits for them, and can be called back while it waits', async () => {
    const window_ = await open({ unsent: 2, files: [file('a', null, 0.4), file('b')] });
    await press(t('teamSpaceFolderTurnOff'));
    await press(t('teamSpaceFolderWait'));
    expect(program().asked('turn-off')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'turn-off', when: 'sent' }
    ]);
    await press(t('previous'));
    expect(program().asked('stay')).toHaveLength(1);
    expect(
      await within(window_).findByRole('button', { name: t('teamSpaceFolderTurnOff') })
    ).toBeTruthy();
  });

  it('leaves them on this Mac and says where they are', async () => {
    await open({ unsent: 2, files: [file('a', 'QUOTA'), file('b')] });
    await press(t('teamSpaceFolderTurnOff'));
    await press(t('teamSpaceFolderKeepHere'));
    expect(program().asked('turn-off')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'turn-off', when: 'aside' }
    ]);
    expect(await screen.findByText('2 файли не надіслано, вони на цьому Mac')).toBeTruthy();
  });

  it('does not offer to wait for what will not go', async () => {
    const window_ = await open({ connection: 'offline', unsent: 2, files: [file('a'), file('b')] });
    await press(t('teamSpaceFolderTurnOff'));
    expect(within(window_).queryByRole('button', { name: t('teamSpaceFolderWait') })).toBeNull();
    expect(
      within(window_).getByRole('button', { name: t('teamSpaceFolderKeepHere') })
    ).toBeTruthy();
  });
});

describe('files that have left the folder', () => {
  const question = {
    group: 'g1',
    files: 190,
    until: Date.UTC(2027, 0, 15, 12),
    folder: 'Старе',
    catalogs: 2
  };
  const open = async () => {
    program().folders = [mine({ questions: [question] })];
    enter({ address: true });
    return screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  };

  it('asks before anything is deleted, and no key decides it', async () => {
    const window_ = await open();
    expect(
      within(window_).getByText(
        'З папки „Старе“ зникло 190 файлів. Видалити їх із простору для всіх?'
      )
    ).toBeTruthy();
    expect(within(window_).getByText('Їх можна повернути з кошика Soty до 15 січня')).toBeTruthy();
    expect(
      within(window_).getByText('2 каталоги і їхні відео лишаться, посилання працюють')
    ).toBeTruthy();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Escape}');
    expect(program().asked('answer')).toEqual([]);
  });

  it.each([
    ['delete', 'teamSpaceFolderDelete'],
    ['put-back', 'teamSpaceFolderPutBack']
  ] as const)('answers %s with the number that was on the screen', async (answer, button) => {
    await open();
    await press(t(button));
    expect(program().asked('answer')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'answer', group: 'g1', answer, shown: 190 }
    ]);
  });

  it('asks again with the new number when more has gone meanwhile', async () => {
    const window_ = await open();
    program().acts = false;
    await press(t('teamSpaceFolderDelete'));
    program().goes({ questions: [{ ...question, files: 200 }] });
    expect(within(window_).getByText(/зникло 200 файлів/u)).toBeTruthy();
    await press(t('teamSpaceFolderPutBack'));
    expect(program().asked('answer').at(-1)).toMatchObject({ answer: 'put-back', shown: 200 });
  });
});

describe('what has happened in the folder', () => {
  const open = async (notice: SpaceFolder['notices'][number]) => {
    program().folders = [mine({ notices: [notice] })];
    enter({ address: true });
    return screen.findByRole('dialog', { name: t('teamSpaceFolderTitle') });
  };
  const catalogs = (...rows: Partial<CatalogRegistryRow>[]) =>
    vi.spyOn(teamApi, 'listTeamProductCatalogs').mockResolvedValue(rows as CatalogRegistryRow[]);

  it('swaps the video in the catalogue that stayed on the old one, and is then done', async () => {
    catalogs(
      { catalogId: CATALOG, name: 'Сукні', videoId: ITEM, videoName: 'old.mp4' },
      { catalogId: 'other', name: 'Інший', videoId: NEW_ITEM, videoName: 'x.mp4' }
    );
    const window_ = await open({
      kind: 'replaced',
      number: 4,
      entries: [entry({ names: ['Сукні'], newItem: NEW_ITEM, newName: 'new.mp4' })]
    });
    expect(
      within(window_).getByText('Каталог „Сукні“ лишився на старому відео. Нове поруч:')
    ).toBeTruthy();
    await press(t('teamSpaceFolderSwap'));
    await userEvent.click(await screen.findByRole('button', { name: `Сукні ${ITEM} ${NEW_ITEM}` }));
    expect(program().asked('dismiss')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'dismiss', kind: 'replaced', number: 4 }
    ]);
  });

  const eventButton = (name: string) =>
    within(screen.getByRole('list', { name: t('teamSpaceFolderEvents') })).getByRole('button', {
      name
    });

  it('leads to the new file from the catalogue that stayed on the old one', async () => {
    const window_ = await open({
      kind: 'replaced',
      number: 4,
      entries: [entry({ names: ['Сукні'], newItem: NEW_ITEM, newName: 'new.mp4' })]
    });
    expect(within(window_).getByText('new.mp4')).toBeTruthy();
    expect(eventButton(t('teamSpaceFolderSwap'))).toBeTruthy();
    await userEvent.click(eventButton(t('teamSpaceFolderShow')));
    expect(program().commands).toEqual([
      { team: TEAM.id, person: PERSON, action: 'show', item: NEW_ITEM }
    ]);
    expect(eventButton(t('teamSpaceFolderSwap'))).toBeTruthy();
  });

  it.each([{ reason: 'changed' }, { reason: 'kept' }, { reason: 'noRight' }] as const)(
    'shows the file that came back in the Finder: $reason',
    async ({ reason }) => {
      await open({ kind: 'returned', number: 1, entries: [entry({ reason })] });
      program().refuses.set('show', 'SPACE_FOLDER_NOT_FOUND');
      await userEvent.click(eventButton(t('teamSpaceFolderShow')));
      expect(await screen.findByText(t('teamSpaceFolderFileGone'))).toBeTruthy();
      expect(screen.queryByText(t('teamSpaceFolderActFailed'))).toBeNull();
      await userEvent.click(eventButton(t('teamSpaceFolderShow')));
      expect(program().asked('show')).toEqual([
        { team: TEAM.id, person: PERSON, action: 'show', item: ITEM },
        { team: TEAM.id, person: PERSON, action: 'show', item: ITEM }
      ]);
    }
  );

  it('leads to the catalogue that needs the video', async () => {
    catalogs({ catalogId: CATALOG, name: 'Сукні', videoId: ITEM, videoName: 'old.mp4' });
    await open({ kind: 'returned', number: 1, entries: [entry({ names: ['Сукні'] })] });
    await press(t('teamSpaceFolderOpenIt'));
    await waitFor(() =>
      expect(went).toHaveBeenCalledWith(expect.stringContaining(`catalog=${CATALOG}`))
    );
  });

  it('puts files that were in use back from the trash', async () => {
    const restore = vi
      .spyOn(spaceStorageApi, 'mutate')
      .mockResolvedValue({ materials: [] } as never);
    const window_ = await open({
      kind: 'launched',
      number: 2,
      entries: [
        entry({ reason: 'launched' }),
        entry({ item: NEW_ITEM, name: 'b.mp4', reason: 'launched' })
      ]
    });
    expect(within(window_).getByText('2 файли у кошику були в роботі')).toBeTruthy();
    await press(t('teamSpaceFolderPutBack'), screen.getByRole('list', { name: 'Події' }));
    expect(restore).toHaveBeenCalledWith({
      teamId: TEAM.id,
      action: 'restore',
      materialIds: [ITEM, NEW_ITEM]
    });
    await waitFor(() => expect(program().asked('dismiss')).toHaveLength(1));
  });

  it('puts one row away and leaves the rest, and brings it back if it was not taken', async () => {
    const window_ = await open({
      kind: 'returned',
      number: 7,
      entries: [
        entry({ reason: 'noRight' }),
        entry({ item: NEW_ITEM, name: 'b.mp4', reason: 'changed' })
      ]
    });
    const noRight = t('teamSpaceFolderNoRight');
    const changed = t('teamSpaceFolderChanged');
    const close = (text: string) =>
      within(within(window_).getByText(text).closest('li')!).getByRole('button', {
        name: t('teamSpaceFolderDismiss')
      });
    await userEvent.click(close(noRight));
    expect(program().asked('dismiss')).toEqual([
      { team: TEAM.id, person: PERSON, action: 'dismiss', kind: 'returned', number: 7, item: ITEM }
    ]);
    await waitFor(() => expect(within(window_).queryByText(noRight)).toBeNull());
    program().refuses.set('dismiss', 'SPACE_FOLDER_FAILED');
    await userEvent.click(close(changed));
    expect(await screen.findByText(t('teamSpaceFolderActFailed'))).toBeTruthy();
    expect(within(window_).getByText(changed)).toBeTruthy();
  });
});

describe('diagnostics', () => {
  const events = (name: string) =>
    tracked.mock.calls
      .filter(([event]) => event === name)
      .map(([, properties]) => properties as Record<string, unknown>);

  it('tells of each step of turning on, once', async () => {
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    await screen.findByText(t('teamSpaceFolderPressEnable'));
    program().goes({ phase: 'listing', total: 10 });
    program().goes({ phase: 'listing', listed: 5, total: 10 });
    program().goes({ phase: 'on' });
    expect(events('operation_started')).toHaveLength(1);
    // The program may tell of the folder before it answers the request that brought it.
    expect(
      events('operation_stage_completed')
        .map(({ action_identifier }) => action_identifier)
        .sort()
    ).toEqual(['allowed', 'connected', 'enable', 'listing', 'prepared']);
    expect(events('operation_completed')).toMatchObject([
      {
        feature_identifier: 'space_folder',
        flow_step: 'space_folder_turn_on',
        action_identifier: 'working'
      }
    ]);
  });

  it('tells of a failure by its code', async () => {
    program().takes = 'no-room';
    enter();
    await settle();
    await choose(t('teamSpaceFolderOpen'));
    await screen.findByText(t('teamSpaceFolderFailedNoRoom'));
    expect(events('operation_failed')).toMatchObject([
      {
        error_code: 'ADD_NO_ROOM',
        error_fingerprint: 'space_folder:turn_on:ADD_NO_ROOM'
      }
    ]);
  });

  it('counts files by their problem, once each, and names none', async () => {
    program().folders = [
      mine({
        unsent: 3,
        files: [file('secret-one', 'QUOTA'), file('secret-two', 'QUOTA'), file('x', 'NEW_CODE')]
      })
    ];
    enter();
    await settle();
    program().speak();
    expect(events('error_occurred')).toMatchObject([
      { flow_step: 'space_folder_file', error_code: 'QUOTA', file_count: 2 },
      { flow_step: 'space_folder_file', error_code: 'UNKNOWN', file_count: 1 }
    ]);
    expect(JSON.stringify(tracked.mock.calls)).not.toMatch(/secret|mp4|Простір|Media buyers/u);
  });
});
