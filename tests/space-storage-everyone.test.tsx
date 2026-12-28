// @vitest-environment jsdom
import React, { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ROLE_PERMISSIONS, type TeamRole } from '../packages/shared/src/team/contract';
import {
  parseSpaceStorageSummary,
  SPACE_STORAGE_CATEGORIES,
  spaceStorageTotal,
  type SpaceStorageItem,
  type SpaceStorageSummary
} from '../packages/shared/src/team/space-storage';
import {
  clearSpaceStorageCaches,
  rememberSpaceBackend,
  spaceStorageApi
} from '../apps/web/src/api/space-storage';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { StorageLine } from '../apps/web/src/components/ui/index';
import { MySharePanel } from '../apps/web/src/team/pool/MySharePanel';
import { SpacePlanSection } from '../apps/web/src/team/pool/SpacePlanSection';
import { clearPoolPlanReads } from '../apps/web/src/team/pool/usePoolPlan';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import { StorageItemsList } from '../apps/web/src/team/storage/StorageItemsList';
import { StorageMeterPanel } from '../apps/web/src/team/storage/StorageMeterPanel';
import {
  clearSpaceStorageReads,
  useSpaceStorage
} from '../apps/web/src/team/storage/useSpaceStorage';
import {
  TeamContextOverride,
  TeamProvider,
  type TeamContextValue
} from '../apps/web/src/team/TeamContext';
import type { TeamRealtimeDomain } from '../apps/web/src/team/useTeamRealtime';
import { SpaceHeader } from '../apps/web/src/team/workspace/SpaceHeader';
import { calmShare, shareView } from './fixtures/team-share';
import { POOL_SPACE, poolTariff } from './fixtures/team-pool';
import { fakeAgentValue } from './support/fake-agent';

/**
 * Owner, 2026-12-28: everybody in an R2 space sees how much of its storage is used, without a
 * press, also when they may neither add nor delete. A person with a share of the team's pool sees
 * the space's number beside their own. Nothing of the tariff or of payments comes with it, and
 * nobody is offered a deletion the server would refuse.
 */

/** What the space's channel would ask to have read anew, as the provider hands it over. */
const realtime = vi.hoisted(() => ({
  refetch: null as null | ((domains: readonly string[]) => void | Promise<void>)
}));
vi.mock('../apps/web/src/team/useTeamRealtime', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/team/useTeamRealtime')>()),
  useTeamRealtime: (input: { onRefetch: (domains?: readonly string[]) => void }) => {
    realtime.refetch = input.onRefetch;
    return 'connected';
  }
}));

const DRIVE = '05791360-0000-4000-8000-0000000000bb';
const GB = 1_000_000_000;
const bytes = (gb: number) => String(gb * GB);

function raw(usedGb: number, capacityGb: number, extra: Record<string, unknown> = {}) {
  return {
    capacityBytes: bytes(capacityGb),
    usedBytes: bytes(usedGb),
    reservedBytes: '0',
    poolBytes: '0',
    // Kept in the trash, and in none of the numbers above.
    trashBytes: bytes(2),
    revision: 1,
    segments: SPACE_STORAGE_CATEGORIES.map(category => {
      const held = category === 'materials' ? usedGb - 1 : category === 'catalogs' ? 1 : 0;
      return { category, bytes: bytes(held), objects: held > 0 ? 1 : 0, sharedBytes: '0' };
    }),
    ...extra
  };
}

function parsed(value: unknown): SpaceStorageSummary {
  const result = parseSpaceStorageSummary(value);
  if (!result.ok) throw new Error('not a summary');
  return result.value;
}

const whole = () => parsed(raw(4, 10));
const total = { capacityBytes: bytes(200), usedBytes: bytes(150), reservedBytes: '0' };
const share = () => parsed(raw(41, 60, { scope: 'share', space: total }));
const oldShare = () => parsed(raw(41, 60, { scope: 'share' }));

