// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { RestitchSourcesListing } from '@video-compressor/shared';
import type { TeamContextSnapshot } from '../apps/web/src/api/team';
import type {
  RestitchPoolFile,
  RestitchPoolGroup,
  RestitchPools
} from '../apps/web/src/api/team-restitch-pools';

/** The three levels of re-stitch files as a person meets them (102): the team's, the space's, mine. */

const server = vi.hoisted(() => ({
  pools: vi.fn(),
  files: vi.fn(),
  choose: vi.fn(),
  switchFiles: vi.fn(),
  save: vi.fn(),
  follow: vi.fn(),
  author: vi.fn()
}));
vi.mock('../apps/web/src/api/team-restitch-pools', () => ({
  readRestitchPools: server.pools,
  readRestitchPoolFiles: server.files,
  chooseRestitchPool: server.choose,
  switchRestitchFiles: server.switchFiles,
  saveMyRestitchSources: server.save,
  followSpaceRestitch: server.follow,
  readCatalogRestitchAuthor: server.author
}));
vi.mock('../apps/web/src/api/space-storage', async load => ({
  ...(await load<typeof import('../apps/web/src/api/space-storage')>()),
  isR2Space: () => true
}));
vi.mock('../apps/web/src/api/useSubresourceUrl', () => ({ useSubresourceUrl: () => null }));
vi.mock('../apps/web/src/studio/media/teamLibrary', () => ({
  createTeamMedia: () => ({
    subscribe: () => () => undefined,
    remember: () => undefined,
    tile: (id: string) => `https://tiles.example/${id}`,
    url: (id: string) => `https://files.example/${id}`,
    dispose: () => undefined
  })
}));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: vi.fn() } }));

const { TeamApiError } = await import('../apps/web/src/api/team');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { AgentContextOverride } = await import('../apps/web/src/AgentContext');
const { agentContextStub } = await import('./support/agent-stub.js');
const { RestitchDefaultsSection } =
  await import('../apps/web/src/team/workspace/RestitchDefaultsSection');
const { RestitchTakesLine } = await import('../apps/web/src/team/restitch/RestitchTakes');
const { CatalogRestitchTakes } = await import('../apps/web/src/team/restitch/CatalogRestitchTakes');
type Client = Parameters<typeof RestitchDefaultsSection>[0]['client'];

let team = '';
let spaces = 0;

const group = (
  level: RestitchPoolGroup['level'],
  images: number,
  over: Partial<RestitchPoolGroup> = {}
): RestitchPoolGroup => ({
  level,
  images,
  videos: 0,
  imagesOff: 0,
  videosOff: 0,
  takenImages: 0,
  takenVideos: 0,
  ...over
});
const pools = (over: Partial<RestitchPools> = {}): RestitchPools => ({
  owner: false,
  settings: 'mine',
  startOn: true,
  endOn: true,
  endKind: 'image',
  home: 'home',
  manages: false,
  start: { groups: [group('mine', 0)], mode: 'own', canChoose: false },
  end: {
    mode: 'both',
    canChoose: true,
    groups: [
      group('mine', 1, { takenImages: 1 }),
      group('space', 0),
      group('crew', 2, { takenImages: 2 })
    ]
  },
  ...over
});
const file = (id: string, over: Partial<RestitchPoolFile> = {}): RestitchPoolFile => ({
  id,
  teamId: 'home',
  kind: 'image',
  name: `${id}.jpg`,
  content: `content-${id}`,
  contentId: '',
  mimeType: 'image/jpeg',
  sizeBytes: 10,
  width: 100,
  height: 100,
  durationMs: null,
  spriteSpanMs: null,
  off: false,
  ...over
});

