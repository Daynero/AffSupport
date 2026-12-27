// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { LaunchSpace } from '../apps/web/src/team/launches/LaunchSpace';
import { translate } from '../apps/web/src/i18n';
import { teamApi } from '../apps/web/src/api/team';
import { emptyTeamRouteQuery } from '../apps/web/src/team/routes';
import { quickRangeValue } from '../apps/web/src/team/tasks/useTasks';
import { LaunchAccountSelector } from '../apps/web/src/team/launches/LaunchAccountSelector';
import { launchConfig, launchSources } from './fixtures/launches';
import {
  launchPreview,
  type LaunchDetail,
  type LaunchDraft
} from '../packages/shared/src/team/launches';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope.js';
import { batchReceipt, batchUuid } from './fixtures/launch-batches.js';
import { launchAction } from '../apps/web/src/team/launches/analytics';
const TEAM = '79999999-0000-4000-8000-000000000001';
const LAUNCH = '79999999-0000-4000-8000-000000000002';
const OFFER_B = '79999999-0000-4000-8000-0000000000b2';
const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
function mockClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}
const seams = vi.hoisted(() => ({
  assistantRun: null as
    null | ((rows: Array<{ launchId: string; version: string }>, key: string) => Promise<void>),
  batchRead: vi.fn(),
  batchSubmit: vi.fn(),
  batchList: vi.fn(),
  batchCancel: vi.fn(),
  actor: 'actor-a',
  revision: 0,
  accountsRevision: 0,
  accountsRead: vi.fn(),
  /** The editor's stand-in shows the real account picker. */
  picksAccount: false,
  view: true,
  edit: false,
  manage: false,
  delete: false,
  assignment: vi.fn(),
  setAssignment: vi.fn(),
  archiveWarning: vi.fn(),
  archive: vi.fn(),
  copy: vi.fn(),
  defaults: vi.fn(),
  setDefaults: vi.fn(),
  realGeneration: false,
  editorMounts: 0,
  detail: vi.fn(),
  history: vi.fn(),
  keepDraft: vi.fn(async () => undefined),
  draftSnapshots: vi.fn(async (): Promise<unknown[]> => []),
  save: vi.fn(),
  saveWorkingCopy: vi.fn(),
  draftOtherWriters: vi.fn(),
  generate: vi.fn(),
  originalVideo: vi.fn(),
  selection: vi.fn(),
  refreshSources: vi.fn(),
  upload: vi.fn(),
  list: vi.fn(),
  metadata: vi.fn(),
  members: [] as Array<{ userId: string; displayName: string }>,
  accounts: [] as unknown[],
  offers: [] as unknown[],
  buyers: [] as unknown[]
}));
vi.mock('../apps/web/src/team/assistant/bridge.js', async original => ({
  ...(await original<typeof import('../apps/web/src/team/assistant/bridge.js')>()),
  registerLaunchRunner: (_team: string, run: NonNullable<typeof seams.assistantRun>) => {
    seams.assistantRun = run;
    return () => undefined;
  }
}));
vi.mock('../apps/web/src/api/launch-batches.js', async original => ({
  ...(await original<typeof import('../apps/web/src/api/launch-batches.js')>()),
  launchBatchApi: {
    read: seams.batchRead,
    submit: seams.batchSubmit,
    list: seams.batchList,
    cancel: seams.batchCancel
  }
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: seams.actor } })
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  // 057 T119: the session asks whether the space is an R2 one (a Drive space here).
  useOptionalTeam: () => null,
  useTeam: () => ({
    revision: seams.revision,
    accountsRevision: seams.accountsRevision,
    can: (permission: string) =>
      permission === 'view'
        ? seams.view
        : permission === 'edit'
          ? seams.edit
          : permission === 'manage_metadata'
            ? seams.manage
            : permission === 'delete'
              ? seams.delete
              : false
  })
}));
vi.mock('../apps/web/src/api/team', () => ({
  launchApi: {
    nameTemplates: async () => null,
    assignees: async () => seams.members,
    accounts: async () => {
      await seams.accountsRead();
      return (seams.accounts as Array<{ agents: Array<Record<string, unknown>> }>).map(account => ({
        ...account,
        agents: account.agents.map(agent => ({ runs: [], labels: [], ...agent }))
      }));
    },
    dictionaries: async () => ({ offers: seams.offers, buyers: seams.buyers }),
    defaults: seams.defaults,
    setDefaults: seams.setDefaults,
    list: seams.list,
    metadata: seams.metadata,
    detail: seams.detail,
    history: seams.history,
    keepDraft: seams.keepDraft,
    draftSnapshots: seams.draftSnapshots,
    save: seams.save,
    saveWorkingCopy: seams.saveWorkingCopy,
    draftOtherWriters: seams.draftOtherWriters,
    generate: seams.generate,
    archiveWarning: seams.archiveWarning,
    archive: seams.archive,
    copy: seams.copy,
    selection: seams.selection,
    refreshSources: seams.refreshSources
  },
  teamApi: {
    ensureTaskDropFolder: async () => ({ materialId: 'drops' }),
    listMembers: vi.fn(async () => seams.members),
    listAssignees: vi.fn(async () => seams.members),
    createTask: vi.fn(),
    listWorkTasks: vi.fn(async () => []),
    searchCatalog: vi.fn(async () => ({ items: [] }))
  },
  TeamApiError: class extends Error {
    constructor(
      public code: string,
      public retryable: boolean
    ) {
      super(code);
    }
  }
}));
vi.mock('../apps/web/src/team/catalog/material-actions-client', async original => ({
  ...(await original<typeof import('../apps/web/src/team/catalog/material-actions-client')>()),
  uploadTeamFile: seams.upload
}));
vi.mock('../apps/web/src/api/team-launch-assignments', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../apps/web/src/api/team-launch-assignments')>();
  return {
    ...actual,
    launchAssignmentsApi: {
      read: seams.assignment,
      set: seams.setAssignment,
      readMutation: vi.fn()
    }
  };
});
vi.mock('../apps/web/src/team/launches/useLaunchGeneration', async () => {
  const actual = await vi.importActual<
    typeof import('../apps/web/src/team/launches/useLaunchGeneration')
  >('../apps/web/src/team/launches/useLaunchGeneration');
  return {
    useLaunchGeneration: (...args: Parameters<typeof actual.useLaunchGeneration>) =>
      seams.realGeneration
        ? actual.useLaunchGeneration(...args)
        : { busy: false, hasUnresolvedRequest: false }
  };
});
vi.mock('../apps/web/src/team/launches/LaunchEditor', () => ({
  LaunchEditor: ({
    accounts,
    config,
    onChange,
    disabled,
    accountAssignment,
    sourceNotice,
    keptFields,
    creativeUploads
  }: {
    accounts: React.ComponentProps<typeof LaunchAccountSelector>['accounts'];
    creativeUploads?: {
      transferring: boolean;
      start: (files: Array<{ file: File; kind: 'video' }>) => void;
    };
    keptFields?: ReadonlySet<string>;
    accountAssignment?: React.ReactNode;
    sourceNotice?: React.ReactNode;
    config: {
      agentRowId?: string;
      originalUrl: string;
      age: number;
      launchDate: string;
      maxBudget: number;
      notes?: Array<{ id: string; title: string; text: string }>;
      catalog?: { finalDurationMode?: string; finalDurationRangeSeconds?: number[] };
    };
    onChange: (patch: {
      age?: number;
      originalUrl?: string;
      offerId?: string;
      notes?: Array<{ id: string; title: string; text: string }>;
    }) => void;
    disabled: boolean;
  }) => {
    React.useEffect(() => {
      seams.editorMounts++;
    }, []);
    return (
      <div>
        {seams.picksAccount && (
          <LaunchAccountSelector
            id="account"
            value={config.agentRowId ?? ''}
            accounts={accounts}
            disabled={disabled}
            onChange={() => undefined}
          />
        )}
        {accountAssignment}
        {sourceNotice}
        {config.originalUrl}
        <span>Age: {config.age}</span>
        {keptFields?.has('age') && <span>Age kept over another person</span>}
        <span>Date: {config.launchDate}</span>
        <span>Max budget: {config.maxBudget}</span>
        <span>
          Stitch duration: {config.catalog?.finalDurationMode}{' '}
          {config.catalog?.finalDurationRangeSeconds?.join('-')}
        </span>
        <span>Notes: {(config.notes ?? []).map(note => note.text).join('|')}</span>
        <button
          disabled={disabled}
          onClick={() =>
            onChange({
              notes: [
                ...(config.notes ?? []),
                {
                  id: '79999999-0000-4000-8000-0000000000e1',
                  title: 'Pixel',
                  text: 'SYNTHETIC_NOTE'
                }
              ]
            })
          }
        >
          Add note
        </button>
        <button
          onClick={() =>
            creativeUploads?.start([{ file: new File(['v'], 'new.mp4'), kind: 'video' }])
          }
        >
          Drop creative
        </button>
        {creativeUploads?.transferring && <span>Creative on its way</span>}
        <button disabled={disabled} onClick={() => onChange({ age: 50 })}>
          Age 50
        </button>
        <button disabled={disabled} onClick={() => onChange({ offerId: OFFER_B })}>
          Choose Offer B
        </button>
        <button
          disabled={disabled}
          onClick={() =>
            onChange({ originalUrl: 'https://example.invalid/?capi=SYNTHETIC_CANCEL_URL' })
          }
        >
          Synthetic URL
        </button>
      </div>
    );
  }
}));
vi.mock('../apps/web/src/team/launches/LaunchGenerationProgress', () => ({
  LaunchGenerationProgress: ({
    generation,
    onOpenRestitchSettings,
    onUseOriginalVideo,
    retryActions
  }: {
    onUseOriginalVideo?: () => void;
    generation: { errorCode?: string } | null;
    onOpenRestitchSettings: () => void;
    retryActions?: React.ReactNode;
  }) => (
    <section aria-label="Generation progress">
      {generation?.errorCode === 'RESTITCH_POOL_EMPTY' && (
        <button onClick={onOpenRestitchSettings}>Choose re-stitching images</button>
      )}
      {onUseOriginalVideo && <button onClick={onUseOriginalVideo}>Original instead</button>}
      {retryActions}
    </section>
  )
}));
vi.mock('../apps/web/src/team/launches/originalVideo', () => ({
  prepareOriginalVideo: seams.originalVideo
}));
vi.mock('../apps/web/src/team/launches/analytics', () => ({
  launchIntent: vi.fn(),
  launchBatchLoading: vi.fn(),
  launchBatchAdmission: vi.fn(),
  launchMutation: (_correlation: unknown, _action: unknown, execute: () => Promise<unknown>) =>
    execute(),
  launchAction: vi.fn(),
  launchLocalStage: vi.fn(),
  launchObservedGeneration: vi.fn(),
  launchVisible: vi.fn()
}));
seams.defaults.mockResolvedValue(null);
seams.list.mockResolvedValue({ items: [], nextCursor: null });
const query = { ...emptyTeamRouteQuery(), launchId: LAUNCH, launchTab: 'settings' as const };
function detail(secret: string) {
  return {
    id: LAUNCH,
    version: '1',
    draft: launchConfig({ originalUrl: secret }),
    expectedSourceSnapshot: null,
    assigneeId: null,
    workStatus: 'todo',
    activeRevision: null,
    generation: null
  };
}
function clickLaunchClose() {
  const close = document.querySelector<HTMLButtonElement>('.launch-detail-close');
  if (!close) throw new Error('Launch close button is missing');
  fireEvent.click(close);
}
function resetSeams() {
  localStorage.clear();
  seams.assignment.mockReset().mockImplementation(async (_team: string, launchId: string) => ({
    launchId,
    version: '0',
    state: 'assigned',
    agentRowId: launchConfig().agentRowId,
    sourceAgentRowId: launchConfig().agentRowId
  }));
  seams.setAssignment.mockReset();
  seams.actor = 'actor-a';
  setPrivateCacheScope(seams.actor, 'team');
  seams.batchRead.mockReset().mockResolvedValue(null);
  seams.batchSubmit.mockReset().mockImplementation(async command => batchReceipt(command));
  seams.batchList.mockReset().mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
  seams.batchCancel.mockReset();
  seams.revision = 0;
  seams.accountsRevision = 0;
  seams.picksAccount = false;
  seams.accountsRead.mockReset().mockResolvedValue(undefined);
  seams.view = true;
  seams.edit = false;
  seams.manage = false;
  seams.delete = false;
  seams.archiveWarning.mockReset();
  seams.archive.mockReset();
  seams.copy.mockReset();
  seams.defaults.mockReset().mockResolvedValue(null);
  seams.setDefaults.mockReset();
  seams.realGeneration = false;
  seams.editorMounts = 0;
  seams.accounts = [];
  seams.offers = [];
  seams.buyers = [];
  seams.members = [];
  vi.clearAllMocks();
  seams.detail.mockReset();
  seams.history.mockReset();
  seams.save.mockReset();
  seams.upload.mockReset();
  seams.saveWorkingCopy.mockReset().mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.draftOtherWriters.mockReset().mockResolvedValue(null);
  seams.generate.mockReset();
  seams.selection.mockReset().mockResolvedValue(null);
  seams.list.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  seams.metadata.mockReset();
}
// The editor is a lazy chunk. Import it once up front, so that no test spends
// its one-second wait on a cold module transform.
beforeAll(async () => {
  await import('../apps/web/src/team/launches/LaunchSession');
}, 120_000);
/** A form shows its values before its buttons are ready; a press on a disabled one is lost. */
const pressWhenReady = async (name: string) => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
};
beforeEach(resetSeams);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (originalClipboardDescriptor)
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  resetSeams();
});
it('orders launch date shortcuts after the calendar and filters the server list by local day', async () => {
  render(<LaunchSpace teamId={TEAM} query={{ ...emptyTeamRouteQuery(), launchId: null }} />);
  const calendar = await screen.findByRole('button', { name: 'Open calendar' });
  expect(screen.queryByRole('group', { name: 'Status' })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: 'To do' })).toBeNull();
  const yesterday = screen.getByRole('button', { name: 'Yesterday' });
  const today = screen.getByRole('button', { name: 'Today' });
  const tomorrow = screen.getByRole('button', { name: 'Tomorrow' });
  expect(today.compareDocumentPosition(tomorrow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    calendar.compareDocumentPosition(yesterday) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  expect(yesterday.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fireEvent.click(tomorrow);
  const next = new Date();
  next.setDate(next.getDate() + 1);
  const future = quickRangeValue('today', next);
  if (future.kind !== 'range') throw new Error('Tomorrow must resolve to a date range');
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, {
      sort: 'created',
      search: '',
      from: future.from,
      to: future.to
    })
  );
  expect(tomorrow.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(tomorrow);
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, { sort: 'created', search: '' })
  );
  fireEvent.click(today);
  const expected = quickRangeValue('today', new Date());
  if (expected.kind !== 'range') throw new Error('Today must resolve to a date range');
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, {
      sort: 'created',
      search: '',
      from: expected.from,
      to: expected.to
    })
  );
  fireEvent.click(today);
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, { sort: 'created', search: '' })
  );
  fireEvent.click(yesterday);
  const prior = quickRangeValue('yesterday', new Date());
  if (prior.kind !== 'range') throw new Error('Yesterday must resolve to a date range');
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, {
      sort: 'created',
      search: '',
      from: prior.from,
      to: prior.to
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear date filter' }));
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, { sort: 'created', search: '' })
  );
  // The first render of the file, through seven round trips: over 5 s on a loaded machine.
}, 30_000);
it('closes a clean new draft without an unsaved-change prompt', async () => {
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  seams.edit = true;
  const path = buildTeamRoute({
    spaceId: TEAM,
    section: 'launches',
    query: { ...query, launchId: 'new', launchTab: 'settings' }
  });
  window.history.replaceState({}, '', path);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  try {
    render(
      <LaunchSpace teamId={TEAM} query={{ ...query, launchId: 'new', launchTab: 'settings' }} />
    );
    await screen.findByRole('dialog', { name: 'Launches' });
    expect(document.querySelector('.team-panel.team-launch-space')).toBeTruthy();
    expect(document.querySelector('.ui-overlay .team-launch-modal')).toBeTruthy();
    await screen.findByRole('button', { name: 'Close' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(window.location.search).not.toContain('launch=new');
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    confirm.mockRestore();
    window.history.replaceState({}, '', '/');
  }
});
it('a new full launch starts from the stitch duration chosen earlier, in a space without saved defaults', async () => {
  // 1.8.2 (next click test): the choice reached the quick catalogs but not a new full launch,
  // because the form only took the remembered value when the space had a defaults profile.
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  const { catalogDurationPreferenceKey } =
    await import('../apps/web/src/team/product-catalog/duration-preference');
  seams.edit = true;
  const key = catalogDurationPreferenceKey(seams.actor, TEAM)!;
  localStorage.setItem(
    key,
    JSON.stringify({
      finalDurationMode: 'random-centered',
      customFinalDurationSeconds: 2400,
      finalDurationRangeSeconds: [1800, 3000]
    })
  );
  const newQuery = { ...query, launchId: 'new', launchTab: 'settings' as const };
  window.history.replaceState(
    {},
    '',
    buildTeamRoute({ spaceId: TEAM, section: 'launches', query: newQuery })
  );
  try {
    render(<LaunchSpace teamId={TEAM} query={newQuery} />);
    // The built-in value is the automatic 30-40; the chosen 30-50 must be what the form holds.
    expect(await screen.findByText('Stitch duration: random-centered 1800-3000')).toBeTruthy();
  } finally {
    localStorage.removeItem(key);
    window.history.replaceState({}, '', '/');
  }
  // A full launch form renders through several round trips: over 5 s on a loaded machine.
}, 30_000);
it('saves an edited new draft when clicking outside the dialog', async () => {
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  seams.edit = true;
  const newQuery = { ...query, launchId: 'new', launchTab: 'settings' as const };
  const path = buildTeamRoute({ spaceId: TEAM, section: 'launches', query: newQuery });
  window.history.replaceState({}, '', path);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.detail.mockResolvedValue(detail('https://example.invalid/?capi=SYNTHETIC_CANCEL_URL'));
  try {
    const view = render(<LaunchSpace teamId={TEAM} query={newQuery} />);
    await screen.findByRole('button', { name: 'Synthetic URL' });
    fireEvent.click(screen.getByRole('button', { name: 'Synthetic URL' }));
    expect(screen.getByText('https://example.invalid/?capi=SYNTHETIC_CANCEL_URL')).toBeTruthy();
    const overlay = document.querySelector('.ui-overlay');
    if (!overlay) throw new Error('Launch dialog overlay is missing');
    fireEvent.mouseDown(overlay);
    await waitFor(() => expect(window.location.search).not.toContain('launch=new'));
    expect(seams.save).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    view.unmount();
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('SYNTHETIC_CANCEL_URL');
    expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain('SYNTHETIC_CANCEL_URL');
  } finally {
    confirm.mockRestore();
    window.history.replaceState({}, '', '/');
  }
});
it('starts retention warnings unchecked and does not persist suppression when canceled', async () => {
  seams.delete = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_RETENTION_URL'));
  seams.archiveWarning.mockResolvedValue({
    hasCatalog: true,
    hasRestitch: true,
    suppressed: false
  });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_RETENTION_URL');
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await screen.findByText('The catalog and restitched video will remain in the workspace.');
  const checkbox = screen.getByRole('checkbox', { name: 'Do not show again' }) as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  fireEvent.click(checkbox);
  const cancel = screen.getAllByRole('button', { name: 'Cancel' });
  fireEvent.click(cancel[cancel.length - 1]);
  expect(seams.archive).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await screen.findByText('The catalog and restitched video will remain in the workspace.');
  expect(
    (screen.getByRole('checkbox', { name: 'Do not show again' }) as HTMLInputElement).checked
  ).toBe(false);
});
it('retries a failed deletion with the same request and chosen retention preference', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.delete = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_ARCHIVE_URL'));
  seams.archiveWarning.mockResolvedValue({
    hasCatalog: true,
    hasRestitch: false,
    suppressed: false
  });
  seams.archive
    .mockRejectedValueOnce(new TeamApiError('DRIVE_UNAVAILABLE', true))
    .mockResolvedValueOnce(undefined);
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_ARCHIVE_URL');
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await screen.findByText('The catalog will remain in the workspace.');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Do not show again' }));
  const buttons = screen.getAllByRole('button', { name: 'Delete launch' });
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      (screen.getAllByRole('button', { name: 'Delete launch' })[0] as HTMLButtonElement).disabled
    ).toBe(false)
  );
  const first = [...seams.archive.mock.calls[0]];
  expect(first[4]).toBe(true);
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete launch' })[0]);
  await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(2));
  expect(seams.archive.mock.calls[1]).toEqual(first);
  expect(seams.archiveWarning).toHaveBeenCalledTimes(1);
});
it('locks copy and deletion while an authoritative generation is active', async () => {
  seams.edit = true;
  seams.delete = true;
  seams.detail.mockResolvedValue({
    ...detail('SYNTHETIC_ACTIVE_URL'),
    generation: { id: 'active-generation', state: 'running', stage: 'catalog_creating' }
  });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_ACTIVE_URL');
  expect((screen.getByRole('button', { name: 'Copy launch' }) as HTMLButtonElement).disabled).toBe(
    true
  );
  expect(
    (screen.getByRole('button', { name: 'Delete launch' }) as HTMLButtonElement).disabled
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  expect(seams.archiveWarning).not.toHaveBeenCalled();
  expect(seams.archive).not.toHaveBeenCalled();
});
it.each(['running', 'cancel_requested'])(
  'closes the viewer of a %s launch without changing its work',
  async state => {
    const { buildTeamRoute } = await import('../apps/web/src/team/routes');
    seams.edit = true;
    seams.detail.mockResolvedValue({
      ...detail('SYNTHETIC_BACKGROUND_VIEW'),
      generation: { id: 'active-generation', state, stage: 'catalog_creating' }
    });
    window.history.replaceState(
      {},
      '',
      buildTeamRoute({ spaceId: TEAM, section: 'launches', query })
    );
    try {
      render(<LaunchSpace teamId={TEAM} query={query} />);
      await screen.findByText('SYNTHETIC_BACKGROUND_VIEW');
      const close = document.querySelector<HTMLButtonElement>('.launch-detail-close');
      expect(close).toHaveProperty('disabled', false);
      clickLaunchClose();
      expect(window.location.search).not.toContain('launch=');
      expect(seams.save).not.toHaveBeenCalled();
      expect(seams.archive).not.toHaveBeenCalled();
      expect(seams.generate).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  }
);
it('opens a copied Launch in settings without starting generation', async () => {
  seams.edit = true;
  seams.selection.mockResolvedValue(null);
  const copiedId = '79999999-0000-4000-8000-000000000003';
  seams.copy.mockResolvedValue({ id: copiedId });
  seams.detail.mockImplementation(async (_team: string, id: string) => ({
    ...detail('SYNTHETIC_COPY_URL'),
    id
  }));
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_COPY_URL');
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Copy launch' }) as HTMLButtonElement).disabled
    ).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy launch' }));
  await waitFor(() =>
    expect(new URLSearchParams(window.location.search).get('launch')).toBe(copiedId)
  );
  expect(new URLSearchParams(window.location.search).get('launchTab')).toBe('settings');
  expect(seams.copy).toHaveBeenCalledOnce();
  expect(seams.generate).not.toHaveBeenCalled();
});
it('switches to the result without a page view transition', async () => {
  const navigate = vi.fn();
  const config = launchConfig();
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    activeRevision: {
      id: 'tab-switch-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-15T00:00:00Z'
    }
  });
  window.addEventListener('wishly-navigation', navigate);
  try {
    render(<LaunchSpace teamId={TEAM} query={query} />);
    await screen.findByRole('tab', { name: 'Result' });
    fireEvent.click(screen.getByRole('tab', { name: 'Result' }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ motion: 'none' }) })
    );
  } finally {
    window.removeEventListener('wishly-navigation', navigate);
  }
});
it('retains approved unsaved outputs after a lost generation reply and discards them only when the same request succeeds', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig();
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  const initial = launchPreview(config, sources);
  if (!initial.ok) throw new Error('fixture');
  let current: LaunchDetail = {
    ...detail(config.originalUrl),
    workStatus: 'todo',
    expectedSourceSnapshot: sources,
    activeRevision: {
      id: 'original-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources,
      baselineRevisionId: null,
      baseline: initial.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-13T10:00:00Z'
    }
  };
  seams.accounts = [
    {
      id: sources.accountId,
      name: sources.social,
      agents: [{ id: config.agentRowId, agentId: sources.agentId }]
    }
  ];
  seams.offers = [{ id: config.offerId, value: sources.offer }];
  seams.buyers = [{ id: config.buyerId, value: sources.buyer }];
  seams.detail.mockImplementation(async () => current);
  seams.save.mockImplementation(async (input: { config: typeof config }) => {
    current = { ...current, version: '2', draft: input.config };
    return { id: current.id, version: current.version };
  });
  seams.generate
    .mockRejectedValueOnce(new Error('network'))
    .mockImplementationOnce(async (_team, _id, version, key) => {
      const preview = launchPreview(current.draft as typeof config, sources);
      if (!preview.ok) throw new Error('fixture');
      current = {
        ...current,
        version: '3',
        generation: {
          id: 'generation',
          requestKey: key,
          inputVersion: version,
          state: 'succeeded',
          stage: 'result_committed',
          stateVersion: '2',
          progress: null,
          errorCode: null,
          childOperationIds: []
        },
        activeRevision: {
          ...current.activeRevision!,
          id: 'new-revision',
          revisionNo: 2,
          config: current.draft as typeof config,
          baseline: preview.value
        }
      };
      return {};
    });
  const view = render(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  await screen.findByRole('button', { name: 'Edit Campaign name #1' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit Campaign name #1' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Campaign name #1' }), {
    target: { value: 'manual_unsaved' }
  });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Campaign name #1' }), { key: 'Enter' });
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  // Editing can still be saving or refreshing sources. A real user can generate
  // only once the action is available; a click on the disabled button is ignored.
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate launch' })).toHaveProperty(
      'disabled',
      false
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  await screen.findByRole('region', { name: 'Update launch?' });
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  await waitFor(() => expect(seams.generate).toHaveBeenCalledOnce());
  await screen.findByRole('button', { name: 'Repeat' });
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  await screen.findByText('manual_unsaved');
  fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
  await waitFor(() => expect(seams.generate).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText('manual_unsaved')).toBeNull());
  expect(seams.save).toHaveBeenCalledOnce();
  expect(seams.generate.mock.calls[1].slice(0, 6)).toEqual(
    seams.generate.mock.calls[0].slice(0, 6)
  );
});
it('clears protected state immediately on actor change and waits for the new authorized read', async () => {
  let reply: (value: unknown) => void = () => {};
  seams.detail.mockResolvedValueOnce(detail('SYNTHETIC_ACTOR_A_URL')).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        reply = resolve;
      })
  );
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_ACTOR_A_URL');
  seams.actor = 'actor-b';
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  expect(screen.queryByText('SYNTHETIC_ACTOR_A_URL')).toBeNull();
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  await act(async () => {
    reply(detail('SYNTHETIC_ACTOR_B_URL'));
  });
  await screen.findByText('SYNTHETIC_ACTOR_B_URL');
});
it('hides protected detail when workspace view authority is revoked', async () => {
  seams.detail.mockResolvedValue(detail('SYNTHETIC_PRIVATE_URL'));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_PRIVATE_URL');
  seams.view = false;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  expect(screen.queryByText('SYNTHETIC_PRIVATE_URL')).toBeNull();
});