function item(overrides: Partial<SpaceStorageItem> = {}): SpaceStorageItem {
  return {
    kind: 'file',
    id: '05791360-0000-4000-8000-000000000001',
    name: 'Clip.mp4',
    bytes: 1000n,
    sharedBytes: 0n,
    freedBytes: 1000n,
    authorId: null,
    authorName: 'Owner',
    at: '2026-11-20T10:00:00Z',
    parentFolderId: '05791360-0000-4000-8000-0000000000f0',
    materialKind: 'video',
    mimeType: 'video/mp4',
    trashed: false,
    ...overrides
  };
}
const trashedCatalog = item({
  kind: 'catalog',
  id: '05791360-0000-4000-8000-000000000002',
  name: 'ID-29 catalog',
  bytes: 5000n,
  sharedBytes: 2000n,
  freedBytes: 3000n,
  materialKind: null,
  mimeType: null,
  trashed: true
});

let summary: MockInstance<typeof spaceStorageApi.storageSummary>;
let visibility: DocumentVisibilityState;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  clearSpaceStorageCaches();
  clearSpaceStorageReads();
  clearTeamPoolReads();
  clearPoolPlanReads();
  rememberSpaceBackend(POOL_SPACE, 'r2');
  rememberSpaceBackend(DRIVE, 'drive');
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  summary = vi.spyOn(spaceStorageApi, 'storageSummary').mockImplementation(async () => whole());
  vi.spyOn(spaceStorageApi, 'storageItems').mockImplementation(async ({ category }) => {
    const items =
      category === 'trash' ? [item({ trashed: true, name: 'Old.mp4' }), trashedCatalog] : [item()];
    return { category, items, total: items.length, nextCursor: null };
  });
  vi.spyOn(teamPoolApi, 'read').mockImplementation(async () => ({ pool: false }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearSpaceStorageReads();
  clearTeamPoolReads();
  localStorage.clear();
});

function context(role: TeamRole, teamId = POOL_SPACE): TeamContextValue {
  const permissions = ROLE_PERMISSIONS[role];
  return {
    teams: [],
    activeTeamId: teamId,
    activeTeam: { id: teamId, name: 'Rara', role, permissions } as TeamContextValue['activeTeam'],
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
    can: flag => permissions[flag]
  };
}

/** The header as the shell drives it: the memory window is open while the address says so. */
function Header({ role, teamId }: { role: TeamRole; teamId: string }) {
  const [storageOpen, setStorageOpen] = useState(false);
  return (
    <SpaceHeader
      activeTeam={context(role, teamId).activeTeam}
      teams={[]}
      health={{
        teamId,
        client: {},
        storage: { kind: 'connected', lastReconciledAt: new Date().toISOString() },
        staleSince: null,
        onRefreshStorage: vi.fn(),
        isOwner: role === 'owner',
        canManage: role === 'owner' || role === 'admin',
        settingsHref: '/settings',
        storageOpen,
        onStorageOpenChange: setStorageOpen,
        updater: null,
        updaterOffsetMs: 0,
        updaterHref: '/updater',
        onUpdaterNavigate: vi.fn(),
        onOpenProcess: vi.fn()
      }}
      onFind={vi.fn()}
      menu={{ onSettings: vi.fn(), onUpdater: vi.fn(), onTrash: vi.fn(), onShortcuts: vi.fn() }}
    />
  );
}

const inSpace = (role: TeamRole, teamId: string, children: React.ReactNode) =>
  render(
    <ToastProvider>
      <AgentContextOverride value={fakeAgentValue()}>
        <TeamContextOverride value={context(role, teamId)}>{children}</TeamContextOverride>
      </AgentContextOverride>
    </ToastProvider>
  );

const header = (role: TeamRole, teamId = POOL_SPACE) =>
  inSpace(role, teamId, <Header role={role} teamId={teamId} />);
