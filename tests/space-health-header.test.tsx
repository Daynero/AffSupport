// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SpaceStorageSummary, StorageHealth } from '@video-compressor/shared';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import type { CatalogUpdaterState } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import {
  LibraryProcessingContextOverride,
  type LibraryProcessingValue
} from '../apps/web/src/team/library/LibraryProcessingProvider';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';
import type { TeamRealtimeState } from '../apps/web/src/team/useTeamRealtime';
import { readSpaceStorage } from '../apps/web/src/team/storage/useSpaceStorage';
import { SpaceHealth, type SpaceHealthProps } from '../apps/web/src/team/workspace/SpaceHealth';
import { SpaceHeader } from '../apps/web/src/team/workspace/SpaceHeader';
import { crewStore } from '../apps/web/src/team/inserts/givenStore';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool';
import { fakePool, POOL_SPACE, poolWith, ZHEKA } from './fixtures/team-pool';
import { fakeAgentValue } from './support/fake-agent';

/**
 * The quiet header (070, US5, T028, T031): one indicator while everything works, the source's
 * own chip — word and action — when something needs a person, never more than two, and the rest
 * in the panel. A reconnect pressed in the panel is counted on the same surface as the chip's.
 */

const TEAM_ID = '20000000-0000-4000-8000-000000000070';
const connected: StorageHealth = { kind: 'connected', lastReconciledAt: new Date().toISOString() };

function teamContext(realtimeState: TeamRealtimeState = 'connected'): TeamContextValue {
  return {
    teams: [],
    activeTeamId: TEAM_ID,
    activeTeam: null,
    permissions: null,
    loading: false,
    error: null,
    revision: 0,
    realtimeState,
    realtimeConnectionState: realtimeState,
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
  };
}

const updater = (overrides: Partial<CatalogUpdaterState> = {}): CatalogUpdaterState => ({
  state: 'running',
  interval: '1h',
  restitch: false,
  nextRunAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
  startedAt: new Date().toISOString(),
  catalogCount: 2,
  failingCount: 0,
  spareReadyCount: null,
  activeCount: 0,
  restitchBlockedCode: null,
  serverNow: new Date().toISOString(),
  ...overrides
});

function props(overrides: Partial<SpaceHealthProps> = {}): SpaceHealthProps {
  return {
    teamId: TEAM_ID,
    client: {},
    storage: connected,
    staleSince: null,
    onRefreshStorage: vi.fn(),
    isOwner: true,
    canManage: true,
    settingsHref: '/settings',
    storageOpen: false,
    onStorageOpenChange: vi.fn(),
    updater: updater(),
    updaterOffsetMs: 0,
    updaterHref: '/updater',
    onUpdaterNavigate: vi.fn(),
    onOpenProcess: vi.fn(),
    ...overrides
  };
}

/** A processing batch under way, as much of it as the header reads. */
const runningBatch = {
  phase: 'running',
  done: 1,
  skipped: 0,
  failed: 0,
  total: 4,
  activeKind: null
} as unknown as LibraryProcessingValue;

function renderHealth(
  overrides: Partial<SpaceHealthProps> = {},
  {
    agent = fakeAgentValue(),
    realtime = 'connected' as TeamRealtimeState,
    batch
  }: {
    agent?: AgentContextValue;
    realtime?: TeamRealtimeState;
    batch?: LibraryProcessingValue;
  } = {}
) {
  const health = <SpaceHealth {...props(overrides)} />;
  return render(
    <ToastProvider>
      <AgentContextOverride value={agent}>
        <TeamContextOverride value={teamContext(realtime)}>
          {batch ? (
            <LibraryProcessingContextOverride value={batch}>
              {health}
            </LibraryProcessingContextOverride>
          ) : (
            health
          )}
        </TeamContextOverride>
      </AgentContextOverride>
    </ToastProvider>
  );
}