it.each(['PERMISSION_DENIED', 'SPACE_BLOCKED', 'NOT_FOUND', 'INVALID_RESPONSE'] as const)(
  'drops protected detail when a revision refresh returns %s',
  async code => {
    const { TeamApiError } = await import('../apps/web/src/api/team');
    seams.detail.mockResolvedValueOnce(detail('SYNTHETIC_REVOKED_DETAIL_URL'));
    const view = render(<LaunchSpace teamId={TEAM} query={query} />);
    await screen.findByText('SYNTHETIC_REVOKED_DETAIL_URL');
    seams.detail.mockRejectedValueOnce(new TeamApiError(code, false));
    seams.revision++;
    view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
    await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('SYNTHETIC_REVOKED_DETAIL_URL')).toBeNull());
  }
);

it('keeps unsaved RAM edits after a retryable detail refresh error', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.detail.mockResolvedValueOnce(detail('SYNTHETIC_LOCAL_DRAFT_URL'));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_LOCAL_DRAFT_URL');
  const age = screen.getByRole('button', { name: 'Age 50' });
  await waitFor(() => expect((age as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(age);
  expect(screen.getByText('Age: 50')).toBeTruthy();
  seams.detail.mockRejectedValueOnce(new TeamApiError('DRIVE_UNAVAILABLE', true));
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  expect(screen.getByText('SYNTHETIC_LOCAL_DRAFT_URL')).toBeTruthy();
  expect(screen.getByText('Age: 50')).toBeTruthy();
});

it('keeps the open launch on screen when an overloaded server fails a refresh (1.4.3)', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.detail.mockResolvedValueOnce(detail('SYNTHETIC_OVERLOADED_DETAIL_URL'));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_OVERLOADED_DETAIL_URL');
  seams.detail.mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('The server is responding slowly. Try again.')).toBeTruthy();
  expect(screen.getByText('SYNTHETIC_OVERLOADED_DETAIL_URL')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Launches' })).toBeTruthy();
});

it('does not display a previous result while a different revision is loading', async () => {
  const currentConfig = launchConfig({ originalUrl: 'https://example.invalid/current-revision' });
  const oldConfig = launchConfig({ originalUrl: 'https://example.invalid/old-revision' });
  const currentPreview = launchPreview(currentConfig, launchSources);
  const oldPreview = launchPreview(oldConfig, launchSources);
  if (!currentPreview.ok || !oldPreview.ok) throw new Error('fixture');
  const revision = {
    id: 'current-revision',
    revisionNo: 2,
    kind: 'generated' as const,
    config: currentConfig,
    sources: launchSources,
    baselineRevisionId: null,
    baseline: currentPreview.value,
    overrides: {},
    catalog: null,
    createdAt: '2026-10-15T00:00:00Z'
  };
  const current: LaunchDetail = {
    ...detail(currentConfig.originalUrl),
    workStatus: 'todo',
    activeRevision: revision
  };
  const historical: LaunchDetail = {
    ...current,
    activeRevision: {
      ...revision,
      id: 'old-revision',
      revisionNo: 1,
      config: oldConfig,
      baseline: oldPreview.value
    }
  };
  let resolveHistorical!: (value: LaunchDetail) => void;
  seams.detail
    .mockResolvedValueOnce(current)
    .mockImplementationOnce(() => new Promise(resolve => (resolveHistorical = resolve)));
  const view = render(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  await screen.findByText(currentPreview.value.advertisingUrl);
  view.rerender(
    <LaunchSpace
      teamId={TEAM}
      query={{ ...query, launchTab: 'result', revisionId: 'old-revision' }}
    />
  );
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(currentPreview.value.advertisingUrl)).toBeNull();
  await act(async () => resolveHistorical(historical));
  await screen.findByText(oldPreview.value.advertisingUrl);
  let resolveCurrent!: (value: LaunchDetail) => void;
  seams.detail.mockImplementationOnce(() => new Promise(resolve => (resolveCurrent = resolve)));
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(3));
  expect(screen.queryByText(oldPreview.value.advertisingUrl)).toBeNull();
  await act(async () => resolveCurrent(current));
  await screen.findByText(currentPreview.value.advertisingUrl);
});

it('requires confirmation before a dirty draft switches to another revision', async () => {
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  const { navigateTo } = await import('../apps/web/src/lib/navigation');
  seams.edit = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_UNSAVED_REVISION_URL'));
  const currentPath = buildTeamRoute({ spaceId: TEAM, section: 'launches', query });
  const historicalPath = buildTeamRoute({
    spaceId: TEAM,
    section: 'launches',
    query: { ...query, revisionId: 'old-revision' }
  });
  window.history.replaceState({}, '', currentPath);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    render(<LaunchSpace teamId={TEAM} query={query} />);
    await screen.findByText('SYNTHETIC_UNSAVED_REVISION_URL');
    fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
    navigateTo(historicalPath);
    expect(window.location.pathname + window.location.search).toBe(currentPath);
    expect(screen.getByText('Age: 50')).toBeTruthy();
    navigateTo(historicalPath);
    expect(window.location.pathname + window.location.search).toBe(historicalPath);
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    confirm.mockRestore();
    window.history.replaceState({}, '', '/');
  }
});