const listing: RestitchSourcesListing = {
  sourceMode: 'drive',
  legacyImageCount: 0,
  pools: {
    start: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] },
    end: {
      state: 'ready',
      overLimit: false,
      eligibleCount: 1,
      sources: [
        {
          materialId: 'my-1',
          driveFileId: null,
          kind: 'file',
          name: 'mine.jpg',
          availability: 'available',
          imageCount: 1,
          skipped: { format: 0, size: 0, animated: 0 }
        }
      ]
    }
  }
};
const stored = {
  operation: 'restitch' as const,
  startImageIds: [],
  endImageIds: [],
  fitMode: 'contain' as const,
  finalDurationMode: 'random-30-40' as const,
  customFinalDurationSeconds: 2700,
  startEnabled: true,
  endEnabled: true,
  startDurationMode: 'one-frame' as const,
  customStartDurationMs: 100,
  sourceMode: 'drive' as const,
  configured: true,
  updatedAt: '2026-12-30T00:00:00.000Z',
  updatedBy: 'someone'
};

function open(over: Partial<Client> = {}, useOwner = false) {
  const snapshot: TeamContextSnapshot = {
    id: team,
    name: 'Обід',
    role: 'editor',
    permissions: DEFAULT_ROLE_PERMISSIONS.editor,
    connectionState: 'none',
    storageBackend: 'r2'
  };
  const client = {
    getRestitchDefaults: vi.fn().mockResolvedValue(stored),
    setRestitchDefaults: vi.fn().mockResolvedValue(stored),
    listRestitchSources: vi.fn().mockResolvedValue(listing),
    setRestitchSources: vi.fn().mockResolvedValue(listing),
    setMemberRestitchSources: vi.fn().mockResolvedValue(listing),
    getMemberRestitchPreference: vi
      .fn()
      .mockResolvedValue({ defaults: stored, useOwner, ownerDefaults: stored }),
    setMemberRestitchUseOwner: vi.fn().mockResolvedValue(undefined),
    listMaterials: vi.fn().mockResolvedValue([]),
    ...over
  } as unknown as Client;
  return render(
    <AgentContextOverride
      value={agentContextStub({ capabilities: ['stitcher'], connection: 'connected' })}
    >
      <TeamProvider initialTeams={[snapshot]} realtime={false}>
        <ToastProvider>
          <RestitchDefaultsSection teamId={team} client={client} />
        </ToastProvider>
      </TeamProvider>
    </AgentContextOverride>
  );
}
const end = async () => within(await screen.findByRole('region', { name: 'Фінал' }));
const crewLevel = async () => within(await (await end()).findByRole('region', { name: 'Команда' }));
const switchOf = (level: ReturnType<typeof within>, name: string) =>
  level.findByRole('switch', { name: `Брати: ${name}` });

