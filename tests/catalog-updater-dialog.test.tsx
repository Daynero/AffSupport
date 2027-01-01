// @vitest-environment jsdom
import React from 'react';
import { registryOf, registryKey } from '../apps/web/src/team/catalog-updater/useCatalogUpdater';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type CatalogUpdateProfile } from '@video-compressor/shared';
import type {
  CatalogRegistryRow,
  CatalogUpdaterState,
  TeamContextSnapshot
} from '../apps/web/src/api/team';
import type { WorkspaceOperationsValue } from '../apps/web/src/team/explorer/WorkspaceOperationsProvider';

const hostedWorkspace = vi.hoisted(() => ({ value: null as WorkspaceOperationsValue | null }));
vi.mock('../apps/web/src/team/explorer/WorkspaceOperationsProvider', () => ({
  useOptionalWorkspaceOperations: () => hostedWorkspace.value
}));

const realtime = vi.hoisted(() => ({
  refetch: null as ((domains: readonly never[]) => unknown) | null
}));
vi.mock('../apps/web/src/team/useTeamRealtime', async importOriginal => {
  const original = await importOriginal<typeof import('../apps/web/src/team/useTeamRealtime')>();
  return {
    ...original,
    useTeamRealtime: (input: Parameters<typeof original.useTeamRealtime>[0]) => {
      realtime.refetch = input.onRefetch;
      return original.useTeamRealtime(input);
    }
  };
});

/**
 * Feature 023, and a schedule per catalog in 024: the catalog updater's dialog — the registry and
 * search, each catalog's own interval saved the moment it is chosen, "update now" on a row, and
 * both of them across a selection.
 */

const retryBackgroundRecovery = vi.fn(async (_teamId: string) => ({
  enabled: true,
  installationId: null,
  state: 'claiming',
  reason: null
}));
vi.mock('../apps/web/src/api/recovery', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/api/recovery')>()),
  retryBackgroundRecovery: (teamId: string) => retryBackgroundRecovery(teamId)
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '47000000-0000-4000-8000-000000000001' } })
}));

const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { TeamApiError, teamApi: teamApiForTests } = await import('../apps/web/src/api/team');
const { en } = await import('../apps/web/src/locales/en');
const { CatalogUpdaterDialog } =
  await import('../apps/web/src/team/catalog-updater/CatalogUpdaterDialog');
const { filterCatalogRows } =
  await import('../apps/web/src/team/catalog-updater/useCatalogUpdater');
type DialogClient = NonNullable<Parameters<typeof CatalogUpdaterDialog>[0]['client']>;

const TEAM_ID = '23000000-0000-4000-8000-0000000000aa';

const owned: TeamContextSnapshot = {
  id: TEAM_ID,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};
const viewing: TeamContextSnapshot = {
  ...owned,
  role: 'viewer',
  permissions: DEFAULT_ROLE_PERMISSIONS.viewer
};