const lostAgent = (reconnect = vi.fn()) =>
  fakeAgentValue({
    connection: 'disconnected',
    teamWorkspaceAvailable: false,
    teamWorkspaceAvailability: 'disconnected',
    reconnect
  });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the space health in the header', () => {
  it('is one indicator and no chip while everything works (SC-005)', () => {
    const view = renderHealth();
    expect(view.container.querySelectorAll('.ui-chip')).toHaveLength(0);
    // The schedule waiting for its next run is not news; it is a row in the panel.
    expect(screen.queryByText('Scheduled')).toBeNull();
    const indicator = screen.getByRole('button', { name: 'Space status: all working' });
    expect(indicator.textContent).toContain('All working');

    fireEvent.click(indicator);
    const panel = screen.getByRole('dialog', { name: 'Space status' });
    const rows = within(panel).getAllByRole('listitem');
    expect(rows.map(row => row.querySelector('strong')?.textContent)).toEqual([
      'Storage',
      'Soty on this computer',
      'Live updates',
      'Processing',
      'Catalog updates'
    ]);
    expect(rows.every(row => row.getAttribute('data-tone') === 'ok')).toBe(true);
    expect(within(panel).getByText('Nothing is running')).toBeTruthy();
    // The row is named "Storage" already; its status does not say the word again.
    expect(rows[0].querySelector('strong + span')?.textContent).toBe('Up to date · just now');
  });

  it('shows the one source that needs a person as its own chip, with a word and an action', () => {
    const view = renderHealth({}, { agent: lostAgent() });
    expect(screen.queryByRole('button', { name: 'Space status: all working' })).toBeNull();
    // 077: a link that dropped is said as that — "connect" is for a Soty that was never here.
    expect(screen.getByText('Soty disconnected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(view.container.querySelectorAll('.ui-chip')).toHaveLength(1);
  });

  it('shows at most two chips and folds the rest into «N more», which opens the panel', () => {
    const view = renderHealth(
      {
        storage: { kind: 'attention', reason: 'needs_reauth', fixer: 'owner' },
        updater: updater({ failingCount: 1 })
      },
      { agent: lostAgent(), realtime: 'disabled' }
    );
    const chips = [...view.container.querySelectorAll('.team-space-health .ui-chip')];
    // The updater's trouble is on its own chip in the header (070, phase 9д), not one of these.
    expect(chips.map(chip => chip.textContent)).toEqual([
      'View only · Drive disconnected',
      'Soty disconnected',
      '1 more'
    ]);
    fireEvent.click(screen.getByRole('button', { name: /1 more need attention/u }));
    const panel = screen.getByRole('dialog', { name: 'Space status' });
    const tones = within(panel)
      .getAllByRole('listitem')
      .map(row => row.getAttribute('data-tone'));
    expect(tones).toEqual(['attention', 'attention', 'attention', 'ok', 'attention']);
    expect(within(panel).getByText('Live updates off')).toBeTruthy();
  });

  it('says several jobs once: one chip with the count', () => {
    renderHealth(
      { storage: { kind: 'indexing', indexedFolders: 1, totalFolders: 4, files: 10 } },
      { batch: runningBatch }
    );
    expect(screen.getByText('In progress · 2')).toBeTruthy();
    expect(screen.queryByText(/Indexing/u)).toBeNull();
  });

  it('leaves the catalog updater to its own chip in the header (070, phase 9д)', () => {
    const view = renderHealth({
      storage: { kind: 'indexing', indexedFolders: 1, totalFolders: 4, files: 10 },
      updater: updater({ activeCount: 2, failingCount: 1 })
    });
    // One job, the storage's: the updater's run is not folded into «In progress».
    expect(screen.getByText(/Indexing/u)).toBeTruthy();
    expect(screen.queryByText(/In progress/u)).toBeNull();
    expect(view.container.querySelector('.team-updater-chip')).toBeNull();
  });

  it('lets one job speak for itself', () => {
    renderHealth({ storage: { kind: 'indexing', indexedFolders: 1, totalFolders: 4, files: 10 } });
    expect(screen.getByText(/Indexing/u)).toBeTruthy();
    expect(screen.queryByText(/In progress/u)).toBeNull();
  });

  it('opens the storage detail from the panel row, through its address', () => {
    const onStorageOpenChange = vi.fn();
    renderHealth({ onStorageOpenChange });
    fireEvent.click(screen.getByRole('button', { name: 'Space status: all working' }));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onStorageOpenChange).toHaveBeenCalledWith(true);
  });
});