it('saves a dirty Launch draft before completing browser history navigation', async () => {
  const { useBrowserRoute } = await import('../apps/web/src/lib/navigation');
  const { buildTeamRoute, parseTeamRoute } = await import('../apps/web/src/team/routes');
  seams.edit = true;
  const listPath = buildTeamRoute({
    spaceId: TEAM,
    section: 'launches',
    query: { ...query, launchId: null, launchTab: null }
  });
  const draftPath = buildTeamRoute({
    spaceId: TEAM,
    section: 'launches',
    query: { ...query, launchId: 'new', launchTab: 'settings' }
  });
  window.history.replaceState({}, '', draftPath);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  let savedConfig: LaunchDetail['draft'];
  let resolveSave!: (result: { id: string; version: string }) => void;
  seams.save.mockImplementation((input: { config: LaunchDetail['draft'] }) => {
    savedConfig = input.config;
    return new Promise(resolve => {
      resolveSave = resolve;
    });
  });
  seams.detail.mockImplementation(async () => ({
    ...detail('https://example.invalid'),
    draft: savedConfig
  }));
  function Host() {
    const parsed = parseTeamRoute(useBrowserRoute());
    return parsed?.kind === 'space' ? <LaunchSpace teamId={TEAM} query={parsed.query} /> : null;
  }
  try {
    render(<Host />);
    await screen.findByRole('button', { name: 'Age 50' });
    fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
    window.history.replaceState({}, '', listPath);
    fireEvent(window, new PopStateEvent('popstate'));
    expect(window.location.pathname + window.location.search).toBe(draftPath);
    expect(screen.getByText('Age: 50')).toBeTruthy();
    await waitFor(() => expect(seams.save).toHaveBeenCalledOnce());
    expect(window.location.pathname + window.location.search).toBe(draftPath);
    await act(async () => resolveSave({ id: LAUNCH, version: '1' }));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(listPath));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Age 50' })).toBeNull());
    expect(seams.save.mock.calls[0][0].config.age).toBe(50);
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    confirm.mockRestore();
    window.history.replaceState({}, '', '/');
  }
});

it('keeps a launch’s own assignee out of the list’s filters', async () => {
  // Hidden 2026-12-20: nothing ever set the field, so the filter answered any choice with an
  // empty list.
  seams.edit = true;
  seams.members = [{ userId: 'member-a', displayName: 'Member A' }];
  const directory = vi.spyOn(teamApi, 'listAssignees');
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('button', { name: 'Offer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Assignee' })).toBeNull();
    expect(directory).not.toHaveBeenCalled();
    await waitFor(() => expect(seams.list).toHaveBeenCalled());
    for (const [, filters] of seams.list.mock.calls as [string, Record<string, unknown>][]) {
      expect(filters).not.toHaveProperty('assigneeId');
    }
  } finally {
    directory.mockRestore();
  }
});

it('names the social account filter after what it chooses', async () => {
  seams.edit = true;
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Filters' }));
  expect(screen.getByRole('button', { name: 'Social account' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Account' })).toBeNull();
  expect(translate('uk', 'launchesSocial')).toBe('Соц');
});

it('does not show an assignee field in Launch settings', async () => {
  seams.edit = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_OPTIONAL_ASSIGNEE_URL'));
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_OPTIONAL_ASSIGNEE_URL');
  expect(screen.queryByRole('button', { name: 'Assignee Assignee' })).toBeNull();
});

it('shows historical results to a viewer without offering configuration restore', async () => {
  seams.detail.mockResolvedValue(detail('SYNTHETIC_VIEWER_HISTORY_URL'));
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2026-10-13T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_VIEWER_HISTORY_URL');
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  await screen.findByText('Ready');
  expect(screen.queryByRole('button', { name: 'Restore configuration' })).toBeNull();
});

it('locks historical restore while a generation is unsettled', async () => {
  seams.edit = true;
  seams.detail.mockResolvedValue({
    ...detail('SYNTHETIC_LOCKED_HISTORY_URL'),
    generation: {
      id: 'generation',
      state: 'running',
      stage: 'catalog_creating',
      stateVersion: '1',
      progress: null,
      errorCode: null,
      childOperationIds: []
    }
  });
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2026-10-13T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_LOCKED_HISTORY_URL');
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  const restore = await screen.findByRole('button', { name: 'Restore configuration' });
  expect((restore as HTMLButtonElement).disabled).toBe(true);
});

it('stages an old date and budget in the draft while keeping the current result published', async () => {
  seams.selection.mockResolvedValue(null);
  seams.edit = true;
  seams.realGeneration = true;
  const currentConfig = launchConfig({
    originalUrl: 'https://example.invalid/current',
    launchDate: '2026-10-20',
    maxBudget: 40
  });
  const oldConfig = launchConfig({
    originalUrl: 'https://example.invalid/old',
    launchDate: '2025-02-03',
    maxBudget: 90
  });
  const currentPreview = launchPreview(currentConfig, launchSources);
  const oldPreview = launchPreview(oldConfig, launchSources);
  if (!currentPreview.ok || !oldPreview.ok) throw new Error('fixture');
  const activeRevision = {
    id: 'current-revision',
    revisionNo: 2,
    kind: 'generated' as const,
    config: currentConfig,
    sources: launchSources,
    baselineRevisionId: null,
    baseline: currentPreview.value,
    overrides: {},
    catalog: null,
    createdAt: '2026-10-15T00:00:00Z'
  };
  const current: LaunchDetail = {
    ...detail('https://example.invalid/current'),
    workStatus: 'todo',
    draft: currentConfig,
    activeRevision
  };
  const historical: LaunchDetail = {
    ...current,
    activeRevision: {
      ...activeRevision,
      id: 'old-revision',
      revisionNo: 1,
      config: oldConfig,
      baseline: oldPreview.value
    }
  };
  seams.detail
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(historical)
    .mockResolvedValueOnce(historical)
    .mockResolvedValue(current);
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Date: 2026-10-20');
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Age 50' }) as HTMLButtonElement).disabled).toBe(
      false
    )
  );
  // Exercise the unsaved-decision branch before the genuine 500ms autosave.
  // Wall-clock accessibility queries must not decide whether a draft is dirty.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restore configuration' }));
  });
  // The person's own «Age 50» is among what the old version would take away.
  expect(screen.getByText(/^Will change: .*Maximum budget per campaign/u)).toBeTruthy();
  const cancelRestore = screen
    .getAllByRole('button', { name: 'Cancel' })
    .find(button => !(button as HTMLButtonElement).disabled);
  if (!cancelRestore) throw new Error('Missing enabled restore-decision cancel');
  fireEvent.click(cancelRestore);
  expect(screen.getByText('Age: 50')).toBeTruthy();
  expect(screen.getByText('Date: 2026-10-20')).toBeTruthy();
  expect(seams.keepDraft).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restore configuration' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Discard and restore' }));
  });
  expect(seams.keepDraft).toHaveBeenCalledWith(TEAM, LAUNCH);
  expect(screen.getByText('Date: 2025-02-03')).toBeTruthy();
  expect(screen.getByText('Max budget: 90')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  });
  // The harness resolves no sources: the refusal says so instead of a bare «check the value».
  expect(
    screen.getByText(
      'The ad account, offer, buyer or creative could not be looked up. Choose «Refresh sources» and generate again.'
    )
  ).toBeTruthy();
  expect(seams.save).not.toHaveBeenCalled();
  expect(seams.generate).not.toHaveBeenCalled();
  vi.useRealTimers();
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  expect(await screen.findByText(currentPreview.value.advertisingUrl)).toBeTruthy();
});

it('keeps the current result when a restored historical material is unavailable', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.realGeneration = true;
  const currentConfig = launchConfig({ originalUrl: 'https://example.invalid/current' });
  const oldConfig = launchConfig({
    originalUrl: 'https://example.invalid/old',
    materialId: '79999999-0000-4000-8000-000000000099'
  });
  const currentPreview = launchPreview(currentConfig, launchSources);
  const oldPreview = launchPreview(oldConfig, launchSources);
  if (!currentPreview.ok || !oldPreview.ok) throw new Error('fixture');
  const activeRevision = {
    id: 'current-revision',
    revisionNo: 2,
    kind: 'generated' as const,
    config: currentConfig,
    sources: launchSources,
    baselineRevisionId: null,
    baseline: currentPreview.value,
    overrides: {},
    catalog: null,
    createdAt: '2026-10-15T00:00:00Z'
  };
  const current: LaunchDetail = {
    ...detail(currentConfig.originalUrl),
    workStatus: 'todo',
    draft: currentConfig,
    activeRevision
  };
  const historical: LaunchDetail = {
    ...current,
    activeRevision: {
      ...activeRevision,
      id: 'old-revision',
      revisionNo: 1,
      config: oldConfig,
      baseline: oldPreview.value
    }
  };
  seams.detail.mockImplementation(async (_team: string, _launch: string, revisionId?: string) =>
    revisionId === 'old-revision' ? historical : current
  );
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  seams.selection.mockImplementation(async (_team: string, config: typeof currentConfig) => {
    if (config.materialId === oldConfig.materialId) throw new TeamApiError('NOT_FOUND', false);
    return launchSources;
  });
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Date: 2026-10-13');
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  await waitFor(() => expect(seams.selection).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole('button', { name: 'Restore configuration' }));
  await screen.findByText(/^Will change: /u);
  expect(screen.queryByRole('button', { name: 'Discard and restore' })).toBeNull();
  // The row's own button comes first; the one that confirms stands under the row.
  fireEvent.click(screen.getAllByRole('button', { name: 'Restore configuration' })[1]!);
  await waitFor(() =>
    expect(seams.selection).toHaveBeenCalledWith(
      TEAM,
      expect.objectContaining({ materialId: oldConfig.materialId })
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  expect(seams.generate).not.toHaveBeenCalled();
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  expect(await screen.findByText(currentPreview.value.advertisingUrl)).toBeTruthy();
});

it('does not drop unsaved settings on a second press elsewhere, and names both ways on', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  const { navigateTo } = await import('../apps/web/src/lib/navigation');
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  seams.edit = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_UNSAVED_URL'));
  const address = (launchId: string | null) =>
    buildTeamRoute({
      spaceId: TEAM,
      section: 'launches',
      query: { ...query, launchId, launchTab: null }
    });
  const here = address(LAUNCH);
  const there = address(null);
  window.history.replaceState({}, '', here);
  seams.save.mockRejectedValue(new TeamApiError('BACKEND_UNREACHABLE', false));
  seams.saveWorkingCopy.mockRejectedValue(new TeamApiError('BACKEND_UNREACHABLE', false));
  const at = () => window.location.pathname + window.location.search;
  try {
    render(<LaunchSpace teamId={TEAM} query={query} />);
    const age = await screen.findByRole('button', { name: 'Age 50' });
    await waitFor(() => expect(age).toHaveProperty('disabled', false));
    fireEvent.click(age);
    act(() => navigateTo(there));
    expect(await screen.findByText('Changes to this launch are not saved')).toBeTruthy();
    const tries = seams.saveWorkingCopy.mock.calls.length;
    act(() => navigateTo(there));
    await waitFor(() => expect(seams.saveWorkingCopy.mock.calls.length).toBe(tries + 1));
    expect(await screen.findByText('Changes to this launch are not saved')).toBeTruthy();
    expect(at()).toBe(here);
    expect(screen.getByText('Age: 50')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(at()).toBe(there));
  } finally {
    vi.unstubAllEnvs();
    window.history.replaceState({}, '', '/');
  }
});

/** The launch at its own address, and where the page is now. */
const atLaunch = async (launchId: string) => {
  const { buildTeamRoute } = await import('../apps/web/src/team/routes');
  window.history.replaceState(
    {},
    '',
    buildTeamRoute({
      spaceId: TEAM,
      section: 'launches',
      query: { ...query, launchId, launchTab: null }
    })
  );
  return () => new URLSearchParams(window.location.search).has('launch');
};

it.each(['window', 'panel'])(
  'closes a launch that could not be set up, and reads the setup again (%s)',
  async place => {
    if (place === 'panel') vi.stubEnv('VITE_SIDE_PANEL', 'true');
    // jsdom lays nothing out; the panel asks whether it is on the screen.
    const laidOut = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockReturnValue([{}] as unknown as DOMRectList);
    const { TeamApiError } = await import('../apps/web/src/api/team');
    seams.edit = true;
    seams.defaults.mockRejectedValue(new TeamApiError('BACKEND_UNREACHABLE', false));
    const open = await atLaunch('new');
    try {
      render(<LaunchSpace teamId={TEAM} query={{ ...query, launchId: 'new' }} />);
      const holder = await screen.findByRole(place === 'panel' ? 'complementary' : 'dialog');
      const again = await within(holder).findByRole('button', { name: /try again|retry|repeat/i });
      const reads = seams.defaults.mock.calls.length;
      fireEvent.click(again);
      await waitFor(() => expect(seams.defaults.mock.calls.length).toBe(reads + 1));
      expect(
        await within(holder).findByRole('button', { name: /try again|retry|repeat/i })
      ).toBeTruthy();
      expect(open()).toBe(true);
      fireEvent.keyDown(holder, { key: 'Escape' });
      await waitFor(() => expect(open()).toBe(false));
    } finally {
      laidOut.mockRestore();
      vi.unstubAllEnvs();
      window.history.replaceState({}, '', '/');
    }
  }
);

it('lets go of a launch whose copy got no answer', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_COPY_URL'));
  seams.copy.mockRejectedValue(new TeamApiError('BACKEND_UNREACHABLE', true));
  const open = await atLaunch(LAUNCH);
  try {
    render(<LaunchSpace teamId={TEAM} query={query} />);
    await screen.findByText('Age: 45');
    await waitFor(() =>
      expect(document.querySelector('.launch-detail-copy')).toHaveProperty('disabled', false)
    );
    fireEvent.click(document.querySelector('.launch-detail-copy')!);
    await waitFor(() => expect(seams.copy).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(open()).toBe(true);
    clickLaunchClose();
    await waitFor(() => expect(open()).toBe(false));
  } finally {
    window.history.replaceState({}, '', '/');
  }
});

it('keeps unsaved edits and the current result when a save before historical restore keeps conflicting', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  const currentConfig = launchConfig({ launchDate: '2026-10-20', maxBudget: 40 });
  const currentPreview = launchPreview(currentConfig, launchSources);
  if (!currentPreview.ok) throw new Error('fixture');
  const current: LaunchDetail = {
    ...detail('https://example.invalid/current'),
    workStatus: 'todo',
    draft: currentConfig,
    activeRevision: {
      id: 'current-revision',
      revisionNo: 2,
      kind: 'generated',
      config: currentConfig,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: currentPreview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-15T00:00:00Z'
    }
  };
  seams.detail.mockResolvedValue(current);
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  seams.saveWorkingCopy.mockRejectedValue(new TeamApiError('LAUNCH_VERSION_CONFLICT', false));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Age 50' })).toHaveProperty('disabled', false)
  );
  // This case exercises the unsaved decision before the real 500ms autosave.
  // Coverage/accessibility-query wall time must not choose a different branch.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restore configuration' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save and restore' }));
  });
  expect(seams.save).not.toHaveBeenCalled();
  // Each refusal is read and rebased once more; a launch that keeps moving is said plainly,
  // with no «changed in another session» review to work through.
  expect(screen.getByText('This launch changed while saving. Try again.')).toBeTruthy();
  expect(screen.queryByText('This launch changed in another session')).toBeNull();
  expect(screen.getByText('Age: 50')).toBeTruthy();
  expect(screen.getByText('Date: 2026-10-20')).toBeTruthy();
  expect(seams.saveWorkingCopy).toHaveBeenCalledTimes(4);
  expect(seams.detail).toHaveBeenCalledTimes(5);
  expect(seams.keepDraft).not.toHaveBeenCalled();
  vi.useRealTimers();
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  expect(await screen.findByText(currentPreview.value.advertisingUrl)).toBeTruthy();
});

it('writes nothing over the settings when they could not be kept in the history first', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  const current = detail('https://example.invalid/current');
  const saved = { ...current, version: '2', draft: { ...current.draft, age: 50 } };
  const old = { ...current, activeRevision: { config: { ...current.draft, age: 20 } } };
  seams.detail
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(old)
    .mockResolvedValueOnce(saved);
  seams.keepDraft.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  seams.saveWorkingCopy.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.save.mockResolvedValue({ id: LAUNCH, version: '3' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Age 50' })).toHaveProperty('disabled', false)
  );
  // This case exercises the unsaved decision before the real 500ms autosave.
  // Coverage/accessibility-query wall time must not choose a different branch.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restore configuration' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save and restore' }));
  });
  expect(seams.save).not.toHaveBeenCalled();
  expect(seams.detail).toHaveBeenCalledTimes(3);
  expect(screen.getByText('Age: 50')).toBeTruthy();
  expect(seams.saveWorkingCopy).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Save and restore' })).toBeNull();
  // The edits are saved, so the same press again only keeps and restores.
  seams.detail.mockResolvedValue(saved);
  await act(async () => {
    // The row's own button comes first; the one that confirms stands under the row.
    fireEvent.click(screen.getAllByRole('button', { name: 'Restore configuration' })[1]!);
  });
  expect(seams.saveWorkingCopy).toHaveBeenCalledOnce();
  expect(seams.keepDraft).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Age: 20')).toBeTruthy();
  vi.useRealTimers();
});