const door = () => document.querySelector<HTMLElement>('.team-space-storage');
const deletions = () =>
  screen.queryAllByRole('button', { name: /^(Move to trash|Delete forever|Empty trash)$/u });

/** Chooses a category on the scale and waits for its rows. */
async function choose(scope: HTMLElement, name: 'Materials' | 'Trash') {
  fireEvent.click(await within(scope).findByRole('button', { name: new RegExp(`^${name}`, 'u') }));
  await within(scope).findByTestId('space-storage-rows');
}

async function mayOnlyWhatTheRoleMay(role: TeamRole, scope: HTMLElement) {
  const may = ROLE_PERMISSIONS[role].delete;
  await choose(scope, 'Materials');
  expect(deletions().map(button => button.textContent)).toEqual(may ? ['Move to trash'] : []);
  await choose(scope, 'Trash');
  await within(scope).findByText('Old.mp4');
  expect(deletions().map(button => button.textContent)).toEqual(
    may ? ['Empty trash', 'Delete forever', 'Delete forever'] : []
  );
}

const ROLES: TeamRole[] = ['owner', 'admin', 'editor', 'viewer'];

describe('the space’s storage in its header', () => {
  it.each(ROLES)('%s: the number without a press, and the window on one', async role => {
    header(role);
    const button = await screen.findByRole('button', {
      name: /^Space storage\. Used 4\sGB of 10\sGB$/u
    });
    expect(button.textContent).toMatch(/4\sGB of 10\sGB/u);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Space storage' });
    await mayOnlyWhatTheRoleMay(role, dialog);
  });

  it('says the whole space’s number to somebody with a share, never the share’s', async () => {
    summary.mockImplementation(async () => share());
    header('editor');
    const button = await screen.findByRole('button', {
      name: /^Space storage\. Used 150\sGB of 200\sGB$/u
    });
    expect(button.textContent).not.toMatch(/41|60/u);
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Your files' });
    const line = await within(dialog).findByTestId('space-storage-whole');
    expect(line.textContent).toMatch(/Used 150\sGB of 200\sGB/u);
  });

  it('draws no number under this name when an older server told only the share', async () => {
    summary.mockImplementation(async () => oldShare());
    header('editor');
    await act(async () => {});
    expect(summary).toHaveBeenCalled();
    expect(door()).toBeNull();
  });

  it('draws and reads nothing in a Google Drive space', async () => {
    header('owner', DRIVE);
    await act(async () => {});
    expect(door()).toBeNull();
    expect(summary).not.toHaveBeenCalled();
  });
});

describe('what lies in the trash, on the scale', () => {
  it.each(ROLES)('%s: is told its size and that it takes no space', async role => {
    summary.mockImplementation(async () => whole());
    inSpace(role, POOL_SPACE, <StorageMeterPanel teamId={POOL_SPACE} />);
    const note = await screen.findByText('takes no space');
    expect(note.closest('li')!.textContent).toMatch(/Trash/u);
    expect(note.closest('li')!.textContent).toMatch(/2\sGB/u);
    expect(document.querySelector('.ui-storage-meter-segment[data-category="trash"]')).toBeNull();
    expect(screen.getByTestId('space-storage-panel').textContent).toMatch(/4\sGB of 10\sGB/u);
  });

  it('is not said by a server that does not tell it', async () => {
    const old: Record<string, unknown> = raw(4, 10);
    delete old.trashBytes;
    expect(parsed(old).trashBytes).toBe(0n);
    for (const trashBytes of [5, '-1', 'many'])
      expect(parseSpaceStorageSummary({ ...old, trashBytes }).ok).toBe(false);
    summary.mockImplementation(async () => parsed(old));
    inSpace('viewer', POOL_SPACE, <StorageMeterPanel teamId={POOL_SPACE} />);
    await screen.findByTestId('space-storage-panel');
    expect(screen.queryByText('takes no space')).toBeNull();
  });
});

