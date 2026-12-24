// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ROLE_PERMISSIONS,
  classifyCatalogImageName,
  type CatalogImageCapabilities,
  type CatalogImageImportJob,
  type CatalogImageStorage,
  type CatalogImageLibraryEntry
} from '@video-compressor/shared';
import type { CatalogImageClient } from '../apps/web/src/api/team-catalog-images';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { CatalogImageImport } from '../apps/web/src/team/product-catalog/CatalogImageImport';
import { requestCatalogImageGrant } from '../apps/web/src/team/product-catalog/useCatalogImageImport';
import { TeamApiError } from '../apps/web/src/api/team';
import { FolderPicker, type FolderPickerClient } from '../apps/web/src/team/catalog/FolderPicker';
import { analytics } from '../apps/web/src/analytics/service';

const transfer = vi.hoisted(() => ({ upload: vi.fn(async () => {}) }));
vi.mock('../apps/web/src/api/team-catalog-images', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/api/team-catalog-images')>()),
  uploadCatalogImage: transfer.upload
}));

const TEAM = '22000000-0000-4000-8000-0000000000aa';
const job = (state: CatalogImageImportJob['state'] = 'collecting'): CatalogImageImportJob => ({
  id: 'job',
  teamId: TEAM,
  sourceKind: 'local',
  state,
  revision: 1,
  counts: { total: 1, ready: 0, reused: 0, unclassified: 0, failed: 0, expired: 0 },
  entries: [
    {
      id: 'entry',
      clientFileKey: null,
      displayName: 'IMG_2031.png',
      declaredSize: 3,
      state: 'waiting_source',
      grantGeneration: 0,
      classification: classifyCatalogImageName('IMG_2031.png'),
      errorCode: null
    }
  ],
  hasMore: false,
  nextCursor: null
});

const emptyStorage = (): CatalogImageStorage => ({
  limitBytes: 100_000_000,
  limitImages: 500,
  usedBytes: 0,
  reservedBytes: 0,
  pendingDeletionBytes: 0,
  retainedBytes: 0,
  libraryBytes: 0,
  totalImages: 0,
  availableBytes: 100_000_000,
  teamBytes: 0,
  otherTeamBytes: 0
});
function fixture(enabled = true): CatalogImageClient {
  return {
    readStorage: vi.fn(async () => emptyStorage()),
    readLibrary: vi.fn(async () => ({
      items: [],
      total: 0,
      revision: 1,
      hasMore: false,
      nextCursor: null
    })),
    continueImport: vi.fn(async () => job('enumerating')),
    capabilities: vi.fn(async (): Promise<CatalogImageCapabilities> => ({
      enabled,
      importEnabled: enabled,
      canManage: true,
      contractVersion: 2,
      mode: 'v2'
    })),
    listImports: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    beginImport: vi.fn(async () => job()),
    appendManifest: vi.fn(async () => job()),
    seal: vi.fn(async () => job('sealed')),
    grant: vi.fn(async () => ({
      url: 'https://account.r2.cloudflarestorage.com/staging/key',
      headers: {},
      expiresAt: '2099-01-01T00:00:00Z',
      generation: 1
    })),
    delivered: vi.fn(async (): Promise<CatalogImageImportJob> => ({
      ...job('running'),
      entries: [{ ...job().entries[0]!, state: 'staged' }]
    })),
    getImport: vi.fn(async () => job('sealed')),
    cancel: vi.fn(async () => job('cancelled')),
    retry: vi.fn(async () => job('running')),
    dictionary: vi.fn(async () => ({
      items: [],
      total: 0,
      revision: 1,
      hasMore: false,
      nextCursor: null
    })),
    inventory: vi.fn(async () => ({ revision: 1, pairs: [], unclassified: 0, total: 0 })),
    remove: vi.fn(async () => ({
      items: [],
      total: 0,
      revision: 2,
      hasMore: false,
      nextCursor: null
    })),
    revoke: vi.fn(async () => ({
      items: [],
      total: 0,
      revision: 2,
      hasMore: false,
      nextCursor: null
    }))
  };
}

function mount(
  client: CatalogImageClient,
  options: {
    legacy?: React.ReactNode;
    legacySourceCount?: number | null | 'loading';
    legacySources?: () => Promise<readonly string[]>;
    onPool?: (count: number | null) => void;
    folderClient?: FolderPickerClient;
  } = {}
) {
  return render(
    <TeamProvider
      realtime={false}
      initialTeams={[
        {
          id: TEAM,
          name: 'Space',
          role: 'owner',
          permissions: DEFAULT_ROLE_PERMISSIONS.owner,
          connectionState: 'connected'
        }
      ]}
    >
      <CatalogImageImport
        teamId={TEAM}
        client={client}
        legacy={options.legacy}
        legacySourceCount={options.legacySourceCount}
        onPool={options.onPool ?? vi.fn()}
        legacySources={options.legacySources}
        folderClient={options.folderClient}
      />
    </TeamProvider>
  );
}

/** The one zone: on an empty screen itself, in the window, and as a line over chosen files. */
const ZONE = /Drop pictures here$/;
/** Alerts that say something: the zone keeps an empty one ready for a refused file. */
const alerts = () => screen.queryAllByRole('alert').filter(node => node.textContent);
const queued = (count: number) => screen.findByRole('list', { name: `Queued: ${count}` });
async function openSurface(name: string) {
  if (name === 'Picture storage') {
    // A manager has the button; a viewer has the same window in the menu.
    await screen.findByRole('button', { name: 'Image actions' });
    const manage = screen.queryByRole('button', { name: 'Manage images' });
    if (manage) return void fireEvent.click(manage);
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Image actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}
/** An empty screen is itself the way in: its zone takes the files, with no button above it. */
async function openUpload() {
  const way = await screen.findByRole('button', { name: /^Add images$|Drop pictures here$/ });
  if (way.textContent === 'Add images') fireEvent.click(way);
}
async function openStatus() {
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
}
function closeSurface() {
  fireEvent.keyDown(document, { key: 'Escape' });
}
async function openPictureActions() {
  fireEvent.click(await screen.findByRole('button', { name: /^Image actions:/ }));
}

it('keeps the gallery concise and preserves a queued selection when Add is closed', async () => {
  const client = fixture();
  mount(client);
  await screen.findByRole('button', { name: ZONE });
  expect(screen.queryByRole('button', { name: 'Add images' })).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy prompt' })).toBeNull();
  expect(screen.queryByText(/Processing:.*Pending cleanup:/)).toBeNull();
  await openUpload();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abc'], 'selected.png', { type: 'image/png' })]
    }
  });
  expect(await queued(1)).toBeTruthy();
  closeSurface();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abcd'], 'second.png', { type: 'image/png' })]
    }
  });
  expect(await queued(2)).toBeTruthy();
  expect(screen.getByText('selected.png')).toBeTruthy();
  expect(client.beginImport).not.toHaveBeenCalled();
  expect(transfer.upload).not.toHaveBeenCalled();
});