describe('the storage row of an R2 space', () => {
  const GB = 1_000_000_000n;
  const summary: SpaceStorageSummary = {
    capacityBytes: 20n * GB,
    usedBytes: 130_000_000n,
    reservedBytes: 0n,
    revision: 1,
    poolBytes: 0n,
    trashBytes: 0n,
    segments: (
      ['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'] as const
    ).map((category, index) => ({
      category,
      bytes: index < 3 ? 40_000_000n : 0n,
      objects: 1,
      sharedBytes: 0n
    }))
  };

  afterEach(() => clearSpaceStorageCaches());

  it('says the used space once and gives the legend the row’s width (1.8.2 QA, 10.12)', async () => {
    rememberSpaceBackend(TEAM_ID, 'r2');
    await readSpaceStorage({ storageSummary: async () => summary }, TEAM_ID, 0);
    renderHealth();
    fireEvent.click(screen.getByRole('button', { name: /^Space status/u }));
    const panel = screen.getByRole('dialog', { name: 'Space status' });
    const row = within(panel).getAllByRole('listitem')[0];
    // The words «Used … of …» are on screen once: the scale's own heading is for readers only.
    const lines = Array.from(row.querySelectorAll('span, strong')).filter(node =>
      /^Used .* of /u.test(node.textContent ?? '')
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.filter(node => !node.classList.contains('visually-hidden'))).toHaveLength(1);
    // The scale sits under the words across the row, not in the narrow column between the
    // icon and the button, and its legend is not the phone's two-column grid.
    const meter = row.querySelector('.ui-storage-meter')!;
    expect(meter.closest('.team-space-health-detail')).toBeTruthy();
    expect(meter.closest('.team-space-health-copy')).toBeNull();
    expect(meter.classList.contains('is-compact')).toBe(false);
  });
});