describe('the space’s storage in its settings, without a pool', () => {
  function settings(role: TeamRole) {
    const getTeamTariff = vi.fn(async () => poolTariff({}));
    const view = inSpace(
      role,
      POOL_SPACE,
      <SpacePlanSection
        teamId={POOL_SPACE}
        spaceName="Rara"
        owner={role === 'owner'}
        client={{ getTeamTariff }}
      />
    );
    return { ...view, getTeamTariff };
  }

  it.each(ROLES)('%s: sees the memory; the tariff is the owner’s', async role => {
    const { container, getTeamTariff } = settings(role);
    const panel = await screen.findByTestId('space-storage-panel');
    expect(screen.getByRole('heading', { name: 'Space storage' })).toBeTruthy();
    if (role === 'owner') {
      expect(getTeamTariff).toHaveBeenCalled();
    } else {
      expect(getTeamTariff).not.toHaveBeenCalled();
      expect(container.querySelectorAll('section.space-storage-settings')).toHaveLength(1);
      expect(container.textContent).not.toMatch(/tariff|\bplan\b|payment|\bpay\b|bonus|cell|\$/iu);
    }
    await mayOnlyWhatTheRoleMay(role, panel);
  });
});

describe('beside one’s own share', () => {
  it('the share panel says its own numbers and the whole space’s', async () => {
    summary.mockImplementation(async () => share());
    const view = shareView(calmShare());
    inSpace('editor', POOL_SPACE, <MySharePanel teamId={POOL_SPACE} view={view} act={vi.fn()} />);
    const line = await screen.findByTestId('space-storage-whole');
    expect(line.textContent).toMatch(/^Space storageUsed 150\sGB of 200\sGB$/u);
    expect(document.querySelector('.share-card-number')!.textContent).toMatch(/41/u);
  });

  it('says one’s own trash beside the numbers, and nothing of an empty one', async () => {
    summary.mockImplementation(async () => share());
    const view = shareView(calmShare({ used: [31, 8, 2, 0, 0, 0] }));
    const panel = () => <MySharePanel teamId={POOL_SPACE} view={view} act={vi.fn()} />;
    inSpace('editor', POOL_SPACE, panel());
    const note = await screen.findByText('takes no space');
    expect(note.closest('li')!.textContent).toMatch(/^Trash2\sGBtakes no space$/u);
    // No part of the bar, and the number stays the 41 GB of what is counted.
    expect(
      document.querySelector('.share-bar-layer[data-last]')!.getAttribute('data-category')
    ).toBe('process');
    expect(document.querySelector('.share-card-number')!.textContent).toMatch(/41/u);
    cleanup();
    clearSpaceStorageReads();
    summary.mockImplementation(async () => parsed(raw(41, 60, { trashBytes: '0' })));
    inSpace('editor', POOL_SPACE, panel());
    await waitFor(() => expect(summary).toHaveBeenCalled());
    expect(screen.queryByText('takes no space')).toBeNull();
  });

  it('the scale of a share has the space’s line; the space’s own scale does not', async () => {
    summary.mockImplementation(async () => share());
    inSpace('viewer', POOL_SPACE, <StorageMeterPanel teamId={POOL_SPACE} />);
    expect(await screen.findByTestId('space-storage-whole')).toBeTruthy();
    cleanup();
    clearSpaceStorageReads();
    summary.mockImplementation(async () => whole());
    inSpace('viewer', POOL_SPACE, <StorageMeterPanel teamId={POOL_SPACE} />);
    await screen.findByTestId('space-storage-panel');
    expect(screen.queryByTestId('space-storage-whole')).toBeNull();
  });
});