it('reads an unfinished server-side import again on its own', async () => {
  const client = fixture();
  const running = job('running');
  vi.mocked(client.listImports).mockResolvedValue({
    items: [running],
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.getImport).mockResolvedValue(running);
  mount(client);
  await waitFor(() => expect(client.listImports).toHaveBeenCalledTimes(1));
  // A folder import moves on the server; the dialog must not stay at «0 of N».
  await waitFor(() => expect(client.listImports).toHaveBeenCalledTimes(2), { timeout: 4500 });
}, 8000);

it('keeps an uncertain current import visible without opening history and only checks its result', async () => {
  const client = fixture();
  const uncertain = job('awaiting_reconciliation');
  vi.mocked(client.listImports).mockResolvedValue({
    items: [uncertain],
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.getImport).mockResolvedValue(uncertain);
  mount(client);
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
  await waitFor(() => expect(client.listImports).toHaveBeenCalledTimes(2));
  expect(await screen.findByText(/Status checked. The server has not confirmed/)).toBeTruthy();
  expect(client.retry).not.toHaveBeenCalled();
  expect(client.beginImport).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not hide an uncertain import when a completed upload is selected from history', async () => {
  const client = fixture();
  const uncertain = { ...job('awaiting_reconciliation'), id: 'uncertain-job' };
  const completed = {
    ...job('completed'),
    id: 'completed-job',
    counts: { ...job().counts, ready: 1 }
  };
  vi.mocked(client.listImports).mockResolvedValue({
    items: [uncertain, completed],
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.getImport).mockImplementation(async id =>
    id === completed.id ? completed : uncertain
  );
  mount(client);
  await screen.findByRole('button', { name: 'Check status' });
  await openSurface('Recent uploads');
  fireEvent.click(screen.getByRole('button', { name: /Completed.*1\/1/ }));
  await waitFor(() => expect(client.getImport).toHaveBeenCalledWith(completed.id));
  closeSurface();
  expect(await screen.findByRole('button', { name: 'Check status' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry unfinished pictures' })).toBeNull();
  expect(client.beginImport).not.toHaveBeenCalled();
  expect(client.retry).not.toHaveBeenCalled();
});

it('offers the upload only once there is something to upload, and takes it back with the last file', async () => {
  const client = fixture();
  mount(client);
  await openUpload();
  expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abc'], 'only.png', { type: 'image/png' })]
    }
  });
  expect(await screen.findByRole('button', { name: 'Upload' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /only\.png/ }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull());
  expect(client.beginImport).not.toHaveBeenCalled();
  expect(transfer.upload).not.toHaveBeenCalled();
});

it('opens live progress immediately and distinguishes transfer from server processing', async () => {
  const client = fixture();
  let finishTransfer!: () => void;
  transfer.upload.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        finishTransfer = resolve;
      })
  );
  const processing: CatalogImageImportJob = {
    ...job('running'),
    revision: 2,
    entries: [{ ...job().entries[0]!, state: 'staged' }]
  };
  vi.mocked(client.getImport).mockResolvedValue(processing);
  mount(client);
  await openUpload();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abc'], 'IMG_2031.png', { type: 'image/png' })]
    }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
  const progress = await screen.findByRole('dialog', { name: 'Picture upload status' });
  await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(1));
  expect(within(progress).getByText('Uploading files')).toBeTruthy();
  expect(within(progress).getByText('Ready: 0 of 1')).toBeTruthy();
  expect(within(progress).getByText(/Keep Soty open/)).toBeTruthy();
  // The pictures stay on screen, each with its own progress; there is nothing to take out now.
  const pictures = within(progress).getByRole('list', { name: 'Picture upload status' });
  expect(within(pictures).getByText('IMG_2031.png')).toBeTruthy();
  expect(within(pictures).queryByRole('button')).toBeNull();
  expect(within(progress).queryByRole('button', { name: 'Upload' })).toBeNull();
  expect(within(progress).queryByText(/Select them again/)).toBeNull();
  await act(async () => finishTransfer());
  expect(await within(progress).findByText(/Files transferred.*you can close/)).toBeTruthy();
  expect(within(progress).getByText('Processing pictures')).toBeTruthy();
  expect(
    within(progress).getByRole('progressbar', { name: 'Ready' }).getAttribute('aria-valuenow')
  ).toBe('0');
  expect(within(progress).queryByText(/Keep Soty open/)).toBeNull();
  expect(within(progress).queryByText(/Select them again/)).toBeNull();
  expect(pictures.querySelector('li')!.dataset.mark).toBe('checking');
  expect(within(progress).queryByRole('button', { name: 'File details' })).toBeNull();
});

it('places reconciliation next to a lost transfer reply and retires it only after confirmed completion', async () => {
  const client = fixture();
  transfer.upload.mockRejectedValueOnce(new TeamApiError('IMAGE_WRITE_UNCERTAIN', true));
  mount(client);
  await openUpload();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abc'], 'IMG_2031.png', { type: 'image/png' })]
    }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
  const progress = await screen.findByRole('dialog', { name: 'Picture upload status' });
  const warning = await within(progress).findByRole('alert');
  expect(within(warning).getByRole('button', { name: 'Check status' })).toBeTruthy();
  expect(within(progress).getByText('Ready: 0 of 1')).toBeTruthy();
  const completed: CatalogImageImportJob = {
    ...job('completed'),
    revision: 5,
    counts: { ...job().counts, ready: 1 },
    entries: [{ ...job().entries[0]!, state: 'ready' }]
  };
  vi.mocked(client.getImport).mockResolvedValue(completed);
  await waitFor(() =>
    expect(
      (within(warning).getByRole('button', { name: 'Check status' }) as HTMLButtonElement).disabled
    ).toBe(false)
  );
  fireEvent.click(within(warning).getByRole('button', { name: 'Check status' }));
  expect(await within(progress).findByText('Ready: 1 of 1')).toBeTruthy();
  expect(within(progress).getByText('Completed')).toBeTruthy();
  expect(within(progress).queryByRole('alert')).toBeNull();
  expect(within(progress).queryByRole('button', { name: 'Continue upload' })).toBeNull();
  expect(client.beginImport).toHaveBeenCalledTimes(1);
  expect(transfer.upload).toHaveBeenCalledTimes(1);
  closeSurface();
  await openUpload();
  expect(screen.queryByRole('list', { name: 'Queued: 1' })).toBeNull();
});

it('shows aggregate progress instead of a page-sized file list for a large running import', async () => {
  const client = fixture();
  const running = {
    ...job('running'),
    counts: { ...job().counts, total: 300, ready: 36 }
  };
  vi.mocked(client.listImports).mockResolvedValue({
    items: [running],
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.getImport).mockResolvedValue(running);
  mount(client);
  await openStatus();
  const progress = screen.getByRole('dialog', { name: 'Picture upload status' });
  expect(within(progress).getByText('Ready: 36 of 300')).toBeTruthy();
  expect(
    within(progress).getByRole('progressbar', { name: 'Ready' }).getAttribute('aria-valuenow')
  ).toBe('12');
  expect(within(progress).queryByRole('list')).toBeNull();
  expect(
    within(progress).getByRole('button', { name: 'File details' }).getAttribute('aria-expanded')
  ).toBe('false');
});

it('does not present a previous completed import as the result of a new pending request', async () => {
  const client = fixture();
  const previous = {
    ...job('completed'),
    id: 'previous-job',
    counts: { ...job().counts, ready: 1 }
  };
  vi.mocked(client.listImports).mockResolvedValue({
    items: [previous],
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.getImport).mockResolvedValue(previous);
  let rejectBegin!: (error: Error) => void;
  vi.mocked(client.beginImport).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectBegin = reject;
      })
  );
  mount(client);
  await openUpload();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: { types: ['Files'], files: [new File(['abc'], 'new.png', { type: 'image/png' })] }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
  const progress = await screen.findByRole('dialog', { name: 'Picture upload status' });
  expect(within(progress).getByText('Preparing file list')).toBeTruthy();
  expect(within(progress).queryByText('Ready: 1 of 1')).toBeNull();
  await act(async () => rejectBegin(new TeamApiError('IMAGE_PROVIDER_UNAVAILABLE', true)));
  expect(await within(progress).findByRole('alert')).toBeTruthy();
  expect(within(progress).queryByRole('progressbar')).toBeNull();
  fireEvent.click(within(progress).getByRole('button', { name: 'Back to adding images' }));
  expect(await queued(1)).toBeTruthy();
  expect(transfer.upload).not.toHaveBeenCalled();
});