it('keeps unsaved settings when another tab publishes a workspace revision', async () => {
  seams.edit = true;
  const original = detail('SYNTHETIC_TWO_TAB_URL');
  seams.detail.mockResolvedValueOnce(original).mockResolvedValue({
    ...original,
    version: '2',
    draft: { ...original.draft, age: 40 }
  });
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  expect(screen.getByText('Age: 50')).toBeTruthy();
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Age: 50')).toBeTruthy();
  clickLaunchClose();
  await waitFor(() => expect(seams.saveWorkingCopy).toHaveBeenCalledOnce());
  // The edit is rebased onto the newer version at once, not sent against the old one.
  expect(seams.saveWorkingCopy.mock.calls[0][0].version).toBe('2');
  expect(seams.saveWorkingCopy.mock.calls[0][0].config.age).toBe(50);
});

it('keeps protected draft URL in memory and does not persist it in browser storage', async () => {
  const secret = 'SYNTHETIC_RAM_ONLY_CAPI_SECRET';
  const indexedOpen = vi.fn(() => {
    throw new Error('Launch detail attempted to open IndexedDB');
  });
  const cacheOpen = vi.fn(() => {
    throw new Error('Launch detail attempted to open Cache API');
  });
  vi.stubGlobal('indexedDB', { open: indexedOpen });
  vi.stubGlobal('caches', { open: cacheOpen });
  seams.edit = true;
  seams.detail.mockResolvedValue(detail(`https://example.invalid/?token=${secret}`));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText(`https://example.invalid/?token=${secret}`);
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  for (const storage of [window.localStorage, window.sessionStorage]) {
    const values = Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index);
      return key === null ? '' : `${key}:${storage.getItem(key)}`;
    });
    expect(values.join('\n')).not.toContain(secret);
  }
  expect(indexedOpen).not.toHaveBeenCalled();
  expect(cacheOpen).not.toHaveBeenCalled();
  seams.view = false;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  expect(document.body.textContent).not.toContain(secret);
});

it('requires reviewing newer defaults and preserves the Launch draft before another save', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.manage = true;
  seams.detail.mockResolvedValue(detail('SYNTHETIC_OWN_DRAFT'));
  seams.defaults.mockResolvedValueOnce(null).mockResolvedValue({
    config: launchConfig({ campaignCount: 5 }),
    subConfig: launchConfig().subConfig,
    version: '9'
  });
  seams.setDefaults
    .mockRejectedValueOnce(new TeamApiError('LAUNCH_VERSION_CONFLICT', false))
    .mockResolvedValueOnce({ version: '10' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('SYNTHETIC_OWN_DRAFT');
  expect(
    screen.getByRole('button', { name: 'Save as general defaults' }).getAttribute('title')
  ).toBe(
    'For new launches in this workspace when the offer has no saved settings. Other offer profiles stay unchanged.'
  );
  await pressWhenReady('Save as general defaults');
  await screen.findByRole('button', { name: 'Review current defaults' });
  expect(
    (screen.getByRole('button', { name: 'Save as general defaults' }) as HTMLButtonElement).disabled
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Review current defaults' }));
  await screen.findByText('Workspace defaults changed');
  expect(screen.getByText('SYNTHETIC_OWN_DRAFT')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reviewed; keep my Launch draft' }));
  await pressWhenReady('Save as general defaults');
  await waitFor(() => expect(seams.setDefaults).toHaveBeenCalledTimes(2));
  expect(seams.setDefaults.mock.calls[1][1]).toBe('9');
  expect(seams.setDefaults.mock.calls[1][3].originalUrl).toBe('SYNTHETIC_OWN_DRAFT');
  expect(seams.setDefaults.mock.calls[1][2]).not.toBe(seams.setDefaults.mock.calls[0][2]);
});

it('keeps an existing draft unchanged when workspace defaults are refreshed', async () => {
  seams.edit = true;
  const existing = detail('SYNTHETIC_EXISTING_DRAFT');
  seams.detail.mockResolvedValue(existing);
  seams.defaults.mockResolvedValueOnce(null).mockResolvedValue({
    config: launchConfig({ age: 60, maxBudget: 90 }),
    subConfig: launchConfig().subConfig,
    version: '2'
  });
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() =>
    expect(seams.defaults.mock.calls.filter(args => args.length === 1)).toHaveLength(2)
  );
  expect(screen.getByText('Age: 45')).toBeTruthy();
  expect(screen.getByText('Max budget: 30')).toBeTruthy();
  expect(seams.save).not.toHaveBeenCalled();
});

it('lets a second press out of the window while an autosave goes on failing', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.selection.mockResolvedValue(launchSources);
  const original = detail('SYNTHETIC_OFFLINE_URL');
  seams.accounts = [
    {
      id: launchSources.accountId,
      name: launchSources.social,
      agents: [{ id: original.draft.agentRowId, agentId: launchSources.agentId }]
    }
  ];
  seams.offers = [{ id: original.draft.offerId, value: launchSources.offer }];
  seams.buyers = [{ id: original.draft.buyerId, value: launchSources.buyer }];
  seams.detail.mockResolvedValue(original);
  seams.save.mockRejectedValue(new TeamApiError('BACKEND_UNREACHABLE', true));
  const here = window.location.pathname + window.location.search;
  window.history.replaceState({}, '', `/?launch=${LAUNCH}`);
  try {
    render(<LaunchSpace teamId={TEAM} query={query} />);
    const age = await screen.findByRole('button', { name: 'Age 50' });
    await waitFor(() => expect(age).toHaveProperty('disabled', false));
    fireEvent.click(age);
    await waitFor(() => expect(seams.save).toHaveBeenCalled(), { timeout: 5000 });
    await screen.findAllByRole('alert');
    // The first press waits for the save that tries again by itself.
    await act(async () => clickLaunchClose());
    expect(window.location.search).toContain('launch=');
    await act(async () => clickLaunchClose());
    await waitFor(() => expect(window.location.search).not.toContain('launch='));
  } finally {
    window.history.replaceState({}, '', here);
  }
});

it('rebases local settings onto a newer version and closes, with no conflict to resolve', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  const old = detail('SYNTHETIC_CONFLICT_URL');
  const newer = { ...old, version: '2', draft: { ...old.draft, maxBudget: 70 } };
  seams.detail.mockResolvedValueOnce(old).mockResolvedValue(newer);
  seams.saveWorkingCopy
    .mockRejectedValueOnce(new TeamApiError('LAUNCH_VERSION_CONFLICT', false))
    .mockResolvedValueOnce({ id: LAUNCH, version: '3' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Age 50' })).toHaveProperty('disabled', false)
  );
  // Keep this conflict/rebase decision ahead of the real autosave debounce.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
    await act(async () => clickLaunchClose());
  } finally {
    vi.useRealTimers();
  }
  await waitFor(() => expect(seams.saveWorkingCopy).toHaveBeenCalledTimes(2));
  const retried = seams.saveWorkingCopy.mock.calls[1][0];
  expect(retried.version).toBe('2');
  // Only this editor changed the age; only the other save changed the budget: both stay.
  expect(retried.config.age).toBe(50);
  expect(retried.config.maxBudget).toBe(70);
  expect(retried.requestKey).not.toBe(seams.saveWorkingCopy.mock.calls[0][0].requestKey);
  await waitFor(() => expect(window.location.search).not.toContain('launch='));
  expect(screen.queryByText('This launch changed in another session')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reload latest' })).toBeNull();
});

it('saves edits to a copied launch whose version an RK assignment moved, without a conflict', async () => {
  // 1.8.2 prod, owner, 2026-12-10: copy_launch, an RK picked and saved, «Assign RK» switched
  // on (set_launch_assignment moves the version), then every save and close was refused with
  // LAUNCH_VERSION_CONFLICT. The copy opens in settings as its own launch, as below; opening
  // it from «Copy launch» is the case above.
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.selection.mockResolvedValue(launchSources);
  const copiedId = '79999999-0000-4000-8000-000000000004';
  const copy = { ...detail('SYNTHETIC_COPY_CONFLICT_URL'), id: copiedId };
  seams.accounts = [
    {
      id: launchSources.accountId,
      name: launchSources.social,
      agents: [{ id: copy.draft.agentRowId, agentId: launchSources.agentId }]
    }
  ];
  seams.offers = [{ id: copy.draft.offerId, value: launchSources.offer }];
  seams.buyers = [{ id: copy.draft.buyerId, value: launchSources.buyer }];
  let assigned = false;
  seams.detail.mockImplementation(async () => ({ ...copy, version: assigned ? '2' : '1' }));
  seams.save.mockImplementation(async (input: { version: string | null }) => {
    if (input.version !== '2') throw new TeamApiError('LAUNCH_VERSION_CONFLICT', false);
    return { id: copiedId, version: '3' };
  });
  render(<LaunchSpace teamId={TEAM} query={{ ...query, launchId: copiedId }} />);
  await screen.findByRole('button', { name: 'Age 50' });
  await waitFor(() => expect(screen.queryByText('Loading default settings…')).toBeNull());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Age 50' })).toHaveProperty('disabled', false)
  );
  assigned = true;
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  await waitFor(() => expect(seams.save).toHaveBeenCalledTimes(2), { timeout: 5000 });
  expect(seams.save.mock.calls[0][0]).toMatchObject({ id: copiedId, version: '1' });
  expect(seams.save.mock.calls[1][0]).toMatchObject({
    id: copiedId,
    version: '2',
    config: { age: 50 }
  });
  await screen.findByText('Launch draft saved');
  expect(screen.queryByText('This launch changed while saving. Try again.')).toBeNull();
  expect(screen.queryByText('This launch changed in another session')).toBeNull();
  expect(screen.getByText('Age: 50')).toBeTruthy();
  clickLaunchClose();
  await waitFor(() => expect(window.location.search).not.toContain('launch='));
  expect(seams.saveWorkingCopy).not.toHaveBeenCalled();
});

it.each([
  ['another person', true, true],
  ['the same person in another tab', false, false]
])(
  'keeps the value on screen when %s changed the same field, and says so only for another person',
  async (_who, others, said) => {
    seams.edit = true;
    seams.draftOtherWriters.mockResolvedValue(others);
    const original = detail('SYNTHETIC_FIELD_CLASH_URL');
    seams.detail.mockResolvedValueOnce(original).mockResolvedValue({
      ...original,
      version: '2',
      draft: { ...original.draft, age: 40 }
    });
    const view = render(<LaunchSpace teamId={TEAM} query={query} />);
    await screen.findByText('Age: 45');
    fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
    seams.revision++;
    view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
    await waitFor(() => expect(seams.draftOtherWriters).toHaveBeenCalledWith(TEAM, LAUNCH, '1'));
    expect(screen.getByText('Age: 50')).toBeTruthy();
    if (said) expect(await screen.findByText('Age kept over another person')).toBeTruthy();
    else {
      await act(async () => undefined);
      expect(screen.queryByText('Age kept over another person')).toBeNull();
    }
    expect(screen.queryByText('This launch changed in another session')).toBeNull();
  }
);

it('saves a new Launch draft through the close action', async () => {
  const { useBrowserRoute } = await import('../apps/web/src/lib/navigation');
  const { buildTeamRoute, parseTeamRoute } = await import('../apps/web/src/team/routes');
  seams.edit = true;
  const path = buildTeamRoute({
    spaceId: TEAM,
    section: 'launches',
    query: {
      ...query,
      launchId: 'new',
      launchTab: 'settings'
    }
  });
  window.history.replaceState({}, '', path);
  let current: LaunchDetail | null = null;
  seams.save.mockImplementationOnce(async (input: { config: LaunchDetail['draft'] }) => {
    current = {
      id: LAUNCH,
      version: '1',
      draft: input.config,
      expectedSourceSnapshot: null,
      assigneeId: null,
      workStatus: 'todo',
      activeRevision: null,
      generation: null
    };
    return { id: LAUNCH, version: '1' };
  });
  seams.detail.mockImplementation(async () => current);
  function Host() {
    const parsed = parseTeamRoute(useBrowserRoute());
    return parsed?.kind === 'space' ? <LaunchSpace teamId={TEAM} query={parsed.query} /> : null;
  }
  render(<Host />);
  await screen.findByRole('button', { name: 'Age 50' });
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  clickLaunchClose();
  await waitFor(() => expect(seams.save).toHaveBeenCalledOnce());
  await waitFor(() => expect(window.location.search).not.toContain('launch=new'));
  expect(seams.save.mock.calls[0][0].config.age).toBe(50);
  expect(seams.editorMounts).toBe(1);
  expect(screen.queryByRole('dialog', { name: 'Launches' })).toBeNull();
});

it('autosaves settings without disabling typing and restores the confirmed draft after remount', async () => {
  seams.edit = true;
  seams.selection.mockResolvedValue(launchSources);
  const original = detail('https://example.invalid/?token=AUTOSAVE_FIXTURE');
  seams.accounts = [
    {
      id: launchSources.accountId,
      name: launchSources.social,
      agents: [{ id: original.draft.agentRowId, agentId: launchSources.agentId }]
    }
  ];
  seams.offers = [{ id: original.draft.offerId, value: launchSources.offer }];
  seams.buyers = [{ id: original.draft.buyerId, value: launchSources.buyer }];
  seams.detail.mockResolvedValue(original);
  let resolveFirst!: (result: { id: string; version: string }) => void;
  seams.save.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveFirst = resolve;
      })
  );
  seams.save.mockResolvedValue({ id: LAUNCH, version: '3' });
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByRole('button', { name: 'Age 50' });
  await waitFor(() => expect(screen.queryByText('Loading default settings…')).toBeNull());
  await waitFor(() =>
    expect(
      screen.queryByText(
        'Before generating, assign this launch to the ad account selected in settings, or change settings to match its current assignment.'
      )
    ).toBeNull()
  );
  const statusRow = document.querySelector('.launch-draft-save-status')!;
  const detailChildren = document.querySelector('.launch-detail')!.children.length;
  const actionChildren = document.querySelector('.launch-detail-actions')!.children.length;
  fireEvent.click(screen.getByRole('button', { name: 'Age 50' }));
  expect(statusRow.textContent).toBe('Saving changes…');
  expect(document.querySelector('.launch-detail')!.children.length).toBe(detailChildren);
  expect(document.querySelector('.launch-detail-actions')!.children.length).toBe(actionChildren);
  expect(screen.queryByText('Wait for changes to save before copying this launch.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Copy launch' })).toHaveProperty('disabled', true);
  await waitFor(() => expect(seams.save).toHaveBeenCalledTimes(1), { timeout: 5000 });
  const generateButton = screen.getByRole('button', { name: 'Generate launch' });
  expect(statusRow.querySelector('.ui-spinner')).not.toBeNull();
  expect((generateButton as HTMLButtonElement).disabled).toBe(true);
  expect(
    document.getElementById(generateButton.getAttribute('aria-describedby')!)?.textContent
  ).toBe('Saving changes…');
  expect(document.querySelector('.launch-draft-save-status')).toBe(statusRow);
  expect(generateButton.classList.contains('is-loading')).toBe(false);
  expect(
    (screen.getByRole('button', { name: 'Synthetic URL' }) as HTMLButtonElement).disabled
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Synthetic URL' }));
  await act(async () => resolveFirst({ id: LAUNCH, version: '2' }));
  await waitFor(() => expect(seams.save).toHaveBeenCalledTimes(2), { timeout: 5000 });
  const confirmed = seams.save.mock.calls[1][0];
  expect(confirmed).toMatchObject({
    version: '2',
    config: { age: 50, originalUrl: 'https://example.invalid/?capi=SYNTHETIC_CANCEL_URL' }
  });
  await screen.findByText('Launch draft saved');
  expect(document.querySelector('.launch-draft-save-status')).toBe(statusRow);
  expect(document.querySelector('.launch-detail')!.children.length).toBe(detailChildren);
  expect(document.querySelector('.launch-detail-actions')!.children.length).toBe(actionChildren);
  expect(screen.getByRole('button', { name: 'Copy launch' })).toHaveProperty('disabled', false);
  expect(generateButton.hasAttribute('aria-busy')).toBe(false);
  expect(generateButton.hasAttribute('aria-describedby')).toBe(false);
  expect((generateButton as HTMLButtonElement).disabled).toBe(false);
  view.unmount();
  seams.detail.mockResolvedValue({ ...original, version: '3', draft: confirmed.config });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  expect(await screen.findByText('Age: 50')).toBeTruthy();
  expect(screen.getByText('https://example.invalid/?capi=SYNTHETIC_CANCEL_URL')).toBeTruthy();
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain('SYNTHETIC_CANCEL_URL');
  expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain('SYNTHETIC_CANCEL_URL');
});