describe('the header’s analytics after the move (T031)', () => {
  it('counts a reconnect from the panel on the team shell surface, as the chip did', () => {
    const reconnect = vi.fn();
    // Three sources need a person, so the agent's chip is folded into the panel.
    renderHealth(
      {
        storage: { kind: 'attention', reason: 'needs_reauth', fixer: 'owner' },
        updater: updater({ failingCount: 1 })
      },
      { agent: lostAgent(reconnect), realtime: 'disabled' }
    );
    // The chip is the first two: storage and the agent. Folding moves live updates and the
    // updater; the agent's reconnect is in the panel too, on the same surface.
    fireEvent.click(screen.getByRole('button', { name: /more need attention/u }));
    const panel = screen.getByRole('dialog', { name: 'Space status' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Reconnect' }));
    expect(reconnect).toHaveBeenCalledWith('team_shell');
  });
});

describe('the catalog manager in the header (070, phase 9д)', () => {
  function renderHeader(
    overrides: Partial<SpaceHealthProps> = {},
    onSettings: () => void = vi.fn(),
    activeTeam: TeamContextValue['activeTeam'] = null
  ) {
    return render(
      <ToastProvider>
        <AgentContextOverride value={fakeAgentValue()}>
          <TeamContextOverride value={teamContext()}>
            <SpaceHeader
              activeTeam={activeTeam}
              teams={[]}
              health={props(overrides)}
              onFind={vi.fn()}
              menu={{
                onSettings,
                onUpdater: vi.fn(),
                onTrash: vi.fn(),
                onShortcuts: vi.fn()
              }}
            />
          </TeamContextOverride>
        </AgentContextOverride>
      </ToastProvider>
    );
  }

  it('puts the space settings one press away, at the name (092, W4)', () => {
    const onSettings = vi.fn();
    renderHeader({}, onSettings);
    fireEvent.click(screen.getByRole('button', { name: 'Space settings' }));
    expect(onSettings).toHaveBeenCalledTimes(1);
  });

  it('marks the way to the settings while somebody asks for a share of the pool', async () => {
    clearTeamPoolReads();
    rememberSpaceBackend(POOL_SPACE, 'r2');
    const pool = fakePool(poolWith({ [ZHEKA]: { wantsGb: 20 } }));
    vi.spyOn(teamPoolApi, 'read').mockImplementation(team => pool.read(team));
    renderHeader({}, vi.fn(), {
      id: POOL_SPACE,
      name: 'Rara',
      role: 'owner'
    } as TeamContextValue['activeTeam']);
    const door = await screen.findByRole('button', { name: 'Space settings. Asking: 1' });
    const mark = door.querySelector('.team-space-shell-asking');
    expect(mark?.hasAttribute('data-on')).toBe(true);
    expect(mark?.textContent).toBe('1');
  });

  it('says at the name that the space is in a team, and nothing of a space on its own', () => {
    rememberSpaceBackend(POOL_SPACE, 'r2');
    const space = {
      id: POOL_SPACE,
      name: 'Rara',
      role: 'owner'
    } as TeamContextValue['activeTeam'];
    const own = { id: POOL_SPACE, own: true };
    const crew = vi.spyOn(crewStore, 'use');
    const shown = (value: unknown) => {
      crew.mockReturnValue({ value } as ReturnType<typeof crewStore.use>);
      const view = renderHeader({}, vi.fn(), space);
      const mark = ['In a team', 'Team'].filter(word => screen.queryByText(word));
      view.unmount();
      return mark;
    };
    expect(shown({ role: 'joined', gives: 'off' })).toEqual(['In a team']);
    expect(shown({ role: 'head', spaces: [own, { id: 'other', own: false }] })).toEqual(['Team']);
    expect(shown({ role: 'head', spaces: [own] })).toEqual([]);
    expect(shown({ role: 'none' })).toEqual([]);
    crew.mockRestore();
  });

  it('is a door on screen while nothing is scheduled', () => {
    renderHeader({ updater: null });
    const door = screen.getByRole('link', { name: 'Catalogs' });
    expect(door.getAttribute('href')).toBe('/updater');
  });

  it('says what is scheduled while something is, and is still the door', () => {
    const onUpdaterNavigate = vi.fn((event: React.MouseEvent) => event.preventDefault());
    renderHeader({ onUpdaterNavigate });
    const chip = screen.getByRole('link', { name: /^Catalogs: /u });
    expect(chip.textContent).toContain('Scheduled');
    fireEvent.click(chip);
    expect(onUpdaterNavigate).toHaveBeenCalledTimes(1);
    // Said once: the health indicator does not repeat it.
    expect(document.querySelectorAll('.team-updater-chip')).toHaveLength(1);
  });

  it('keeps every control named while the narrow widths hide its words (W56)', () => {
    renderHeader();
    // The words are hidden by CSS alone, so each control is named without them.
    const find = document.querySelector('.team-space-shell-find');
    expect(find?.getAttribute('aria-label')).toMatch(/\(.+\)$/u);
    expect(find?.querySelector('.ui-button-label')).not.toBeNull();
    const chip = screen.getByRole('link', { name: /^Catalogs: /u });
    expect(chip.querySelector('.catalog-chip-status')).not.toBeNull();
    expect(chip.querySelector('.catalog-chip-copy')).not.toBeNull();
    const indicator = document.querySelector('.team-space-health-indicator');
    expect(indicator?.getAttribute('aria-label')).toBeTruthy();
    expect(indicator?.querySelector('.ui-button-label')).not.toBeNull();
  });
});