it('keeps confirmed ready pictures usable after a separate transfer failure but fences a failed pool read', async () => {
  const client = fixture();
  vi.mocked(client.inventory).mockResolvedValue({
    revision: 1,
    pairs: [],
    unclassified: 36,
    total: 36
  });
  vi.mocked(client.dictionary).mockResolvedValue({
    items: [
      {
        id: 'ready-picture',
        publicationId: 'ready-publication',
        publicUrl: 'https://media.example/picture.png',
        classification: classifyCatalogImageName('IMG_2031.png'),
        revision: 1
      }
    ],
    total: 36,
    revision: 1,
    hasMore: true,
    nextCursor: 'next'
  });
  const onPool = vi.fn();
  transfer.upload.mockRejectedValueOnce(new TeamApiError('IMAGE_WRITE_UNCERTAIN', true));
  mount(client, { onPool });
  await openUpload();
  fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
    dataTransfer: {
      types: ['Files'],
      files: [new File(['abc'], 'IMG_2031.png', { type: 'image/png' })]
    }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
  const progress = await screen.findByRole('dialog', { name: 'Picture upload status' });
  await within(progress).findByRole('alert');
  await waitFor(() => expect(onPool).toHaveBeenLastCalledWith(36));
  closeSurface();
  const pictureActions = await screen.findByRole('button', { name: /^Image actions:/ });
  await waitFor(() => expect((pictureActions as HTMLButtonElement).disabled).toBe(false));
  vi.mocked(client.inventory).mockRejectedValue(
    new TeamApiError('IMAGE_PROVIDER_UNAVAILABLE', true)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
  await waitFor(() => expect(onPool).toHaveBeenLastCalledWith(null));
});
beforeEach(() => {
  localStorage.setItem('language', 'en');
  transfer.upload.mockClear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('bounded upload-capacity backpressure', () => {
  it('waits when eight slots are occupied and retries the same grant intent after capacity is freed', async () => {
    vi.useFakeTimers();
    const client = fixture();
    let occupied = 8;
    const admitted = await fixture().grant('job', 'entry', {
      generation: 0,
      requestKey: 'same-grant'
    });
    vi.mocked(client.grant).mockImplementation(async () => {
      if (occupied === 8) throw new TeamApiError('IMAGE_UPLOAD_CAPACITY_BUSY', true);
      return admitted;
    });
    const waiting = vi.fn();
    const result = requestCatalogImageGrant(
      client,
      'job',
      job().entries[0]!,
      'same-grant',
      new AbortController().signal,
      waiting
    );
    await vi.advanceTimersByTimeAsync(4999);
    expect(client.grant).toHaveBeenCalledTimes(1);
    expect(waiting).toHaveBeenCalledWith(true);
    occupied = 7;
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(admitted);
    expect(vi.mocked(client.grant).mock.calls).toEqual([
      ['job', 'entry', { generation: 0, requestKey: 'same-grant' }],
      ['job', 'entry', { generation: 0, requestKey: 'same-grant' }]
    ]);
    expect(waiting.mock.calls).toEqual([[true], [false]]);
  });
  it('stops waiting immediately on cancellation and never retries true quota exhaustion', async () => {
    vi.useFakeTimers();
    const client = fixture();
    vi.mocked(client.grant).mockRejectedValue(new TeamApiError('IMAGE_UPLOAD_CAPACITY_BUSY', true));
    const controller = new AbortController();
    const result = requestCatalogImageGrant(
      client,
      'job',
      job().entries[0]!,
      'same-grant',
      controller.signal,
      vi.fn()
    );
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await assertion;
    await vi.advanceTimersByTimeAsync(10000);
    expect(client.grant).toHaveBeenCalledTimes(1);
    vi.mocked(client.grant).mockRejectedValue(new TeamApiError('IMAGE_QUOTA_EXCEEDED', false));
    await expect(
      requestCatalogImageGrant(
        client,
        'job',
        job().entries[0]!,
        'quota-grant',
        new AbortController().signal,
        vi.fn()
      )
    ).rejects.toMatchObject({ code: 'IMAGE_QUOTA_EXCEEDED' });
    expect(client.grant).toHaveBeenCalledTimes(2);
  });
  it('bounds capacity retries to four minutes', async () => {
    vi.useFakeTimers();
    const client = fixture();
    vi.mocked(client.grant).mockRejectedValue(new TeamApiError('IMAGE_UPLOAD_CAPACITY_BUSY', true));
    const result = requestCatalogImageGrant(
      client,
      'job',
      job().entries[0]!,
      'same-grant',
      new AbortController().signal,
      vi.fn()
    );
    const assertion = expect(result).rejects.toMatchObject({ code: 'IMAGE_UPLOAD_CAPACITY_BUSY' });
    await vi.advanceTimersByTimeAsync(240000);
    await assertion;
    expect(client.grant).toHaveBeenCalledTimes(49);
  });
});

describe('catalog image import', () => {
  it('loads identifying thumbnails lazily only in the expanded management library, excluding pending cleanup', async () => {
    const client = fixture();
    const base: CatalogImageLibraryEntry = {
      id: 'matched-entry',
      publicationId: '22000000-0000-4000-8000-0000000000cc',
      publicUrl: 'https://media.example/v1/matched',
      classification: classifyCatalogImageName('hoodie_black_001.png'),
      revision: 1,
      sizeBytes: 1000,
      active: false,
      inUse: false,
      publicationState: 'ready'
    };
    vi.mocked(client.readLibrary).mockResolvedValue({
      items: [
        base,
        {
          ...base,
          id: 'random-entry',
          publicationId: '22000000-0000-4000-8000-0000000000cd',
          publicUrl: 'https://media.example/v1/random',
          classification: classifyCatalogImageName('IMG_2031.png')
        },
        {
          ...base,
          id: 'pending-entry',
          publicationId: '22000000-0000-4000-8000-0000000000ce',
          publicUrl: 'https://media.example/v1/pending',
          publicationState: 'revoking'
        }
      ],
      total: 3,
      revision: 1,
      hasMore: false,
      nextCursor: null
    });
    mount(client);
    await waitFor(() => expect(client.readLibrary).toHaveBeenCalled());
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    await openSurface('Picture storage');

    const matched = await screen.findByRole('img', { name: 'Hoodie / black' });
    const random = screen.getByRole('img', { name: 'Random selection' });
    for (const image of [matched, random]) {
      expect(image.getAttribute('loading')).toBe('lazy');
      expect(image.getAttribute('decoding')).toBe('async');
      expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    }
    expect(matched.getAttribute('src')).toBe(base.publicUrl);
    expect(screen.getAllByRole('img')).toHaveLength(2);
    expect(document.querySelector('img[src="https://media.example/v1/pending"]')).toBeNull();
    expect(
      within(matched.closest('li')!)
        .getByRole('link', { name: 'Open picture' })
        .getAttribute('href')
    ).toBe(base.publicUrl);
    closeSurface();
    expect(screen.queryAllByRole('img')).toHaveLength(0);
  });
  it('shows the owner-account quota and charged processing, cleanup and other-workspace bytes', async () => {
    const client = fixture();
    vi.mocked(client.readStorage).mockResolvedValue({
      ...emptyStorage(),
      usedBytes: 90_000_000,
      reservedBytes: 5_000_000,
      pendingDeletionBytes: 10_000_000,
      retainedBytes: 20_000_000,
      libraryBytes: 55_000_000,
      totalImages: 120,
      availableBytes: 10_000_000,
      teamBytes: 60_000_000,
      otherTeamBytes: 30_000_000
    });
    mount(client);
    await openSurface('Picture storage');
    const storage = within(screen.getByRole('dialog', { name: 'Picture storage' }));
    expect(await storage.findByText('90 MB of 100 MB used')).toBeTruthy();
    expect(
      screen.getByText(/Processing: 5 MB. Pending cleanup: 10 MB. Outside selection: 20 MB./u)
    ).toBeTruthy();
    expect(screen.getByText('This workspace: 60 MB. Other owned workspaces: 30 MB.')).toBeTruthy();
    expect(screen.getByText('120 of 500 images')).toBeTruthy();
  });
  it('does not present zero usage when the storage read failed, and keeps the usable pool', async () => {
    const client = fixture();
    vi.mocked(client.readStorage).mockRejectedValue(
      new TeamApiError('IMAGE_PROVIDER_UNAVAILABLE', true)
    );
    vi.mocked(client.inventory).mockResolvedValue({
      revision: 1,
      pairs: [],
      unclassified: 2,
      total: 2
    });
    mount(client);
    expect((await screen.findAllByText(/Storage usage is unavailable/u)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Storage: /u)).toBeNull();
    expect(screen.getByText('Images: 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add images' })).toBeTruthy();
  });
  it('retains the last usage with an explicit stale warning when a refresh fails', async () => {
    const client = fixture();
    vi.mocked(client.readStorage)
      .mockResolvedValueOnce({
        ...emptyStorage(),
        usedBytes: 25_000_000,
        teamBytes: 25_000_000,
        availableBytes: 75_000_000,
        totalImages: 4
      })
      .mockRejectedValue(new TeamApiError('IMAGE_PROVIDER_UNAVAILABLE', true));
    mount(client);
    await openSurface('Picture storage');
    expect((await screen.findAllByText('25 MB of 100 MB used')).length).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(
      await within(screen.getByRole('dialog', { name: 'Picture storage' })).findByText(
        /displayed balance is from the last successful check/u
      )
    ).toBeTruthy();
    expect(screen.getAllByText('25 MB of 100 MB used').length).toBeTruthy();
    expect(screen.queryByText(/^0 B used/u)).toBeNull();
  });
  it('shows uncertain cleanup without offering another delete request', async () => {
    const client = fixture();
    vi.mocked(client.readStorage).mockResolvedValue({
      ...emptyStorage(),
      usedBytes: 1000,
      pendingDeletionBytes: 1000,
      retainedBytes: 0,
      libraryBytes: 0,
      totalImages: 1,
      availableBytes: 99_999_000,
      teamBytes: 1000
    });
    vi.mocked(client.readLibrary).mockResolvedValue({
      items: [
        {
          id: 'uncertain-entry',
          publicationId: '22000000-0000-4000-8000-0000000000cc',
          publicUrl: 'https://media.example/v1/uncertain',
          classification: classifyCatalogImageName('IMG_2031.png'),
          revision: 2,
          sizeBytes: 1000,
          active: false,
          inUse: true,
          publicationState: 'purge_unknown'
        }
      ],
      total: 1,
      revision: 2,
      hasMore: false,
      nextCursor: null
    });
    mount(client);
    expect(
      await screen.findByText(/Cleanup outcome is uncertain; space is still charged/u)
    ).toBeTruthy();
    await openSurface('Picture storage');
    expect(
      await within(screen.getByRole('dialog', { name: 'Picture storage' })).findByText(
        /Cleanup outcome is uncertain; space is still charged/u
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete stored picture' })).toBeNull();
    expect(client.revoke).not.toHaveBeenCalled();
  });
  it('allows a viewer to read usage without requesting the manager-only library or rendering its controls', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: false,
      contractVersion: 2,
      mode: 'v2'
    });
    mount(client);
    await openSurface('Picture storage');
    expect((await screen.findAllByText('0 B of 100 MB used')).length).toBeTruthy();
    expect(client.readStorage).toHaveBeenCalledWith(TEAM);
    expect(client.readLibrary).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Manage stored pictures' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
  });
  it('deletes a retained in-use picture explicitly, keeps capacity charged while pending, then reads freed capacity', async () => {
    const client = fixture();
    const entry: CatalogImageLibraryEntry = {
      id: 'retained-pool-entry',
      publicationId: '22000000-0000-4000-8000-0000000000cc',
      publicUrl: 'https://media.example/v1/retained',
      classification: classifyCatalogImageName('hoodie_black_001.png'),
      revision: 3,
      sizeBytes: 1_000_000,
      active: false,
      inUse: true,
      publicationState: 'ready'
    };
    const full = {
      ...emptyStorage(),
      usedBytes: 100_000_000,
      libraryBytes: 0,
      reservedBytes: 99_000_000,
      retainedBytes: 1_000_000,
      teamBytes: 100_000_000,
      totalImages: 21,
      availableBytes: 0
    };
    vi.mocked(client.readStorage)
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce({
        ...full,
        pendingDeletionBytes: 1_000_000,
        retainedBytes: 0
      })
      .mockResolvedValue({
        ...emptyStorage(),
        usedBytes: 99_000_000,
        reservedBytes: 99_000_000,
        totalImages: 20,
        availableBytes: 1_000_000,
        teamBytes: 99_000_000
      });
    const page = { items: [entry], total: 1, revision: 1, hasMore: false, nextCursor: null };
    vi.mocked(client.readLibrary)
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce({
        ...page,
        items: [{ ...entry, publicationState: 'revoking' }]
      })
      .mockResolvedValueOnce({ ...page, items: [{ ...entry, publicationState: 'revoking' }] })
      .mockResolvedValue({ ...page, items: [], total: 0 });
    mount(client);
    await openSurface('Picture storage');
    expect(
      await within(screen.getByRole('dialog', { name: 'Picture storage' })).findByText(
        /Storage is full\./u
      )
    ).toBeTruthy();

    expect(screen.getByText('Outside selection')).toBeTruthy();
    expect(screen.getByText('Used by catalogs')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete stored picture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete stored picture' });
    expect(within(dialog).getByText(/link will stop working in existing catalogs/u)).toBeTruthy();
    expect(within(dialog).getByText(/only after confirmed cleanup/u)).toBeTruthy();
    expect(client.revoke).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete stored picture' }));
    await waitFor(() =>
      expect(client.revoke).toHaveBeenCalledWith(entry.publicationId, {
        revision: 3,
        idempotencyKey: expect.any(String)
      })
    );
    expect(await screen.findByText(/Pending cleanup: 1 MB/u)).toBeTruthy();
    expect(
      within(screen.getByRole('dialog', { name: 'Picture storage' })).getByText(
        'Cleanup pending; space is not free yet'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete stored picture' })).toBeNull();
    expect(screen.getAllByText('100 MB of 100 MB used').length).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect((await screen.findAllByText('99 MB of 100 MB used')).length).toBeTruthy();
    expect(screen.queryByText(/Storage is full\./u)).toBeNull();
    closeSurface();
    await openUpload();
    fireEvent.drop(screen.getByRole('button', { name: ZONE }), {
      dataTransfer: {
        types: ['Files'],
        files: [new File(['abc'], 'next.png', { type: 'image/png' })]
      }
    });
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });
  it.each(['failed', 'partial'] as const)(
    'explains each rejected file in a %s local import without a job-level error',
    async state => {
      const client = fixture();
      const entries: CatalogImageImportJob['entries'] = [
        {
          ...job().entries[0]!,
          id: 'invalid-content',
          displayName: 'broken.png',
          state: 'failed',
          errorCode: 'IMAGE_CONTENT_INVALID'
        },
        {
          ...job().entries[0]!,
          id: 'conflicting-classification',
          displayName: 'hoodie_white_001.png',
          state: 'failed',
          errorCode: 'IMAGE_CLASSIFICATION_CONFLICT'
        }
      ];
      if (state === 'partial')
        entries.push({ ...job().entries[0]!, id: 'ready-random', state: 'ready' });
      const failed: CatalogImageImportJob = {
        ...job(state),
        entries,
        errorCode: null,
        counts: {
          total: entries.length,
          ready: state === 'partial' ? 1 : 0,
          reused: 0,
          unclassified: state === 'partial' ? 1 : 0,
          failed: 2,
          expired: 0
        }
      };
      vi.mocked(client.listImports).mockResolvedValue({
        items: [failed],
        hasMore: false,
        nextCursor: null
      });
      vi.mocked(client.getImport).mockResolvedValue(failed);
      mount(client);
      await openStatus();
      const brokenRow = (await screen.findByText('broken.png')).closest('li')!;
      const conflictRow = screen.getByText('hoodie_white_001.png').closest('li')!;
      expect(within(brokenRow).getByRole('alert').textContent).toBe(
        'Use a valid static PNG, JPEG or WebP picture with the correct orientation.'
      );
      expect(within(conflictRow).getByRole('alert').textContent).toBe(
        'These bytes already have a different classification, or the request changed. Refresh status and check the mapping.'
      );
      expect(alerts()).toHaveLength(2);
      expect(brokenRow.textContent).not.toContain('IMAGE_CONTENT_INVALID');
      expect(conflictRow.textContent).not.toContain('IMAGE_CLASSIFICATION_CONFLICT');
      expect(
        screen.getAllByRole('button', { name: 'Retry unfinished pictures' }).at(-1)!
      ).toBeTruthy();
      if (state === 'partial') {
        const readyRow = screen.getByText('IMG_2031.png').closest('li')!;
        expect(within(readyRow).queryByRole('alert')).toBeNull();
        expect(within(readyRow).getByText(/Ready.*Random selection/u)).toBeTruthy();
      }
    }
  );
  it('shows a ready unclassified picture as random selection without an error alert', async () => {
    const client = fixture();
    const ready: CatalogImageImportJob = {
      ...job('completed'),
      counts: { ...job().counts, ready: 1, unclassified: 1 },
      entries: [{ ...job().entries[0]!, state: 'ready' }]
    };
    vi.mocked(client.listImports).mockResolvedValue({
      items: [ready],
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.getImport).mockResolvedValue(ready);
    mount(client);
    await openStatus();
    const row = (await screen.findByText('IMG_2031.png')).closest('li')!;
    expect(within(row).getByText(/Ready.*Random selection/u)).toBeTruthy();
    expect(alerts()).toHaveLength(0);
  });
  it('resumes a selected local source on a later page instead of admitting another job', async () => {
    const client = fixture();
    const counts = { ...job().counts, total: 101, ready: 100 };
    const first: CatalogImageImportJob = {
      ...job('running'),
      counts,
      entries: Array.from({ length: 100 }, (_, index) => ({
        ...job().entries[0]!,
        id: `ready-${index}`,
        displayName: `ready-${index}.png`,
        state: 'ready' as const
      })),
      hasMore: true,
      nextCursor: 'ready-page-cursor'
    };
    const later: CatalogImageImportJob = {
      ...job('running'),
      counts,
      entries: [{ ...job().entries[0]!, id: 'waiting-later', displayName: 'later.png' }]
    };
    vi.mocked(client.listImports).mockResolvedValue({
      items: [first],
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.getImport).mockImplementation(async (_id, cursor) => (cursor ? later : first));
    mount(client);
    await openUpload();
    await screen.findByText(/Processing pictures/);
    expect(client.getImport).not.toHaveBeenCalledWith('job', 'ready-page-cursor');
    fireEvent.drop(await screen.findByRole('button', { name: ZONE }), {
      dataTransfer: {
        types: ['Files'],
        files: [new File(['abc'], 'later.png', { type: 'image/png' })]
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue upload' }));
    await waitFor(() =>
      expect(client.grant).toHaveBeenCalledWith(
        'job',
        'waiting-later',
        expect.objectContaining({ generation: 0 })
      )
    );
    expect(client.getImport).toHaveBeenCalledWith('job', 'ready-page-cursor');
    expect(client.beginImport).not.toHaveBeenCalled();
    expect(client.appendManifest).not.toHaveBeenCalled();
    expect(client.seal).not.toHaveBeenCalled();
  });
  it.each(['remove', 'revoke'] as const)(
    'records %s intent, acceptance and only React-visible completion without image content',
    async action => {
      const client = fixture();
      const publicationId = '22000000-0000-4000-8000-0000000000cc';
      const entry = {
        id: 'pool-entry',
        publicationId,
        publicUrl: 'https://private-image.example/photo.png',
        classification: classifyCatalogImageName('IMG_2031.png'),
        revision: 1
      };
      const empty = { items: [], total: 0, revision: 2, hasMore: false, nextCursor: null };
      vi.mocked(client.dictionary)
        .mockResolvedValueOnce({ ...empty, items: [entry], total: 1, revision: 1 })
        .mockResolvedValue(empty);
      vi.mocked(client.remove).mockResolvedValue(empty);
      vi.mocked(client.revoke).mockResolvedValue(empty);
      const observed: Array<{ name: string; properties: Record<string, unknown> }> = [];
      vi.spyOn(analytics, 'track').mockImplementation((name, input) => {
        const properties = input as Record<string, unknown>;
        if (properties.flow_step === 'catalog_image_pool') {
          if (name === 'operation_completed')
            expect(screen.queryByRole('img', { name: 'Random selection' })).toBeNull();
          observed.push({ name, properties });
        }
      });
      mount(client);
      await openPictureActions();
      fireEvent.click(
        await screen.findByRole('menuitem', {
          name: action === 'remove' ? 'Remove from selection' : 'Revoke publication'
        })
      );
      if (action === 'revoke')
        fireEvent.click(
          within(await screen.findByRole('dialog')).getByRole('button', {
            name: 'Revoke publication'
          })
        );
      await waitFor(() =>
        expect(observed.map(item => item.name)).toEqual([
          'operation_started',
          'operation_stage_completed',
          'operation_completed'
        ])
      );
      expect(observed.map(item => item.properties.action_identifier)).toEqual([
        `${action}_requested`,
        `${action}_accepted`,
        `${action}_result_visible`
      ]);
      expect(new Set(observed.map(item => item.properties.flow_id)).size).toBe(1);
      expect(observed.every(item => item.properties.run_id === publicationId)).toBe(true);
      expect(JSON.stringify(observed)).not.toMatch(/private-image|IMG_2031|https:/u);
      if (action === 'revoke') expect(screen.getByText(/Revocation requested/)).toBeTruthy();
    }
  );
  it('records a pool mutation failure without claiming visible success', async () => {
    const client = fixture();
    const entry = {
      id: 'pool-entry',
      publicationId: '22000000-0000-4000-8000-0000000000cc',
      publicUrl: 'https://media.example/photo.png',
      classification: classifyCatalogImageName('IMG_2031.png'),
      revision: 1
    };
    vi.mocked(client.dictionary).mockResolvedValue({
      items: [entry],
      total: 1,
      revision: 1,
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.remove).mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    mount(client);
    await openPictureActions();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from selection' }));
    await screen.findByRole('alert');
    const events = track.mock.calls.filter(
      ([, input]) => (input as Record<string, unknown>).flow_step === 'catalog_image_pool'
    );
    expect(events.map(([name]) => name)).toEqual(['operation_started', 'operation_failed']);
    expect(events[1]?.[1]).toMatchObject({ error_code: 'PERMISSION_DENIED' });
    expect(screen.getByRole('button', { name: /^Image actions:/ })).toBeTruthy();
  });
  it('keeps pending legacy import status and cancellation available when new uploads are disabled', async () => {
    const client = fixture(false);
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: false,
      importEnabled: false,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    vi.mocked(client.listImports).mockResolvedValue({
      items: [job('sealed')],
      hasMore: false,
      nextCursor: null
    });
    mount(client);
    await openStatus();
    expect(await screen.findByText('File list ready')).toBeTruthy();
    expect(client.listImports).toHaveBeenCalledWith(TEAM);
    expect(client.inventory).toHaveBeenCalledWith(TEAM);
    expect(client.dictionary).toHaveBeenCalledWith(TEAM);
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload' }));
    await waitFor(() =>
      expect(client.cancel).toHaveBeenCalledWith('job', {
        revision: 1,
        idempotencyKey: expect.any(String)
      })
    );
    expect(client.beginImport).not.toHaveBeenCalled();
    expect(transfer.upload).not.toHaveBeenCalled();
  });
  it('requires an actual material folder and never submits the space-root sentinel to R2', async () => {
    const client = fixture();
    const folderId = '22000000-0000-4000-8000-0000000000bb';
    const folderClient: FolderPickerClient = {
      listMaterials: vi.fn(async (_team, parent) =>
        parent === null
          ? [
              {
                id: folderId,
                teamId: TEAM,
                providerId: 'drive-folder',
                name: 'Clothing',
                kind: 'folder' as const,
                category: null
              }
            ]
          : []
      )
    };
    mount(client, { folderClient });
    await openUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Google Drive folder' }));
    const root = await screen.findByRole('button', { name: 'Select the space root' });
    expect((root as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(root);
    expect(client.beginImport).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Clothing' }));
    const select = await screen.findByRole('button', { name: 'Select “Clothing”' });
    expect((select as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(select);
    expect(await screen.findByText('Selected folder: Clothing')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() =>
      expect(client.beginImport).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceKind: 'drive',
          sourceMaterialIds: [folderId]
        })
      )
    );
    expect(JSON.stringify(vi.mocked(client.beginImport).mock.calls)).not.toContain('"root"');
  });
  it('imports a folder of an R2 space as the space files, never naming Google (057)', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM, 'r2');
    try {
      const client = fixture();
      const folderId = '22000000-0000-4000-8000-0000000000bc';
      const folderClient: FolderPickerClient = {
        listMaterials: vi.fn(async (_team, parent) =>
          parent === null
            ? [
                {
                  id: folderId,
                  teamId: TEAM,
                  providerId: folderId,
                  name: 'Clothing',
                  kind: 'folder' as const,
                  category: null
                }
              ]
            : []
        )
      };
      mount(client, { folderClient });
      await openUpload();
      expect(screen.queryByRole('button', { name: 'Choose a Google Drive folder' })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder of this space' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Clothing' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Select “Clothing”' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
      await waitFor(() =>
        expect(client.beginImport).toHaveBeenCalledWith(
          expect.objectContaining({ sourceKind: 'space', sourceMaterialIds: [folderId] })
        )
      );
    } finally {
      rememberSpaceBackend(TEAM, 'drive');
    }
  });
  it('preserves selecting the root by default for existing destination flows', async () => {
    const select = vi.fn();
    render(
      <FolderPicker
        teamId={TEAM}
        client={{ listMaterials: async () => [] }}
        title="Choose destination"
        onSelect={select}
        onClose={vi.fn()}
      />
    );
    const root = await screen.findByRole('button', { name: 'Select the space root' });
    expect((root as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(root);
    expect(select).toHaveBeenCalledWith({ id: 'root', name: 'Space root' });
  });
  it('shows a localized Drive enumeration cause and allows retry before any files were admitted', async () => {
    const client = fixture();
    const failed: CatalogImageImportJob = {
      ...job('failed'),
      sourceKind: 'drive',
      entries: [],
      counts: { total: 0, ready: 0, reused: 0, unclassified: 0, failed: 0, expired: 0 },
      errorCode: 'IMAGE_SOURCE_UNAVAILABLE'
    };
    vi.mocked(client.listImports).mockResolvedValue({
      items: [failed],
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.getImport).mockResolvedValue(failed);
    mount(client);
    await openStatus();
    await waitFor(() => expect(alerts()).toHaveLength(1));
    const message = alerts()[0]!;
    expect(message.textContent).toMatch(/source/i);
    expect(message.textContent).not.toContain('IMAGE_SOURCE_UNAVAILABLE');
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry unfinished pictures' }).at(-1)!);
    await waitFor(() =>
      expect(client.retry).toHaveBeenCalledWith('job', { idempotencyKey: expect.any(String) })
    );
  });
  it('keeps legacy controls inside the single image section and hides them after v2 admission', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    mount(client, { legacy: <button>Saved Drive folder</button> });
    const toggle = await screen.findByRole('button', { name: 'Existing Google Drive sources' });
    expect(toggle.closest('section')?.querySelector('#catalog-r2-images-title')).toBeTruthy();
    // Open from the start: the sources a space still uses are never hidden behind a fold.
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Saved Drive folder' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Saved Drive folder' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Saved Drive folder' })).toBeTruthy();
    expect(client.beginImport).not.toHaveBeenCalled();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'v2'
    });
    await openSurface('Refresh status');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Existing Google Drive sources' })).toBeNull()
    );
    expect(screen.queryByRole('button', { name: 'Saved Drive folder' })).toBeNull();
  });

  it('shows a space without Drive sources only R2, keeping the legacy reader mounted', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    const reader = vi.fn(() => null);
    function Reader() {
      reader();
      return <button>Saved Drive folder</button>;
    }
    mount(client, { legacy: <Reader />, legacySourceCount: 0 });
    await screen.findByRole('button', { name: ZONE });
    expect(screen.queryByRole('button', { name: 'Existing Google Drive sources' })).toBeNull();
    // Still mounted, so its pool readback keeps working, but not shown.
    expect(reader).toHaveBeenCalled();
    expect(screen.getByTestId('catalog-images-legacy').hidden).toBe(true);
  });

  it('hides the Drive sources while they are still being read when R2 works', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    mount(client, { legacy: <button>Saved Drive folder</button>, legacySourceCount: 'loading' });
    await screen.findByRole('button', { name: ZONE });
    expect(screen.queryByRole('button', { name: 'Existing Google Drive sources' })).toBeNull();
  });

  it('keeps the Drive sources when R2 uploads are not available, even without any', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: false,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    mount(client, { legacy: <button>Saved Drive folder</button>, legacySourceCount: 0 });
    expect(
      await screen.findByRole('button', { name: 'Existing Google Drive sources' })
    ).toBeTruthy();
  });

  it('opens existing Drive sources and says the empty R2 gallery is for new uploads', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    mount(client, { legacy: <button>Saved Drive folder</button>, legacySourceCount: 2 });
    const toggle = await screen.findByRole('button', { name: 'Existing Google Drive sources' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Saved Drive folder' })).toBeTruthy();
    expect(
      await screen.findByText(
        'Images uploaded to Soty appear here. Catalogs keep using the pictures from the Google Drive sources above.'
      )
    ).toBeTruthy();
    expect(screen.queryByText('No images yet')).toBeNull();
  });

  it('imports saved Drive sources only on explicit action and preserves the legacy pool summary', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    const legacySources = vi.fn(async () => ['saved-folder', 'saved-file']);
    const onPool = vi.fn();
    mount(client, { legacySources, onPool });
    await openUpload();
    const action = await screen.findByRole('button', {
      name: 'Add from existing image sources'
    });
    expect(legacySources).not.toHaveBeenCalled();
    expect(client.beginImport).not.toHaveBeenCalled();
    expect(onPool).not.toHaveBeenCalled();
    fireEvent.click(action);
    await waitFor(() =>
      expect(client.beginImport).toHaveBeenCalledWith({
        teamId: TEAM,
        sourceKind: 'drive',
        idempotencyKey: expect.any(String),
        sourceMaterialIds: ['saved-folder', 'saved-file']
      })
    );
    expect(transfer.upload).not.toHaveBeenCalled();
  });
  it('refuses to silently truncate more than 100 saved Drive sources', async () => {
    const client = fixture();
    vi.mocked(client.capabilities).mockResolvedValue({
      enabled: true,
      importEnabled: true,
      canManage: true,
      contractVersion: 2,
      mode: 'legacy'
    });
    mount(client, {
      legacySources: async () => Array.from({ length: 101 }, (_, index) => `source-${index}`)
    });
    await openUpload();
    fireEvent.click(await screen.findByRole('button', { name: 'Add from existing image sources' }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(client.beginImport).not.toHaveBeenCalled();
  });
  it('offers explicit recovery for expired sources without restricting retry to a visible page', async () => {
    const client = fixture();
    const expired = {
      ...job('expired'),
      counts: { ...job().counts, expired: 1 },
      entries: [{ ...job().entries[0]!, state: 'expired' as const }]
    };
    vi.mocked(client.listImports).mockResolvedValue({
      items: [expired],
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.getImport).mockResolvedValue(expired);
    mount(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry unfinished pictures' }));
    await waitFor(() =>
      expect(client.retry).toHaveBeenCalledWith('job', {
        idempotencyKey: expect.any(String)
      })
    );
  });
  it('explains ordinary random pictures and keeps a disabled installation safe', async () => {
    const client = fixture(false);
    mount(client);
    expect(await screen.findByText(/Image uploads are not enabled/)).toBeTruthy();
    await openSurface('Get an AI prompt');
    expect(screen.getByText(/ordinary pictures without special names/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    expect(client.beginImport).not.toHaveBeenCalled();
  });

  it('does not publish on drop; one explicit action admits and uploads normal pictures', async () => {
    const client = fixture();
    mount(client);
    await openUpload();
    const drop = await screen.findByRole('button', { name: ZONE });
    fireEvent.drop(drop, {
      dataTransfer: {
        types: ['Files'],
        files: [new File(['abc'], 'IMG_2031.png', { type: 'image/png' })]
      }
    });
    expect(await queued(1)).toBeTruthy();
    expect(client.beginImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() =>
      expect(client.delivered).toHaveBeenCalledWith(
        'job',
        'entry',
        expect.objectContaining({ grantGeneration: 1 })
      )
    );
    expect(client.beginImport).toHaveBeenCalledWith(
      expect.objectContaining({ sourceKind: 'local', teamId: TEAM })
    );
    expect(transfer.upload).toHaveBeenCalledTimes(1);
    closeSurface();
    await openStatus();
    // The same picture, not a line with its name: it is here from the choice to the end.
    expect(screen.getByTitle('IMG_2031.png')).toBeTruthy();
  });

  it('discovers a pending import after reload without a local job ID', async () => {
    const client = fixture();
    vi.mocked(client.listImports).mockResolvedValue({
      items: [job('sealed')],
      hasMore: false,
      nextCursor: null
    });
    mount(client);
    await openStatus();
    expect(await screen.findByText(/Some local files have not been transferred/)).toBeTruthy();
    expect(client.getImport).toHaveBeenCalledWith('job');
    expect(client.beginImport).not.toHaveBeenCalled();
  });

  it('keeps the upload concurrency at two and waits for all started transfers on failure', async () => {
    const client = fixture();
    const filenames = ['IMG_1.png', 'IMG_2.png', 'IMG_3.png'];
    const snapshot = {
      ...job('sealed'),
      entries: filenames.map((displayName, index) => ({
        ...job().entries[0]!,
        id: `entry-${index}`,
        displayName
      }))
    };
    vi.mocked(client.seal).mockResolvedValue(snapshot);
    vi.mocked(client.getImport).mockResolvedValue(snapshot);
    const pending: Array<() => void> = [];
    transfer.upload.mockImplementation(() => new Promise<void>(resolve => pending.push(resolve)));
    mount(client);
    await openUpload();
    fireEvent.drop(await screen.findByRole('button', { name: ZONE }), {
      dataTransfer: {
        types: ['Files'],
        files: filenames.map(name => new File(['abc'], name, { type: 'image/png' }))
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(2));
    await act(async () => {
      pending.shift()?.();
    });
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(3));
    await act(async () => {
      for (const complete of pending) complete();
    });
    transfer.upload.mockImplementation(async () => {});
  });
});

function managementEntries(count: number): CatalogImageLibraryEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `stored-${String(index).padStart(4, '0')}`,
    publicationId: `publication-${index}`,
    publicUrl: `https://media.example/managed-${index}`,
    classification: classifyCatalogImageName(
      index === count - 1 ? 'hoodie_white_001.png' : 'hoodie_black_001.png'
    ),
    revision: 1,
    sizeBytes: 1000,
    active: true,
    inUse: index === 0,
    publicationState: 'ready'
  }));
}
function libraryPage(
  items: CatalogImageLibraryEntry[],
  total = items.length,
  nextCursor: string | null = null
) {
  return { items, total, revision: 1, hasMore: nextCursor !== null, nextCursor };
}

it('manages 400 images with full search, selection of all found and cancellable deletion', async () => {
  const client = fixture();
  const entries = managementEntries(400);
  vi.mocked(client.readLibrary).mockImplementation(async (_team, cursor) => {
    const start = cursor ? Number(cursor) : 0;
    return libraryPage(
      entries.slice(start, start + 100),
      400,
      start < 300 ? String(start + 100) : null
    );
  });
  vi.mocked(client.readStorage).mockResolvedValue({
    ...emptyStorage(),
    usedBytes: 400_000,
    availableBytes: 99_600_000,
    totalImages: 400
  });
  mount(client);
  // Said once: whose storage it is, the line itself says when pointed at.
  expect(await screen.findAllByText('400 KB of 100 MB used')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Manage images' }));
  await screen.findByText('All 400 images are available for search.');
  expect(client.readLibrary).toHaveBeenCalledWith(TEAM, '300');
  const manager = within(screen.getByRole('dialog', { name: 'Picture storage' }));
  const search = manager.getByRole('textbox', { name: 'Search stored images' });
  fireEvent.change(search, { target: { value: 'white' } });
  expect(manager.getByText('Found 1 among 400 loaded of 400 images')).toBeTruthy();
  expect(manager.getByRole('img', { name: 'Hoodie / white' }).getAttribute('src')).toBe(
    entries[399]!.publicUrl
  );
  fireEvent.change(search, { target: { value: '' } });
  const all = () => manager.getByRole('checkbox', { name: 'Select all (400)' }) as HTMLInputElement;
  fireEvent.click(all());
  expect(manager.getByText('400 selected · 400 KB')).toBeTruthy();
  expect(all().checked).toBe(true);
  // One taken out: the rest stay chosen, on every page.
  fireEvent.click(manager.getAllByRole('checkbox', { name: /^Select Hoodie/ })[1]!);
  expect(all().checked).toBe(false);
  fireEvent.click(manager.getByRole('button', { name: 'Next page' }));
  expect(manager.getByText('399 selected · 399 KB')).toBeTruthy();
  fireEvent.click(manager.getByRole('button', { name: 'Delete selected images (399)' }));
  const confirmation = within(screen.getByRole('dialog', { name: 'Delete selected images?' }));
  expect(confirmation.getByText('Images used by existing catalogs: 1')).toBeTruthy();
  expect(confirmation.getByText(/Space will be freed once deletion finishes/)).toBeTruthy();
  expect(client.revoke).not.toHaveBeenCalled();
  fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
  expect(client.revoke).not.toHaveBeenCalled();
  expect(client.remove).not.toHaveBeenCalled();
  expect(manager.getByText('399 selected · 399 KB')).toBeTruthy();
});

it('stops a sequential batch after an unconfirmed deletion and retains charged storage', async () => {
  const client = fixture();
  const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
  const entries = managementEntries(3);
  vi.mocked(client.readLibrary).mockResolvedValue(libraryPage(entries));
  vi.mocked(client.readStorage).mockResolvedValue({
    ...emptyStorage(),
    usedBytes: 3000,
    availableBytes: 99_997_000,
    totalImages: 3
  });
  let acceptFirst!: (value: Awaited<ReturnType<CatalogImageClient['revoke']>>) => void;
  vi.mocked(client.revoke)
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          acceptFirst = resolve;
        })
    )
    .mockRejectedValueOnce(new TeamApiError('IMAGE_WRITE_UNCERTAIN', true));
  mount(client);
  await screen.findByText('3 KB of 100 MB used');
  fireEvent.click(screen.getByRole('button', { name: 'Manage images' }));
  await screen.findByText('All 3 images are available for search.');
  const manager = within(screen.getByRole('dialog', { name: 'Picture storage' }));
  fireEvent.click(manager.getByRole('checkbox', { name: 'Select all (3)' }));
  fireEvent.click(manager.getByRole('button', { name: 'Delete selected images (3)' }));
  const confirmation = within(screen.getByRole('dialog', { name: 'Delete selected images?' }));
  fireEvent.click(confirmation.getByRole('button', { name: 'Delete stored images' }));
  await waitFor(() => expect(client.revoke).toHaveBeenCalledTimes(1));
  expect(client.revoke).toHaveBeenNthCalledWith(1, entries[0]!.publicationId, {
    revision: 1,
    idempotencyKey: expect.any(String)
  });
  await act(async () =>
    acceptFirst({ items: [], total: 0, revision: 2, hasMore: false, nextCursor: null })
  );
  await waitFor(() => expect(client.revoke).toHaveBeenCalledTimes(2));
  expect(client.revoke).toHaveBeenNthCalledWith(2, entries[1]!.publicationId, {
    revision: 1,
    idempotencyKey: expect.any(String)
  });
  expect(
    await manager.findByText(
      'Requested: 3. Accepted: 1. Failed or unconfirmed: 1. Not attempted: 1.'
    )
  ).toBeTruthy();
  expect(manager.getByText(/Stopped at the first unconfirmed result/)).toBeTruthy();
  expect(client.revoke).not.toHaveBeenCalledWith(entries[2]!.publicationId, expect.anything());
  // What was not done stays chosen, to be tried again.
  expect(await manager.findByText('2 selected · 2 KB')).toBeTruthy();
  await waitFor(() => expect(client.readStorage).toHaveBeenCalledTimes(2));
  expect(manager.getByText('3 KB of 100 MB used')).toBeTruthy();
  expect(manager.getByText('3 of 500 images')).toBeTruthy();
  expect(client.remove).not.toHaveBeenCalled();
  const aggregate = track.mock.calls.filter(([, input]) =>
    String((input as Record<string, unknown>).action_identifier).startsWith('batch_')
  );
  expect(aggregate.map(([event]) => event)).toEqual([
    'operation_started',
    'operation_stage_completed',
    'operation_completed'
  ]);
  expect(aggregate.map(([, input]) => (input as Record<string, unknown>).file_count)).toEqual([
    3, 1, 1
  ]);
  expect(aggregate.at(-1)?.[1]).toMatchObject({
    action_identifier: 'batch_revoke_result_visible',
    outcome: 'failure'
  });
});

it('does not expose manager or batch mutation controls to a viewer', async () => {
  const client = fixture();
  vi.mocked(client.capabilities).mockResolvedValue({
    enabled: true,
    importEnabled: true,
    canManage: false,
    contractVersion: 2,
    mode: 'v2'
  });
  mount(client);
  await screen.findByText('0 B of 100 MB used');
  expect(screen.queryByRole('button', { name: ZONE })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Manage images' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add images' })).toBeNull();
  await openSurface('Picture storage');
  expect(screen.queryByRole('checkbox', { name: /Select shown/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Delete selected/ })).toBeNull();
  expect(client.readLibrary).not.toHaveBeenCalled();
  expect(client.revoke).not.toHaveBeenCalled();
  expect(client.remove).not.toHaveBeenCalled();
});

it('delivers a visible diagnostic receipt for every accepted batch item after React commits', async () => {
  const client = fixture();
  const entries = managementEntries(3);
  vi.mocked(client.readLibrary).mockResolvedValue(libraryPage(entries));
  const remaining = [...entries];
  const page = () => ({
    items: [...remaining],
    total: remaining.length,
    revision: 4 - remaining.length,
    hasMore: false,
    nextCursor: null
  });
  vi.mocked(client.dictionary).mockImplementation(async () => page());
  vi.mocked(client.revoke).mockImplementation(async publicationId => {
    remaining.splice(
      remaining.findIndex(entry => entry.publicationId === publicationId),
      1
    );
    return page();
  });
  const observed: Array<{ name: string; properties: Record<string, unknown> }> = [];
  vi.spyOn(analytics, 'track').mockImplementation((name, input) => {
    const properties = input as Record<string, unknown>;
    if (properties.flow_step === 'catalog_image_pool') {
      if (name === 'operation_completed' && properties.run_id) {
        const removed = entries.find(entry => entry.publicationId === properties.run_id)!;
        const gallery = document.querySelector('.catalog-image-gallery');
        expect(gallery?.querySelector(`a[href="${removed.publicUrl}"]`) ?? null).toBeNull();
      }
      if (properties.action_identifier === 'batch_revoke_result_visible') {
        expect(
          screen.getByText('Requested: 3. Accepted: 3. Failed or unconfirmed: 0. Not attempted: 0.')
        ).toBeTruthy();
      }
      observed.push({ name, properties });
    }
  });
  mount(client);
  fireEvent.click(await screen.findByRole('button', { name: 'Manage images' }));
  await screen.findByText('All 3 images are available for search.');
  const manager = within(screen.getByRole('dialog', { name: 'Picture storage' }));
  fireEvent.click(manager.getByRole('checkbox', { name: 'Select all (3)' }));
  fireEvent.click(manager.getByRole('button', { name: 'Delete selected images (3)' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Delete selected images?' })).getByRole('button', {
      name: 'Delete stored images'
    })
  );
  await waitFor(() =>
    expect(
      observed.filter(event => event.name === 'operation_completed' && event.properties.run_id)
    ).toHaveLength(3)
  );
  const aggregate = observed.filter(event =>
    String(event.properties.action_identifier).startsWith('batch_')
  );
  expect(aggregate.map(event => event.name)).toEqual([
    'operation_started',
    'operation_stage_completed',
    'operation_completed'
  ]);
  expect(aggregate.map(event => event.properties.action_identifier)).toEqual([
    'batch_revoke_requested',
    'batch_revoke_accepted',
    'batch_revoke_result_visible'
  ]);
  expect(aggregate.map(event => event.properties.file_count)).toEqual([3, 3, 3]);
  expect(aggregate.at(-1)?.properties.outcome).toBe('success');
  expect(aggregate.every(event => event.properties.run_id === undefined)).toBe(true);
  expect(new Set(aggregate.map(event => event.properties.flow_id)).size).toBe(1);
  expect(client.revoke).toHaveBeenCalledTimes(3);
  for (const entry of entries) {
    const events = observed.filter(event => event.properties.run_id === entry.publicationId);
    expect(events.map(event => event.name)).toEqual([
      'operation_started',
      'operation_stage_completed',
      'operation_completed'
    ]);
    expect(new Set(events.map(event => event.properties.flow_id)).size).toBe(1);
  }
  expect(JSON.stringify(observed)).not.toMatch(/media\.example|hoodie|https:/);
});

describe('what a person has chosen or is sending is not lost', () => {
  const picture = (name = 'IMG_2031.png', body = 'abc') =>
    new File([body], name, { type: 'image/png' });
  const drop = (target: Element | Window, ...files: File[]) =>
    fireEvent.drop(target, { dataTransfer: { types: ['Files'], files } });
  const kept = () => ({
    items: [
      {
        id: 'ready-picture',
        publicationId: 'ready-publication',
        publicUrl: 'https://media.example/picture.png',
        classification: classifyCatalogImageName('IMG_1.png'),
        revision: 1
      }
    ],
    total: 1,
    revision: 1,
    hasMore: false,
    nextCursor: null
  });
  const withPictures = () => {
    const client = fixture();
    vi.mocked(client.dictionary).mockResolvedValue(kept());
    vi.mocked(client.inventory).mockResolvedValue({
      revision: 1,
      pairs: [],
      unclassified: 1,
      total: 1
    });
    return client;
  };

  it('takes files let go over a screen that already has pictures', async () => {
    const client = withPictures();
    mount(client);
    await screen.findByRole('button', { name: /^Image actions:/ });
    await screen.findByRole('button', { name: 'Add images' });
    drop(window, picture());
    expect(await queued(1)).toBeTruthy();
    expect(client.beginImport).not.toHaveBeenCalled();
  });

  it('says on the screen that the choice is waiting, and goes back to it', async () => {
    mount(withPictures());
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture(), picture('IMG_2.png'));
    await queued(2);
    closeSurface();
    const waiting = (await screen.findByText('Images chosen: 2')).parentElement!;
    fireEvent.click(within(waiting).getByRole('button'));
    expect(await queued(2)).toBeTruthy();
  });

  it('does not offer a folder over chosen files, and lets a chosen folder go', async () => {
    const folderClient: FolderPickerClient = {
      listMaterials: vi.fn(async (_team, parent) =>
        parent === null
          ? [
              {
                id: '22000000-0000-4000-8000-0000000000bb',
                teamId: TEAM,
                providerId: 'drive-folder',
                name: 'Clothing',
                kind: 'folder' as const,
                category: null
              }
            ]
          : []
      )
    };
    mount(withPictures(), { folderClient });
    await openUpload();
    const choose = { name: 'Choose a Google Drive folder' };
    fireEvent.click(await screen.findByRole('button', choose));
    fireEvent.click(await screen.findByRole('button', { name: 'Clothing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select “Clothing”' }));
    await screen.findByText('Selected folder: Clothing');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Clothing from the pictures' }));
    expect(screen.queryByText('Selected folder: Clothing')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    await queued(1);
    expect(screen.queryByRole('button', choose)).toBeNull();
  });

  it('says to keep Soty open while files are still leaving, with the window closed', async () => {
    const client = withPictures();
    let finish!: () => void;
    transfer.upload.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
    mount(client);
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(1));
    closeSurface();
    expect(await screen.findByText(/^Uploading files · Keep Soty open/)).toBeTruthy();
    expect(screen.queryByText(/^File list ready · /)).toBeNull();
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByText(/Keep Soty open/)).toBeNull());
  });

  it('offers nothing in the place of «Upload» while a second import is being prepared', async () => {
    const client = withPictures();
    const previous = { ...job('completed'), id: 'previous-job' };
    vi.mocked(client.listImports).mockResolvedValue({
      items: [previous],
      hasMore: false,
      nextCursor: null
    });
    vi.mocked(client.getImport).mockResolvedValue(previous);
    vi.mocked(client.beginImport).mockImplementationOnce(() => new Promise(() => {}));
    mount(client);
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    const progress = await screen.findByRole('dialog', { name: 'Picture upload status' });
    expect(within(progress).queryByRole('button', { name: 'Add images' })).toBeNull();
  });

  it('cancels a transfer with the current revision, not the one it was drawn from', async () => {
    const client = withPictures();
    let finish!: () => void;
    transfer.upload.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
    mount(client);
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(1));
    vi.mocked(client.getImport).mockResolvedValue({ ...job('running'), revision: 7 });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel upload' }));
    await waitFor(() =>
      expect(client.cancel).toHaveBeenCalledWith('job', {
        revision: 7,
        idempotencyKey: expect.any(String)
      })
    );
    await act(async () => finish());
  });

  it('sends the kept choice again after a cancel, as a new import', async () => {
    const client = withPictures();
    let finish!: () => void;
    transfer.upload.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
    mount(client);
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(1));
    vi.mocked(client.getImport).mockResolvedValue(job('running'));
    // The first answer to a cancel: the server has moved on meanwhile.
    vi.mocked(client.cancel).mockRejectedValueOnce(new TeamApiError('WRONG_STATE', false));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel upload' }));
    await waitFor(() => expect(client.cancel).toHaveBeenCalledTimes(2));
    vi.mocked(client.getImport).mockResolvedValue(job('cancelled'));
    await act(async () => finish());
    closeSurface();
    const waiting = (await screen.findByText('Images chosen: 1')).parentElement!;
    fireEvent.click(within(waiting).getByRole('button'));
    vi.mocked(client.getImport).mockResolvedValue(job('sealed'));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(transfer.upload).toHaveBeenCalledTimes(2));
    const keys = vi.mocked(client.beginImport).mock.calls.map(([input]) => input.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps a library of several pages whole while an import renews it', async () => {
    const client = withPictures();
    const entries = managementEntries(150);
    let revision = 1;
    vi.mocked(client.readLibrary).mockImplementation(async (_team, cursor) => ({
      ...libraryPage(
        cursor ? entries.slice(100) : entries.slice(0, 100),
        150,
        cursor ? null : 'next'
      ),
      revision: revision++
    }));
    mount(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage images' }));
    const all = { name: 'Select all (150)' };
    fireEvent.click(await screen.findByRole('checkbox', all));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => expect(client.readStorage).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('150 selected · 150 KB')).toBeTruthy();
    expect((screen.getByRole('checkbox', all) as HTMLInputElement).checked).toBe(true);
  });

  const large = (name: string) =>
    Object.defineProperty(picture(name), 'size', { value: 50_000_001 });

  it.each(['dropped', 'picked'])(
    'leaves out what does not fit and takes the rest, %s',
    async way => {
      mount(withPictures());
      await openUpload();
      const files = [picture(), picture('nothing.png', ''), large('poster.png')];
      if (way === 'dropped') drop(screen.getByRole('button', { name: ZONE }), ...files);
      else fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
      expect(await queued(1)).toBeTruthy();
      expect(
        screen.getByText('Skipped: 2. Empty: nothing.png. Over 50 MB: poster.png')
      ).toBeTruthy();
      expect(alerts()).toHaveLength(0);
    }
  );

  it('opens the window with the reason when everything was left out, and flies nothing in', async () => {
    const client = withPictures();
    mount(client);
    await screen.findByRole('button', { name: 'Add images' });
    const files = ['a', 'b', 'c', 'd'].map(name => large(`${name}.png`));
    drop(window, ...files);
    expect(await screen.findByText('Skipped: 4. Over 50 MB: a.png, b.png, c.png +1')).toBeTruthy();
    expect(screen.getByRole('button', { name: ZONE })).toBeTruthy();
    expect(document.querySelector('.catalog-image-picked')).toBeNull();
    expect(document.querySelector('.page-drop.is-refused')).toBeNull();
    expect(document.querySelector('.page-drop-cell')).toBeNull();
  });

  it('gives the focus to «Resume» when the window opened from it closes', async () => {
    mount(withPictures());
    await openUpload();
    drop(screen.getByRole('button', { name: ZONE }), picture());
    await queued(1);
    closeSurface();
    const resume = async () =>
      within((await screen.findByText('Images chosen: 1')).parentElement!).getByRole('button');
    const first = await resume();
    first.focus();
    fireEvent.click(first);
    await queued(1);
    closeSurface();
    const again = await resume();
    await waitFor(() => expect(document.activeElement).toBe(again));
  });

  it('does not leave a refused choice on the screen once its window is closed', async () => {
    mount(withPictures());
    await openUpload();
    const many = Array.from({ length: 1001 }, (_, at) => picture(`IMG_${at}.png`));
    drop(screen.getByRole('button', { name: ZONE }), ...many);
    await waitFor(() => expect(alerts().length).toBeGreaterThan(0));
    closeSurface();
    await waitFor(() => expect(alerts()).toHaveLength(0));
  });
});