it('routes a missing-image recovery directly to restitch settings while retaining the Launch', async () => {
  seams.edit = true;
  seams.detail.mockResolvedValue({
    ...detail('SYNTHETIC_IMAGE_RECOVERY'),
    generation: {
      id: 'failed-images',
      state: 'failed',
      stage: 'restitch_preparing',
      errorCode: 'RESTITCH_POOL_EMPTY'
    }
  });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Choose re-stitching images' }));
  const params = new URLSearchParams(window.location.search);
  expect(params.get('settings')).toBe('1');
  expect(params.get('tab')).toBe('restitch');
  expect(params.get('launch')).toBe(LAUNCH);
  expect(params.get('launchTab')).toBe('settings');
  expect(seams.generate).not.toHaveBeenCalled();
});

it('does not replace current generation state with an older workspace snapshot', async () => {
  const current = {
    ...detail('https://example.invalid/current-snapshot'),
    generation: {
      id: 'generation',
      state: 'running',
      stage: 'catalog_sharing',
      stateVersion: '8',
      progress: null,
      errorCode: null,
      childOperationIds: []
    }
  };
  seams.detail.mockResolvedValue(current);
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('https://example.invalid/current-snapshot');
  seams.detail.mockResolvedValue({
    ...current,
    draft: { ...current.draft, originalUrl: 'https://example.invalid/stale-snapshot' },
    generation: { ...current.generation, stage: 'catalog_creating', stateVersion: '7' }
  });
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  expect(screen.getByText('https://example.invalid/current-snapshot')).toBeTruthy();
  expect(screen.queryByText('https://example.invalid/stale-snapshot')).toBeNull();
});

it('does not call a running generation unsaved changes (1.4.3)', async () => {
  seams.edit = true;
  const current = {
    ...detail('https://example.invalid/generating'),
    generation: {
      id: 'generation',
      state: 'running',
      stage: 'catalog_sharing',
      stateVersion: '8',
      progress: null,
      errorCode: null,
      childOperationIds: []
    }
  };
  seams.detail.mockResolvedValue(current);
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('https://example.invalid/generating');
  // The server moves the launch on while it generates: a newer version with its own draft.
  seams.detail.mockResolvedValue({
    ...current,
    version: '9',
    draft: { ...current.draft, originalUrl: 'https://example.invalid/generated' },
    generation: { ...current.generation, stage: 'catalog_creating', stateVersion: '9' }
  });
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalledTimes(2));
  const status = document.querySelector('.launch-draft-save-status')!;
  expect(status.textContent).not.toContain('Changes pending');
});

function listLaunch(id = LAUNCH) {
  return {
    id,
    version: '4',
    launchDate: null,
    offer: `Offer ${id}`,
    social: 'g1',
    creativeAlias: 'v5',
    method: 'other' as const,
    workStatus: 'todo' as const,
    assigneeId: null,
    budgets: [],
    generationState: null
  };
}
it('copies selected list links and deletes the exact selection with the chosen retention preference', async () => {
  seams.delete = true;
  const second = '79999999-0000-4000-8000-000000000003';
  seams.list.mockResolvedValue({ items: [listLaunch(), listLaunch(second)], nextCursor: null });
  seams.archiveWarning.mockResolvedValue({
    hasCatalog: true,
    hasRestitch: true,
    suppressed: false
  });
  seams.archive.mockResolvedValue(undefined);
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  await screen.findAllByRole('checkbox', { name: 'Select launch' });
  for (const checkbox of screen.getAllByRole('checkbox', { name: 'Select launch' }))
    fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole('button', { name: 'Do to all' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy launch links' }));
  expect(writeText).toHaveBeenCalledOnce();
  const links = writeText.mock.calls[0][0].split('\n');
  expect(links).toHaveLength(2);
  expect(links[0]).toContain(LAUNCH);
  expect(links[1]).toContain(second);
  // Delete is on the bar itself (070, phase 9ж); "…" keeps the rarer acts.
  fireEvent.click(screen.getByRole('button', { name: 'Delete selected launches (2)' }));
  await screen.findByText('The catalog and restitched video will remain in the workspace.');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Do not show again' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(2));
  expect(seams.archive.mock.calls.map(call => [call[0], call[1], call[2], call[4]])).toEqual([
    [TEAM, LAUNCH, '4', true],
    [TEAM, second, '4', true]
  ]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Do to all' })).toBeNull());
  expect(seams.list.mock.calls.length).toBeGreaterThan(1);
});

it('deletes the keyboard selection only after warnings are loaded and confirmed', async () => {
  seams.delete = true;
  const second = '79999999-0000-4000-8000-000000000003';
  seams.list.mockResolvedValue({ items: [listLaunch(), listLaunch(second)], nextCursor: null });
  seams.archiveWarning.mockResolvedValue({
    hasCatalog: true,
    hasRestitch: false,
    suppressed: false
  });
  seams.archive.mockResolvedValue(undefined);
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  // "Select loaded" is the selection bar's (070 T069): it appears, under the bar's "…", once a
  // selection has begun.
  fireEvent.click((await screen.findAllByRole('checkbox', { name: 'Select launch' }))[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Do to all' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Select loaded launches' }));
  fireEvent.keyDown(document, { key: 'Delete' });
  await screen.findByText('The catalog will remain in the workspace.');
  expect(seams.archiveWarning.mock.calls.map(call => call[1])).toEqual([LAUNCH, second]);
  expect(seams.archive).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(2));
  expect(seams.archive.mock.calls.map(call => call[1])).toEqual([LAUNCH, second]);
});

it('surfaces a warning-read failure without deleting the keyboard selection', async () => {
  seams.delete = true;
  seams.list.mockResolvedValue({ items: [listLaunch()], nextCursor: null });
  seams.archiveWarning.mockRejectedValue(new Error('offline'));
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select launch' }));
  fireEvent.keyDown(document, { key: 'Backspace' });
  await screen.findByRole('alert');
  expect(seams.archive).not.toHaveBeenCalled();
  expect(screen.getByRole('checkbox', { name: 'Select launch' })).toHaveProperty('checked', true);
});
it('keeps a failed list deletion retry tied to its original request and exposes clipboard errors', async () => {
  seams.delete = true;
  seams.list.mockResolvedValue({ items: [listLaunch()], nextCursor: null });
  seams.archiveWarning.mockResolvedValue({
    hasCatalog: true,
    hasRestitch: false,
    suppressed: false
  });
  seams.archive.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  mockClipboard(vi.fn().mockRejectedValue(new Error('denied')));
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  await screen.findByRole('button', { name: 'Launch actions' });
  fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to launch' }));
  await screen.findByRole('alert');
  fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete launch' }));
  await screen.findByText('The catalog will remain in the workspace.');
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await waitFor(() => expect(seams.archive).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Delete launch' }) as HTMLButtonElement).disabled
    ).toBe(false)
  );
  const first = [...seams.archive.mock.calls[0]];
  fireEvent.click(screen.getByRole('button', { name: 'Delete launch' }));
  await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(2));
  expect(seams.archive.mock.calls[1]).toEqual(first);
  expect(seams.archiveWarning).toHaveBeenCalledOnce();
});
it('appends a cursor page and clears a filter that has no matching launches', async () => {
  const second = '79999999-0000-4000-8000-000000000003';
  seams.list
    .mockResolvedValueOnce({ items: [listLaunch()], nextCursor: { id: LAUNCH, date: null } })
    .mockResolvedValueOnce({ items: [listLaunch(second)], nextCursor: null })
    .mockResolvedValue({ items: [], nextCursor: null });
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
  await waitFor(() => expect(document.querySelectorAll('.launch-card')).toHaveLength(2));
  expect(seams.list).toHaveBeenLastCalledWith(TEAM, {
    sort: 'created',
    search: '',
    cursorId: LAUNCH,
    cursorDate: null
  });
  fireEvent.click(screen.getByRole('button', { name: 'Today' }));
  const clear = await screen.findByRole('button', { name: 'Clear filters' });
  fireEvent.click(clear);
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, { sort: 'created', search: '' })
  );
});

it('saves an offer with its own version, clears the old proposal, and preserves an uncertain request for an identical retry without locking the launch', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.manage = true;
  const current = detail('SYNTHETIC_OFFER_URL');
  seams.detail.mockResolvedValue(current);
  seams.offers = [{ id: current.draft.offerId, value: 'Offer A', updatedAt: 'now' }];
  seams.defaults.mockImplementation(async (_team, offerId) =>
    offerId
      ? {
          config: launchConfig({ campaignCount: 8 }),
          subConfig: launchConfig().subConfig,
          version: '17'
        }
      : null
  );
  seams.setDefaults
    .mockRejectedValueOnce(new TeamApiError('INVALID_RESPONSE', true))
    .mockResolvedValueOnce({ version: '18' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const save = await screen.findByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(seams.setDefaults).toHaveBeenCalledOnce());
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  // 1.4.3: an uncertain profile write never freezes the Launch itself.
  expect(
    (screen.getByRole('button', { name: 'Save as general defaults' }) as HTMLButtonElement).disabled
  ).toBe(false);
  expect((screen.getByRole('button', { name: 'Age 50' }) as HTMLButtonElement).disabled).toBe(
    false
  );
  fireEvent.click(save);
  await screen.findByText('Offer settings saved');
  expect(seams.setDefaults.mock.calls[1]).toEqual(seams.setDefaults.mock.calls[0]);
  expect(seams.setDefaults.mock.calls[0][1]).toBe('17');
  expect(seams.setDefaults.mock.calls[0][4]).toBe(current.draft.offerId);
  expect(screen.queryByRole('status', { name: /^Apply the .*settings\?$/ })).toBeNull();
});

it('saves the newly selected offer after an uncertain save of the previous one (1.4.3)', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.manage = true;
  const current = detail('SYNTHETIC_OFFER_SWITCH');
  seams.detail.mockResolvedValue(current);
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.offers = [
    { id: current.draft.offerId, value: 'Offer A', updatedAt: 'now' },
    { id: OFFER_B, value: 'Offer B', updatedAt: 'now' }
  ];
  // Offer B has no profile until the second save writes one; the form reads it back.
  let savedB = false;
  seams.defaults.mockImplementation(async (_team, offerId) =>
    offerId === current.draft.offerId
      ? { config: current.draft, subConfig: launchConfig().subConfig, version: '17' }
      : offerId === OFFER_B && savedB
        ? { config: current.draft, subConfig: launchConfig().subConfig, version: '1' }
        : null
  );
  seams.setDefaults
    .mockRejectedValueOnce(new TeamApiError('INVALID_RESPONSE', false))
    .mockImplementationOnce(async () => {
      savedB = true;
      return { version: '1' };
    });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const save = await screen.findByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(seams.setDefaults).toHaveBeenCalledOnce());
  const choose = screen.getByRole('button', { name: 'Choose Offer B' }) as HTMLButtonElement;
  await waitFor(() => expect(choose.disabled).toBe(false));
  fireEvent.click(choose);
  await waitFor(() => expect(seams.defaults).toHaveBeenCalledWith(TEAM, OFFER_B));
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText('Offer settings saved');
  const [first, second] = seams.setDefaults.mock.calls;
  expect(first[4]).toBe(current.draft.offerId);
  expect(second[4]).toBe(OFFER_B);
  expect(second[1]).toBeNull();
  expect(second[2]).not.toBe(first[2]);
});

it('reviews a conflict in the selected offer rather than the workspace profile', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.manage = true;
  const current = detail('SYNTHETIC_OFFER_CONFLICT');
  seams.detail.mockResolvedValue(current);
  seams.offers = [{ id: current.draft.offerId, value: 'Offer A', updatedAt: 'now' }];
  seams.defaults.mockImplementation(async (_team, offerId) =>
    offerId
      ? {
          config: launchConfig({ minBudget: 10, budgetMode: 'manual', budgets: [10, 25, 30] }),
          subConfig: launchConfig().subConfig,
          version: '17'
        }
      : null
  );
  seams.setDefaults
    .mockRejectedValueOnce(new TeamApiError('LAUNCH_VERSION_CONFLICT', false))
    .mockResolvedValueOnce({ version: '18' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const save = await screen.findByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  fireEvent.click(await screen.findByRole('button', { name: 'Review current defaults' }));
  await screen.findByText('Settings changed for offer “Offer A”');
  expect(screen.getByText('10 · 25 · 30')).toBeTruthy();
  expect(seams.defaults).toHaveBeenLastCalledWith(TEAM, current.draft.offerId);
  fireEvent.click(screen.getByRole('button', { name: 'Reviewed; keep my Launch draft' }));
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText('Offer settings saved');
  expect(seams.setDefaults.mock.calls[1][1]).toBe('17');
  expect(seams.setDefaults.mock.calls[1][4]).toBe(current.draft.offerId);
  expect(screen.getByText('Age: 45')).toBeTruthy();
});

it('initializes a new launch from a legacy general budget without inventing a minimum', async () => {
  seams.edit = true;
  seams.manage = true;
  seams.defaults.mockResolvedValue({
    config: { campaignCount: 3, maxBudget: 6 },
    subConfig: launchConfig().subConfig,
    version: '2'
  });
  seams.setDefaults.mockResolvedValue({ version: '3' });
  render(<LaunchSpace teamId={TEAM} query={{ ...query, launchId: 'new' }} />);
  await screen.findByText('Max budget: 6');
  await pressWhenReady('Save as general defaults');
  await screen.findByText('General settings saved');
  expect(seams.setDefaults.mock.calls[0][3].minBudget).toBeUndefined();
  expect(seams.setDefaults.mock.calls[0][3].campaignCount).toBe(3);
  expect(
    (screen.getByRole('button', { name: 'Save for offer' }) as HTMLButtonElement).disabled
  ).toBe(true);
});

it('shows current saved notes on an existing result without requiring regeneration or changing its historical snapshot', async () => {
  const config = launchConfig();
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  const note = {
    id: '80000000-0000-4000-8000-000000000001',
    title: 'Audience',
    text: 'First line\nSecond line'
  };
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    draft: { ...config, notes: [note] },
    activeRevision: {
      id: 'notes-existing-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-25T00:00:00Z'
    }
  });
  const write = vi.fn().mockResolvedValue(undefined);
  mockClipboard(write);
  render(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  const copy = await screen.findByRole('button', { name: 'Audience' });
  expect(screen.queryByText(/settings.*changed/i)).toBeNull();
  fireEvent.click(copy);
  await waitFor(() => expect(write).toHaveBeenCalledWith(note.text));
  expect(seams.generate).not.toHaveBeenCalled();
});

it.each(['unassigned', 'released', 'legacy_unknown', 'mismatch', 'unknown'] as const)(
  'allows generation independently of operational assignment (%s)',
  async state => {
    seams.edit = true;
    seams.realGeneration = true;
    const config = launchConfig();
    seams.accounts = [
      {
        id: launchSources.accountId,
        name: launchSources.social,
        agents: [{ id: config.agentRowId, agentId: launchSources.agentId }]
      }
    ];
    seams.offers = [{ id: config.offerId, value: launchSources.offer }];
    seams.buyers = [{ id: config.buyerId, value: launchSources.buyer }];
    seams.detail.mockResolvedValue(detail(config.originalUrl));
    seams.selection.mockResolvedValue(launchSources);
    // Generation persists the draft before submitting, regardless of assignment.
    seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
    if (state === 'unknown') seams.assignment.mockRejectedValue(new Error('offline'));
    else
      seams.assignment.mockResolvedValue({
        launchId: LAUNCH,
        version: '0',
        state: state === 'mismatch' ? 'assigned' : state,
        agentRowId: state === 'mismatch' ? 'different-rk' : null,
        sourceAgentRowId: config.agentRowId
      });
    render(<LaunchSpace teamId={TEAM} query={query} />);
    const generate = await screen.findByRole('button', { name: 'Generate launch' });
    await waitFor(() => expect(seams.assignment).toHaveBeenCalledWith(TEAM, LAUNCH));
    await waitFor(() => expect(generate).toHaveProperty('disabled', false));
    fireEvent.click(generate);
    await waitFor(() => expect(seams.generate).toHaveBeenCalled());
    expect(seams.setAssignment).not.toHaveBeenCalled();
  }
);