describe('one count of the space’s use for all who read it', () => {
  const usage = () =>
    act(async () =>
      publishSpaceStorageSignal({ teamId: POOL_SPACE, kind: 'usage', folderId: null, revision: 2 })
    );
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('reads once for the header and a window opened after several changes', async () => {
    vi.useFakeTimers();
    header('owner');
    await pass(0);
    for (let i = 0; i < 3; i += 1) await usage();
    await pass(20_000);
    fireEvent.click(door()!);
    await pass(0);
    expect(screen.getByRole('dialog', { name: 'Space storage' })).toBeTruthy();
    const before = summary.mock.calls.length;
    await usage();
    await pass(20_000);
    expect(summary).toHaveBeenCalledTimes(before + 1);
  });

  it('reads the header again no sooner than a quarter of a minute', async () => {
    vi.useFakeTimers();
    header('viewer');
    await pass(0);
    await usage();
    expect(summary).toHaveBeenCalledTimes(2);
    await usage();
    await pass(14_000);
    expect(summary).toHaveBeenCalledTimes(2);
    await pass(1_000);
    expect(summary).toHaveBeenCalledTimes(3);
  });
});

describe('a number read before changes that may have been missed', () => {
  async function readOnceAndLeave(domains: readonly TeamRealtimeDomain[]) {
    window.history.replaceState(null, '', `/team/${POOL_SPACE}`);
    localStorage.setItem('wishly.active-team.v1', POOL_SPACE);
    render(
      <TeamProvider initialTeams={[{ ...context('viewer').activeTeam!, storageBackend: 'r2' }]}>
        {null}
      </TeamProvider>
    );
    const read = () => renderHook(() => useSpaceStorage(POOL_SPACE));
    const first = read();
    await act(async () => {});
    first.unmount();
    expect(summary).toHaveBeenCalledTimes(1);
    await act(async () => void (await realtime.refetch!(domains)));
    read();
    await act(async () => {});
    window.history.replaceState(null, '', '/');
  }

  it.each(['all', 'membership'] as const)('is asked anew after a re-read of %s', async domain => {
    await readOnceAndLeave([domain]);
    expect(summary).toHaveBeenCalledTimes(2);
  });

  it('is not asked again after a narrow one', async () => {
    await readOnceAndLeave(['updater']);
    expect(summary).toHaveBeenCalledTimes(1);
  });
});

describe('a share of somebody who may delete', () => {
  it.each(['owner', 'admin'] as const)(
    '%s: erases row by row, and never empties the space’s trash from there',
    async role => {
      summary.mockImplementation(async () => share());
      inSpace(role, POOL_SPACE, <StorageMeterPanel teamId={POOL_SPACE} canDelete />);
      const panel = await screen.findByTestId('space-storage-panel');
      await choose(panel, 'Materials');
      expect(deletions().map(button => button.textContent)).toEqual(['Move to trash']);
      await choose(panel, 'Trash');
      await within(panel).findByText('Old.mp4');
      expect(deletions().map(button => button.textContent)).toEqual([
        'Delete forever',
        'Delete forever'
      ]);
    }
  );
});

describe('a catalog that lies in the trash', () => {
  it(
    'is a row of the trash: a way to it and erasing for good, and no word of freeing room',
    { timeout: 30_000 },
    async () => {
      const onOpen = vi.fn();
      inSpace(
        'admin',
        POOL_SPACE,
        <StorageItemsList
          teamId={POOL_SPACE}
          category="trash"
          revision={1}
          onOpen={onOpen}
          canDelete
        />
      );
      const row = (await screen.findByText('ID-29 catalog')).closest('li')!;
      // It takes no room, so there are no numbers to open and nothing to free.
      expect(within(row).queryByTestId('catalog-storage-breakdown')).toBeNull();
      expect(row.textContent).not.toMatch(/frees/iu);
      // Under «Trash» a row does not say it is in the trash.
      expect(row.querySelector('.space-storage-row-trashed')).toBeNull();
      expect(within(row).queryByRole('button', { name: 'Move to trash' })).toBeNull();
      expect(within(row).getByRole('button', { name: 'Delete forever' })).toBeTruthy();
      fireEvent.click(within(row).getByRole('button', { name: 'Open' }));
      expect(onOpen).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'catalog', id: trashedCatalog.id, trashed: true })
      );
    }
  );
});