function row(id: string, videoName: string, patch: Partial<CatalogRegistryRow> = {}) {
  return {
    catalogId: `23000000-0000-4000-8000-00000000000${id}`,
    name: `${videoName} catalog`,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`,
    videoId: `23000000-0000-4000-8000-00000000010${id}`,
    videoName,
    folderName: 'Polo',
    productCount: 100,
    createdAt: '2026-09-15T10:00:00.000Z',
    lastUpdatedAt: null,
    updateCount: 0,
    inUpdater: false,
    lastUpdateError: null,
    updateInterval: null,
    nextRunAt: null,
    updatePending: false,
    updateStage: null,
    restitchProgress: null,
    restitchStage: null,
    folderDriveId: 'folder-polo',
    ...patch
  } satisfies CatalogRegistryRow;
}

/** 091: the one word a row says about its state, and the sentence behind it (its tooltip). */
const wordOf = (scope: ParentNode = document) =>
  scope.querySelector('.catalog-word') as HTMLElement | null;
const wordKind = (scope: ParentNode = document) => wordOf(scope)?.getAttribute('data-word');
const wordTip = (scope: ParentNode = document) =>
  scope.querySelector('.catalog-word-button, .catalog-word-text')?.getAttribute('title') ?? '';

function profileFor(catalogId: string) {
  return {
    catalogId,
    refreshImages: true,
    refreshTexts: true,
    growProducts: false,
    randomLinkVariation: true,
    restitch: false,
    version: 1,
    updatedAt: '2026-09-15T10:00:00.000Z'
  };
}

const stopped: CatalogUpdaterState = {
  restitchBlockedCode: null,
  state: 'stopped',
  interval: '1h',
  restitch: false,
  nextRunAt: null,
  startedAt: null,
  catalogCount: 0,
  failingCount: 0,
  spareReadyCount: null,
  serverNow: new Date().toISOString()
};

const running: CatalogUpdaterState = {
  ...stopped,
  state: 'running',
  interval: '1d',
  nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
  startedAt: new Date().toISOString(),
  catalogCount: 1
};

beforeEach(() => {
  hostedWorkspace.value = null;
  setPrivateCacheScope('47000000-0000-4000-8000-000000000001', 'owner');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  localStorage.setItem('language', 'en');
  localStorage.setItem('catalog-icon-legend-seen', '1');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function client(
  rows: CatalogRegistryRow[],
  state: CatalogUpdaterState,
  overrides: Partial<DialogClient> = {}
): DialogClient {
  const api: DialogClient = {
    getCatalogUpdater: vi.fn().mockResolvedValue(state),
    listTeamProductCatalogs: vi.fn().mockResolvedValue(rows),
    setCatalogUpdateInterval: vi.fn().mockResolvedValue(running),
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValue(rows.map(item => item.profile ?? profileFor(item.catalogId))),
    patchCatalogUpdateProfile: vi.fn().mockImplementation(async (_team, id, _version, patch) => ({
      ...profileFor(id),
      ...patch,
      version: 2
    })),
    runCatalogUpdateNow: vi.fn().mockResolvedValue(1),
    cancelCatalogUpdate: vi.fn().mockResolvedValue(true),
    setCatalogUpdaterRestitch: vi.fn().mockResolvedValue({ ...stopped, restitch: true }),
    ...overrides
  };
  api.requestCatalogUpdateCommand ??= async (_team, _actor, intent) => {
    const count = intent.sourceAttemptId
      ? await api.retryCatalogUpdate!(_team, intent.catalogIds[0]!, intent.sourceAttemptId)
      : await api.runCatalogUpdateNow(_team, intent.catalogIds);
    return {
      commandId: intent.commandId,
      kind: intent.sourceAttemptId ? 'retry' : 'run',
      status: 'accepted',
      sourceAttemptId: intent.sourceAttemptId ?? null,
      requestedCount: intent.catalogIds.length,
      acceptedCount: Math.min(count, intent.catalogIds.length),
      items: intent.catalogIds.map((catalogId, index) => ({
        catalogId,
        accepted: index < count,
        attemptId: index < count ? crypto.randomUUID() : null,
        reason: index < count ? 'accepted' : 'already_pending'
      }))
    };
  };
  api.getCatalogUpdateCommand ??= async () => null;
  return api;
}

function renderDialog(api: DialogClient, team: TeamContextSnapshot = owned) {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  const onReveal = vi.fn();
  render(
    <TeamProvider initialTeams={[team]} realtime={false}>
      <ToastProvider>
        <CatalogUpdaterDialog
          teamId={TEAM_ID}
          client={api}
          onClose={onClose}
          onChanged={onChanged}
          onReveal={onReveal}
        />
      </ToastProvider>
    </TeamProvider>
  );
  return { onClose, onChanged, onReveal };
}

it('starts with compact controls, search and closed filters without loading defaults', async () => {
  const getDefaults = vi.fn();
  renderDialog(
    client([row('1', 'polo.mp4')], stopped, { getCatalogUpdaterRefreshImages: getDefaults })
  );
  await screen.findByLabelText('polo.mp4 catalog');
  expect(screen.getByRole('searchbox')).toBeTruthy();
  // 091: the filters are chips in the head, always there; there is no «Filters» button, no «?».
  // With nothing to tell apart there is the number alone, not a chip that filters nothing.
  expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
  expect(screen.getByLabelText('All: 1')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Filters' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'What do the icons mean?' })).toBeNull();
  expect(screen.getAllByRole('toolbar')).toHaveLength(1);
  expect(getDefaults).not.toHaveBeenCalled();
});

it('filters by the chips, counts them, and shows «All» again from the empty result', async () => {
  const scheduled = row('1', 'scheduled', { updateInterval: 'daily' as never });
  const plain = row('2', 'plain');
  renderDialog(client([scheduled, plain], stopped));
  await screen.findByLabelText('scheduled catalog');
  expect(screen.getByRole('button', { name: /^All\s*2$/ })).toBeTruthy();
  // A chip with nothing behind it is not shown.
  expect(screen.queryByRole('button', { name: /^Needs attention/ })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Scheduled\s*1$/ }));
  expect(screen.queryByLabelText('plain catalog')).toBeNull();
  expect(screen.getByRole('button', { name: /^Scheduled/ }).getAttribute('aria-pressed')).toBe(
    'true'
  );
  await userEvent.click(screen.getByRole('button', { name: /^All/ }));
  expect(screen.getByLabelText('plain catalog')).toBeTruthy();
});

it('says why a result is empty and offers the one matching way back', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await screen.findByLabelText('polo.mp4 catalog');
  await userEvent.type(screen.getByRole('searchbox'), 'zzz');
  expect(await screen.findByText('Nothing found')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
  const empty = document.querySelector<HTMLElement>('.team-updater-empty')!;
  await userEvent.click(within(empty).getByRole('button', { name: 'Clear search' }));
  expect(await screen.findByLabelText('polo.mp4 catalog')).toBeTruthy();
});

it('keeps unsaved bulk changes until explicit discard and never sends cancelled changes', async () => {
  const api = client([row('1', 'first'), row('2', 'second')], stopped);
  renderDialog(api);
  await userEvent.click(await screen.findByLabelText('Select first catalog'));
  await userEvent.click(screen.getByLabelText('Select second catalog'));
  const bar = screen.getByRole('group', { name: 'Selected catalogs' });
  await userEvent.click(within(bar).getByRole('button', { name: 'Configure' }));
  const bulk = screen.getByRole('dialog', { name: 'Edit 2 catalogs' });
  await userEvent.click(
    within(within(bulk).getByRole('radiogroup', { name: 'Images' })).getByRole('radio', {
      name: 'Turn off'
    })
  );
  await userEvent.click(within(bulk).getByRole('button', { name: 'Close' }));
  const prompt = screen.getByRole('dialog', { name: 'Discard changes?' });
  await userEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
  expect(screen.getByRole('dialog', { name: 'Edit 2 catalogs' })).toBe(bulk);
  await userEvent.click(within(bulk).getByRole('button', { name: 'Close' }));
  await userEvent.click(
    within(screen.getByRole('dialog', { name: 'Discard changes?' })).getByRole('button', {
      name: 'Discard changes'
    })
  );
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit 2 catalogs' })).toBeNull());
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Select first catalog')).toBeTruthy();
});
it('explains that closing an unknown bulk result does not discard an accepted write', async () => {
  const api = client([row('1', 'first')], stopped, {
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValueOnce([profileFor(row('1', '').catalogId)])
      .mockRejectedValue(new TypeError('offline')),
    patchCatalogUpdateProfile: vi.fn().mockRejectedValue(new TypeError('reply lost'))
  });
  renderDialog(api);
  await userEvent.click(await screen.findByLabelText('Select first catalog'));
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Selected catalogs' })).getByRole('button', {
      name: 'Configure'
    })
  );
  const bulk = screen.getByRole('dialog', { name: 'Edit 1 catalog' });
  await userEvent.click(
    within(within(bulk).getByRole('radiogroup', { name: 'Images' })).getByRole('radio', {
      name: 'Turn off'
    })
  );
  await userEvent.click(within(bulk).getByRole('button', { name: /^Save for/ }));
  await within(bulk).findByRole('button', { name: 'Check current settings' });
  await userEvent.click(within(bulk).getByRole('button', { name: 'Close' }));
  const prompt = screen.getByRole('dialog', { name: 'Result not confirmed' });
  expect(within(prompt).getByText(/Closing does not cancel it/)).toBeTruthy();
  expect(within(prompt).queryByRole('button', { name: 'Discard changes' })).toBeNull();
  await userEvent.click(within(prompt).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit 1 catalog' })).toBeNull());
  expect(api.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
});
it('shows all five independent controls, with video first, and no legend strip', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  const group = await screen.findByRole('toolbar', { name: 'What to update: polo.mp4 catalog' });
  expect(within(group).getAllByRole('button')).toHaveLength(5);
  expect(within(group).getAllByRole('button')[0]?.getAttribute('data-catalog-field')).toBe(
    'restitch'
  );
  expect(document.querySelector('.catalog-legend-strip')).toBeNull();
});
it('opens the space catalog settings over the manager from its menu', async () => {
  window.history.replaceState(null, '', `/team/${TEAM_ID}?updater=1&folder=folder-1`);
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await screen.findByLabelText('Select polo.mp4 catalog');
  // The head has the gear itself, not a menu with one item.
  expect(screen.queryByRole('button', { name: 'Catalog manager actions' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Catalog settings' }));
  const address = new URLSearchParams(window.location.search);
  expect(window.location.pathname).toBe(`/team/${TEAM_ID}`);
  expect(address.get('settings')).toBe('1');
  expect(address.get('tab')).toBe('product-catalog');
  expect(address.get('updater')).toBe('1');
  expect(address.get('folder')).toBe('folder-1');
  window.history.replaceState(null, '', '/');
});
it('closes on Escape from an empty search field', async () => {
  const { onClose } = renderDialog(client([row('1', 'polo.mp4')], stopped));
  const search = screen.getByRole('searchbox');
  await userEvent.type(search, 'abc');
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
describe.each(['checkbox', 'search', 'bar'] as const)(
  'Escape with a selection, focus on the %s',
  place => {
    it('drops the selection first and closes the manager only the second time', async () => {
      const { onClose } = renderDialog(
        client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped)
      );
      const polo = (await screen.findByLabelText('Select polo.mp4 catalog')) as HTMLInputElement;
      const shirt = screen.getByLabelText('Select shirt.mp4 catalog') as HTMLInputElement;
      await userEvent.click(polo);
      await userEvent.click(shirt);
      expect(polo.checked && shirt.checked).toBe(true);
      const historyLength = window.history.length;
      const address = window.location.href;
      if (place === 'checkbox') shirt.focus();
      if (place === 'search') screen.getByRole('searchbox').focus();
      if (place === 'bar') screen.getByRole('button', { name: /Clear selection/ }).focus();
      await userEvent.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
      expect(polo.checked || shirt.checked).toBe(false);
      expect(window.history.length).toBe(historyLength);
      expect(window.location.href).toBe(address);
      // The focus comes back on the next frame (the bar it stood in is gone by then).
      await waitFor(() =>
        expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
      );
      await userEvent.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  }
);
it('keeps each selection checkbox inside its own table cell', async () => {
  renderDialog(client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped));
  const polo = await screen.findByLabelText('Select polo.mp4 catalog');
  const shirt = screen.getByLabelText('Select shirt.mp4 catalog');
  expect(polo.closest('td')).not.toBe(shirt.closest('td'));
  await userEvent.click(shirt);
  expect((polo as HTMLInputElement).checked).toBe(false);
  expect((shirt as HTMLInputElement).checked).toBe(true);
});
it('selects from empty row space without intercepting buttons or toggling twice from a checkbox', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  const checkbox = (await screen.findByLabelText('Select polo.mp4 catalog')) as HTMLInputElement;
  const tableRow = checkbox.closest('tr')!;
  const cells = within(tableRow).getAllByRole('cell');
  for (const cell of cells) {
    await userEvent.click(cell);
    expect(checkbox.checked).toBe(true);
    await userEvent.click(cell);
    expect(checkbox.checked).toBe(false);
  }
  await userEvent.click(checkbox);
  expect(checkbox.checked).toBe(true);
  await userEvent.click(checkbox);
  expect(checkbox.checked).toBe(false);
  await userEvent.click(screen.getByLabelText('polo.mp4 catalog'));
  expect(checkbox.checked).toBe(false);
});
it('shows per-catalog frequency, next run and confirmed success without hovering', async () => {
  const item = row('1', 'polo.mp4', {
    updateInterval: '6h',
    // Far ahead: a next run in the past is no longer shown as a date (it was a time bomb
    // that went off at 2026-11-20T10:00Z).
    nextRunAt: '2099-11-20T10:00:00Z',
    lastUpdatedAt: '2026-10-17T10:00:00Z'
  });
  renderDialog(client([item], running));
  await screen.findByLabelText('polo.mp4 catalog');
  // 091: six hours is a ready choice of the schedule, said in full.
  expect(screen.getByText('Every 6 hours')).toBeTruthy();
  expect(screen.getByText(/20\/11/)).toBeTruthy();
  // The last success is the word «Updated» with its time: there is no column for it.
  expect(wordKind()).toBe('updated');
  expect(wordOf()?.textContent).toContain('17/10');
});
it('says the restitch round is waiting for the agent instead of a bare 0 of N', async () => {
  const item = row('1', 'polo.mp4', {
    videoGeneration: {
      setId: '23000000-0000-4000-8000-000000000777',
      requestedCount: 1,
      registeredCount: 0,
      state: 'accepted',
      waitReason: 'AGENT_REQUIRED'
    }
  });
  renderDialog(client([item], running));
  await screen.findByLabelText('polo.mp4 catalog');
  // 091: one word, and the reason in the catalog's own words behind it.
  expect(wordKind()).toBe('waitsComputer');
  expect(wordTip()).toContain(en.catalogWaitAgentRequired);
  // Work is under way: the row offers Stop, never «run». These videos are not this person's to
  // stop (the server did not say `canStop`), so the stop says who can instead of failing.
  expect(screen.queryByRole('button', { name: /Update: polo\.mp4 catalog/ })).toBeNull();
  const stop = screen.getByRole('button', { name: en.catalogStopVideosNotYours });
  expect((stop as HTMLButtonElement).disabled).toBe(true);
});
// Production 2026-12-04: three catalogs stood on «preparing videos» for fourteen hours — the
// computer they were handed to was gone and the row's stop was disabled.
it('stops the first videos from the row by the set the row showed', async () => {
  const setId = '23000000-0000-4000-8000-000000000781';
  const item = row('1', 'polo.mp4', {
    videoGeneration: {
      setId,
      requestedCount: 1,
      registeredCount: 0,
      state: 'accepted',
      waitReason: 'AGENT_REQUIRED',
      canStop: true
    }
  });
  const api = client([item], running, {
    cancelCatalogInitialVideo: vi.fn().mockResolvedValue(true)
  });
  renderDialog(api);
  await screen.findByLabelText('polo.mp4 catalog');
  const stop = screen.getByRole('button', { name: en.catalogStopVideosAction });
  expect((stop as HTMLButtonElement).disabled).toBe(false);
  await userEvent.click(stop);
  await waitFor(() => expect(api.cancelCatalogInitialVideo).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.cancelCatalogInitialVideo!).mock.calls[0]!.slice(0, 3)).toEqual([
    TEAM_ID,
    item.catalogId,
    setId
  ]);
  expect(api.cancelCatalogUpdate).not.toHaveBeenCalled();
  expect(await screen.findByText(en.catalogStopVideosDone)).toBeTruthy();
});
it('says the server stopped videos nobody was going to make, and runs them again', async () => {
  const item = row('1', 'polo.mp4', {
    profile: { ...profileFor('23000000-0000-4000-8000-000000000001'), restitch: true },
    videoGeneration: {
      setId: '23000000-0000-4000-8000-000000000782',
      requestedCount: 1,
      registeredCount: 0,
      state: 'canceled',
      cancelCode: 'AGENT_REQUIRED'
    }
  });
  const api = client([item], running);
  renderDialog(api);
  await screen.findByLabelText('polo.mp4 catalog');
  expect(wordKind()).toBe('failed');
  expect(wordTip()).toContain(en.catalogWaitAgentRequired);
  await userEvent.click(screen.getByRole('button', { name: en.catalogVideosRunAgain }));
  await waitFor(() =>
    expect(api.runCatalogUpdateNow).toHaveBeenCalledWith(TEAM_ID, [item.catalogId])
  );
});
it('waits for automatic background recovery without a manual resume/settings action', async () => {
  retryBackgroundRecovery.mockClear();
  const item = row('1', 'polo.mp4', {
    videoGeneration: {
      setId: '23000000-0000-4000-8000-000000000779',
      requestedCount: 1,
      registeredCount: 0,
      state: 'accepted',
      backgroundStalled: true
    }
  });
  renderDialog(client([item], running));
  await screen.findByLabelText('polo.mp4 catalog');
  const status = document.querySelector('.catalog-row-problem') as HTMLElement;
  expect(status.textContent).toContain('Waiting for Soty to be opened on a computer');
  expect(within(status).queryByRole('button', { name: 'Resume' })).toBeNull();
  expect(within(status).queryByRole('button', { name: 'Open settings' })).toBeNull();
  expect(retryBackgroundRecovery).not.toHaveBeenCalled();
});
it('points an unconfirmed restitch round at Stop instead of an endless wait', async () => {
  const item = row('1', 'polo.mp4', {
    videoGeneration: {
      setId: '23000000-0000-4000-8000-000000000778',
      requestedCount: 2,
      registeredCount: 0,
      state: 'unknown'
    }
  });
  renderDialog(client([item], running));
  await screen.findByLabelText('polo.mp4 catalog');
  expect(wordKind()).toBe('unconfirmed');
  expect(wordTip()).toContain('stop this update if you do not want to wait');
  expect(wordTip()).not.toContain('Check the original operation');
});
it('keeps an older verified success when the latest attempt was partial', async () => {
  const item = row('1', 'polo.mp4', {
    lastUpdatedAt: '2026-10-18T10:00:00Z',
    profile: {
      ...profileFor(row('1', '').catalogId),
      lastSuccessfulAt: '2026-10-10T10:00:00Z',
      lastResult: 'partial'
    }
  });
  renderDialog(client([item], stopped));
  await screen.findByLabelText('polo.mp4 catalog');
  // The older success is in the history; the row says «Partial», and not «Updated».
  expect(wordKind()).toBe('partial');
  expect(wordTip()).toBe(en.catalogUpdaterResult_partial);
});
it('shows an overdue schedule as waiting rather than inventing another date', async () => {
  renderDialog(
    client(
      [row('1', 'polo.mp4', { updateInterval: '1d', nextRunAt: '2020-01-01T00:00:00Z' })],
      running
    )
  );
  expect(await screen.findByText('Waiting to start')).toBeTruthy();
});
describe('a registry with 500 catalogs', () => {
  beforeEach(async () => {
    const items = Array.from({ length: 500 }, (_, index) => row(String(index), `video-${index}`));
    renderDialog(client(items, stopped));
    await screen.findByLabelText('video-0 catalog');
  });

  it('searches all 500 catalogs while keeping the initial DOM bounded', async () => {
    // Count hidden rows too: hiding 500 mounted rows would not bound the DOM.
    expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(61);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'video-499' } });
    expect(await screen.findByLabelText('video-499 catalog')).toBeTruthy();
    expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(2);
  });
});
it('saves one toggle immediately for exactly one catalog', async () => {
  const api = client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped);
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  await waitFor(() =>
    expect(api.patchCatalogUpdateProfile).toHaveBeenCalledWith(
      TEAM_ID,
      row('1', '').catalogId,
      1,
      {
        restitch: true
      },
      expect.objectContaining({ expectedActorId: '47000000-0000-4000-8000-000000000001' })
    )
  );
  expect(api.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Replace video · Off: shirt.mp4 catalog' })
  ).toBeTruthy();
});
it('saves a precise catalog schedule only after explicit confirmation', async () => {
  const api = client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped);
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'How often polo.mp4 catalog updates: Off' })
  );
  await userEvent.click(screen.getByRole('button', { name: 'Every day' }));
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.patchCatalogUpdateProfile).toHaveBeenCalledWith(
      TEAM_ID,
      row('1', '').catalogId,
      1,
      {
        updateInterval: '1d',
        schedule: expect.objectContaining({
          time: expect.any(String),
          timeZone: expect.any(String),
          weekday: expect.any(Number)
        })
      },
      expect.objectContaining({ expectedActorId: '47000000-0000-4000-8000-000000000001' })
    )
  );
  expect(api.setCatalogUpdateInterval).not.toHaveBeenCalled();
});
it.each(['row', 'details'])(
  'keeps the typed schedule rejection visible in the %s picker',
  async surface => {
    const api = client([row('1', 'polo.mp4')], stopped, {
      patchCatalogUpdateProfile: vi
        .fn()
        .mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false))
    });
    renderDialog(api);
    await screen.findByRole('button', { name: 'How often polo.mp4 catalog updates: Off' });
    if (surface === 'details') {
      fireEvent.click(screen.getByRole('button', { name: 'polo.mp4 catalog' }));
    }
    const container = screen.getAllByRole('dialog').at(-1)!;
    fireEvent.click(
      within(container).getByRole('button', { name: 'How often polo.mp4 catalog updates: Off' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByText('Something went wrong. Try again in a moment.')).toBeNull()
    );
    expect(await screen.findAllByText('You do not have permission for this.')).toHaveLength(
      surface === 'details' ? 3 : 2
    );
    expect(api.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  }
);
it('shows the saved schedule forecast immediately while the registry refresh is delayed', async () => {
  const item = row('1', 'polo.mp4', {
    updateInterval: '1w',
    nextRunAt: '2026-10-26T07:00:00Z',
    profile: {
      ...profileFor(row('1', '').catalogId),
      schedule: { timeZone: 'Europe/Kyiv', weekday: 1, time: '09:00' }
    }
  });
  const api = client([item], stopped);
  (api.listTeamProductCatalogs as ReturnType<typeof vi.fn>)
    .mockResolvedValueOnce([item])
    .mockImplementation(() => new Promise(() => {}));
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: /How often polo.mp4 catalog updates: Every week/ })
  );
  fireEvent.change(screen.getByLabelText('Time'), { target: { value: '18:00' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  const trigger = screen.getByRole('button', {
    name: /How often polo.mp4 catalog updates: Every week/
  });
  expect(trigger.textContent).not.toContain('Next: unknown');
  expect(trigger.querySelector('small')?.textContent).toBeTruthy();
  expect(trigger.querySelector('small')?.textContent).not.toBe('Next: unknown');
  expect(api.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
});
it('validates custom hours before the explicit numeric application', async () => {
  const api = client([row('1', 'polo.mp4')], stopped);
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'How often polo.mp4 catalog updates: Off' })
  );
  await userEvent.click(screen.getByRole('button', { name: 'Custom' }));
  const hours = screen.getByLabelText('Hours between updates');
  await userEvent.clear(hours);
  await userEvent.type(hours, '999');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  await userEvent.clear(hours);
  await userEvent.type(hours, '36');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.patchCatalogUpdateProfile).toHaveBeenCalledWith(
      TEAM_ID,
      row('1', '').catalogId,
      1,
      {
        updateInterval: '36h',
        schedule: null
      },
      expect.objectContaining({ expectedActorId: '47000000-0000-4000-8000-000000000001' })
    )
  );
});
it('updates a catalog now without changing its schedule', async () => {
  const api = client([row('1', 'polo.mp4', { updateInterval: '1d' })], running);
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' }));
  expect(api.runCatalogUpdateNow).toHaveBeenCalledWith(TEAM_ID, [row('1', '').catalogId]);
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
});
it('waits for settings confirmation before permitting manual run', async () => {
  let resolve!: (profile: ReturnType<typeof profileFor>) => void;
  const item = row('1', 'polo.mp4');
  const api = client([item], stopped, {
    patchCatalogUpdateProfile: vi.fn(
      () =>
        new Promise<ReturnType<typeof profileFor>>(done => {
          resolve = done;
        })
    )
  });
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  expect(
    (screen.getByRole('button', { name: 'Update: polo.mp4 catalog' }) as HTMLButtonElement).disabled
  ).toBe(true);
  resolve({ ...profileFor(item.catalogId), restitch: true, version: 2 });
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Update: polo.mp4 catalog' }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
  );
});
it('starts manual preparation immediately when the requested video is not ready', async () => {
  const item = row('1', 'polo.mp4', {
    profile: { ...profileFor(row('1', '').catalogId), restitch: true, restitchStatus: 'waiting' }
  });
  const api = client([item], stopped);
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' }));
  await waitFor(() => expect(api.runCatalogUpdateNow).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('button', { name: 'Update with current settings' })).toBeNull();
});
it.each([
  ['waiting', null, 'Waiting for video preparation…', 'queued'],
  ['preparing', 'PROCESS_FAILED', 'Preparing replacement video…', 'queued'],
  ['blocked', 'PROCESS_FAILED', null, 'failed']
] as const)(
  'distinguishes pending video %s from an active preparation',
  async (status, code, label, word) => {
    const item = row('1', 'polo.mp4', {
      updatePending: true,
      profile: {
        ...profileFor(row('1', '').catalogId),
        restitch: true,
        restitchStatus: status,
        restitchBlockedCode: code
      }
    });
    renderDialog(client([item], running));
    const identity = await screen.findByLabelText('polo.mp4 catalog');
    const tableRow = identity.closest('tr')!;
    expect(wordKind(tableRow)).toBe(word);
    if (label) expect(wordTip(tableRow)).toContain(label);
    expect(within(tableRow).queryByText('Updating…')).toBeNull();
    if (status === 'blocked') {
      expect(wordTip(tableRow)).not.toContain('Preparing replacement video…');
      // 091: the refusal is the word's tooltip, and the word opens the history.
      expect(wordTip(tableRow)).toMatch(/This file could not be processed on this computer/);
    }
  }
);
it('shows the round stitching instead of the profile still waiting for video', async () => {
  // QA round 5: during the stitch the row said «Очікуємо підготовку відео…»
  // because it read the profile, which lags the running round.
  const item = row('1', 'polo.mp4', {
    updatePending: true,
    updateStage: 'restitching',
    activeRoundAt: '2026-11-05T10:00:00Z',
    activeAttemptId: '47000000-0000-4000-8000-000000000099',
    profile: { ...profileFor(row('1', '').catalogId), restitch: true, restitchStatus: 'waiting' }
  });
  renderDialog(client([item], running));
  const identity = await screen.findByLabelText('polo.mp4 catalog');
  const tableRow = identity.closest('tr')!;
  expect(wordKind(tableRow)).toBe('restitching');
  expect(wordTip(tableRow)).toBe('Preparing replacement video…');
});
it.each([
  [undefined, 'queued', 'Preparing the catalog update… · waiting its turn'],
  [{ ready: 2, total: 4 }, 'restitching', 'Re-stitching videos · 2 of 4']
] as const)(
  'says an R2 round re-stitches instead of waiting its turn (%o)',
  async (restitchRound, word, text) => {
    // Production 2026-12-10: «Готуємо оновлення каталогу… · чекає черги» for the whole round.
    const item = row('1', 'polo.mp4', {
      updatePending: true,
      updateStage: 'preparing',
      ...(restitchRound ? { restitchRound } : {}),
      profile: {
        ...profileFor(row('1', '').catalogId),
        restitch: true,
        restitchStatus: 'preparing'
      }
    });
    renderDialog(client([item], running));
    const identity = await screen.findByLabelText('polo.mp4 catalog');
    const tableRow = identity.closest('tr')!;
    expect(wordKind(tableRow)).toBe(word);
    expect(wordTip(tableRow)).toBe(text);
    if (restitchRound) expect(wordOf(tableRow)?.textContent).toContain('2 of 4');
  }
);
it('keeps a frozen video failure visible after restitch is disabled for future runs', async () => {
  const item = row('1', 'polo.mp4', {
    updatePending: true,
    updateStage: 'waiting_video',
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: false,
      restitchStatus: 'blocked',
      restitchBlockedCode: 'PROCESS_RESULT_UNCERTAIN'
    }
  });
  renderDialog(client([item], running));
  const identity = await screen.findByLabelText('polo.mp4 catalog');
  const tableRow = identity.closest('tr')!;
  expect(within(tableRow).queryByText('Updating…')).toBeNull();
  // 091: the frozen failure is the word's tooltip.
  expect(wordKind(tableRow)).toBe('failed');
  expect(wordTip(tableRow)).toMatch(
    /Before retrying|before retrying|could not confirm|could not be confirmed/i
  );
});
it('does not label an active sheet write as waiting for next-run video', async () => {
  const item = row('1', 'polo.mp4', {
    updatePending: true,
    updateStage: 'building',
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      restitchStatus: 'blocked',
      restitchBlockedCode: 'PROCESS_FAILED'
    }
  });
  renderDialog(client([item], running));
  const identity = await screen.findByLabelText('polo.mp4 catalog');
  const tableRow = identity.closest('tr')!;
  // The row names the round's real stage, not a generic «Updating…» (QA round 5).
  expect(wordKind(tableRow)).toBe('updating');
  expect(wordTip(tableRow)).toBe('Building the updated product sheet…');
});
it('separates failed next-video preparation from the confirmed successful update', async () => {
  const item = row('1', 'polo.mp4', {
    lastUpdatedAt: '2026-10-18T18:51:05.535Z',
    updateCount: 1,
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      restitchStatus: 'blocked',
      restitchBlockedCode: 'PROCESS_FAILED',
      lastResult: 'success',
      lastSuccessfulAt: '2026-10-18T18:51:05.535Z'
    }
  });
  renderDialog(client([item], running));
  const identity = await screen.findByLabelText('polo.mp4 catalog');
  const tableRow = identity.closest('tr')!;
  // 091: the failed next video is the row's word; a retry would meet the same refusal, so the
  // button opens the settings.
  expect(wordKind(tableRow)).toBe('failed');
  expect(wordTip(tableRow)).toMatch(/could not be processed/);
  expect(within(tableRow).queryByRole('button', { name: 'Retry: polo.mp4 catalog' })).toBeNull();
  expect(
    within(tableRow).getByRole('button', { name: 'Configure: polo.mp4 catalog' })
  ).toHaveProperty('disabled', false);
});
it('shows one reconciliation status instead of running and stacked errors', async () => {
  const item = row('1', 'polo.mp4', {
    updatePending: true,
    lastUpdateError: 'DELIVERY_UNAVAILABLE',
    profile: {
      ...profileFor(row('1', '').catalogId),
      reconciliationRequired: true,
      lastResult: 'running'
    }
  });
  renderDialog(client([item], running));
  const identity = await screen.findByLabelText('polo.mp4 catalog');
  const tableRow = identity.closest('tr')!;
  expect(tableRow.getAttribute('aria-busy')).toBe('true');
  expect(tableRow.style.getPropertyValue('--catalog-row-progress')).toBe('0.94');
  expect(tableRow.getAttribute('title')).toBe('Checking the written sheet…');
  expect(within(tableRow).queryByText('Updating…')).toBeNull();
  expect(within(tableRow).queryByText('Unknown result')).toBeNull();
  expect(wordKind(tableRow)).toBe('verifying');
  expect(screen.queryByRole('button', { name: /Needs attention/ })).toBeNull();
  expect(within(tableRow).queryByRole('button', { name: 'Cancel this update' })).toBeNull();
});
it('refuses a legacy Stop without an observed round and leaves the schedule unchanged', async () => {
  const api = client(
    [row('1', 'polo.mp4', { updatePending: true, updateInterval: '1d' })],
    running
  );
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Stop this update' }));
  expect(api.cancelCatalogUpdate).not.toHaveBeenCalled();
  expect(
    await screen.findByText(
      'The current attempt has not been verified. Refresh the catalog list before stopping this update.'
    )
  ).toBeTruthy();
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
});
it('binds stop to the observed updater round on a modern snapshot', async () => {
  const activeRoundAt = '2026-11-05T10:00:00Z';
  const api = client(
    [
      row('1', 'polo.mp4', {
        updatePending: true,
        activeRoundAt,
        activeAttemptId: 'observed-attempt'
      })
    ],
    running
  );
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Stop this update' }));
  expect(api.cancelCatalogUpdate).toHaveBeenCalledWith(
    TEAM_ID,
    row('1', '').catalogId,
    {
      roundAt: activeRoundAt,
      attemptId: 'observed-attempt'
    },
    expect.objectContaining({
      expectedActorId: '47000000-0000-4000-8000-000000000001',
      signal: expect.any(AbortSignal)
    })
  );
});
it('explains a stop that arrived after the run had already ended without changing its schedule', async () => {
  const api = client(
    [
      row('1', 'polo.mp4', {
        updatePending: true,
        updateInterval: '1d',
        activeRoundAt: '2026-11-05T10:00:00Z',
        activeAttemptId: null
      })
    ],
    running,
    { cancelCatalogUpdate: vi.fn().mockResolvedValue(false) }
  );
  vi.mocked(api.cancelCatalogUpdate!).mockImplementation(async () => {
    vi.mocked(api.listTeamProductCatalogs).mockResolvedValue([
      row('1', 'polo.mp4', { updateInterval: '1d', activeRoundAt: null, activeAttemptId: null })
    ]);
    return false;
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Stop this update' }));
  expect(await screen.findByText('The observed update is no longer active.')).toBeTruthy();
  expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  expect(api.setCatalogUpdateInterval).not.toHaveBeenCalled();
});
it('drops the stop tooltip with the stop button once the run has ended (1.4.3)', async () => {
  const api = client(
    [
      row('1', 'polo.mp4', {
        updatePending: true,
        activeRoundAt: '2026-11-05T10:00:00Z',
        activeAttemptId: null
      })
    ],
    running,
    { cancelCatalogUpdate: vi.fn().mockResolvedValue(true) }
  );
  vi.mocked(api.cancelCatalogUpdate!).mockImplementation(async () => {
    vi.mocked(api.listTeamProductCatalogs).mockResolvedValue([
      row('1', 'polo.mp4', { activeRoundAt: null, activeAttemptId: null })
    ]);
    return true;
  });
  renderDialog(api);
  const stop = await screen.findByRole('button', { name: 'Stop this update' });
  await userEvent.click(stop);
  const run = await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' });
  // 091: one element for run and stop, so a press from the keyboard keeps its focus; its title
  // and name change with it.
  expect(run).toBe(stop);
  expect(run.getAttribute('title')).toBe('Update: polo.mp4 catalog');
});
it('shows the server refusal from a manual run', async () => {
  const api = client([row('1', 'polo.mp4')], stopped, {
    runCatalogUpdateNow: vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false))
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
});
it('offers history and live settings inside the catalog overflow', async () => {
  const api = client([row('1', 'polo.mp4')], stopped, {
    listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  expect(screen.getByRole('menuitem', { name: 'Catalog card' })).toBeTruthy();
  await userEvent.click(screen.getByRole('menuitem', { name: 'History' }));
  expect(api.listCatalogUpdateAttempts).toHaveBeenCalledWith(TEAM_ID, row('1', '').catalogId, {
    signal: expect.any(AbortSignal)
  });
});
it('opens the same live toggles in details without a separate Save form', async () => {
  const api = client([row('1', 'polo.mp4')], stopped);
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const dialogs = screen.getAllByRole('dialog');
  const detail = dialogs.at(-1)!;
  await userEvent.click(
    within(detail).getByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  await waitFor(() => expect(api.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1));
  expect(within(detail).queryByRole('button', { name: 'Save' })).toBeNull();
});
it('exposes safe undo after a confirmed write', async () => {
  const item = row('1', 'polo.mp4');
  let stored: CatalogUpdateProfile = profileFor(item.catalogId);
  renderDialog(
    client([item], stopped, {
      listCatalogUpdateProfiles: vi.fn(async () => [stored]),
      patchCatalogUpdateProfile: vi.fn(async (_team, _id, version, patch) => {
        if (version !== stored.version) throw new TeamApiError('STALE_RESULT', false);
        stored = { ...stored, ...patch, version: version + 1 };
        return stored;
      })
    })
  );
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  expect(await screen.findByRole('button', { name: 'Undo change' })).toBeTruthy();
  // One change: the strip has its undo and nothing to open. With a second, «1 more» opens the list.
  expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  await userEvent.click(
    document.querySelector<HTMLElement>('[data-catalog-field="refreshTexts"]')!
  );
  await userEvent.click(await screen.findByRole('button', { name: '1 more' }));
  expect(screen.getByRole('heading', { name: 'Recent changes' })).toBeTruthy();
});
it('renders numeric variation changes in recent changes and undoes the original count', async () => {
  vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
  try {
    const item = row('1', 'polo.mp4');
    let stored: CatalogUpdateProfile = { ...profileFor(item.catalogId), videoVariantCount: 1 };
    const api = client([item], stopped, {
      listCatalogUpdateProfiles: vi.fn(async () => [stored]),
      patchCatalogUpdateProfile: vi.fn(async (_team, _id, version, patch) => {
        if (version !== stored.version) throw new TeamApiError('STALE_RESULT', false);
        stored = { ...stored, ...patch, version: version + 1 };
        return stored;
      })
    });
    renderDialog(api);
    await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
    const detail = screen.getAllByRole('dialog').at(-1)!;
    fireEvent.change(within(detail).getByRole('textbox', { name: 'Video variations' }), {
      target: { value: '3' }
    });
    await userEvent.click(within(detail).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(stored.videoVariantCount).toBe(3));
    await waitFor(() => expect(within(detail).queryByRole('button', { name: 'Save' })).toBeNull());
    await userEvent.click(within(detail).getByRole('button', { name: 'Close' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo change' }));
    await waitFor(() => expect(stored.videoVariantCount).toBe(1));
  } finally {
    vi.unstubAllEnvs();
  }
}, 20_000);
it('undoes a single change from the strip and leaves the profile as it was', async () => {
  const item = row('1', 'polo.mp4');
  let stored: CatalogUpdateProfile = profileFor(item.catalogId);
  const api = client([item], stopped, {
    listCatalogUpdateProfiles: vi.fn(async () => [stored]),
    patchCatalogUpdateProfile: vi.fn(async (_team, _id, version, patch) => {
      if (version !== stored.version) throw new TeamApiError('STALE_RESULT', false);
      stored = { ...stored, ...patch, version: version + 1 };
      return stored;
    })
  });
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Undo change' }));
  await waitFor(() => expect(stored).toMatchObject({ version: 3, restitch: false }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
    )
  );
}, 20_000);
it('shows explicit bulk video and schedule choices only after selecting catalogs', async () => {
  renderDialog(client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped));
  await userEvent.click(await screen.findByLabelText('Select polo.mp4 catalog'));
  await userEvent.click(screen.getByLabelText('Select shirt.mp4 catalog'));
  const bar = screen.getByRole('group', { name: 'Selected catalogs' });
  expect(within(bar).getByRole('button', { name: 'Schedule' })).toBeTruthy();
  await userEvent.click(within(bar).getByRole('button', { name: 'Configure' }));
  expect(
    within(screen.getAllByRole('dialog').at(-1)!).getByRole('radiogroup', {
      name: 'Replace video'
    })
  ).toBeTruthy();
});
it('keeps viewers read only while showing every existing value', async () => {
  renderDialog(client([row('1', 'polo.mp4', { updateInterval: '1d' })], running), viewing);
  const group = await screen.findByRole('toolbar', { name: 'What to update: polo.mp4 catalog' });
  for (const button of within(group).getAllByRole('button'))
    expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Update: polo.mp4 catalog' })).toBeNull();
});
it('closes from the header', async () => {
  const { onClose } = renderDialog(client([], stopped));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
it('matches catalog and video names independent of case', () => {
  const items = [row('1', 'Polo.mp4'), row('2', 'Shirt.mp4', { name: 'EG 75_v1_catalog' })];
  expect(filterCatalogRows(items, ' polo ')).toEqual([items[0]]);
  expect(filterCatalogRows(items, 'eg 75')).toEqual([items[1]]);
});
it('keeps recovery and close accessible inside details after an unknown save', async () => {
  const item = row('1', 'polo.mp4');
  const readProfiles = vi
    .fn()
    .mockResolvedValueOnce([profileFor(item.catalogId)])
    .mockRejectedValue(new TypeError('offline'));
  const api = client([item], stopped, {
    listCatalogUpdateProfiles: readProfiles,
    patchCatalogUpdateProfile: vi.fn().mockRejectedValue(new TypeError('offline'))
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const detail = screen.getAllByRole('dialog').at(-1)!;
  await userEvent.click(
    within(detail).getByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  expect(
    await within(detail).findByRole('button', { name: 'Check current settings' })
  ).toBeTruthy();
  const close = within(detail).getByRole('button', { name: 'Close' });
  expect((close as HTMLButtonElement).disabled).toBe(false);
  await userEvent.click(close);
  // An unconfirmed write is said before the card goes; closing does not cancel it.
  const prompt = screen.getByRole('dialog', { name: 'Result not confirmed' });
  await userEvent.click(within(prompt).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
});
it('explains excluded selected catalogs and runs the available ones', async () => {
  const available = row('1', 'polo.mp4');
  const blocked = row('2', 'shirt.mp4', {
    profile: { ...profileFor(row('2', '').catalogId), reconciliationRequired: true }
  });
  const api = client([available, blocked], stopped);
  renderDialog(api);
  await userEvent.click(await screen.findByLabelText('Select polo.mp4 catalog'));
  await userEvent.click(screen.getByLabelText('Select shirt.mp4 catalog'));
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Selected catalogs' })).getByRole('button', {
      name: 'Update'
    })
  );
  expect(api.runCatalogUpdateNow).not.toHaveBeenCalled();
  const prompt = screen.getAllByRole('dialog').at(-1)!;
  expect(within(prompt).getByText(/shirt.mp4 catalog:/)).toBeTruthy();
  await userEvent.click(within(prompt).getByRole('button', { name: 'Run available catalogs' }));
  await waitFor(() =>
    expect(api.runCatalogUpdateNow).toHaveBeenCalledWith(TEAM_ID, [available.catalogId])
  );
});
it('keeps focus on the saved toggle and only offers recency and sorting filters', async () => {
  const items = ['first', 'second', 'third'].map((name, index) =>
    row(String(index), name, {
      profile: {
        ...profileFor(row(String(index), '').catalogId),
        restitch: true,
        restitchStatus: 'ready'
      }
    })
  );
  const patch = vi.fn().mockImplementation(async (_team, id, _version, change) => ({
    ...profileFor(id),
    restitch: false,
    ...change,
    version: 2
  }));
  renderDialog(client(items, stopped, { patchCatalogUpdateProfile: patch }));
  await screen.findByLabelText('second catalog');
  expect(screen.queryByRole('button', { name: 'Update includes' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Frequency' })).toBeNull();
  const toggle = screen.getByRole('button', {
    name: 'Replace video · On · Video ready for the next update: second catalog'
  });
  await userEvent.click(toggle);
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Replace video · Off: second catalog'
    )
  );
  expect(screen.getByLabelText('second catalog')).toBeTruthy();
});

it('keeps a genuinely unresolved write distinct from normal confirmation progress', async () => {
  const item = row('1', 'polo.mp4', {
    updatePending: true,
    profile: {
      ...profileFor(row('1', '').catalogId),
      reconciliationRequired: true,
      lastResult: 'unknown'
    }
  });
  renderDialog(client([item], running));
  const tableRow = (await screen.findByLabelText('polo.mp4 catalog')).closest('tr')!;
  expect(wordKind(tableRow)).toBe('unconfirmed');
  expect(wordTip(tableRow)).toContain('We are checking what was saved automatically');
  expect(screen.getByRole('button', { name: /Needs attention/ })).toBeTruthy();
});

it('does not count a catalog that kept its video while the next one is made as needing attention', async () => {
  // Owner, 2026-12-05: a kept video is calm; only the failed catalog needs a look. The row says
  // «Updated» in the quiet colour and the filter counts only the failed one.
  const kept = row('1', 'kept.mp4', {
    inUpdater: true,
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      restitchStatus: 'preparing',
      lastResult: 'partial'
    }
  });
  const failed = row('2', 'failed.mp4', {
    inUpdater: true,
    profile: { ...profileFor(row('2', '').catalogId), lastResult: 'failed' }
  });
  renderDialog(client([kept, failed], running));
  const keptRow = (await screen.findByLabelText('kept.mp4 catalog')).closest('tr')!;
  expect(wordKind(keptRow)).toBe('updated');
  expect(keptRow.querySelector('.catalog-word')?.getAttribute('data-tone')).toBe('quiet');
  expect(screen.getByRole('button', { name: /Needs attention/ }).textContent).toMatch(/1$/);
});

it('says in the row that the video was not updated because the computer does not answer', async () => {
  // Production 2026-12-10 (space ec7bc82c): the row read «Previous video» while no computer was
  // going to make the next one.
  const silent = row('1', 'silent.mp4', {
    inUpdater: true,
    videoKept: { reason: 'COMPUTER_SILENT', computerSeenAt: '2026-12-07T19:35:00Z' },
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      restitchStatus: 'preparing',
      lastResult: 'partial'
    }
  });
  renderDialog(client([silent], running));
  const silentRow = (await screen.findByLabelText('silent.mp4 catalog')).closest('tr')!;
  expect(wordKind(silentRow)).toBe('waitsComputer');
  const said = wordTip(silentRow);
  expect(said).toMatch(/the computer has not answered since/);
  expect(said).toContain('Open Soty on your computer');
  expect(screen.getByRole('button', { name: /Needs attention/ }).textContent).toMatch(/1$/);
});

it('says the video is being prepared when the computer answered with a block it gets over itself', async () => {
  const limited = row('1', 'limited.mp4', {
    inUpdater: true,
    videoKept: {
      reason: 'COMPUTER_SILENT',
      computerSeenAt: '2026-12-07T19:35:00Z',
      blockCode: 'RATE_LIMITED'
    },
    profile: {
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      restitchStatus: 'preparing',
      lastResult: 'partial'
    }
  });
  renderDialog(client([limited], running));
  const limitedRow = (await screen.findByLabelText('limited.mp4 catalog')).closest('tr')!;
  expect(wordTip(limitedRow)).toBe(en.catalogRunPreparingVideo);
  expect(wordTip(limitedRow)).not.toMatch(/Too many requests|background/iu);
  expect(within(limitedRow).queryByText(/Open Soty on your computer/)).toBeNull();
});

it('shows catalog creation dates and filters inclusively by creation instead of last update', async () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long' }).format(now);
  const old = row('1', 'old.mp4', {
    createdAt: `${year}-${month}-15T10:00:00Z`,
    lastUpdatedAt: '2026-10-19T10:00:00Z'
  });
  const recent = row('2', 'new.mp4', {
    createdAt: `${year}-${month}-16T10:00:00Z`,
    lastUpdatedAt: '2026-09-01T10:00:00Z'
  });
  renderDialog(client([old, recent], stopped));
  const oldRow = (await screen.findByLabelText('old.mp4 catalog')).closest('tr')!;
  expect(oldRow.querySelector('time')?.getAttribute('datetime')).toBe(old.createdAt);
  expect(oldRow.querySelector('time')?.textContent).toBe(`15/${month}/${year}`);
  await userEvent.click(screen.getByRole('button', { name: 'Creation date' }));
  await userEvent.click(
    screen.getByRole('button', { name: new RegExp(`${monthName} 14, ${year}`) })
  );
  await userEvent.click(
    screen.getByRole('button', { name: new RegExp(`${monthName} 15, ${year}`) })
  );
  expect(screen.queryByLabelText('new.mp4 catalog')).toBeNull();
  expect(screen.getByLabelText('old.mp4 catalog')).toBeTruthy();
  await userEvent.click(screen.getAllByRole('button', { name: 'Clear creation dates' })[0]);
  expect(screen.getByLabelText('new.mp4 catalog')).toBeTruthy();
});
it('keeps save feedback beside the name and reserves action/footer slots through consecutive writes', async () => {
  let finish!: (value: CatalogUpdateProfile) => void;
  const api = client([row('1', 'polo.mp4')], stopped, {
    patchCatalogUpdateProfile: vi.fn(
      () =>
        new Promise<CatalogUpdateProfile>(resolve => {
          finish = resolve;
        })
    )
  });
  renderDialog(api);
  const identity = await screen.findByRole('button', { name: 'polo.mp4 catalog' });
  const tableRow = identity.closest('tr')!;
  const indicator = tableRow.querySelector('.catalog-save-indicator')!;
  const run = screen.getByRole('button', { name: 'Update: polo.mp4 catalog' });
  await userEvent.click(
    within(tableRow).getByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  expect(indicator.getAttribute('data-phase')).toBe('pending');
  expect(run.getAttribute('data-setting-save')).toBe('true');
  expect((run as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    finish({ ...profileFor(row('1', '').catalogId), restitch: true, version: 2 });
  });
  await waitFor(() => expect(indicator.getAttribute('data-phase')).toBe('saved'));
  expect(tableRow.querySelector('.catalog-save-indicator')).toBe(indicator);
  const footer = document.querySelector('.catalog-undo-notice');
  expect(footer).not.toBeNull();
  const undo = screen.getByRole('button', { name: 'Undo change' });
  await userEvent.click(
    within(tableRow).getByRole('button', { name: 'Images · On: polo.mp4 catalog' })
  );
  expect(undo.getAttribute('data-setting-save')).toBe('true');
  await act(async () => {
    finish({
      ...profileFor(row('1', '').catalogId),
      restitch: true,
      refreshImages: false,
      version: 3
    });
  });
  await waitFor(() => expect(indicator.getAttribute('data-phase')).toBe('saved'));
  expect(document.querySelector('.catalog-undo-notice')).toBe(footer);
});

it('keeps valid catalogs visible and explains partial reads without pretending the list is empty', async () => {
  const item = row('1', 'polo.mp4');
  const api = client([item], stopped, {
    listTeamProductCatalogSnapshot: vi.fn().mockResolvedValue({ rows: [item], invalidRowCount: 2 })
  });
  renderDialog(api);
  expect(await screen.findByText(/Some catalog data could not be read/)).toBeTruthy();
  expect(await screen.findByLabelText('Select polo.mp4 catalog')).toBeTruthy();
  expect(screen.queryByText(/No catalogs yet/)).toBeNull();
});

it('refreshes partial trash results and keeps failed and unstarted catalogs selected', async () => {
  const { teamApi } = await import('../apps/web/src/api/team');
  const catalogs = [row('1', 'first.mp4'), row('2', 'second.mp4'), row('3', 'third.mp4')];
  const trash = vi
    .spyOn(teamApi, 'trashMaterial')
    .mockResolvedValueOnce({
      operationId: 'trash-first',
      state: 'succeeded',
      materialId: catalogs[0].catalogId,
      reused: false
    })
    .mockRejectedValueOnce(new TypeError('lost response'));
  const api = client(catalogs, stopped);
  renderDialog(api);
  for (const name of ['first', 'second', 'third']) {
    await userEvent.click(await screen.findByLabelText(`Select ${name}.mp4 catalog`));
  }
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Selected catalogs' })).getByRole('button', {
      name: 'More actions'
    })
  );
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  const confirmation = screen.getAllByRole('dialog').at(-1)!;
  const readsBefore = vi.mocked(api.listTeamProductCatalogs).mock.calls.length;
  await userEvent.click(within(confirmation).getByRole('button', { name: 'Delete selected' }));
  await waitFor(() => expect(trash).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(api.listTeamProductCatalogs).toHaveBeenCalledTimes(readsBefore + 1));
  expect((screen.getByLabelText('Select first.mp4 catalog') as HTMLInputElement).checked).toBe(
    false
  );
  expect((screen.getByLabelText('Select second.mp4 catalog') as HTMLInputElement).checked).toBe(
    true
  );
  expect((screen.getByLabelText('Select third.mp4 catalog') as HTMLInputElement).checked).toBe(
    true
  );
});

// Click test of the beta, 2026-12-05: «Delete selected» was only in the «…» menu at the top of
// the window, away from the bar that names the selection and holds every other bulk action.
it('offers deleting the ticked catalogs in the bar that names the selection', async () => {
  const catalogs = [row('1', 'first.mp4'), row('2', 'second.mp4')];
  renderDialog(client(catalogs, stopped));
  await userEvent.click(await screen.findByLabelText('Select first.mp4 catalog'));
  const bar = screen.getByRole('group', { name: 'Selected catalogs' });
  await userEvent.click(within(bar).getByRole('button', { name: 'More actions' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  const confirmation = screen.getAllByRole('dialog').at(-1)!;
  expect(within(confirmation).getByRole('button', { name: 'Delete selected' })).toBeTruthy();
  expect(confirmation.textContent).toContain('1 selected catalog');
});

it('rediscovers an unfinished hosted catalog batch after reopening without unrelated file batches', async () => {
  const item = row('1', 'polo.mp4');
  const group = {
    id: '47000000-0000-4000-8000-000000000099',
    teamId: TEAM_ID,
    actorId: '47000000-0000-4000-8000-000000000001',
    items: [
      {
        materialId: item.catalogId,
        idempotencyKey: 'catalog-key',
        state: 'unknown' as const,
        errorCode: null
      }
    ]
  };
  hostedWorkspace.value = {
    groups: [],
    startUploadGroup: vi.fn(),
    retryUploadGroup: vi.fn(),
    cancelGroup: vi.fn(),
    bulkTrash: {
      groups: [
        group,
        { ...group, id: 'other-group', items: [{ ...group.items[0]!, materialId: 'other-file' }] }
      ],
      uncertain: true,
      historicalReceipts: new Map(),
      outOfTime: new Set(),
      start: vi.fn(),
      heldByUnfinished: vi.fn(() => []),
      retry: vi.fn(),
      refresh: vi.fn(),
      dismiss: vi.fn(),
      acknowledgeVisible: vi.fn(),
      owns: () => true,
      executing: new Set<string>(),
      names: new Map<string, string>(),
      claim: vi.fn(() => () => {}),
      claimed: new Set<string>()
    }
  };
  renderDialog(client([item], stopped));
  await screen.findByLabelText('polo.mp4 catalog');
  expect(screen.getByText('Move files to trash')).toBeTruthy();
  expect(screen.getAllByText('Move files to trash')).toHaveLength(1);
  // One panel, in the corner stack above the dialog, and the Files corner is told to leave it.
  expect(screen.getByText('Move files to trash').closest('.team-updater-dialog')).toBeNull();
  expect(screen.getByText('Move files to trash').closest('.team-process-stack')).toBeTruthy();
  // The panel commits before its passive ownership effect has to run.
  await waitFor(() =>
    expect(hostedWorkspace.value?.bulkTrash?.claim).toHaveBeenCalledWith([group.id])
  );
  expect(screen.getAllByText('Awaiting confirmation').length).toBeGreaterThan(0);
  expect(hostedWorkspace.value?.bulkTrash?.start).not.toHaveBeenCalled();
});

describe('the panel of a catalog delete in the manager', () => {
  const hosted = (state: 'confirmed' | 'failed') => {
    const item = row('1', 'polo.mp4');
    const group = {
      id: '47000000-0000-4000-8000-000000000098',
      teamId: TEAM_ID,
      actorId: '47000000-0000-4000-8000-000000000001',
      items: [{ materialId: item.catalogId, idempotencyKey: 'k', state, errorCode: null }]
    };
    hostedWorkspace.value = {
      groups: [],
      startUploadGroup: vi.fn(),
      retryUploadGroup: vi.fn(),
      cancelGroup: vi.fn(),
      bulkTrash: {
        groups: [group],
        uncertain: false,
        historicalReceipts: new Map(),
        start: vi.fn(),
        retry: vi.fn(),
        refresh: vi.fn(),
        dismiss: vi.fn(),
        acknowledgeVisible: vi.fn(),
        owns: () => true,
        executing: new Set<string>(),
        names: new Map<string, string>(),
        claim: vi.fn(() => () => {}),
        claimed: new Set<string>()
      }
    } as unknown as WorkspaceOperationsValue;
    return item;
  };
  it('a short clean delete shows a toast and no panel', async () => {
    renderDialog(client([hosted('confirmed')], stopped));
    expect(await screen.findByText('Deleted 1 item')).toBeTruthy();
    expect(screen.queryByText('Move files to trash')).toBeNull();
  });
  it('a failed one keeps the panel', async () => {
    renderDialog(client([hosted('failed')], stopped));
    expect(await screen.findByText('Move files to trash')).toBeTruthy();
    expect(screen.queryByText('Deleted 1 item')).toBeNull();
  });
});

it.each([
  { actor: 'new-actor', access: 'same-space-access' },
  { actor: null, access: 'changed-permissions' }
])(
  'clears manager state and suppresses a late command after private scope changes: %j',
  async ({ actor, access }) => {
    let finish!: (count: number) => void;
    const run = vi.fn(
      () =>
        new Promise<number>(resolve => {
          finish = resolve;
        })
    );
    const api = client([row('1', 'polo.mp4')], stopped, { runCatalogUpdateNow: run });
    const { onChanged } = renderDialog(api);
    const selected = await screen.findByLabelText('Select polo.mp4 catalog');
    await userEvent.click(selected);
    await userEvent.type(screen.getByRole('searchbox'), 'polo');
    await userEvent.click(screen.getByRole('button', { name: 'Update: polo.mp4 catalog' }));
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => {
      setPrivateCacheScope(actor, access);
    });
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveProperty('value', ''));
    expect(await screen.findByLabelText('Select polo.mp4 catalog')).toHaveProperty(
      'checked',
      false
    );
    await act(async () => {
      finish(1);
    });
    expect(onChanged).not.toHaveBeenCalled();
  }
);

it('keeps an unconfirmed command distinct from a new launch and explains its last known cause', async () => {
  const item = row('1', 'polo.mp4');
  let intent!: import('@video-compressor/shared').CatalogCommandRequest;
  const request = vi.fn(async (_team: string, _actor: string, value: typeof intent) => {
    intent = value;
    throw new TeamApiError('DRIVE_UNAVAILABLE', true);
  });
  const read = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockImplementation(async () => ({
      commandId: intent.commandId,
      kind: 'run',
      status: 'accepted',
      sourceAttemptId: null,
      requestedCount: 1,
      acceptedCount: 1,
      items: [
        {
          catalogId: item.catalogId,
          accepted: true,
          attemptId: '47000000-0000-4000-8000-000000000009',
          reason: 'accepted'
        }
      ]
    }));
  const api = client([item], stopped, {
    requestCatalogUpdateCommand: request,
    getCatalogUpdateCommand: read
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' }));
  const notice = await screen.findByText(
    /The result of the request for 1 catalogs is not confirmed/
  );
  expect(notice.textContent).toContain(item.name);
  const panel = notice.closest<HTMLElement>('[role="status"]')!;
  expect(within(panel).getByText(/Last observed problem:/)).toBeTruthy();
  expect(
    within(panel).getByRole('button', { name: 'Check status' }).getAttribute('aria-describedby')
  ).toBe(notice.id);
  await userEvent.click(within(panel).getByRole('button', { name: 'Check status' }));
  expect(await screen.findByText(/Previous request confirmed. Accepted updates: 1/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(api.runCatalogUpdateNow).not.toHaveBeenCalled();
});

it('ends initial loading on a failed read and retries only the registry read', async () => {
  const catalogs = [row('1', 'recoverable')];
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
    .mockResolvedValue(catalogs);
  const api = client(catalogs, stopped, { listTeamProductCatalogs: read });
  renderDialog(api);
  await screen.findByText('Could not load catalogs.');
  expect(screen.queryByText('Loading catalogs…')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByLabelText('recoverable catalog');
  expect(api.runCatalogUpdateNow).not.toHaveBeenCalled();
  expect(api.cancelCatalogUpdate).not.toHaveBeenCalled();
});

it('explains a quarantined current round separately from its unchanged historical failure', async () => {
  const item = row('1', 'quarantined', {
    lastUpdateError: 'CATALOG_ATTEMPT_STATE_INCONSISTENT',
    profile: {
      ...profileFor('23000000-0000-4000-8000-000000000001'),
      reconciliationRequired: true,
      lastResult: 'failed'
    }
  });
  const api = client([item], stopped, {
    listCatalogUpdateAttempts: vi.fn().mockResolvedValue([
      {
        attemptId: '47000000-0000-4000-8000-000000000091',
        catalogId: item.catalogId,
        trigger: 'schedule',
        startedAt: '2026-11-01T00:16:00Z',
        endedAt: '2026-11-01T00:24:00Z',
        stage: null,
        result: 'failed',
        failureCode: 'DRIVE_UNAVAILABLE',
        deliveryVerifiedAt: null
      }
    ])
  });
  renderDialog(api);
  await act(async () => {});
  expect(screen.getByLabelText('quarantined catalog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Unconfirmed: quarantined catalog/ }));
  await act(async () => {});
  // The window opens on the state word and the one sentence behind it.
  const current = screen.getAllByRole('dialog').at(-1)!;
  expect(current.textContent).toContain('This catalog needs a review of its previous update.');
  expect(screen.getByText(/Google Drive is not responding\. Try again shortly\./)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again now' }).hasAttribute('disabled')).toBe(true);
});

it('replaces a client with fresh manager state while an old Stop is pending', async () => {
  let finish!: (value: boolean) => void;
  const stop = vi.fn(
    () =>
      new Promise<boolean>(resolve => {
        finish = resolve;
      })
  );
  const active = row('1', 'polo.mp4', {
    updatePending: true,
    activeRoundAt: '2026-11-05T10:00:00Z',
    activeAttemptId: null
  });
  const first = client([active], running, { cancelCatalogUpdate: stop });
  const next = client([row('1', 'polo.mp4')], stopped);
  const onChanged = vi.fn();
  const surface = (api: DialogClient) => (
    <TeamProvider initialTeams={[owned]} realtime={false}>
      <ToastProvider>
        <CatalogUpdaterDialog
          teamId={TEAM_ID}
          client={api}
          onClose={vi.fn()}
          onChanged={onChanged}
        />
      </ToastProvider>
    </TeamProvider>
  );
  const view = render(surface(first));
  await userEvent.type(await screen.findByRole('searchbox'), 'polo');
  await userEvent.click(screen.getByLabelText('Select polo.mp4 catalog'));
  await userEvent.click(screen.getByRole('button', { name: 'Stop this update' }));
  expect(stop).toHaveBeenCalledTimes(1);
  view.rerender(surface(next));
  expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  expect(await screen.findByLabelText('Select polo.mp4 catalog')).toHaveProperty('checked', false);
  await act(async () => {
    finish(true);
  });
  expect(onChanged).not.toHaveBeenCalled();
  expect(await screen.findByRole('button', { name: 'Update: polo.mp4 catalog' })).toHaveProperty(
    'disabled',
    false
  );
  expect(next.cancelCatalogUpdate).not.toHaveBeenCalled();
});

it('does not report Stop delivery before a fresh authoritative read and visible feedback', async () => {
  const { analytics } = await import('../apps/web/src/analytics/service');
  const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
  const attemptId = '47000000-0000-4000-8000-000000000099';
  const active = {
    ...row('1', 'polo.mp4'),
    profile: profileFor(row('1', '').catalogId),
    updatePending: true,
    activeRoundAt: '2026-11-05T10:00:00Z',
    activeAttemptId: attemptId
  };
  let resolve!: (value: { rows: CatalogRegistryRow[]; invalidRowCount: number }) => void;
  let stopped = false;
  const read = vi.fn(() =>
    stopped
      ? new Promise<{ rows: CatalogRegistryRow[]; invalidRowCount: number }>(done => {
          resolve = done;
        })
      : Promise.resolve({ rows: [active], invalidRowCount: 0 })
  );
  const api = client([active], running, {
    listCatalogManagerSnapshot: read,
    cancelCatalogUpdate: vi.fn(async () => {
      stopped = true;
      return true;
    })
  });
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'Stop this update' }));
  await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
  const stopCalls = () =>
    track.mock.calls.filter(
      ([, p]) => (p && 'flow_step' in p ? p.flow_step : undefined) === 'catalog_manager_stop'
    );
  expect(
    stopCalls().some(
      ([, p]) =>
        (p && 'action_identifier' in p ? p.action_identifier : undefined) === 'stop_accepted'
    )
  ).toBe(true);
  expect(stopCalls().some(([event]) => event === 'operation_completed')).toBe(false);
  await act(async () => {
    resolve({
      rows: [{ ...active, updatePending: false, activeRoundAt: null, activeAttemptId: null }],
      invalidRowCount: 0
    });
  });
  // Our own accepted stop ended the round: a success, not a stale target (QA LOW-14).
  expect(await screen.findByText('Update stopped.')).toBeTruthy();
  expect(screen.queryByText('The observed update is no longer active.')).toBeNull();
  const completed = stopCalls().filter(([event]) => event === 'operation_completed');
  expect(completed).toHaveLength(1);
  expect(completed[0]?.[1]).toMatchObject({
    parent_flow_id: attemptId,
    production_completed: false
  });
  expect(api.cancelCatalogUpdate).toHaveBeenCalledTimes(1);
});

it('checks an uncertain Stop without repeating the RPC and compares round timestamps by instant', async () => {
  const { analytics } = await import('../apps/web/src/analytics/service');
  const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
  const active = row('1', 'polo.mp4', {
    updatePending: true,
    activeRoundAt: '2026-11-05T10:00:00Z',
    activeAttemptId: '47000000-0000-4000-8000-000000000099'
  });
  const api = client([active], running, {
    cancelCatalogUpdate: vi
      .fn()
      .mockRejectedValue(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
  });
  renderDialog(api);
  await screen.findByRole('button', { name: 'Stop this update' });
  vi.mocked(api.listTeamProductCatalogs).mockResolvedValue([
    { ...active, activeRoundAt: '2026-11-05T12:00:00+02:00' }
  ]);
  await userEvent.click(screen.getByRole('button', { name: 'Stop this update' }));
  expect(
    await screen.findByText('The stop result is not confirmed yet. Check the current status.')
  ).toBeTruthy();
  expect(screen.queryByText('The observed update is no longer active.')).toBeNull();
  expect(api.cancelCatalogUpdate).toHaveBeenCalledTimes(1);
  vi.mocked(api.listTeamProductCatalogs).mockResolvedValue([
    { ...active, updatePending: false, activeRoundAt: null, activeAttemptId: null }
  ]);
  await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
  expect(await screen.findByText('The observed update is no longer active.')).toBeTruthy();
  expect(api.cancelCatalogUpdate).toHaveBeenCalledTimes(1);
  const stop = track.mock.calls.filter(
    ([, p]) => (p && 'flow_step' in p ? p.flow_step : undefined) === 'catalog_manager_stop'
  );
  expect(
    stop.some(
      ([, p]) =>
        (p && 'action_identifier' in p ? p.action_identifier : undefined) === 'stop_reply_unknown'
    )
  ).toBe(true);
  expect(
    stop.some(
      ([, p]) =>
        (p && 'action_identifier' in p ? p.action_identifier : undefined) === 'stop_check_requested'
    )
  ).toBe(true);
  expect(stop.filter(([name]) => name === 'operation_completed')).toHaveLength(1);
});

it('does not keep the previous actor navigation guard before its effect cleanup', async () => {
  const { BEFORE_NAVIGATION_EVENT } = await import('../apps/web/src/lib/navigation');
  let finish!: (value: CatalogUpdateProfile) => void;
  const api = client([row('1', 'polo.mp4')], stopped, {
    patchCatalogUpdateProfile: vi.fn(
      () =>
        new Promise<CatalogUpdateProfile>(resolve => {
          finish = resolve;
        })
    )
  });
  const { onChanged } = renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  const own = new Event(BEFORE_NAVIGATION_EVENT, { cancelable: true });
  window.dispatchEvent(own);
  expect(own.defaultPrevented).toBe(true);
  act(() => {
    setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner');
    const other = new Event(BEFORE_NAVIGATION_EVENT, { cancelable: true });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });
  await act(async () => {
    finish({ ...profileFor(row('1', '').catalogId), version: 2, restitch: true });
  });
  expect(onChanged).not.toHaveBeenCalled();
});

it('guards an unconfirmed inline save when closing the manager', async () => {
  const api = client([row('1', 'polo.mp4')], stopped, {
    // The settings cannot be read back either: only then is the result unknown.
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValueOnce([profileFor(row('1', '').catalogId)])
      .mockRejectedValue(new TypeError('offline')),
    patchCatalogUpdateProfile: vi.fn().mockRejectedValue(new TypeError('reply lost'))
  });
  const { onClose } = renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Images · On: polo.mp4 catalog' })
  );
  await screen.findByText('Save result unknown. Check current settings before continuing.');
  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).not.toHaveBeenCalled();
  const prompt = screen.getByRole('dialog', { name: 'Result not confirmed' });
  expect(within(prompt).getByText(/Closing does not cancel it/)).toBeTruthy();
  await userEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
  expect(
    screen.getByText('Save result unknown. Check current settings before continuing.')
  ).toBeTruthy();
  expect(api.patchCatalogUpdateProfile).toHaveBeenCalledOnce();
});
it('guards an unconfirmed inline save during app navigation with the correct explanation', async () => {
  const { BEFORE_NAVIGATION_EVENT } = await import('../apps/web/src/lib/navigation');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const api = client([row('1', 'polo.mp4')], stopped, {
    // The settings cannot be read back either: only then is the result unknown.
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValueOnce([profileFor(row('1', '').catalogId)])
      .mockRejectedValue(new TypeError('offline')),
    patchCatalogUpdateProfile: vi.fn().mockRejectedValue(new TypeError('reply lost'))
  });
  renderDialog(api);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Images · On: polo.mp4 catalog' })
  );
  await screen.findByText('Save result unknown. Check current settings before continuing.');
  const navigation = new Event(BEFORE_NAVIGATION_EVENT, { cancelable: true });
  window.dispatchEvent(navigation);
  expect(navigation.defaultPrevented).toBe(true);
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Closing does not cancel it/));
  expect(api.patchCatalogUpdateProfile).toHaveBeenCalledOnce();
});

const menuWords = () => screen.getAllByRole('menuitem').map(item => item.textContent?.trim());

// 091: the row's «⋯» holds what the row does not — four groups, the same words everywhere.
it('offers the same menu to a Drive catalog, in four groups', async () => {
  renderDialog(
    client([row('1', 'polo.mp4')], stopped, {
      listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
    })
  );
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  expect(menuWords()).toEqual([
    'Copy address',
    'Open sheet',
    'History',
    'Catalog card',
    "This video's catalogs",
    'Rename',
    'Show in folder',
    'Delete'
  ]);
});

it('names the feed catalog’s file item «Download sheet» and never offers «Open»', async () => {
  const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
  rememberSpaceBackend(TEAM_ID, 'r2');
  try {
    renderDialog(
      client([row('1', 'polo.mp4')], stopped, {
        listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
      })
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
    expect(menuWords().join('|')).toContain('Download the sheet');
    expect(menuWords()).not.toContain('Open sheet');
    expect(menuWords()).not.toContain('Open');
    expect(menuWords()).not.toContain('Details');
    expect(menuWords()).not.toContain('Tags');
  } finally {
    rememberSpaceBackend(TEAM_ID, 'drive');
  }
});

it('shows «When to add the video» only while the video can still be put off', async () => {
  const waiting = row('1', 'polo.mp4', {
    videoPublication: { jobState: 'waiting', blockedReason: null } as never
  });
  renderDialog(client([waiting], stopped));
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  expect(menuWords()).toContain(en.catalogPublicationTitle);
  expect(
    screen.getByRole('menuitem', { name: en.catalogPublicationTitle }).getAttribute('aria-disabled')
  ).not.toBe('true');
});

it('puts the selection panel on the strip in order, with deleting behind «…»', async () => {
  renderDialog(client([row('1', 'first'), row('2', 'second')], stopped));
  await userEvent.click(await screen.findByLabelText('Select first catalog'));
  const bar = screen.getByRole('group', { name: 'Selected catalogs' });
  expect(
    within(bar)
      .getAllByRole('button')
      .map(button => button.getAttribute('aria-label') ?? button.textContent?.trim())
  ).toEqual(['Update', 'Schedule', 'Configure', 'More actions', 'Clear selection']);
  expect(within(bar).getByText('1 catalog selected')).toBeTruthy();
  // The strip is the one that held the undo: it is the same element.
  expect(bar.tagName).toBe('FOOTER');
});

it('selects everything shown from the column header, and shows a part as mixed', async () => {
  renderDialog(client([row('1', 'first'), row('2', 'second')], stopped));
  const all = await screen.findByRole('checkbox', { name: 'Select all shown' });
  await userEvent.click(screen.getByLabelText('Select first catalog'));
  expect((all as HTMLInputElement).indeterminate).toBe(true);
  await userEvent.click(all);
  expect((screen.getByLabelText('Select second catalog') as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole('button', { name: 'Select all shown' })).toBeNull();
});

it('lets Escape close the top layer first and the manager only when nothing is over it', async () => {
  const { onClose } = renderDialog(client([row('1', 'polo.mp4')], stopped));
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  expect(screen.getByRole('menu')).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  // A nested window: the card of the catalog.
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  expect(screen.getAllByRole('dialog').length).toBeGreaterThan(1);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
  expect(onClose).not.toHaveBeenCalled();
});

it('opens on the catalog named by the address and takes the parameter out of it', async () => {
  window.history.replaceState(
    null,
    '',
    `/team/${TEAM_ID}?updater=1&catalog=${row('2', '').catalogId}`
  );
  try {
    renderDialog(client([row('1', 'first'), row('2', 'second')], stopped));
    // The address opens the catalog's card over the manager.
    expect(await screen.findByRole('dialog', { name: 'second catalog' })).toBeTruthy();
    expect(window.location.search).toBe('?updater=1');
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('just opens when the address names a catalog nobody has', async () => {
  window.history.replaceState(null, '', `/team/${TEAM_ID}?updater=1&catalog=nobody`);
  try {
    renderDialog(client([row('1', 'first')], stopped));
    expect(await screen.findByLabelText('first catalog')).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe('?updater=1'));
    // Nobody's id: the manager only, no card.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('finds a catalog past the first page, raising the page to reach it', async () => {
  const many = Array.from({ length: 80 }, (_, index) =>
    row(String(index + 1), `video-${index + 1}`)
  );
  const wanted = many[many.length - 1]!;
  window.history.replaceState(null, '', `/team/${TEAM_ID}?updater=1&catalog=${wanted.catalogId}`);
  try {
    renderDialog(client(many, stopped));
    expect(await screen.findByRole('dialog', { name: wanted.name })).toBeTruthy();
    expect(document.querySelectorAll('tr[data-catalog-id]').length).toBeGreaterThan(60);
    expect(window.location.search).toBe('?updater=1');
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('waits for the fresh list when the cached one does not know the catalog', async () => {
  const known = row('1', 'first');
  const fresh = row('2', 'second');
  const api = client([known, fresh], stopped);
  registryOf(api).set(registryKey(TEAM_ID), {
    rows: [{ ...known, profile: profileFor(known.catalogId) }],
    invalidRowCount: 0
  } as never);
  window.history.replaceState(null, '', `/team/${TEAM_ID}?updater=1&catalog=${fresh.catalogId}`);
  try {
    renderDialog(api);
    expect(await screen.findByRole('dialog', { name: fresh.name })).toBeTruthy();
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('opens the details card from the menu item «Catalog card»', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Catalog card' }));
  const card = screen.getAllByRole('dialog').at(-1)!;
  expect(within(card).getByText('polo.mp4 catalog')).toBeTruthy();
  expect(screen.getAllByRole('dialog').length).toBeGreaterThan(1);
});

it('opens one card from the name, with named toggles and the sections in order, and Escape closes only it', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const card = screen.getAllByRole('dialog').at(-1)!;
  const headings = Array.from(card.querySelectorAll('h3')).map(heading => heading.textContent);
  expect(headings).toEqual(['Address', 'State', 'Updates', 'Content', 'File']);
  // The toggles carry their names beside them; no explaining paragraph and no second primary.
  expect(within(card).getByText('Replace video')).toBeTruthy();
  expect(card.querySelectorAll('.ui-button--solid.ui-color-primary').length).toBeLessThanOrEqual(1);
  expect(within(card).queryByRole('button', { name: 'Save' })).toBeNull();
  const count = screen.getAllByRole('dialog').length;
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.getAllByRole('dialog').length).toBe(count - 1));
  expect(screen.getByRole('button', { name: 'polo.mp4 catalog' })).toBeTruthy();
});
it('shows, in the card of a catalog that needs attention, the cause and the one repair', async () => {
  const item = row('1', 'polo.mp4', {
    lastUpdateError: 'NEEDS_REAUTH',
    driveConnection: { state: 'needs_reauth' }
  } as Partial<CatalogRegistryRow>);
  renderDialog(client([item], stopped));
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const card = screen.getAllByRole('dialog').at(-1)!;
  const state = card.querySelector('.catalog-state-line')!;
  expect(within(state as HTMLElement).getByText(en.catalogFixReconnectDrive)).toBeTruthy();
  expect(state.textContent).not.toContain('Next:');
});
describe('the card, as a window of its own (091, 2b review)', () => {
  const openCard = async (api: DialogClient, team?: TeamContextSnapshot) => {
    renderDialog(api, team);
    await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
    return screen.getAllByRole('dialog').at(-1)!;
  };
  it('a viewer sees the toggles off and sends nothing', async () => {
    const api = client([row('1', 'polo.mp4', { updateInterval: '1d' })], running);
    const card = await openCard(api, viewing);
    const toggles = card.querySelectorAll('[data-catalog-field]');
    expect(toggles.length).toBeGreaterThan(0);
    for (const toggle of toggles) await userEvent.click(toggle);
    expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  });
  it('a catalog that is updating keeps its toggles off', async () => {
    const api = client(
      [
        row('1', 'polo.mp4', {
          updatePending: true,
          profile: {
            ...profileFor(row('1', '').catalogId),
            restitch: true,
            restitchStatus: 'preparing'
          }
        })
      ],
      running
    );
    const card = await openCard(api);
    for (const toggle of card.querySelectorAll('[data-catalog-field]'))
      await userEvent.click(toggle);
    expect(api.patchCatalogUpdateProfile).not.toHaveBeenCalled();
  });
  it('the address of a catalog in a space on Soty storage is read-only, with a copy', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      const card = await openCard(client([row('1', 'polo.mp4')], stopped));
      const address = within(card).getByRole('textbox', { name: 'Address' }) as HTMLInputElement;
      expect(address.readOnly).toBe(true);
      expect(within(card).getByRole('button', { name: 'Copy address' })).toBeTruthy();
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });
  it('a draft of variations is asked about before Escape closes the card', async () => {
    vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
    try {
      const card = await openCard(client([row('1', 'polo.mp4')], stopped));
      fireEvent.change(within(card).getByRole('textbox', { name: 'Video variations' }), {
        target: { value: '3' }
      });
      await userEvent.keyboard('{Escape}');
      expect(await screen.findByRole('dialog', { name: 'Discard changes?' })).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('closing the history that was opened from the card leaves the focus in the card', async () => {
    const card = await openCard(
      client([row('1', 'polo.mp4')], stopped, {
        listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
      })
    );
    await userEvent.click(within(card).getByRole('button', { name: 'History' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
  });
});
describe('the toast of a delete in the manager (2b review)', () => {
  const group = (id: string, states: Array<'confirmed' | 'failed'>) => ({
    id,
    teamId: TEAM_ID,
    actorId: '47000000-0000-4000-8000-000000000001',
    items: states.map((state, index) => ({
      materialId: row(String(index + 1), '').catalogId,
      idempotencyKey: `k${index}`,
      state,
      errorCode: null
    }))
  });
  const host = (g: ReturnType<typeof group>) => {
    hostedWorkspace.value = {
      groups: [],
      startUploadGroup: vi.fn(),
      retryUploadGroup: vi.fn(),
      cancelGroup: vi.fn(),
      bulkTrash: {
        groups: [g],
        uncertain: false,
        historicalReceipts: new Map(),
        start: vi.fn(),
        retry: vi.fn(),
        refresh: vi.fn(),
        dismiss: vi.fn(),
        acknowledgeVisible: vi.fn(),
        owns: () => true,
        executing: new Set<string>(),
        names: new Map<string, string>(),
        claim: vi.fn(() => () => {}),
        claimed: new Set<string>()
      }
    } as unknown as WorkspaceOperationsValue;
  };
  it('is told once, also when the manager is opened again', async () => {
    host(group('47000000-0000-4000-8000-0000000000a1', ['confirmed']));
    const rows = [row('1', 'polo.mp4')];
    renderDialog(client(rows, stopped));
    expect(await screen.findAllByText('Deleted 1 item')).toHaveLength(1);
    cleanup();
    renderDialog(client(rows, stopped));
    await screen.findByLabelText('polo.mp4 catalog');
    expect(screen.queryByText('Deleted 1 item')).toBeNull();
  });
  it('a part that did not go through gives no success toast, and keeps the panel', async () => {
    host(group('47000000-0000-4000-8000-0000000000a2', ['confirmed', 'failed']));
    renderDialog(client([row('1', 'polo.mp4'), row('2', 'shirt.mp4')], stopped));
    expect(await screen.findByText('Move files to trash')).toBeTruthy();
    expect(screen.queryByText(/^Deleted \d+ items?$/u)).toBeNull();
  });
  it('after the panel would have shown (a long delete) there is no toast', async () => {
    const real = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(real);
    try {
      const g = group('47000000-0000-4000-8000-0000000000a3', ['confirmed']);
      (g.items[0] as { state: string }).state = 'unknown';
      host(g);
      renderDialog(client([row('1', 'polo.mp4')], stopped));
      await screen.findByText('Move files to trash');
      clock.mockReturnValue(real + 5000);
      (g.items[0] as { state: string }).state = 'confirmed';
      await userEvent.type(screen.getByRole('searchbox'), 'p');
      expect(screen.queryByText('Deleted 1 item')).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });
});

it('deletes from the card: the card closes, the row goes, the focus stays in the list', async () => {
  const { teamApi } = await import('../apps/web/src/api/team');
  const items = [row('1', 'polo.mp4'), row('2', 'shirt.mp4')];
  const trash = vi.spyOn(teamApi, 'trashMaterial').mockResolvedValue({
    operationId: 'trash-card',
    state: 'succeeded',
    materialId: items[0]!.catalogId,
    reused: false
  });
  // A Drive catalog goes to the trash at once (its undo is the toast); none is asked about R2.
  vi.spyOn(teamApi.catalogVideoR2, 'listSignals').mockResolvedValue([]);
  const api = client(items, stopped);
  renderDialog(api);
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const card = screen.getAllByRole('dialog').at(-1)!;
  vi.mocked(api.listTeamProductCatalogs).mockResolvedValue([items[1]!]);
  await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(trash).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByLabelText('polo.mp4 catalog')).toBeNull());
  expect(screen.queryByRole('dialog', { name: 'polo.mp4 catalog' })).toBeNull();
  await waitFor(() =>
    expect(screen.getAllByRole('dialog')[0]!.contains(document.activeElement)).toBe(true)
  );
});

it('creates a task from the card with the catalog’s own address in the manager', async () => {
  const created = vi.spyOn(teamApiForTests, 'createTask').mockResolvedValue({
    id: 'task-1'
  } as Awaited<ReturnType<typeof teamApiForTests.createTask>>);
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await userEvent.click(await screen.findByRole('button', { name: 'polo.mp4 catalog' }));
  const card = screen.getAllByRole('dialog').at(-1)!;
  await userEvent.click(within(card).getByRole('button', { name: 'Create task' }));
  await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  const input = created.mock.calls[0]![0];
  expect(input.title).toContain('polo.mp4 catalog');
  expect(input.note).toContain(`updater=1&catalog=${row('1', '').catalogId}`);
  created.mockRestore();
});
it('returns focus to the «⋯» button when Escape closes its menu', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  const more = await screen.findByRole('button', { name: /^Actions (for|on) polo/ });
  await userEvent.click(more);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(more));
});

it('keeps one live region in the tree, empty until there is an undo to announce', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  await screen.findByRole('button', { name: 'polo.mp4 catalog' });
  const regions = () =>
    Array.from(document.querySelectorAll('[role="status"]')).filter(
      element => element.closest('[role="dialog"]') && element.textContent === ''
    );
  expect(regions().length).toBeGreaterThan(0);
});

it('gives the focus back to the row’s «…» when the card opened from it is closed', async () => {
  renderDialog(client([row('1', 'polo.mp4')], stopped));
  const actions = await screen.findByRole('button', { name: /^Actions (for|on) polo/ });
  await userEvent.click(actions);
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Catalog card' }));
  const card = await screen.findByRole('dialog', { name: 'polo.mp4 catalog' });
  await userEvent.click(within(card).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(document.activeElement).toBe(actions));
});

it('opens a catalog’s card when the address changes under the open manager', async () => {
  const one = row('1', 'polo.mp4');
  renderDialog(client([one], stopped));
  await screen.findByLabelText('Select polo.mp4 catalog');
  const { navigateTo } = await import('../apps/web/src/lib/navigation');
  await act(async () => {
    await navigateTo(`/team/${TEAM_ID}?updater=1&catalog=${one.catalogId}`);
  });
  expect(await screen.findByRole('dialog', { name: 'polo.mp4 catalog' })).toBeTruthy();
  // The parameter is taken out of the address once it is read.
  expect(new URLSearchParams(window.location.search).has('catalog')).toBe(false);
});

it('offers «Change content» in the row menu and the selection panel of an R2 space, after «Configure»', async () => {
  const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
  rememberSpaceBackend(TEAM_ID, 'r2');
  try {
    renderDialog(
      client([row('1', 'polo.mp4'), row('2', 'kilo.mp4')], stopped, {
        listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
      })
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
    expect(menuWords()).toContain('Change content');
    expect(menuWords()).not.toContain('Edit table');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByLabelText('Select polo.mp4 catalog'));
    const bar = screen.getByRole('group', { name: 'Selected catalogs' });
    const words = within(bar)
      .getAllByRole('button')
      .map(button => button.textContent?.trim());
    expect(words.indexOf('Change content')).toBe(words.indexOf('Configure') + 1);
  } finally {
    rememberSpaceBackend(TEAM_ID, 'drive');
  }
});

it('has no «Change content» in a Drive space, nor for a viewer in an R2 space', async () => {
  renderDialog(
    client([row('1', 'polo.mp4')], stopped, {
      listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
    })
  );
  await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
  expect(menuWords()).not.toContain('Change content');
  cleanup();
  const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
  rememberSpaceBackend(TEAM_ID, 'r2');
  try {
    renderDialog(
      client([row('1', 'polo.mp4')], stopped, {
        listCatalogUpdateAttempts: vi.fn().mockResolvedValue([])
      }),
      viewing
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) polo/ }));
    expect(menuWords()).not.toContain('Change content');
  } finally {
    rememberSpaceBackend(TEAM_ID, 'drive');
  }
});

describe('the selection takes only what is shown', () => {
  const pick = async (...names: string[]) => {
    for (const name of names)
      await userEvent.click(await screen.findByLabelText(`Select ${name} catalog`));
  };
  const bar = () => screen.getByRole('group', { name: 'Selected catalogs' });

  it('updates the shown part, says how many are outside, and gives the selection back', async () => {
    const first = row('1', 'first');
    const api = client([first, row('2', 'second')], stopped);
    renderDialog(api);
    await pick('first', 'second');
    expect(within(bar()).getByText('2 catalogs selected')).toBeTruthy();
    await userEvent.type(screen.getByRole('searchbox'), 'first');
    await waitFor(() => expect(screen.queryByLabelText('Select second catalog')).toBeNull());
    expect(bar().textContent).toContain('1 catalog selected');
    expect(bar().textContent).toContain('1 selected outside this filter');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Update' }));
    await waitFor(() =>
      expect(api.runCatalogUpdateNow).toHaveBeenCalledWith(TEAM_ID, [first.catalogId])
    );
    await userEvent.clear(screen.getByRole('searchbox'));
    // Nobody unticked the hidden one, so it is still ticked.
    expect(await screen.findByLabelText('Select second catalog')).toHaveProperty('checked', true);
  });

  it('deletes only what is shown', async () => {
    renderDialog(client([row('1', 'first'), row('2', 'second')], stopped));
    await pick('first', 'second');
    await userEvent.type(screen.getByRole('searchbox'), 'first');
    await waitFor(() => expect(screen.queryByLabelText('Select second catalog')).toBeNull());
    await userEvent.click(within(bar()).getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getAllByRole('dialog').at(-1)!.textContent).toContain('1 selected catalog');
  });
});

it('keeps the way back from a bulk save after its window is closed', async () => {
  const item = row('1', 'first');
  let stored: CatalogUpdateProfile = profileFor(item.catalogId);
  renderDialog(
    client([item], stopped, {
      listCatalogUpdateProfiles: vi.fn(async () => [stored]),
      patchCatalogUpdateProfile: vi.fn(async (_team, _id, version, patch) => {
        if (version !== stored.version) throw new TeamApiError('STALE_RESULT', false);
        stored = { ...stored, ...patch, version: version + 1 };
        return stored;
      })
    })
  );
  await userEvent.click(await screen.findByLabelText('Select first catalog'));
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Selected catalogs' })).getByRole('button', {
      name: 'Configure'
    })
  );
  const bulk = screen.getByRole('dialog', { name: 'Edit 1 catalog' });
  await userEvent.click(
    within(within(bulk).getByRole('radiogroup', { name: 'Images' })).getByRole('radio', {
      name: 'Turn off'
    })
  );
  await userEvent.click(within(bulk).getByRole('button', { name: /^Save for/ }));
  await waitFor(() => expect(stored.refreshImages).toBe(false));
  // The window may close by itself after a full success; if it is still here, it is closed.
  const close = within(bulk).queryByRole('button', { name: 'Close' });
  if (close && bulk.isConnected) await userEvent.click(close);
  const strip = await screen.findByRole('group', { name: 'Undo saved changes' });
  expect(strip.textContent).toContain('Saved 1 catalogs');
  await userEvent.click(within(strip).getByRole('button', { name: 'Undo saved changes' }));
  await waitFor(() => expect(stored).toMatchObject({ refreshImages: true, version: 3 }));
  expect(await within(strip).findByText('Settings restored: 1')).toBeTruthy();
  await userEvent.click(within(strip).getByRole('button', { name: 'Hide' }));
  expect(screen.queryByRole('group', { name: 'Undo saved changes' })).toBeNull();
}, 20_000);

it('takes a second quick press on a row instead of opening the card, and saves both', async () => {
  const item = row('1', 'polo.mp4');
  let stored: CatalogUpdateProfile = profileFor(item.catalogId);
  const finish: Array<() => void> = [];
  const patch = vi.fn((_team: string, _id: string, version: number, change: object) => {
    stored = { ...stored, ...change, version: version + 1 };
    const saved = stored;
    return new Promise<CatalogUpdateProfile>(resolve => finish.push(() => resolve(saved)));
  });
  renderDialog(client([item], stopped, { patchCatalogUpdateProfile: patch as never }));
  const tableRow = (await screen.findByLabelText('polo.mp4 catalog')).closest('tr')!;
  const field = (name: string) =>
    tableRow.querySelector<HTMLElement>(`[data-catalog-field="${name}"]`)!;
  await userEvent.click(field('restitch'));
  await userEvent.click(field('refreshTexts'));
  expect(patch).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  await act(async () => finish[0]!());
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  await act(async () => finish[1]!());
  expect(stored).toMatchObject({ restitch: true, refreshTexts: false, version: 3 });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

it('says «Not saved · Retry» on the row for a change that never arrived', async () => {
  const item = row('1', 'polo.mp4');
  const patch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({ ...profileFor(item.catalogId), restitch: true, version: 2 });
  renderDialog(client([item], stopped, { patchCatalogUpdateProfile: patch }));
  await userEvent.click(
    await screen.findByRole('button', { name: 'Replace video · Off: polo.mp4 catalog' })
  );
  const problem = await screen.findByText('Not saved');
  await userEvent.click(within(problem).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(patch.mock.calls.map(call => call[2])).toEqual([1, 1]);
  await waitFor(() => expect(screen.queryByText('Not saved')).toBeNull());
});

describe('a signal about the members of the space', () => {
  const signal = (...domains: string[]) =>
    act(async () => {
      await realtime.refetch!(domains as never[]);
    });
  /** The settings of both catalogs, open, with «Images · Turn off» chosen. */
  async function openBulk() {
    await userEvent.click(await screen.findByLabelText('Select first catalog'));
    await userEvent.click(screen.getByLabelText('Select second catalog'));
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Selected catalogs' })).getByRole('button', {
        name: 'Configure'
      })
    );
    const bulk = screen.getByRole('dialog', { name: 'Edit 2 catalogs' });
    const images = within(bulk).getByRole('radiogroup', { name: 'Images' });
    await userEvent.click(within(images).getByRole('radio', { name: 'Turn off' }));
    return { bulk, images };
  }

  it('leaves an open bulk change, its selection and the save on its way alone', async () => {
    const rows = [row('1', 'first'), row('2', 'second')];
    const stored = new Map<string, CatalogUpdateProfile>(
      rows.map(item => [item.catalogId, profileFor(item.catalogId)])
    );
    const finish: Array<() => void> = [];
    const patch = vi.fn(
      (_team: string, id: string, version: number, change: object) =>
        new Promise<CatalogUpdateProfile>(resolve =>
          finish.push(() => {
            const next = { ...stored.get(id)!, ...change, version: version + 1 };
            stored.set(id, next);
            resolve(next);
          })
        )
    );
    renderDialog(
      client(rows, stopped, {
        listCatalogUpdateProfiles: vi.fn(async () => [...stored.values()]),
        patchCatalogUpdateProfile: patch as never
      })
    );
    const { bulk, images } = await openBulk();
    await signal('membership');
    expect(bulk.isConnected).toBe(true);
    expect(within(images).getByRole('radio', { name: 'Turn off', checked: true })).toBeTruthy();
    await userEvent.click(within(bulk).getByRole('button', { name: /^Save for/ }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    await signal('membership');
    await act(async () => finish.forEach(done => done()));
    expect(await within(bulk).findByText('Saved 2 catalogs')).toBeTruthy();
    expect([...stored.values()].map(item => item.refreshImages)).toEqual([false, false]);
    expect(patch).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Select first catalog')).toHaveProperty('checked', true);
    expect(screen.getByLabelText('Select second catalog')).toHaveProperty('checked', true);
  }, 20_000);

  it('keeps the window and what was chosen when rights narrow, and only stops the save', async () => {
    const teams = { listTeams: vi.fn().mockResolvedValue([owned]) };
    const patch = vi.fn();
    render(
      <TeamProvider initialTeams={[owned]} client={teams as never} realtime={false}>
        <ToastProvider>
          <CatalogUpdaterDialog
            teamId={TEAM_ID}
            client={client([row('1', 'first'), row('2', 'second')], stopped, {
              patchCatalogUpdateProfile: patch
            })}
            onClose={vi.fn()}
            onChanged={vi.fn()}
            onReveal={vi.fn()}
          />
        </ToastProvider>
      </TeamProvider>
    );
    const { bulk, images } = await openBulk();
    const save = within(bulk).getByRole('button', { name: /^Save for/ });
    expect(save).toHaveProperty('disabled', false);
    teams.listTeams.mockResolvedValue([viewing]);
    await signal('membership', 'teams');
    await waitFor(() => expect(save).toHaveProperty('disabled', true));
    expect(bulk.isConnected).toBe(true);
    expect(within(images).getByRole('radio', { name: 'Turn off', checked: true })).toBeTruthy();
    expect(patch).not.toHaveBeenCalled();
  }, 20_000);
});