async function renderAfterSourceChanged(refusals: number) {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig();
  seams.accounts = [
    {
      id: launchSources.accountId,
      name: launchSources.social,
      agents: [{ id: config.agentRowId, agentId: launchSources.agentId }]
    }
  ];
  seams.offers = [{ id: config.offerId, value: launchSources.offer }];
  seams.buyers = [{ id: config.buyerId, value: launchSources.buyer }];
  seams.detail.mockResolvedValue(detail(config.originalUrl));
  seams.selection.mockResolvedValue(launchSources);
  seams.refreshSources.mockResolvedValue(launchSources);
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.assignment.mockResolvedValue({
    launchId: LAUNCH,
    version: '0',
    state: 'unassigned',
    agentRowId: null,
    sourceAgentRowId: config.agentRowId
  });
  const { TeamApiError } = await import('../apps/web/src/api/team');
  for (let i = 0; i < refusals; i++)
    seams.generate.mockRejectedValueOnce(new TeamApiError('SOURCE_CHANGED', false));
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const generate = await screen.findByRole('button', { name: 'Generate launch' });
  await waitFor(() => expect(generate).toHaveProperty('disabled', false));
  fireEvent.click(generate);
  await waitFor(() => expect(seams.refreshSources).toHaveBeenCalled());
}

it('refreshes stale sources after a SOURCE_CHANGED refusal and generates again unasked', async () => {
  // Beta 2026-11-09: restitch screens changed after the snapshot; Retry resent the stale
  // snapshot forever and the page said "the file changed, open it again". next QA
  // 2026-11-17: the refreshed sources then waited for a second click behind a notice the
  // member had to read; the one click now goes through.
  await renderAfterSourceChanged(1);
  await waitFor(() => expect(seams.generate).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/press Generate again/)).toBeNull();
  expect(screen.queryByText(/open it again/i)).toBeNull();
});

it('asks for the click itself only when the sources change again under the silent retry', async () => {
  await renderAfterSourceChanged(2);
  expect(await screen.findByText(/Sources are refreshed — press Generate again/)).toBeTruthy();
  expect(seams.generate).toHaveBeenCalledTimes(2);
});

it('explains a regenerate click while the copied launch sources are still being checked', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig();
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    draft: { ...config, maxBudget: config.maxBudget + 100 },
    activeRevision: {
      id: 'copied-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-28T00:00:00Z'
    }
  });
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  seams.accounts = [
    {
      id: sources.accountId,
      name: sources.social,
      agents: [{ id: config.agentRowId, agentId: sources.agentId }]
    }
  ];
  seams.offers = [{ id: config.offerId, value: sources.offer }];
  seams.buyers = [{ id: config.buyerId, value: sources.buyer }];
  let finishSources!: (value: typeof sources) => void;
  const pendingSources = new Promise<typeof sources>(resolve => {
    finishSources = resolve;
  });
  seams.selection.mockReturnValue(pendingSources);
  render(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  await waitFor(() => expect(seams.selection).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole('button', { name: 'Generate update' }));
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'Checking launch sources…'
  );
  expect(launchAction).toHaveBeenCalledWith(
    { flowId: expect.any(String) },
    'generate',
    'blocked',
    'WRONG_STATE'
  );
  expect(seams.generate).not.toHaveBeenCalled();
  await act(async () => {
    finishSources(sources);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate update' }));
  expect(await screen.findByRole('region', { name: 'Update launch?' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['single', 'bulk'] as const)(
  'honors the saved warning suppression for %s list deletion',
  async mode => {
    seams.delete = true;
    const second = '79999999-0000-4000-8000-000000000003';
    const rows = mode === 'bulk' ? [listLaunch(), listLaunch(second)] : [listLaunch()];
    seams.list.mockResolvedValue({ items: rows, nextCursor: null });
    seams.archiveWarning.mockResolvedValue({
      hasCatalog: true,
      hasRestitch: true,
      suppressed: true
    });
    seams.archive.mockResolvedValue(undefined);
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    await screen.findAllByRole('button', { name: 'Launch actions' });
    if (mode === 'single') {
      fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete launch' }));
    } else {
      for (const checkbox of screen.getAllByRole('checkbox', { name: 'Select launch' }))
        fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole('button', { name: 'Delete selected launches (2)' }));
    }
    await waitFor(() => expect(seams.archive).toHaveBeenCalledTimes(rows.length));
    expect(screen.queryByRole('checkbox', { name: 'Do not show again' })).toBeNull();
    expect(seams.archive.mock.calls.every(call => call[4] === true)).toBe(true);
    expect(seams.archive.mock.calls.map(call => call[1])).toEqual(rows.map(row => row.id));
  }
);

it('does not auto-delete after permission loss while a suppressed warning is loading', async () => {
  seams.delete = true;
  seams.list.mockResolvedValue({ items: [listLaunch()], nextCursor: null });
  let resolveWarning!: (value: {
    hasCatalog: boolean;
    hasRestitch: boolean;
    suppressed: boolean;
  }) => void;
  seams.archiveWarning.mockReturnValue(
    new Promise(resolve => {
      resolveWarning = resolve;
    })
  );
  const view = render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete launch' }));
  seams.delete = false;
  view.rerender(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  await act(async () => resolveWarning({ hasCatalog: true, hasRestitch: false, suppressed: true }));
  expect(seams.archive).not.toHaveBeenCalled();
  expect(screen.queryByRole('checkbox', { name: 'Do not show again' })).toBeNull();
});

it('preserves Today and search when returning to launches, scoped to actor and workspace', async () => {
  const query = emptyTeamRouteQuery();
  const first = render(<LaunchSpace teamId={TEAM} query={query} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Today' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
    target: { value: 'needle' }
  });
  const today = quickRangeValue('today', new Date());
  if (today.kind !== 'range') throw new Error('Expected range');
  await waitFor(() =>
    // Nothing matches, so the other keyboard layout is asked too; the typed words come first.
    expect(seams.list).toHaveBeenCalledWith(TEAM, {
      sort: 'created',
      search: 'needle',
      from: today.from,
      to: today.to
    })
  );
  first.unmount();
  seams.list.mockClear();
  const returned = render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true')
  );
  expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe(
    'needle'
  );
  await waitFor(() =>
    expect(seams.list).toHaveBeenCalledWith(TEAM, {
      sort: 'created',
      search: 'needle',
      from: today.from,
      to: today.to
    })
  );
  returned.rerender(<LaunchSpace teamId="another-team" query={query} />);
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith('another-team', { search: '', sort: 'created' })
  );
  returned.unmount();
  seams.actor = 'actor-b';
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() =>
    expect(seams.list).toHaveBeenLastCalledWith(TEAM, { sort: 'created', search: '' })
  );
  expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe('');
});

it.each(['section', 'outside while saving', 'save failure'] as const)(
  'keeps the latest new draft until saved on %s',
  async exit => {
    const { useBrowserRoute, navigateTo } = await import('../apps/web/src/lib/navigation');
    const { buildTeamRoute, parseTeamRoute } = await import('../apps/web/src/team/routes');
    seams.edit = true;
    const draftPath = buildTeamRoute({
      spaceId: TEAM,
      section: 'launches',
      query: { ...query, launchId: 'new', launchTab: 'settings' }
    });
    const tasksPath = buildTeamRoute({
      spaceId: TEAM,
      section: 'tasks',
      query: emptyTeamRouteQuery()
    });
    window.history.replaceState({}, '', draftPath);
    let resolveSave!: (result: { id: string; version: string }) => void;
    let rejectSave!: (error: Error) => void;
    let savedConfig!: LaunchDetail['draft'];
    seams.save.mockImplementation((input: { config: LaunchDetail['draft'] }) => {
      savedConfig = input.config;
      return new Promise((resolve, reject) => {
        resolveSave = resolve;
        rejectSave = reject;
      });
    });
    seams.detail.mockImplementation(async () => ({
      ...detail('https://example.invalid'),
      draft: savedConfig
    }));
    function Host() {
      const parsed = parseTeamRoute(useBrowserRoute());
      return parsed?.kind === 'space' && parsed.section === 'launches' ? (
        <LaunchSpace teamId={TEAM} query={parsed.query} />
      ) : (
        <p>Other section</p>
      );
    }
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      render(<Host />);
      fireEvent.click(await screen.findByRole('button', { name: 'Age 50' }));
      if (exit === 'outside while saving') {
        await waitFor(() => expect(seams.save).toHaveBeenCalledOnce());
        const overlay = document.querySelector('.ui-overlay');
        if (!overlay) throw new Error('Missing overlay');
        fireEvent.mouseDown(overlay);
      } else act(() => navigateTo(tasksPath));
      await waitFor(() => expect(seams.save).toHaveBeenCalledOnce());
      expect(screen.getByRole('dialog', { name: 'Launches' })).toBeTruthy();
      expect(savedConfig.age).toBe(50);
      if (exit === 'save failure') {
        await act(async () => rejectSave(new Error('offline')));
        expect(screen.getByRole('dialog', { name: 'Launches' })).toBeTruthy();
        expect(screen.getByText('Age: 50')).toBeTruthy();
        expect(window.location.pathname + window.location.search).toBe(draftPath);
      } else {
        await act(async () => resolveSave({ id: LAUNCH, version: '1' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Launches' })).toBeNull());
        if (exit === 'section')
          expect(window.location.pathname + window.location.search).toBe(tasksPath);
      }
      expect(seams.save).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
      window.history.replaceState({}, '', '/');
    }
  }
);

it('keeps every typed character of a fast search while the board crossfades (1.8.2)', async () => {
  const { resetNavigationForTests } = await import('../apps/web/src/lib/navigation');
  resetNavigationForTests();
  // As a browser does: the update runs a frame later, after the old picture is taken.
  const transitions: Promise<void>[] = [];
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: (update: () => Promise<void> | void) => {
      let finish!: () => void;
      const finished = new Promise<void>(resolve => {
        finish = resolve;
      });
      transitions.push(finished);
      setTimeout(() => void Promise.resolve(update()).finally(finish), 16);
      return { finished, ready: Promise.resolve(), updateCallbackDone: finished };
    }
  });
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    const box = (await screen.findByRole('searchbox', { name: 'Search' })) as HTMLInputElement;
    for (const value of ['q', 'qa', 'qa-', 'qa-p', 'qa-pe', 'qa-per', 'qa-perc', 'qa-percy'])
      fireEvent.change(box, { target: { value } });
    await waitFor(() =>
      expect(seams.list).toHaveBeenCalledWith(TEAM, { sort: 'created', search: 'qa-percy' })
    );
    // Every crossfade has run its update: none of them may put an older value back.
    await act(async () => {
      for (let seen = -1; seen !== transitions.length;) {
        seen = transitions.length;
        await Promise.all(transitions);
      }
    });
    expect(box.value).toBe('qa-percy');
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition');
    Reflect.deleteProperty(document, 'visibilityState');
    resetNavigationForTests();
  }
});

it('keeps the date filter and reports where to find a scheduled copy', async () => {
  const { ToastContextOverride } = await import('../apps/web/src/components/toast');
  seams.edit = true;
  const copyId = '79999999-0000-4000-8000-000000000009';
  const copied = {
    ...detail('https://example.invalid'),
    id: copyId,
    draft: { ...launchConfig(), launchDate: '2026-11-01' }
  };
  seams.detail.mockImplementation(async (_team, id) =>
    id === copyId ? copied : detail('https://example.invalid')
  );
  let resolveCopy!: (value: { id: string; version: string }) => void;
  seams.copy.mockReturnValue(
    new Promise(resolve => {
      resolveCopy = resolve;
    })
  );
  const push = vi.fn().mockReturnValue(1);
  render(
    <ToastContextOverride value={{ toasts: [], push, update: vi.fn(), dismiss: vi.fn() }}>
      <LaunchSpace teamId={TEAM} query={query} />
    </ToastContextOverride>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Today' }));
  const button = await screen.findByRole('button', { name: 'Copy launch' });
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.click(button);
  await waitFor(() => expect(seams.copy).toHaveBeenCalledOnce());
  const overlay = document.querySelector('.ui-overlay');
  if (!overlay) throw new Error('Missing copy overlay');
  fireEvent.mouseDown(overlay);
  expect(screen.getByRole('dialog', { name: 'Launches' })).toBeTruthy();
  await act(async () => resolveCopy({ id: copyId, version: '1' }));
  await waitFor(() => expect(push).toHaveBeenCalledOnce());
  const notice = push.mock.calls[0][0];
  const { formatDayValue } = await import('../apps/web/src/format');
  expect(notice.text).toContain(formatDayValue('2026-11-01', 'en-US'));
  expect(notice.text).not.toContain('2026-11-01');
  expect(notice.action).toBeUndefined();
  expect(window.location.search).toContain(copyId);
  expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
  expect(seams.copy).toHaveBeenCalledOnce();
});

// 1.4.3, found on next: a Launch that was never generated (and every copy of one) has
// no saved source snapshot. Its sources were resolved live, then a re-read of the same
// draft wiped them back to null, nothing resolved them again, and Generate was refused
// with a bare «Перевірте значення» that pointed at no field.
it('keeps or re-resolves the sources of a never-generated launch and generates it', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig();
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  seams.accounts = [
    {
      id: sources.accountId,
      name: sources.social,
      agents: [{ id: config.agentRowId, agentId: sources.agentId }]
    }
  ];
  seams.offers = [{ id: config.offerId, value: sources.offer }];
  seams.buyers = [{ id: config.buyerId, value: sources.buyer }];
  const current: LaunchDetail = {
    ...detail(config.originalUrl),
    workStatus: 'todo',
    draft: config,
    expectedSourceSnapshot: null
  };
  seams.detail.mockImplementation(async () => current);
  seams.selection.mockResolvedValue(sources);
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.generate.mockImplementation(() => new Promise(() => {}));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.selection).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate launch' })).toHaveProperty(
      'disabled',
      false
    )
  );
  // A re-read of the same draft at a newer version (an assignment or a status write):
  // the server still has no snapshot for it.
  seams.detail.mockImplementation(async () => ({ ...current, version: '2' }));
  const reads = seams.detail.mock.calls.length;
  seams.revision++;
  view.rerender(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail.mock.calls.length).toBeGreaterThan(reads));
  await act(async () => {
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate launch' })).toHaveProperty(
      'disabled',
      false
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  await waitFor(() => expect(seams.generate).toHaveBeenCalledOnce());
  expect(screen.queryByText('Check the value')).toBeNull();
  expect(new URLSearchParams(window.location.search).get('launchTab')).toBe('result');
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  expect(await screen.findByText('Preparing your result')).toBeTruthy();
  expect(new URLSearchParams(window.location.search).get('launchTab')).toBe('result');
  expect(screen.getAllByRole('button', { name: /Copy Campaign name/ }).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Copy Advertising URL' })).toBeNull();
});

it('names what is missing instead of a bare «check the value» when sources cannot be looked up', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig();
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    draft: config,
    expectedSourceSnapshot: null
  });
  seams.selection.mockRejectedValue(new TeamApiError('NOT_FOUND', false));
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.selection).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate launch' })).toHaveProperty(
      'disabled',
      false
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  expect(
    await screen.findByText(
      'The ad account, offer, buyer or creative could not be looked up. Choose «Refresh sources» and generate again.'
    )
  ).toBeTruthy();
  expect(seams.generate).not.toHaveBeenCalled();
  expect(screen.queryByText('Check the value')).toBeNull();
});

it('drops «Check these fields» once the named field passes, as its caption does (1.8.2)', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig({ originalUrl: 'not a link' });
  // The autosave stays in flight: the banner must follow the draft, not a later read.
  seams.save.mockReturnValue(new Promise(() => {}));
  seams.saveWorkingCopy.mockReturnValue(new Promise(() => {}));
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    draft: config,
    expectedSourceSnapshot: null
  });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate launch' })).toHaveProperty(
      'disabled',
      false
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Generate launch' }));
  expect(await screen.findByText('Check these fields: URL.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Synthetic URL' }));
  await waitFor(() => expect(screen.queryByText('Check these fields: URL.')).toBeNull());
  expect(seams.generate).not.toHaveBeenCalled();
});