describe('the whole space’s numbers as they are read', () => {
  const base = raw(41, 60, { scope: 'share' });

  it('takes the three numbers beside a share, and refuses broken ones', () => {
    expect(parsed({ ...base, space: total }).space).toEqual({
      capacityBytes: 200_000_000_000n,
      usedBytes: 150_000_000_000n,
      reservedBytes: 0n
    });
    expect('space' in parsed(base)).toBe(false);
    for (const space of [null, 'all', {}, { ...total, usedBytes: 150 }])
      expect(parseSpaceStorageSummary({ ...base, space }).ok).toBe(false);
  });

  it('says the space’s total whichever summary tells it', () => {
    expect(spaceStorageTotal(null)).toBeNull();
    expect(spaceStorageTotal(whole())?.usedBytes).toBe(4_000_000_000n);
    expect(spaceStorageTotal(share())?.usedBytes).toBe(150_000_000_000n);
    expect(spaceStorageTotal(oldShare())).toBeNull();
  });
});

describe('a number that is always on screen', () => {
  const usage = () =>
    act(async () =>
      publishSpaceStorageSignal({ teamId: POOL_SPACE, kind: 'usage', folderId: null, revision: 2 })
    );
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const show = async (state: DocumentVisibilityState) => {
    visibility = state;
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  };
  async function paced() {
    vi.useFakeTimers();
    const storageSummary = vi.fn(async () => whole());
    const client = { storageSummary };
    renderHook(() => useSpaceStorage(POOL_SPACE, { client, paceMs: 5_000 }));
    await pass(0);
    expect(storageSummary).toHaveBeenCalledTimes(1);
    return storageSummary;
  }

  it('tells the first change at once and many within five seconds by one read', async () => {
    const read = await paced();
    await usage();
    expect(read).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 6; i += 1) {
      await usage();
      await pass(500);
    }
    expect(read).toHaveBeenCalledTimes(2);
    await pass(2_000);
    expect(read).toHaveBeenCalledTimes(3);
    await pass(20_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('is not read in a hidden page, and is read once when the page is seen again', async () => {
    const read = await paced();
    await show('hidden');
    await usage();
    await usage();
    await pass(20_000);
    expect(read).toHaveBeenCalledTimes(1);
    await show('visible');
    expect(read).toHaveBeenCalledTimes(2);
    await pass(20_000);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('StorageLine', () => {
  const draw = (usedBytes: number, capacityBytes: number, level?: 'warning' | 'full') => {
    cleanup();
    render(
      <StorageLine
        usedBytes={usedBytes}
        capacityBytes={capacityBytes}
        text="words"
        {...(level ? { level } : {})}
      />
    );
    return {
      root: document.querySelector<HTMLElement>('.ui-storage-line')!,
      track: document.querySelector('.ui-storage-line-track')!,
      share: document
        .querySelector<HTMLElement>('.ui-storage-line-fill')!
        .style.getPropertyValue('--storage-share')
    };
  };

  it('fills between nothing and the whole, also without any room', () => {
    expect(draw(5, 10).share).toBe('0.5');
    expect(draw(15, 10).share).toBe('1');
    expect(draw(-1, 10).share).toBe('0');
    expect(draw(5, 0).share).toBe('0');
  });

  it('keeps the bar from a screen reader and leaves it the words and the level', () => {
    const line = draw(9, 10, 'warning');
    expect(line.track.getAttribute('aria-hidden')).toBe('true');
    expect(line.root.textContent).toBe('words');
    expect(line.root.dataset.level).toBe('warning');
    expect(draw(1, 10).root.dataset.level).toBe('ok');
  });
});