beforeEach(() => {
  // What a space answered is kept while the page lives: each test looks at a space of its own.
  team = `21000000-0000-4000-8000-00000000000${++spaces}`;
  localStorage.setItem('wishly.active-team.v1', team);
  localStorage.setItem('language', 'uk');
  for (const call of Object.values(server)) call.mockReset();
  server.pools.mockResolvedValue(pools());
  server.files.mockResolvedValue({ total: 2, files: [file('a'), file('b')] });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the levels of re-stitch files in the settings of a space', () => {
  it('stand from one’s own to the team’s, with what goes in counted by level', async () => {
    open();
    const part = await end();
    await part.findByRole('region', { name: 'Команда' });
    expect(part.getAllByRole('region').map(level => level.getAttribute('aria-label'))).toEqual([
      'Моє',
      'Простір',
      'Команда'
    ]);
    expect(part.getByText('Щоразу одна з 3')).toBeTruthy();
    expect(part.getByText('Моє 1')).toBeTruthy();
    expect(part.getByText('Команда 2')).toBeTruthy();
    // A level with nothing in it is not offered to be opened.
    const space = within(part.getByRole('region', { name: 'Простір' }));
    expect(space.getByText('поки нічого')).toBeTruthy();
    expect(space.queryByRole('button')).toBeNull();
  });

  it('show the team’s files to be looked at and switched off, never removed', async () => {
    open();
    const level = await crewLevel();
    expect(await level.findByRole('button', { name: 'Переглянути: a.jpg' })).toBeTruthy();
    expect(level.queryByRole('button', { name: /Прибрати/u })).toBeNull();
    expect(level.queryByRole('button', { name: 'Керувати' })).toBeNull();
    expect(level.getByText('увімкнено 2 з 2')).toBeTruthy();
  });

  it('say nothing of a team to whoever is on none', async () => {
    server.pools.mockResolvedValue(
      pools({
        home: null,
        end: { mode: 'own', canChoose: false, groups: [group('mine', 1, { takenImages: 1 })] }
      })
    );
    open();
    const part = await end();
    expect(await part.findByText('Щоразу одна й та сама картинка')).toBeTruthy();
    expect(part.queryByRole('region')).toBeNull();
    expect(screen.queryByText('Команда')).toBeNull();
  });

  it('switch a file off at once, and only that content of it', async () => {
    let answer!: (value: RestitchPools) => void;
    server.switchFiles.mockReturnValue(new Promise(done => (answer = done)));
    open();
    const level = await crewLevel();
    const one = await switchOf(level, 'a.jpg');
    fireEvent.click(one);
    await waitFor(() => expect((one as HTMLInputElement).checked).toBe(false));
    expect(level.getByText('увімкнено 1 з 2')).toBeTruthy();
    await waitFor(() => expect(server.switchFiles).toHaveBeenCalledWith(team, ['content-a'], true));
    const after = pools();
    after.end.groups[2] = group('crew', 2, { imagesOff: 1, takenImages: 1 });
    answer(after);
    expect(await (await end()).findByText('Щоразу одна з 2')).toBeTruthy();
    expect((one as HTMLInputElement).checked).toBe(false);
  });

  it('put the switch back when the server refuses', async () => {
    server.switchFiles.mockRejectedValue(new TeamApiError('WRONG_STATE', false));
    open();
    const one = await switchOf(await crewLevel(), 'a.jpg');
    fireEvent.click(one);
    await waitFor(() => expect(server.switchFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((one as HTMLInputElement).checked).toBe(true));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('choose what goes in beside one’s own, and fold what is not taken', async () => {
    server.choose.mockResolvedValue(
      pools({
        end: {
          mode: 'own',
          canChoose: true,
          groups: [group('mine', 1, { takenImages: 1 }), group('space', 0), group('crew', 2)]
        }
      })
    );
    open();
    const level = await crewLevel();
    await level.findByRole('button', { name: 'Згорнути: Команда' });
    fireEvent.click((await end()).getByRole('radio', { name: 'Лише мої' }));
    await waitFor(() => expect(server.choose).toHaveBeenCalledWith(team, 'end', 'own'));
    expect(await level.findByText('не береться')).toBeTruthy();
    expect(level.getByRole('button', { name: 'Розгорнути: Команда' })).toBeTruthy();
    expect(await (await end()).findByText('Щоразу одна й та сама картинка')).toBeTruthy();
  });

  it('say that Soty’s own picture goes in when every shared one is off', async () => {
    server.pools.mockResolvedValue(
      pools({
        end: {
          mode: 'own',
          canChoose: false,
          groups: [group('mine', 0), group('space', 0), group('crew', 2, { imagesOff: 2 })]
        }
      })
    );
    server.files.mockResolvedValue({
      total: 2,
      files: [file('a', { off: true }), file('b', { off: true })]
    });
    open();
    const part = await end();
    expect(await part.findByText('усе спільне вимкнено')).toBeTruthy();
    expect(part.getAllByText('Стандартна картинка Soty').length).toBeGreaterThan(0);
    // What was switched off is undone here, so the level stays open.
    expect(await switchOf(await crewLevel(), 'a.jpg')).toBeTruthy();
  });

  it('look at a file whole, walk to its neighbour, and take or leave it there', async () => {
    server.switchFiles.mockResolvedValue(pools());
    open();
    const level = await crewLevel();
    fireEvent.click(await level.findByRole('button', { name: 'Переглянути: a.jpg' }));
    const first = within(await screen.findByRole('dialog', { name: 'a.jpg' }));
    expect(
      (first.getByRole('button', { name: 'Попередній файл' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    const second = within(await screen.findByRole('dialog', { name: 'b.jpg' }));
    fireEvent.click(second.getByRole('switch', { name: 'Брати у свої відео' }));
    await waitFor(() => expect(server.switchFiles).toHaveBeenCalledWith(team, ['content-b'], true));
    fireEvent.click(second.getByRole('button', { name: 'Закрити' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'b.jpg' })).toBeNull());
  });

  it('tell whose settings leave one’s own files out, and take them into one’s own hands', async () => {
    server.follow.mockResolvedValue(undefined);
    server.pools.mockResolvedValue(
      pools({
        settings: 'space',
        start: {
          mode: 'own',
          canChoose: true,
          groups: [group('mine', 1), group('space', 0), group('crew', 1)]
        },
        startOn: false
      })
    );
    open(
      {
        getMemberRestitchPreference: vi.fn().mockResolvedValue({
          defaults: { ...stored, startEnabled: false },
          useOwner: true,
          ownerDefaults: { ...stored, startEnabled: false }
        }),
        getRestitchDefaults: vi.fn().mockResolvedValue({ ...stored, startEnabled: false })
      } as Partial<Client>,
      true
    );
    const start = within(await screen.findByRole('region', { name: 'Початок' }));
    expect(await start.findByText('Початок вимкнено у просторі')).toBeTruthy();
    fireEvent.click(start.getByRole('button', { name: 'Свої налаштування' }));
    await waitFor(() => expect(server.follow).toHaveBeenCalledWith(team, false));
  });
});

describe('what goes in, beside a launch’s and a catalog’s own switch', () => {
  it('names the levels, and is silent while nothing is re-stitched', async () => {
    const { rerender, container } = render(<RestitchTakesLine teamId={team} end={null} />);
    expect(container.textContent).toBe('');
    expect(server.pools).not.toHaveBeenCalled();
    rerender(<RestitchTakesLine teamId={team} end="image" />);
    expect(await screen.findByText('Щоразу одна з 3')).toBeTruthy();
    // No video on any level: Soty's own stands in.
    rerender(<RestitchTakesLine teamId={team} end="video" />);
    expect(await screen.findByText('Відео Soty')).toBeTruthy();
  });

  it('shows nothing on a server without levels', async () => {
    server.pools.mockResolvedValue(null);
    const { container } = render(<RestitchTakesLine teamId={team} end="image" />);
    await waitFor(() => expect(server.pools).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('says whose files a catalog is made with', async () => {
    const line = (catalogId: string) => (
      <CatalogRestitchTakes teamId={team} catalogId={catalogId} />
    );
    server.author.mockImplementation(async (_team: string, catalogId: string) =>
      catalogId === 'mine'
        ? { who: 'me', name: null, end: null }
        : catalogId === 'mine-video'
          ? { who: 'me', name: null, end: 'video' }
          : catalogId === 'space'
            ? { who: 'space', name: null, end: null }
            : catalogId === 'person'
              ? { who: 'person', name: 'Олена', end: null }
              : { who: null, name: null, end: null }
    );
    const { rerender, container } = render(line('mine'));
    expect(await screen.findByText('Щоразу одна з 3')).toBeTruthy();
    // It keeps the end it was made with, and the settings of today have pictures.
    rerender(line('mine-video'));
    expect(await screen.findByText('Відео Soty')).toBeTruthy();
    rerender(line('space'));
    expect(await screen.findByText('Зашивка простору')).toBeTruthy();
    rerender(line('person'));
    expect(await screen.findByText('Зашивка: Олена')).toBeTruthy();
    // A catalog of before follows whoever's computer is at work: nobody is named.
    rerender(line('before'));
    await waitFor(() => expect(container.textContent).toBe(''));
  });
});