it('correlates a copied regeneration preview with its new request, not the previous generation', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const clipboardWrite = vi.fn().mockResolvedValue(undefined);
  mockClipboard(clipboardWrite);
  const config = launchConfig();
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  seams.accounts = [
    {
      id: sources.accountId,
      name: sources.social,
      agents: [{ id: config.agentRowId, agentId: sources.agentId }]
    }
  ];
  seams.offers = [{ id: config.offerId, value: sources.offer }];
  seams.buyers = [{ id: config.buyerId, value: sources.buyer }];
  seams.selection.mockResolvedValue(sources);
  seams.detail.mockResolvedValue({
    ...detail(config.originalUrl),
    draft: { ...config, maxBudget: 60 },
    expectedSourceSnapshot: sources,
    generation: {
      id: 'old-generation',
      requestKey: 'old-request',
      state: 'succeeded',
      stage: 'result_committed',
      stateVersion: '1',
      progress: null,
      errorCode: null,
      childOperationIds: []
    },
    activeRevision: {
      id: 'old-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-10-28T00:00:00Z'
    }
  });
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.generate.mockImplementation(() => new Promise(() => {}));
  render(<LaunchSpace teamId={TEAM} query={{ ...query, launchTab: 'result' }} />);
  const regenerate = await screen.findByRole('button', { name: 'Generate update' });
  await waitFor(() => expect(regenerate).toHaveProperty('disabled', false));
  fireEvent.click(regenerate);
  fireEvent.click(await screen.findByRole('button', { name: 'Update launch' }));
  await waitFor(() => expect(seams.generate).toHaveBeenCalledOnce());
  expect(await screen.findByText('Preparing your result')).toBeTruthy();
  const previewCopy = screen.getAllByRole('button', { name: /Copy Campaign name/ })[0];
  fireEvent.click(previewCopy);
  await waitFor(() => expect(clipboardWrite).toHaveBeenCalledOnce(), { timeout: 1000 });
  await waitFor(() =>
    expect(launchAction).toHaveBeenCalledWith(
      { flowId: seams.generate.mock.calls[0][3], launchId: LAUNCH, generationId: undefined },
      'copy_field',
      'success',
      undefined,
      'campaign_name'
    )
  );
});

it('shows the accepted batch generation on a stale draft card without starting a browser media worker', async () => {
  seams.edit = true;
  seams.actor = batchUuid(2);
  setPrivateCacheScope(seams.actor, 'team');
  seams.list.mockResolvedValue({
    items: [{ ...listLaunch(), hasResult: false }],
    nextCursor: null
  });
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select launch' }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate selected (1)' }));
  await waitFor(() => expect(seams.batchSubmit).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(document.querySelector('.launch-card')?.textContent).toContain('Preparing launch')
  );
  expect(seams.detail).not.toHaveBeenCalled();
  expect(seams.generate).not.toHaveBeenCalled();
});
it('observes an accepted ten-item batch in a hidden tab when both list endpoints fail', async () => {
  seams.edit = true;
  seams.actor = batchUuid(2);
  setPrivateCacheScope(seams.actor, 'team');
  const selected = Array.from({ length: 10 }, (_, n) => ({
    ...listLaunch(batchUuid(100 + n)),
    hasResult: false
  }));
  seams.list.mockResolvedValue({ items: selected, nextCursor: null });
  let accepted: ReturnType<typeof batchReceipt> | null = null;
  seams.batchSubmit.mockImplementation(async command => {
    accepted = batchReceipt(command);
    return accepted;
  });
  seams.batchRead.mockImplementation(async () => accepted);
  render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  for (const box of await screen.findAllByRole('checkbox', { name: 'Select launch' }))
    fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Generate selected (10)' }));
  await waitFor(() => expect(seams.batchSubmit).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByText('Batch · 0 of 10 finished')).toBeTruthy());
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  seams.list.mockRejectedValue(new TypeError('offline'));
  seams.batchList.mockRejectedValue(new TypeError('offline'));
  accepted = {
    ...accepted!,
    items: accepted!.items.map(item => ({
      ...item,
      generation: {
        ...item.generation!,
        state: 'succeeded',
        stage: 'result_committed',
        stateVersion: '2'
      }
    }))
  };
  vi.useFakeTimers();
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByText('Batch · 10 of 10 finished')).toBeTruthy();
    expect(seams.batchSubmit).toHaveBeenCalledOnce();
    expect(seams.generate).not.toHaveBeenCalled();
  } finally {
    visibility.mockRestore();
  }
});

it('does not dispatch a batch when permission disappears while its module is loading', async () => {
  seams.edit = true;
  seams.list.mockResolvedValue({
    items: [{ ...listLaunch(), hasResult: false }],
    nextCursor: null
  });
  const view = render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select launch' }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate selected (1)' }));
  seams.edit = false;
  view.rerender(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
  await act(async () => {});
  expect(seams.detail).not.toHaveBeenCalled();
  expect(seams.generate).not.toHaveBeenCalled();
  expect(seams.batchSubmit).not.toHaveBeenCalled();
});

it('does not carry a pending batch import across sign-out and sign-in of the same actor', async () => {
  const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope.js');
  setPrivateCacheScope('actor-a', 'team');
  try {
    seams.edit = true;
    seams.list.mockResolvedValue({
      items: [{ ...listLaunch(), hasResult: false }],
      nextCursor: null
    });
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select launch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate selected (1)' }));
    setPrivateCacheScope(null, '');
    setPrivateCacheScope('actor-a', 'team');
    await act(async () => {});
    expect(seams.detail).not.toHaveBeenCalled();
    expect(seams.generate).not.toHaveBeenCalled();
    expect(seams.batchSubmit).not.toHaveBeenCalled();
  } finally {
    setPrivateCacheScope(null, '');
  }
});

/**
 * Found on next 2026-11-21: a Launch closed while its detail was still being read left
 * «Preparing launch…» over the list for good — the late reply belonged to a closed session
 * and nothing else cleared the flag.
 */
it('does not keep saying it is preparing a Launch that was closed before its read came back', async () => {
  let reply: (value: unknown) => void = () => undefined;
  seams.detail.mockReturnValue(new Promise(resolve => (reply = resolve)));
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  await waitFor(() => expect(seams.detail).toHaveBeenCalled());
  view.rerender(<LaunchSpace teamId={TEAM} query={{ ...emptyTeamRouteQuery(), launchId: null }} />);
  await act(async () => reply(detail('https://example.test/closed')));
  await waitFor(() => expect(seams.list).toHaveBeenCalled());
  const busyLine = () =>
    [...document.querySelectorAll('p[role="status"]')].filter(
      node => node.textContent === 'Preparing launch…'
    );
  await waitFor(() => expect(busyLine()).toHaveLength(0));
});

it('makes a task of the selected launches, names them in its brief and opens it', async () => {
  // Owner, 2026-12-05: «з виділених запусків… натиснути створити завдання і це засовує
  // запуски в опис і показує нам це завдання нове».
  seams.edit = true;
  const second = '79999999-0000-4000-8000-000000000003';
  seams.list.mockResolvedValue({ items: [listLaunch(), listLaunch(second)], nextCursor: null });
  const createTask = vi
    .spyOn(teamApi, 'createTask')
    .mockResolvedValue({ id: 'task-made', title: 'Offer' } as never);
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    await screen.findAllByRole('checkbox', { name: 'Select launch' });
    for (const checkbox of screen.getAllByRole('checkbox', { name: 'Select launch' }))
      fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Do to all' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    const input = createTask.mock.calls[0]![0];
    expect(input.teamId).toBe(TEAM);
    expect(input.title).toBe(`Offer ${LAUNCH} · g1 and 1 more`);
    expect(input.note!.split('\n')).toEqual([
      `${window.location.origin}/team/${TEAM}/launches?launch=${LAUNCH}`,
      `${window.location.origin}/team/${TEAM}/launches?launch=${second}`
    ]);
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('task')).toBe('task-made')
    );
  } finally {
    createTask.mockRestore();
  }
});

it("makes a task from a launch's card with the same link in its brief as from the selection", async () => {
  seams.edit = true;
  seams.list.mockResolvedValue({ items: [listLaunch()], nextCursor: null });
  const createTask = vi
    .spyOn(teamApi, 'createTask')
    .mockResolvedValue({ id: 'task-made', title: 'Offer' } as never);
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    expect(createTask.mock.calls[0]![0].note).toBe(
      `${window.location.origin}/team/${TEAM}/launches?launch=${LAUNCH}`
    );
  } finally {
    createTask.mockRestore();
  }
});

it('names the task a launch was made from on its card and opens it from the menu (096)', async () => {
  seams.list.mockResolvedValue({ items: [listLaunch()], nextCursor: null });
  const work = vi
    .spyOn(teamApi, 'listWorkTasks')
    .mockResolvedValue([
      { attemptId: null, launchId: LAUNCH, taskId: 'task-9', title: 'Brief 9', status: 'todo' }
    ]);
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    expect(await screen.findByText('Brief 9')).toBeTruthy();
    expect(work).toHaveBeenCalledWith(TEAM, { launchIds: [LAUNCH] }, expect.anything());
    fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open the task' }));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('task')).toBe('task-9')
    );
  } finally {
    work.mockRestore();
  }
});

it('shows a launch of one creative in its folder in the explorer (096)', async () => {
  const material = '79999999-0000-4000-8000-0000000000aa';
  seams.list.mockResolvedValue({
    items: [{ ...listLaunch(), creativeMaterialIds: [material] }],
    nextCursor: null
  });
  const search = vi
    .spyOn(teamApi, 'searchCatalog')
    .mockResolvedValue({ items: [{ id: material, parentFolderId: 'folder-7' }] } as never);
  try {
    render(<LaunchSpace teamId={TEAM} query={emptyTeamRouteQuery()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show in folder' }));
    await waitFor(() => {
      const query = new URLSearchParams(window.location.search);
      expect(window.location.pathname).toBe(`/team/${TEAM}`);
      expect(query.get('item')).toBe(material);
      expect(query.get('folder')).toBe('folder-7');
    });
  } finally {
    search.mockRestore();
  }
});

it('an offer saved from a generated launch keeps the note added after generation, and a new launch with that offer gets it', async () => {
  seams.edit = true;
  seams.manage = true;
  const config = launchConfig({ offerId: OFFER_B });
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  let current: LaunchDetail = {
    ...detail(config.originalUrl),
    draft: config,
    generation: {
      id: 'generation',
      requestKey: 'request',
      inputVersion: '1',
      state: 'succeeded',
      stage: 'result_committed',
      stateVersion: '2',
      progress: null,
      errorCode: null,
      childOperationIds: []
    },
    activeRevision: {
      id: 'generated-revision',
      revisionNo: 1,
      kind: 'generated',
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: {},
      catalog: null,
      createdAt: '2026-12-08T10:00:00Z'
    }
  } as LaunchDetail;
  seams.offers = [{ id: config.offerId, value: 'Offer A', updatedAt: 'now' }];
  let saved: { config: typeof config; subConfig: typeof config.subConfig; version: string } | null =
    null;
  seams.defaults.mockImplementation(async (_team: string, offerId?: string) =>
    offerId === config.offerId ? saved : null
  );
  seams.setDefaults.mockImplementation(
    async (_team: string, _version: string | null, _key: string, values: typeof config) => {
      saved = { config: values, subConfig: values.subConfig, version: '2' };
      return { version: '2' };
    }
  );
  seams.detail.mockImplementation(async () => current);
  seams.save.mockImplementation(async (input: { config: typeof config }) => {
    current = { ...current, version: String(Number(current.version) + 1), draft: input.config };
    return { id: current.id, version: current.version };
  });
  const view = render(<LaunchSpace teamId={TEAM} query={query} />);
  const add = await screen.findByRole('button', { name: 'Add note' });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  expect(screen.getByText('Notes: SYNTHETIC_NOTE')).toBeTruthy();
  const save = screen.getByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText('Offer settings saved');
  expect(seams.setDefaults).toHaveBeenCalledOnce();
  expect(seams.setDefaults.mock.calls[0][3].notes).toEqual([
    expect.objectContaining({ text: 'SYNTHETIC_NOTE' })
  ]);
  expect(seams.setDefaults.mock.calls[0][4]).toBe(OFFER_B);
  view.unmount();

  // A new launch that picks the same offer is offered the saved settings, note included.
  const NEW = '79999999-0000-4000-8000-0000000000e2';
  let created: LaunchDetail | null = null;
  seams.save.mockImplementation(async (input: { config: typeof config }) => {
    created = {
      ...detail(input.config.originalUrl ?? ''),
      id: NEW,
      version: String(Number(created?.version ?? '0') + 1),
      draft: input.config
    } as LaunchDetail;
    return { id: NEW, version: created.version };
  });
  seams.detail.mockImplementation(async () => created);
  const { useBrowserRoute } = await import('../apps/web/src/lib/navigation');
  const { buildTeamRoute, parseTeamRoute } = await import('../apps/web/src/team/routes');
  window.history.replaceState(
    {},
    '',
    buildTeamRoute({
      spaceId: TEAM,
      section: 'launches',
      query: { ...query, launchId: 'new', launchTab: 'settings' }
    })
  );
  function Host() {
    const parsed = parseTeamRoute(useBrowserRoute());
    return parsed?.kind === 'space' ? <LaunchSpace teamId={TEAM} query={parsed.query} /> : null;
  }
  try {
    const fresh = render(<Host />);
    const choose = await screen.findByRole('button', { name: 'Choose Offer B' });
    await waitFor(() => expect((choose as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText('Notes:')).toBeTruthy();
    // Choosing the offer is the first edit: autosave creates the launch while the profile is read.
    fireEvent.click(choose);
    const proposal = await screen.findByRole('status', { name: /^Apply the .*settings\?$/ });
    fireEvent.click(within(proposal).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Notes: SYNTHETIC_NOTE')).toBeTruthy();
    await waitFor(() =>
      expect(seams.save.mock.calls.at(-1)?.[0].config.notes).toEqual([
        expect.objectContaining({ text: 'SYNTHETIC_NOTE' })
      ])
    );
    fresh.unmount();
  } finally {
    window.history.replaceState({}, '', '/');
  }
}, 30_000);

it('says beside the buttons when the offer profile did not keep the note, instead of a silent success', async () => {
  seams.edit = true;
  seams.manage = true;
  const config = launchConfig({ offerId: OFFER_B });
  seams.offers = [{ id: OFFER_B, value: 'Offer B', updatedAt: 'now' }];
  seams.detail.mockResolvedValue({ ...detail(config.originalUrl), draft: config });
  seams.save.mockImplementation(async () => ({ id: LAUNCH, version: '2' }));
  // The write answers, but the stored profile comes back without the note.
  seams.defaults.mockImplementation(async (_team: string, offerId?: string) =>
    offerId ? { config: launchConfig(), subConfig: config.subConfig, version: '3' } : null
  );
  seams.setDefaults.mockResolvedValue({ version: '3' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const add = await screen.findByRole('button', { name: 'Add note' });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const save = screen.getByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  const alert = await screen.findByText('The offer settings were not saved. Try again.', {
    selector: '[role="alert"]'
  });
  expect(alert.closest('.launch-defaults-actions')).toBeTruthy();
  expect(screen.queryByText('Offer settings saved')).toBeNull();
}, 30_000);

it('takes quick=1 away quietly, by a replacement, from someone who may not make catalogs (096)', async () => {
  const { useBrowserRoute } = await import('../apps/web/src/lib/navigation');
  const { buildTeamRoute, emptyTeamRouteQuery, parseTeamRoute } =
    await import('../apps/web/src/team/routes');
  window.history.replaceState(
    {},
    '',
    buildTeamRoute({
      spaceId: TEAM,
      section: 'launches',
      query: { ...emptyTeamRouteQuery(), quick: true }
    })
  );
  const entries = window.history.length;
  function Host() {
    const parsed = parseTeamRoute(useBrowserRoute());
    return parsed?.kind === 'space' ? <LaunchSpace teamId={TEAM} query={parsed.query} /> : null;
  }
  try {
    render(<Host />);
    await waitFor(() => expect(window.location.search).not.toContain('quick'));
    expect(window.location.pathname).toContain('/launches');
    expect(window.history.length).toBe(entries);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    window.history.replaceState({}, '', '/');
  }
});

/* О14: the upload belongs to the launch, not to its window. */
const NEW_CREATIVE = '79999999-0000-4000-8000-0000000000c1';
async function dropIntoLaunch() {
  seams.edit = true;
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
  seams.upload.mockImplementationOnce(
    () => new Promise((resolve, reject) => (settle = { resolve, reject }))
  );
  const saved: LaunchDetail = {
    ...detail('https://example.invalid/creative'),
    workStatus: 'todo',
    draft: launchConfig({ method: 'catalog', originalUrl: 'https://example.invalid/creative' })
  };
  seams.detail.mockImplementation(async () => saved);
  seams.save.mockImplementation(async () => ({ id: LAUNCH, version: '2' }));
  const at = (next: Partial<typeof query>) => (
    <ToastProvider>
      <LaunchSpace teamId={TEAM} query={{ ...query, ...next }} />
    </ToastProvider>
  );
  const view = render(at({}));
  fireEvent.click(await screen.findByRole('button', { name: 'Drop creative' }));
  await screen.findByText('Creative on its way');
  await waitFor(() => expect(seams.upload).toHaveBeenCalledOnce());
  seams.save.mockClear();
  return { ...settle, at, view };
}
const savedCreatives = () =>
  seams.save.mock.calls.map(([input]) => JSON.stringify((input as { config: unknown }).config));

it('adds a creative to the launch although an old version was opened meanwhile', async () => {
  const { resolve, at, view } = await dropIntoLaunch();
  seams.detail.mockImplementationOnce(() => new Promise(() => {}));
  view.rerender(at({ revisionId: 'old-revision' }));
  await waitFor(() => expect(screen.queryByText('Creative on its way')).toBeNull());
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() =>
    expect(savedCreatives().some(config => config.includes(NEW_CREATIVE))).toBe(true)
  );
});

it('adds a creative to the launch closed while it was uploading, and says so', async () => {
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() =>
    expect(savedCreatives().some(config => config.includes(NEW_CREATIVE))).toBe(true)
  );
  expect(await screen.findByText('Creatives added to the launch: 1')).toBeTruthy();
});

it('says that a creative was lost after its launch was closed', async () => {
  const { reject, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  await act(async () => reject(new Error('offline')));
  expect(await screen.findByText(/^Not every creative was added to the launch\./u)).toBeTruthy();
  // Which launch it was is one press away.
  expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy();
  expect(seams.save).not.toHaveBeenCalled();
});

it('says nothing of a creative whose launch was deleted meanwhile', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  seams.detail.mockClear().mockRejectedValue(new TeamApiError('NOT_FOUND', false));
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() => expect(seams.detail).toHaveBeenCalledOnce());
  await act(async () => {});
  expect(screen.queryByText(/^Not every creative was added to the launch\./u)).toBeNull();
  expect(seams.save).not.toHaveBeenCalled();
});

/** The assistant starts a launch whose creative is still on its way. */
async function assistantStartsWhileUploading() {
  seams.actor = batchUuid(2);
  setPrivateCacheScope(seams.actor, 'team');
  seams.list.mockResolvedValue({
    items: [{ ...listLaunch(), method: 'other', hasResult: false }],
    nextCursor: null
  });
  const dropped = await dropIntoLaunch();
  dropped.view.rerender(dropped.at({ launchId: undefined }));
  await screen.findAllByRole('checkbox', { name: 'Select launch' });
  const said = vi.fn();
  const refused = vi.fn();
  await act(async () => {
    void seams.assistantRun!([{ launchId: LAUNCH, version: '1' }], batchUuid(9)).then(
      said,
      refused
    );
  });
  expect(seams.batchSubmit).not.toHaveBeenCalled();
  return { ...dropped, said, refused };
}

it('starts the assistant’s launch at the version its creative arrived in', async () => {
  const { resolve, said } = await assistantStartsWhileUploading();
  const before = await seams.detail();
  seams.save.mockImplementation(async ({ config }: { config: LaunchDraft }) => {
    seams.detail.mockImplementation(async () => ({ ...before, draft: config, version: '7' }));
    return { id: LAUNCH, version: '7' };
  });
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() => expect(seams.batchSubmit).toHaveBeenCalledOnce());
  expect(seams.batchSubmit.mock.calls[0]![0].items).toEqual([
    expect.objectContaining({ launchId: LAUNCH, expectedVersion: '7' })
  ]);
  await waitFor(() => expect(said).toHaveBeenCalledOnce());
});

it('does not tell the assistant a launch was started when the section was left first', async () => {
  const { resolve, view, said, refused } = await assistantStartsWhileUploading();
  view.rerender(
    <ToastProvider>
      <p>Tasks</p>
    </ToastProvider>
  );
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() => expect(refused).toHaveBeenCalledOnce());
  expect(said).not.toHaveBeenCalled();
  expect(seams.batchSubmit).not.toHaveBeenCalled();
});

it('gives the creative to the reopened form instead of writing under it', async () => {
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  await waitFor(() => expect(screen.queryByText('Creative on its way')).toBeNull());
  view.rerender(at({}));
  // Still on its way, so «Generate» waits for it here too.
  await screen.findByText('Creative on its way');
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() => expect(screen.queryByText('Creative on its way')).toBeNull());
  await waitFor(() =>
    expect(savedCreatives().some(config => config.includes(NEW_CREATIVE))).toBe(true)
  );
  expect(screen.queryByText('Creatives added to the launch: 1')).toBeNull();
});

it('saves the picture a launch without a named end makes, whatever the person’s own end is', async () => {
  seams.edit = true;
  seams.manage = true;
  seams.detail.mockResolvedValue({
    ...detail('SYNTHETIC_UNNAMED_END'),
    draft: launchConfig({
      method: 'catalog',
      catalog: {
        productCount: 5,
        restitchEnabled: true,
        finalDurationMode: 'random-30-40',
        customFinalDurationSeconds: null
      }
    })
  });
  seams.setDefaults.mockResolvedValue({ version: '1' });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  const save = await screen.findByRole('button', { name: 'Save for offer' });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(seams.setDefaults).toHaveBeenCalledOnce());
  expect(seams.setDefaults.mock.calls[0]![3]).toMatchObject({ catalog: { restitchTail: 'image' } });
});

it('writes the creative once the server answers again, although the save landed unanswered', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  seams.detail.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
    expect(savedCreatives()).toEqual([]);
    seams.save.mockImplementationOnce(async ({ config }: { config: LaunchDraft }) => {
      // It was written, and the answer was lost.
      const written = { ...(await seams.detail()), draft: config, version: '9' };
      seams.detail.mockImplementation(async () => written);
      throw new TeamApiError('BACKEND_UNREACHABLE', true);
    });
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
  } finally {
    vi.useRealTimers();
  }
  expect(await screen.findByText('Creatives added to the launch: 1')).toBeTruthy();
  expect(savedCreatives().filter(config => config.includes(NEW_CREATIVE))).toHaveLength(1);
});

it('writes the creative once the launch being generated takes changes again', async () => {
  const { TeamApiError } = await import('../apps/web/src/api/team');
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  seams.save.mockRejectedValueOnce(new TeamApiError('LAUNCH_BUSY', false));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
  } finally {
    vi.useRealTimers();
  }
  expect(await screen.findByText('Creatives added to the launch: 1')).toBeTruthy();
  expect(savedCreatives()).toHaveLength(2);
});

it('carries on a creative the launch could not take while it was generated, when the window closes', async () => {
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  const idle = await seams.detail();
  seams.detail.mockImplementation(async () => ({
    ...idle,
    generation: {
      id: 'active-generation',
      requestKey: 'request',
      inputVersion: '1',
      state: 'running',
      stage: 'catalog_creating',
      stateVersion: '1',
      progress: null,
      errorCode: null,
      childOperationIds: []
    }
  }));
  view.rerender(at({}));
  await screen.findByRole('region', { name: 'Generation progress' });
  // The open window takes the file, and its launch takes no changes yet.
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  window.history.replaceState({}, '', '/');
  clickLaunchClose();
  // One press leaves, and what is held does not call the person back.
  await waitFor(() => expect(window.location.pathname).toContain('/launches'));
  window.history.replaceState({}, '', '/');
  expect(seams.saveWorkingCopy).not.toHaveBeenCalled();
  expect(savedCreatives()).toEqual([]);
  seams.detail.mockImplementation(async () => idle);
  view.rerender(at({ launchId: undefined }));
  expect(await screen.findByText('Creatives added to the launch: 1')).toBeTruthy();
  expect(savedCreatives().filter(config => config.includes(NEW_CREATIVE))).toHaveLength(1);
});

it('says what came of an upload in another section of the space', async () => {
  const { reject, view } = await dropIntoLaunch();
  view.rerender(
    <ToastProvider>
      <p>Tasks</p>
    </ToastProvider>
  );
  await act(async () => reject(new Error('offline')));
  expect(await screen.findByText(/^Not every creative was added to the launch\./u)).toBeTruthy();
});

it('does not generate a launch from the list while its creative is on the way', async () => {
  seams.list.mockResolvedValue({
    items: [{ ...listLaunch(), hasResult: false }],
    nextCursor: null
  });
  const { resolve, at, view } = await dropIntoLaunch();
  view.rerender(at({ launchId: undefined }));
  fireEvent.click((await screen.findAllByRole('checkbox', { name: 'Select launch' }))[0]!);
  const generate = () =>
    screen.getByRole('button', { name: /Generate selected \(1\)/u }) as HTMLButtonElement;
  const closed = () => generate().disabled || generate().getAttribute('aria-disabled') === 'true';
  expect(closed()).toBe(true);
  await act(async () => resolve({ materialId: NEW_CREATIVE, state: 'succeeded' }));
  await waitFor(() => expect(closed()).toBe(false));
});

it('creating with the original video keeps the edits made by hand', async () => {
  seams.edit = true;
  seams.realGeneration = true;
  const config = launchConfig({
    method: 'catalog',
    catalog: {
      productCount: 5,
      restitchEnabled: true,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null
    }
  });
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  const generation = {
    id: 'generation',
    requestKey: 'request',
    inputVersion: '1',
    state: 'failed' as const,
    stage: 'restitching' as const,
    stateVersion: '2',
    progress: null,
    errorCode: 'RESTITCH_SOURCE_READ_FAILED',
    childOperationIds: []
  };
  const byHand = 'https://example.invalid/by-hand';
  const current = {
    ...detail(config.originalUrl),
    draft: config,
    generation,
    activeRevision: {
      id: 'made-before',
      revisionNo: 1,
      kind: 'generated' as const,
      config,
      sources: launchSources,
      baselineRevisionId: null,
      baseline: preview.value,
      overrides: { advertisingUrl: byHand },
      catalog: null,
      createdAt: '2026-12-15T00:00:00Z'
    }
  };
  seams.detail.mockResolvedValue(current);
  seams.save.mockResolvedValue({ id: LAUNCH, version: '2' });
  seams.generate.mockResolvedValue({});
  seams.originalVideo.mockResolvedValue({
    detail: { ...current, generation: { ...generation, state: 'canceled' } },
    config: { ...config, catalog: { ...config.catalog!, restitchEnabled: false } },
    sources: launchSources
  });
  render(<LaunchSpace teamId={TEAM} query={query} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Original instead' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Create with original video' }));
  await waitFor(() => expect(seams.generate).toHaveBeenCalled());
  expect(JSON.stringify(seams.generate.mock.calls[0])).toContain(byHand);
});

it('a restore keeps the note a colleague saved meanwhile', async () => {
  seams.edit = true;
  const note = (text: string) => [
    { id: '79999999-0000-4000-8000-0000000000e2', title: 'Pixel', text }
  ];
  const current = detail('https://example.invalid/current');
  const old = {
    ...current,
    activeRevision: { config: { ...current.draft, age: 20, notes: note('OLD_NOTE') } }
  };
  seams.detail
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(old)
    .mockResolvedValue({
      ...current,
      version: '2',
      draft: { ...current.draft, notes: note('COLLEAGUE_NOTE') }
    });
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore configuration' }));
  await screen.findByText(/^Will change: /u);
  // The row's own button comes first; the one that confirms stands under the row.
  fireEvent.click(screen.getAllByRole('button', { name: 'Restore configuration' })[1]!);
  await screen.findByText('Age: 20');
  expect(screen.getByText('Notes: COLLEAGUE_NOTE')).toBeTruthy();
});

it('a restore keeps a colleague’s newer note next to the one not saved yet', async () => {
  seams.edit = true;
  const note = (text: string) => [
    { id: '79999999-0000-4000-8000-0000000000e2', title: 'Pixel', text }
  ];
  const current = detail('https://example.invalid/current');
  const old = {
    ...current,
    activeRevision: { config: { ...current.draft, age: 20, notes: note('OLD_NOTE') } }
  };
  seams.detail
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(old)
    .mockResolvedValue({
      ...current,
      version: '2',
      draft: { ...current.draft, notes: note('COLLEAGUE_NOTE') }
    });
  seams.history.mockResolvedValue([
    {
      id: 'old-revision',
      revisionNo: 1,
      createdAt: '2025-02-03T10:00:00Z',
      kind: 'generated',
      state: 'succeeded'
    }
  ]);
  render(<LaunchSpace teamId={TEAM} query={query} />);
  await screen.findByText('Age: 45');
  const add = await screen.findByRole('button', { name: 'Add note' });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  // Before the real 500ms autosave: the page's own note is not saved yet.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(add);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Restore configuration' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Discard and restore' }));
  });
  expect(screen.getByText('Age: 20')).toBeTruthy();
  expect(screen.getByText(/^Notes: .*COLLEAGUE_NOTE/u).textContent).toContain('SYNTHETIC_NOTE');
  vi.useRealTimers();
});
describe('the accounts a launch chooses from', () => {
  const editor = detail('SYNTHETIC_ACCOUNTS_URL');
  const kept = {
    id: launchSources.accountId,
    name: launchSources.social,
    agents: [{ id: editor.draft.agentRowId, agentId: launchSources.agentId }]
  };
  const added = {
    id: 'social-new',
    name: 'New social',
    agents: [{ id: 'rk-new', agentId: '777' }]
  };
  const picker = () => screen.findByRole('button', { name: /^Choose account: / });
  const board = (shown = true) => <LaunchSpace teamId={TEAM} query={query} shown={shown} />;
  const chosen = `${kept.name}-${launchSources.agentId.slice(-3)}`;
  beforeEach(() => {
    seams.edit = true;
    seams.picksAccount = true;
    seams.accounts = [kept];
    seams.offers = [{ id: editor.draft.offerId, value: launchSources.offer }];
    seams.buyers = [{ id: editor.draft.buyerId, value: launchSources.buyer }];
    seams.selection.mockResolvedValue(launchSources);
    seams.detail.mockResolvedValue(editor);
  });

  it('offers a social and its ad account added in Accounts without a page reload', async () => {
    const view = render(board());
    fireEvent.click(await picker());
    expect(screen.queryByText('New social')).toBeNull();
    seams.accounts = [kept, added];
    seams.accountsRevision++;
    view.rerender(board());
    fireEvent.click(await screen.findByRole('button', { name: /New social/u }));
    expect(await screen.findByText('ID 777')).toBeTruthy();
  });

  it('follows a rename and a deletion', async () => {
    const view = render(board());
    expect((await picker()).textContent).toBe(chosen);
    seams.accounts = [{ ...kept, name: 'Renamed' }];
    seams.accountsRevision++;
    view.rerender(board());
    await waitFor(async () => expect((await picker()).textContent).toMatch(/^Renamed-/u));
    seams.accounts = [{ ...kept, agents: [] }];
    seams.accountsRevision++;
    view.rerender(board());
    await waitFor(() => expect(screen.queryByText(/^Renamed-/u)).toBeNull());
  });

  it('reads again when the section comes back on screen', async () => {
    const view = render(board());
    await picker();
    view.rerender(board(false));
    seams.accounts = [{ ...kept, name: 'Renamed' }];
    view.rerender(board());
    await waitFor(async () => expect((await picker()).textContent).toMatch(/^Renamed-/u));
  });

  it('keeps the list when the read fails, and says nothing over the board', async () => {
    const view = render(board());
    await picker();
    const reads = seams.accountsRead.mock.calls.length;
    seams.accountsRead.mockRejectedValueOnce(new Error('offline'));
    seams.accountsRevision++;
    view.rerender(board());
    await waitFor(() => expect(seams.accountsRead).toHaveBeenCalledTimes(reads + 1));
    await act(async () => undefined);
    expect((await picker()).textContent).toBe(chosen);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not let an older answer replace a newer one', async () => {
    const view = render(board());
    await picker();
    // The mock reads its list when the answer is let go, so the older one carries the old name.
    let releaseOld = () => {};
    let old: unknown[] = [];
    seams.accountsRead.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          releaseOld = () => {
            old = seams.accounts;
            seams.accounts = [kept];
            resolve();
          };
        })
    );
    seams.accountsRevision++;
    view.rerender(board());
    seams.accounts = [{ ...kept, name: 'Renamed' }];
    seams.accountsRevision++;
    view.rerender(board());
    await waitFor(async () => expect((await picker()).textContent).toMatch(/^Renamed-/u));
    await act(async () => releaseOld());
    seams.accounts = old;
    expect((await picker()).textContent).toMatch(/^Renamed-/u);
  });
});
