// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { catalogForegroundPreparationFailure } from '../apps/web/src/api/catalog-video-foreground';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { analytics } from '../apps/web/src/analytics/service';
import type {
  ProductCatalogCreateResult,
  ProductCatalogSettings,
  ProductCatalogSummary,
  TeamContextSnapshot
} from '../apps/web/src/api/team';

/**
 * Feature 022, US1 and US5: the dialog behind "Create catalog" — what it refuses before sending,
 * preparation failures, automatic content without setup, and the finished sheet.
 */

const { AuthContextOverride } = await import('../apps/web/src/auth/AuthContext');
const { catalogDurationPreferenceKey } =
  await import('../apps/web/src/team/product-catalog/duration-preference');
let preferenceUserId = 'catalog-user-a';
const { TeamProvider, useTeam } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { TeamApiError } = await import('../apps/web/src/api/team');
const { CreateProductCatalogDialog, CATALOG_VIDEO_RESUME_GRACE_MS } =
  await import('../apps/web/src/team/product-catalog/CreateProductCatalogDialog');
const { ProductCatalogMenuDialog } =
  await import('../apps/web/src/team/product-catalog/ProductCatalogMenuDialog');
type DialogClient = Parameters<typeof CreateProductCatalogDialog>[0]['client'];
type ListClient = NonNullable<Parameters<typeof ProductCatalogMenuDialog>[0]['client']>;

const TEAM_ID = '22000000-0000-4000-8000-0000000000bb';
const VIDEO = { id: '22000000-0000-4000-8000-0000000000cc', name: 'clip.mp4' };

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

const settings: ProductCatalogSettings = {
  title: 'Polo',
  description: 'Knit',
  price: 10,
  imageLink: 'https://img.example.test/a.png',
  updatedAt: '2026-09-15T00:00:00.000Z'
};

const catalog: ProductCatalogSummary = {
  id: '22000000-0000-4000-8000-0000000000dd',
  name: 'clip catalog',
  sheetUrl: 'https://docs.google.com/spreadsheets/d/sheet/edit',
  sourceLink: 'https://offer.example.test/?sub=1',
  productCount: 100,
  variant: 1,
  createdAt: '2026-09-15T00:00:00.000Z'
};

const created: ProductCatalogCreateResult = {
  outcome: 'created',
  catalog: {
    materialId: catalog.id,
    name: catalog.name,
    sheetUrl: catalog.sheetUrl,
    sourceLink: catalog.sourceLink,
    productCount: catalog.productCount,
    createdAt: null
  },
  videoShared: true
};

const restitchDefaults = {
  operation: 'restitch' as const,
  startImageIds: [],
  endImageIds: ['screen-1'],
  fitMode: 'cover' as const,
  finalDurationMode: 'random-40-50' as const,
  customFinalDurationSeconds: 45 * 60,
  configured: true,
  updatedAt: '2026-09-15T00:00:00.000Z',
  updatedBy: null
};

beforeEach(() => {
  preferenceUserId = 'catalog-user-a';
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  localStorage.setItem('language', 'en');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function wrap(children: React.ReactNode, team: TeamContextSnapshot = owned) {
  return (
    <AuthContextOverride value={{ user: { id: preferenceUserId } }}>
      <TeamProvider initialTeams={[team]} realtime={false}>
        <ToastProvider>{children}</ToastProvider>
      </TeamProvider>
    </AuthContextOverride>
  );
}

function dialogClient(overrides: Partial<DialogClient> = {}): DialogClient {
  return {
    getProductCatalogSettings: vi.fn().mockResolvedValue(settings),
    createProductCatalog: vi.fn().mockResolvedValue(created),
    ...overrides
  };
}

function renderDialog(
  client: DialogClient,
  props: {
    replaces?: ProductCatalogSummary | null;
    team?: TeamContextSnapshot;
    video?: typeof VIDEO & { parentFolderId?: string | null };
  } = {}
) {
  const onClose = vi.fn();
  render(
    wrap(
      <CreateProductCatalogDialog
        teamId={TEAM_ID}
        video={props.video ?? VIDEO}
        replaces={props.replaces}
        client={client}
        onClose={onClose}
      />,
      props.team
    )
  );
  return { onClose };
}

const confirm = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;

describe('creating a catalog', () => {
  it('in an R2 space offers neither re-stitching nor the R2 copy option (057)', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      const client = dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        canRestitch: vi.fn().mockResolvedValue('yes')
      });
      renderDialog(client);
      const user = userEvent.setup();
      await user.type(
        screen.getByLabelText(/^Link(?: · Required)?$/),
        'https://offer.example.test/'
      );
      expect(screen.queryByRole('radiogroup', { name: 'Re-stitch video' })).toBeNull();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      await waitFor(() => expect(confirm().disabled).toBe(false));
      await user.click(confirm());
      await waitFor(() => expect(client.createProductCatalog).toHaveBeenCalled());
      const sent = vi.mocked(client.createProductCatalog).mock.calls[0]![0];
      expect(sent).not.toHaveProperty('restitchOperationId');
      expect(sent).not.toHaveProperty('copyVideoToR2');
      expect(document.body.textContent ?? '').not.toMatch(/Google/u);
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });

  it('in an R2 space offers re-stitched variations, published at once by default (057 T099)', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      const createProductCatalogVideo = vi.fn().mockResolvedValue(created);
      const client = dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        canRestitch: vi.fn().mockResolvedValue('yes'),
        createProductCatalogVideo
      } as Partial<DialogClient>);
      renderDialog(client);
      const user = userEvent.setup();
      await user.type(
        screen.getByLabelText(/^Link(?: · Required)?$/),
        'https://offer.example.test/'
      );
      expect(screen.getByRole('switch', { name: 'Schedule the video link' })).toBeTruthy();
      expect(screen.queryByRole('checkbox', { name: /Copy the video to R2/u })).toBeNull();
      await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
      const variations = await screen.findByLabelText(/^Video variations/u);
      await user.clear(variations);
      await user.type(variations, '10');
      await waitFor(() => expect(confirm().disabled).toBe(false));
      await user.click(confirm());
      await waitFor(() => expect(createProductCatalogVideo).toHaveBeenCalled());
      const sent = createProductCatalogVideo.mock.calls[0]![0];
      expect(sent).toMatchObject({
        catalogVideoProtocolVersion: 1,
        restitchEnabled: true,
        videoVariationCount: 10,
        videoPublication: { mode: 'immediate' }
      });
      expect(sent).not.toHaveProperty('copyVideoToR2');
      expect(document.body.textContent ?? '').not.toMatch(/Google/u);
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });

  it('in an R2 space publishes the video link later, without «Google» (057 T101)', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      const createProductCatalogVideo = vi.fn().mockResolvedValue(created);
      const client = dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        canRestitch: vi.fn().mockResolvedValue('yes'),
        createProductCatalogVideo
      } as Partial<DialogClient>);
      renderDialog(client);
      const user = userEvent.setup();
      await user.type(
        screen.getByLabelText(/^Link(?: · Required)?$/),
        'https://offer.example.test/'
      );
      await user.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
      await waitFor(() => expect(confirm().disabled).toBe(false));
      await user.click(confirm());
      await waitFor(() => expect(createProductCatalogVideo).toHaveBeenCalled());
      const sent = createProductCatalogVideo.mock.calls[0]![0];
      expect(sent).toMatchObject({
        catalogVideoProtocolVersion: 1,
        restitchEnabled: false,
        videoVariationCount: 1,
        videoPublication: { mode: 'scheduled', timeZone: expect.any(String) }
      });
      expect(Date.parse(sent.videoPublication.dueAt)).toBeGreaterThan(Date.now());
      expect(sent).not.toHaveProperty('copyVideoToR2');
      expect(document.body.textContent ?? '').not.toMatch(/Google/u);
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });

  it('always enables link variation without showing a choice', async () => {
    const client = dialogClient();
    renderDialog(client);
    const user = userEvent.setup();
    expect(screen.queryByRole('checkbox', { name: 'Random link variation' })).toBeNull();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() =>
      expect(client.createProductCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ randomLinkVariation: true })
      )
    );
  });
  it('re-stitches with the chosen duration before sending the catalog creation request', async () => {
    const sourceGrant = { ticket: 'source' } as never;
    const finalizeGrant = { ticket: 'finalize' } as never;
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      canRestitch: vi.fn().mockResolvedValue('yes'),
      ensureRestitchImages: vi.fn().mockResolvedValue(undefined),
      ensureRestitchedFolder: vi.fn().mockResolvedValue({
        folderId: 'cache-drive-folder',
        materialId: 'cache-material-id'
      }),
      startProcess: vi.fn().mockResolvedValue({
        operationId: 'restitch-op',
        sourceGrant,
        finalizeGrant
      }),
      runAgentProcess: vi.fn().mockResolvedValue({
        operationId: 'restitch-op',
        state: 'succeeded',
        materialId: 'copy-id',
        reused: false
      })
    });
    renderDialog(client, { video: { ...VIDEO, parentFolderId: 'source-drive-folder' } });
    const user = userEvent.setup();
    expect(screen.getByRole('radio', { name: 'No re-stitch' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.queryByRole('button', { name: 'Random 30–40 minutes' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    const bounds = await screen.findAllByRole('slider');
    fireEvent.keyDown(bounds[0], { key: 'PageDown' });
    fireEvent.keyDown(bounds[0], { key: 'PageDown' });
    fireEvent.keyDown(bounds[1], { key: 'PageDown' });
    fireEvent.keyDown(bounds[1], { key: 'PageDown' });
    expect(screen.getByText('30–40 min')).toBeTruthy();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
    expect(client.ensureRestitchedFolder).toHaveBeenCalledWith(TEAM_ID);
    expect(client.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({ destinationFolderId: 'cache-material-id' })
    );
    expect(client.runAgentProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'restitch',
        options: expect.objectContaining({
          defaults: expect.objectContaining({ finalDurationMode: 'custom' })
        })
      })
    );
    const frozenSeconds =
      client.runAgentProcess.mock.calls[0][0].options.defaults.customFinalDurationSeconds;
    expect(frozenSeconds).toBeGreaterThanOrEqual(1800);
    expect(frozenSeconds).toBeLessThanOrEqual(2400);
    expect(client.createProductCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ videoMaterialId: VIDEO.id, restitchOperationId: 'restitch-op' })
    );
    expect(vi.mocked(client.runAgentProcess!).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(client.createProductCatalog).mock.invocationCallOrder[0]
    );
  });

  it('shows preparation immediately, observes the video percentage and waits for its receipt before creating the catalog', async () => {
    let allowStart;
    let finishVideo;
    let finishCatalog;
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      canRestitch: vi.fn(
        () =>
          new Promise(resolve => {
            allowStart = () => resolve('yes');
          })
      ),
      prepareRestitchScreens: vi.fn().mockResolvedValue({ kind: 'ready', screens: [] }),
      ensureRestitchedFolder: vi
        .fn()
        .mockResolvedValue({ folderId: 'cache', materialId: 'cache-material' }),
      startProcess: vi.fn().mockResolvedValue({
        operationId: 'observed-restitch',
        sourceGrant: { ticket: 'synthetic-source' },
        finalizeGrant: { ticket: 'synthetic-finalize' }
      }),
      runAgentProcess: vi.fn(
        () =>
          new Promise(resolve => {
            finishVideo = resolve;
          })
      ),
      getOperation: vi.fn().mockResolvedValue({
        id: 'observed-restitch',
        teamId: TEAM_ID,
        kind: 'process',
        state: 'running',
        stage: 'processing',
        progress: 42,
        sourceMaterialId: VIDEO.id,
        resultMaterialId: null,
        errorCode: null,
        retryable: false,
        createdAt: '2026-10-25T00:00:00Z',
        updatedAt: '2026-10-25T00:00:01Z'
      }),
      createProductCatalog: vi.fn(
        () =>
          new Promise(resolve => {
            finishCatalog = resolve;
          })
      )
    });
    renderDialog(client);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findAllByRole('slider');
    await user.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      'https://example.invalid/progress'
    );
    await user.click(confirm());
    const label = 'Video re-stitching progress';
    expect(
      screen.getByRole('progressbar', { name: label }).getAttribute('aria-valuenow')
    ).toBeNull();
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    await act(async () => {
      allowStart();
    });
    await waitFor(() =>
      expect(screen.getByRole('progressbar', { name: label }).getAttribute('aria-valuenow')).toBe(
        '42'
      )
    );
    expect(client.getOperation).toHaveBeenCalledWith(TEAM_ID, 'observed-restitch');
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    await act(async () => {
      finishVideo({
        operationId: 'observed-restitch',
        state: 'succeeded',
        materialId: 'finished-video',
        reused: false
      });
    });
    await waitFor(() => expect(client.createProductCatalog).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('progressbar', { name: label })).toBeNull();
    expect(screen.queryByText('42%')).toBeNull();
    await act(async () => {
      finishCatalog(created);
    });
    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
  });

  it('does not write a copy beside the original when the cache folder cannot be resolved', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      canRestitch: vi.fn().mockResolvedValue('yes'),
      ensureRestitchImages: vi.fn().mockResolvedValue(undefined),
      ensureRestitchedFolder: vi.fn().mockRejectedValue(new Error('CACHE_UNAVAILABLE')),
      startProcess: vi.fn()
    });
    renderDialog(client, { video: { ...VIDEO, parentFolderId: 'source-drive-folder' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findAllByRole('slider');
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() => expect(client.ensureRestitchedFolder).toHaveBeenCalledWith(TEAM_ID));
    expect(client.startProcess).not.toHaveBeenCalled();
    expect(client.createProductCatalog).not.toHaveBeenCalled();
  });

  it('keeps exact duration within the shared 1–60 minute scale without starting a job', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      canRestitch: vi.fn().mockResolvedValue('yes'),
      startProcess: vi.fn()
    });
    renderDialog(client);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await user.click(await screen.findByRole('radio', { name: 'Exact' }));
    const minutes = screen.getByRole('slider', { name: 'Duration, minutes' });
    fireEvent.keyDown(minutes, { key: 'Home' });
    fireEvent.keyDown(minutes, { key: 'ArrowLeft' });
    expect(minutes.getAttribute('aria-valuenow')).toBe('1');
    fireEvent.keyDown(minutes, { key: 'End' });
    fireEvent.keyDown(minutes, { key: 'ArrowRight' });
    expect(minutes.getAttribute('aria-valuenow')).toBe('60');
    expect(confirm().disabled).toBe(true);
    expect(client.startProcess).not.toHaveBeenCalled();
  });

  it('reuses loaded defaults through eight toggle cycles without requests or a loading gap', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults)
    });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findAllByRole('slider');
    for (let cycle = 0; cycle < 8; cycle += 1) {
      await user.click(screen.getByRole('radio', { name: 'No re-stitch' }));
      await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
      expect(screen.getAllByRole('slider')).toHaveLength(2);
    }
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(1);
    expect(client.createProductCatalog).not.toHaveBeenCalled();
  });

  it('keeps one pending defaults read through rapid toggle cycles', async () => {
    let finish;
    const pending = new Promise(resolve => {
      finish = resolve;
    });
    const client = dialogClient({ getRestitchDefaults: vi.fn().mockReturnValue(pending) });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    for (let cycle = 0; cycle < 5; cycle += 1) {
      await user.click(screen.getByRole('radio', { name: 'No re-stitch' }));
      await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    }
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(1);
    finish(restitchDefaults);
    expect(await screen.findAllByRole('slider')).toHaveLength(2);
  });

  it('shows a failed defaults read as retryable instead of claiming settings are missing', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(restitchDefaults)
    });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect(await screen.findByText('Could not load re-stitch settings.')).toBeTruthy();
    expect(screen.queryByText('Not set up yet')).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'No re-stitch' }));
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findAllByRole('slider')).toHaveLength(2);
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers one temporary settings failure without leaving Create disabled (DreamTeam Windows)', async () => {
    const track = vi.spyOn(analytics, 'track');
    const client = dialogClient({
      getRestitchDefaults: vi
        .fn()
        .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
        .mockResolvedValue(restitchDefaults)
    });
    renderDialog(client);
    await userEvent.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      'https://offer.example.test/'
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await waitFor(() => expect(confirm().disabled).toBe(false));
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    expect(
      track.mock.calls.some(
        ([event, p]) =>
          event === 'operation_completed' &&
          p.flow_step === 'catalog_manager_template' &&
          p.setting_name === 'restitch'
      )
    ).toBe(true);
  });

  it('records the precise settings refusal before any native catalog operation and lets Repeat recover', async () => {
    const track = vi.spyOn(analytics, 'track');
    const client = dialogClient({
      getRestitchDefaults: vi
        .fn()
        .mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false))
        .mockResolvedValue(restitchDefaults)
    });
    renderDialog(client);
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findByRole('alert');
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(1);
    const failure = track.mock.calls.find(
      ([event, p]) =>
        event === 'operation_failed' &&
        p.flow_step === 'catalog_manager_template' &&
        p.setting_name === 'restitch'
    );
    expect(failure?.[1]).toMatchObject({
      error_code: 'PERMISSION_DENIED',
      action_identifier: 'readback_requested'
    });
    expect(confirm().disabled).toBe(true);
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findAllByRole('slider')).toHaveLength(2);
    const success = track.mock.calls.find(
      ([event, p]) =>
        event === 'operation_completed' &&
        p.flow_step === 'catalog_manager_template' &&
        p.setting_name === 'restitch'
    );
    expect(success?.[1].flow_id).toBe(failure?.[1].flow_id);
    expect(success?.[1].attempt_id).not.toBe(failure?.[1].attempt_id);
  });

  it('bounds a hung settings read, aborts both attempts and ignores a late answer', async () => {
    let finish;
    const pending = new Promise(resolve => {
      finish = resolve;
    });
    const client = dialogClient({ getRestitchDefaults: vi.fn().mockReturnValue(pending) });
    renderDialog(client);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(client.getRestitchDefaults).toHaveBeenCalledTimes(2);
      for (const [, options] of client.getRestitchDefaults.mock.calls)
        expect(options.signal.aborted).toBe(true);
      await act(async () => {
        finish(restitchDefaults);
      });
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(confirm().disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the pre-submit settings read on close without retrying or accepting its late result', async () => {
    const track = vi.spyOn(analytics, 'track');
    let finish;
    const pending = new Promise(resolve => {
      finish = resolve;
    });
    const client = dialogClient({ getRestitchDefaults: vi.fn().mockReturnValue(pending) });
    renderDialog(client);
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    const signal = client.getRestitchDefaults.mock.calls[0][1].signal;
    cleanup();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(restitchDefaults);
    });
    expect(client.getRestitchDefaults).toHaveBeenCalledTimes(1);
    const events = track.mock.calls.filter(
      ([, p]) => p.flow_step === 'catalog_manager_template' && p.setting_name === 'restitch'
    );
    expect(events.some(([event]) => event === 'operation_cancelled')).toBe(true);
    expect(events.some(([event]) => event === 'operation_completed')).toBe(false);
  });

  it('remembers exact time immediately across toggles and reopening, isolated by user', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults)
    });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await user.click(await screen.findByRole('radio', { name: 'Exact' }));
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Home' });
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect((await screen.findByRole('slider')).getAttribute('aria-valuenow')).toBe('2');
    cleanup();
    client.getRestitchDefaults.mockResolvedValue({
      ...restitchDefaults,
      finalDurationMode: 'random-50-60'
    });
    renderDialog(client, { video: { ...VIDEO, name: 'another.mp4' } });
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect((await screen.findByRole('slider')).getAttribute('aria-valuenow')).toBe('2');
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    cleanup();
    preferenceUserId = 'catalog-user-b';
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect(
      (await screen.findAllByRole('slider')).map(n => n.getAttribute('aria-valuenow'))
    ).toEqual(['50', '60']);
  });

  it('remembers both independent range bounds and the selected mode', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults)
    });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    const sliders = await screen.findAllByRole('slider');
    fireEvent.keyDown(sliders[0], { key: 'PageDown' });
    fireEvent.keyDown(sliders[1], { key: 'PageDown' });
    cleanup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect(
      (await screen.findAllByRole('slider')).map(n => n.getAttribute('aria-valuenow'))
    ).toEqual(['35', '45']);
    expect(screen.getByRole('radio', { name: 'Exact' })).toBeTruthy();
  });

  it('keeps following space defaults until the user actually changes duration', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults)
    });
    const user = userEvent.setup();
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findAllByRole('slider');
    expect(
      localStorage.getItem(catalogDurationPreferenceKey(preferenceUserId, TEAM_ID))
    ).toBeNull();
    cleanup();
    client.getRestitchDefaults.mockResolvedValue({
      ...restitchDefaults,
      finalDurationMode: 'custom',
      customFinalDurationSeconds: 17 * 60
    });
    renderDialog(client);
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    expect((await screen.findByRole('slider')).getAttribute('aria-valuenow')).toBe('17');
  });

  it('shows the name the catalog will have, with a copy, before it is made (024)', async () => {
    userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderDialog(dialogClient({ nextProductCatalogVariant: vi.fn().mockResolvedValue(2) }));
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy name clip_v2_catalog' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('clip_v2_catalog'));
  });

  it('names the catalog by the space catalog template, shown and sent (owner, 2026-12-05)', async () => {
    // «назви каталогів всюди так як в налаштованому шаблоні»: this window alone sent no template,
    // so its catalogs took `<video>_vN_catalog` whatever the settings said.
    const today = new Date().toISOString().slice(0, 10);
    const client = dialogClient({
      nextProductCatalogVariant: vi.fn().mockResolvedValue(2),
      readNameTemplates: vi.fn().mockResolvedValue({
        catalog: [
          { kind: 'field', field: 'creative' },
          { kind: 'separator', text: ' ' },
          { kind: 'text', text: 'v' },
          { kind: 'field', field: 'variant' }
        ]
      })
    });
    renderDialog(client);
    expect(await screen.findByText('clip v2')).toBeTruthy();
    expect(screen.queryByText('clip_v2_catalog')).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() =>
      expect(client.createProductCatalog).toHaveBeenCalledWith(
        expect.objectContaining({
          nameTemplate: expect.objectContaining({ date: today, ordinal: 1 })
        })
      )
    );
  });

  it('shows a DD/MM date in the catalog name as DD.MM, since a file name has no slash', async () => {
    const client = dialogClient({
      nextProductCatalogVariant: vi.fn().mockResolvedValue(2),
      readNameTemplates: vi.fn().mockResolvedValue({
        catalog: [
          { kind: 'field', field: 'date', format: 'DD/MM' },
          { kind: 'separator', text: ' ' },
          { kind: 'field', field: 'creative' }
        ]
      })
    });
    renderDialog(client);
    const [, month, day] = new Date().toISOString().slice(0, 10).split('-');
    expect(await screen.findByText(`${day}.${month} clip`)).toBeTruthy();
  });

  it('keeps the standing name for a space without a catalog template', async () => {
    const client = dialogClient({
      nextProductCatalogVariant: vi.fn().mockResolvedValue(2),
      readNameTemplates: vi.fn().mockResolvedValue({ catalog: null })
    });
    renderDialog(client);
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() => expect(client.createProductCatalog).toHaveBeenCalled());
    expect(vi.mocked(client.createProductCatalog).mock.calls[0]![0]).not.toHaveProperty(
      'nameTemplate'
    );
  });

  it('opens with the count at 100 and confirm waiting for a link', async () => {
    renderDialog(dialogClient());
    expect(
      (screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ }) as HTMLInputElement)
        .value
    ).toBe('100');
    await waitFor(() => expect(confirm().disabled).toBe(true));
  });

  it.each(['0', ''])('keeps confirm unavailable for the count %j', async value => {
    renderDialog(dialogClient());
    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      'https://offer.example.test/?a=1'
    );
    const count = screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ });
    await user.clear(count);
    if (value) await user.type(count, value);
    await user.tab();
    expect(confirm().disabled).toBe(true);
    expect(screen.getByText('A whole number from 1 to 400.')).toBeTruthy();
  });

  it('holds a Google Drive space to 400 products and an R2 space to 2 500, as typed (owner, 2026-12-05)', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    renderDialog(dialogClient());
    const field = () =>
      screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ }) as HTMLInputElement;
    fireEvent.change(field(), { target: { value: '2501' } });
    expect(field().value).toBe('400');
    expect(screen.getByText('1–400')).toBeTruthy();
    expect(screen.queryByText(/A whole number from 1 to/)).toBeNull();
    cleanup();
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      renderDialog(dialogClient());
      fireEvent.change(field(), { target: { value: '9999' } });
      expect(field().value).toBe('2500');
      expect(screen.getByText('1–2,500')).toBeTruthy();
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });

  it('does not let a fifth digit or a letter into the count', () => {
    renderDialog(dialogClient());
    const count = screen.getByRole('textbox', {
      name: /^Products(?: · Required)?$/
    }) as HTMLInputElement;
    // A change event rather than typed keys: what is asserted is the field's own filter, and
    // simulated typing into a controlled field races under load.
    fireEvent.change(count, { target: { value: '123456' } });
    expect(count.value).toBe('400');
    fireEvent.change(count, { target: { value: 'a7' } });
    expect(count.value).toBe('7');
  });

  it('takes a link as pasted, adding https where it is missing (024)', async () => {
    const client = dialogClient();
    renderDialog(client);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'offer.example.test/?sub=1');
    await user.tab();
    expect(screen.queryByText(/Paste a link/)).toBeNull();
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() =>
      expect(client.createProductCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ sourceLink: 'https://offer.example.test/?sub=1' })
      )
    );
  });

  it('sends one request with the values typed, and shows the sheet', async () => {
    const client = dialogClient();
    renderDialog(client);
    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      ' https://offer.example.test/?a=1 '
    );
    const count = screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ });
    await user.clear(count);
    await user.type(count, '3');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    // userEvent brings its own clipboard; the spy goes on that one.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.dblClick(confirm());

    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
    expect(client.createProductCatalog).toHaveBeenCalledTimes(1);
    expect(client.createProductCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_ID,
        videoMaterialId: VIDEO.id,
        sourceLink: 'https://offer.example.test/?a=1',
        productCount: 3,
        replacesMaterialId: null,
        idempotencyKey: expect.stringMatching(/^product-catalog:/u)
      })
    );
    const open = screen.getByRole('link', { name: 'Open catalog' }) as HTMLAnchorElement;
    expect(open.href).toBe(catalog.sheetUrl);
    await user.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(writeText).toHaveBeenCalledWith(catalog.sheetUrl);
  });

  it('shows the answer of a creation sent while this person’s rights changed', async () => {
    let answer: (result: ProductCatalogCreateResult) => void;
    const client = dialogClient({
      createProductCatalog: vi.fn(
        () => new Promise<ProductCatalogCreateResult>(resolve => (answer = resolve))
      )
    });
    let team: ReturnType<typeof useTeam>;
    const Probe = () => {
      team = useTeam();
      return null;
    };
    render(
      wrap(
        <>
          <Probe />
          <CreateProductCatalogDialog
            teamId={TEAM_ID}
            video={VIDEO}
            client={client}
            onClose={vi.fn()}
          />
        </>
      )
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() => expect(client.createProductCatalog).toHaveBeenCalledTimes(1));
    await act(async () =>
      team.replaceTeams([
        { ...owned, role: 'editor', permissions: DEFAULT_ROLE_PERMISSIONS.editor }
      ])
    );
    await act(async () => answer(created));
    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
  });

  it('keeps the R2 choice when the video link is scheduled (050)', async () => {
    const { teamApi } = await import('../apps/web/src/api/team');
    const availability = vi.spyOn(teamApi.catalogVideoR2, 'availability').mockResolvedValue({
      available: true,
      canManage: true,
      contractVersion: 1
    } as Awaited<ReturnType<typeof teamApi.catalogVideoR2.availability>>);
    try {
      renderDialog(dialogClient({ createProductCatalogVideo: vi.fn() } as Partial<DialogClient>));
      const user = userEvent.setup();
      expect(await screen.findByRole('checkbox', { name: /Copy the video to R2/u })).toBeTruthy();
      await user.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
      expect(screen.getByRole('checkbox', { name: /Copy the video to R2/u })).toBeTruthy();
    } finally {
      availability.mockRestore();
    }
  });

  it('names a passed delayed-publication time instead of the generic invalid-data error', async () => {
    const createProductCatalogVideo = vi.fn();
    const client = dialogClient({ createProductCatalogVideo } as Partial<DialogClient>);
    renderDialog(client);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    // The switch fills "now + 1 hour"; the dialog then stays open past that time.
    await user.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
    const later = Date.now() + 3 * 60 * 60 * 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());

    expect(
      await screen.findByText(
        'The video-link time has already passed. Choose a future date and time or turn the delay off.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/Some of the data is invalid/u)).toBeNull();
    expect(createProductCatalogVideo).not.toHaveBeenCalled();
  });

  it('hides the repeated-time choice for an ordinary time (1.4.3)', async () => {
    renderDialog(dialogClient({ createProductCatalogVideo: vi.fn() } as Partial<DialogClient>));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('switch', { name: 'Schedule the video link' }));
    expect(await screen.findByRole('button', { name: /^Link publication date:/ })).toBeTruthy();
    expect(screen.queryByText('When local time repeats')).toBeNull();
  });

  it('labels the repeated-time choice and shows its placeholder on the hour that repeats', async () => {
    const { CatalogCreationVideoFields } =
      await import('../apps/web/src/team/product-catalog/CatalogCreationVideoFields');
    render(
      <CatalogCreationVideoFields
        value={{
          variationCount: '1',
          delayed: true,
          date: '2026-10-25',
          time: '03:30',
          zone: 'Europe/Kyiv'
        }}
        onChange={() => undefined}
        restitch={false}
        productCount={10}
        disabled={false}
      />
    );
    expect(screen.getByText('When local time repeats')).toBeTruthy();
    expect(screen.getAllByText('Choose if needed').length).toBeGreaterThan(0);
  });

  it('keeps provider progress unknown until the catalog reply arrives', async () => {
    let finish: (value: typeof created) => void = () => undefined;
    const client = dialogClient({
      createProductCatalog: vi.fn().mockReturnValue(
        new Promise<typeof created>(resolve => {
          finish = resolve;
        })
      )
    });
    renderDialog(client);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('Creating the catalog');
    expect(status.textContent).not.toMatch(/Step|Checking|Matching/u);

    finish(created);
    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
    expect(screen.queryByText(/Step \d of 5/u)).toBeNull();
  });

  it('shows the catalog that already exists as a result, not an error', async () => {
    renderDialog(
      dialogClient({
        createProductCatalog: vi.fn().mockResolvedValue({ ...created, outcome: 'existing' })
      })
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    expect(await screen.findByText('This video already has a catalog')).toBeTruthy();
  });

  it('says what went wrong in the owner’s words when Drive will not share', async () => {
    renderDialog(
      dialogClient({
        createProductCatalog: vi
          .fn()
          .mockRejectedValue(new TeamApiError('SHARE_NOT_ALLOWED', false))
      })
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    expect(
      await screen.findByText('Google Drive does not allow sharing this file by link.')
    ).toBeTruthy();
    expect(confirm().disabled).toBe(false);
  });

  it('keeps a legacy preparation refusal actionable without a removed settings link', async () => {
    renderDialog(
      dialogClient({
        createProductCatalog: vi
          .fn()
          .mockRejectedValue(
            new TeamApiError('INVALID_INPUT', false, { reason: 'settings_missing' })
          )
      })
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    expect(
      await screen.findByText('The catalog could not be prepared. Try creating it again.')
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open catalog settings' })).toBeNull();
    expect(confirm().disabled).toBe(false);
  });
});

describe('a catalog that does not fit the share of the pool', () => {
  const BIG = { id: '22000000-0000-4000-8000-0000000000ce', name: 'clip.mp4' };
  const LINK = 'https://offer.example.test/';
  let share;
  let pooled;
  let usage;
  let ask;
  beforeEach(async () => {
    const storage = await import('../apps/web/src/api/space-storage');
    const { teamPoolApi } = await import('../apps/web/src/api/team-pool');
    const { clearTeamPoolReads } = await import('../apps/web/src/team/pool/useTeamPool');
    const { clearSpaceStorageReads } = await import('../apps/web/src/team/storage/useSpaceStorage');
    const { publishSpaceStorageSignal } = await import('../apps/web/src/team/storage/spaceSignals');
    const { calmShare, shareSummary, shareView } = await import('./fixtures/team-share');
    const { calmPool, poolView } = await import('./fixtures/team-pool');
    clearTeamPoolReads();
    clearSpaceStorageReads();
    storage.rememberSpaceBackend(TEAM_ID, 'r2');
    // 46 of 60 GB: 14 left.
    share = calmShare({ used: [36, 7, 2, 0, 0, 1] });
    pooled = 'share';
    const view = () =>
      pooled === 'share'
        ? shareView(share)
        : pooled === 'pool'
          ? poolView(calmPool())
          : { pool: false };
    vi.spyOn(storage.spaceStorageApi, 'storageSummary').mockImplementation(async () =>
      shareSummary(share, pooled === 'share' ? 'share' : undefined)
    );
    vi.spyOn(teamPoolApi, 'read').mockImplementation(async () => view());
    ask = vi.spyOn(teamPoolApi, 'ask').mockImplementation(async (_team, _kind, amount) => {
      share = { ...share, wantsGb: amount };
      return view();
    });
    usage = () =>
      act(async () =>
        publishSpaceStorageSignal({ teamId: TEAM_ID, kind: 'usage', folderId: null, revision: 2 })
      );
  });
  afterEach(async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    rememberSpaceBackend(TEAM_ID, 'drive');
  });
  const noRoom = (more = {}) =>
    new TeamApiError('STORAGE_QUOTA_EXCEEDED', false, {
      needBytes: '84000000000',
      freeBytes: '14000000000',
      ...more
    });
  const linkField = () => screen.getByLabelText(/^Link(?: · Required)?$/) as HTMLInputElement;
  const fillLink = async () => {
    await userEvent.type(linkField(), LINK);
    await waitFor(() => expect(confirm().disabled).toBe(false));
  };
  const askStep = () => document.querySelector('.share-ask-step.is-on') as HTMLElement;

  it('says so before the start, asks for the shortage, and opens up once it is given', async () => {
    const createProductCatalogVideo = vi.fn().mockResolvedValue(created);
    renderDialog(
      dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        canRestitch: vi.fn().mockResolvedValue('yes'),
        createProductCatalogVideo
      }),
      { video: BIG }
    );
    // After the sign-in of the first render, which forgets what the account before it knew.
    // 420 MB: 100 variations and their public copies take 84 GB.
    const { rememberSpaceMaterials } = await import('../apps/web/src/api/space-storage');
    rememberSpaceMaterials(TEAM_ID, [{ id: BIG.id, sizeBytes: 420_000_000 }]);
    await fillLink();
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    const variations = (await screen.findByLabelText(/^Video variations/u)) as HTMLInputElement;
    fireEvent.change(variations, { target: { value: '100' } });
    const room = (await screen.findByText('70 GB short')).closest('.share-room') as HTMLElement;
    expect(room.textContent).toContain('100 videos · 84 GB');
    expect(room.textContent).toContain('14 GB left');
    expect(confirm().disabled).toBe(true);
    // One scale, not the general warning beside it.
    expect(document.querySelector('.space-storage-warning')).toBeNull();

    await userEvent.click(within(askStep()).getByRole('button', { name: 'Ask for 70 GB more' }));
    expect(ask).toHaveBeenCalledWith(TEAM_ID, 'storage', 70);
    expect(askStep().textContent).toContain('Asked for 70 GB');
    expect(createProductCatalogVideo).not.toHaveBeenCalled();

    share = { ...share, gb: 130, wantsGb: 0 };
    await usage();
    await waitFor(() => expect(confirm().disabled).toBe(false));
    expect(document.querySelector('.share-room')).toBeNull();
    expect(linkField().value).toBe(LINK);
    expect(variations.value).toBe('100');
  });

  it('after a refusal keeps everything typed, and opens up when room is made', async () => {
    const createProductCatalog = vi
      .fn()
      .mockRejectedValueOnce(noRoom({ share: true }))
      .mockResolvedValue(created);
    renderDialog(dialogClient({ createProductCatalog }), { video: BIG });
    await fillLink();
    await userEvent.click(confirm());
    expect(await screen.findByText('70 GB short')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(linkField().value).toBe(LINK);
    expect(confirm().disabled).toBe(true);
    expect(within(askStep()).getByRole('button', { name: 'Ask for 70 GB more' })).toBeTruthy();
    // The buyer deleted something big instead of asking.
    share = { ...share, gb: 90, used: [1, 0, 0, 0, 0, 0] };
    await usage();
    await waitFor(() => expect(confirm().disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(confirm());
    await waitFor(() => expect(createProductCatalog).toHaveBeenCalledTimes(2));
  });

  it('sends who runs the pool to the settings of the space', async () => {
    pooled = 'pool';
    renderDialog(dialogClient({ createProductCatalog: vi.fn().mockRejectedValue(noRoom()) }), {
      video: BIG
    });
    await fillLink();
    await userEvent.click(confirm());
    expect(await screen.findByText('70 GB short')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Space settings' })).toBeTruthy();
    expect(document.querySelector('.share-ask')).toBeNull();
  });

  it('without a pool the window is the one it was', async () => {
    pooled = 'none';
    renderDialog(dialogClient({ createProductCatalog: vi.fn().mockRejectedValue(noRoom()) }), {
      video: BIG
    });
    await fillLink();
    await userEvent.click(confirm());
    expect((await screen.findByRole('alert')).textContent).not.toMatch(/share/iu);
    expect(document.querySelector('.share-room, .share-ask')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(confirm().disabled).toBe(false);
    expect(linkField().value).toBe(LINK);
  });
});

describe('creating without catalog setup', () => {
  it.each(['missing', 'unavailable', 'absent'] as const)(
    'creates for a member without metadata permission when legacy settings are %s',
    async state => {
      const getProductCatalogSettings = vi
        .fn()
        .mockImplementation(() =>
          state === 'unavailable' ? Promise.reject(new Error('unavailable')) : Promise.resolve(null)
        );
      const setProductCatalogSettings = vi.fn().mockRejectedValue(new Error('must not write'));
      const client = dialogClient({
        getProductCatalogSettings: state === 'absent' ? undefined : getProductCatalogSettings,
        setProductCatalogSettings
      });
      const member = {
        ...owned,
        role: 'editor' as const,
        permissions: { ...DEFAULT_ROLE_PERMISSIONS.editor, manage_metadata: false }
      };
      renderDialog(client, { team: member });
      await userEvent.type(
        screen.getByLabelText(/^Link(?: · Required)?$/),
        'https://offer.example.test/'
      );
      expect(confirm().disabled).toBe(false);
      await userEvent.click(confirm());
      expect(await screen.findByText('The catalog is ready')).toBeTruthy();
      expect(client.createProductCatalog).toHaveBeenCalledOnce();
      expect(getProductCatalogSettings).not.toHaveBeenCalled();
      expect(setProductCatalogSettings).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: 'Open catalog settings' })).toBeNull();
    }
  );
});

describe('re-creating a catalog', () => {
  it('opens on what the catalog was made from and sends what it replaces', async () => {
    const client = dialogClient({
      createProductCatalog: vi.fn().mockResolvedValue({ ...created, outcome: 'recreated' })
    });
    renderDialog(client, { replaces: catalog });
    expect((screen.getByLabelText(/^Link(?: · Required)?$/) as HTMLInputElement).value).toBe(
      catalog.sourceLink
    );
    expect(
      (screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ }) as HTMLInputElement)
        .value
    ).toBe('100');
    expect(
      screen.getByText(
        'The current catalog goes to the trash, and its link will not show the new products.'
      )
    ).toBeTruthy();
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Re-create' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await user.click(button);
    await waitFor(() =>
      expect(client.createProductCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ replacesMaterialId: catalog.id })
      )
    );
  });
});

describe('a video’s catalogs (024, US15)', () => {
  const second: ProductCatalogSummary = {
    ...catalog,
    id: '22000000-0000-4000-8000-0000000000ee',
    name: 'clip_v2_catalog',
    sheetUrl: 'https://docs.google.com/spreadsheets/d/second/edit',
    sourceLink: 'https://other.example.test/?sub=2',
    productCount: 40,
    variant: 2
  };

  function listClient(overrides: Partial<ListClient> = {}): ListClient {
    return {
      listProductCatalogs: vi.fn().mockResolvedValue([catalog, second]),
      trashMaterial: vi.fn().mockResolvedValue({
        operationId: 'op',
        state: 'succeeded',
        materialId: second.id,
        reused: false
      }),
      getProductCatalogSettings: vi.fn().mockResolvedValue(settings),
      createProductCatalog: vi.fn().mockResolvedValue({
        ...created,
        catalog: { ...created.catalog, name: 'clip_v3_catalog', variant: 3 }
      }),
      ...overrides
    };
  }

  function renderList(client: ListClient, team: TeamContextSnapshot = owned) {
    const onClose = vi.fn();
    render(
      wrap(
        <ProductCatalogMenuDialog
          teamId={TEAM_ID}
          video={VIDEO}
          client={client}
          onClose={onClose}
        />,
        team
      )
    );
    return { onClose };
  }

  it('lists every variation, and copies a name and a link in one press', async () => {
    renderList(listClient());
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
    expect(screen.getByText('clip catalog')).toBeTruthy();
    expect(screen.getByText('other.example.test/?sub=2')).toBeTruthy();

    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy name clip_v2_catalog' }));
    expect(writeText).toHaveBeenLastCalledWith('clip_v2_catalog');
    await user.click(screen.getByRole('button', { name: 'Copy address: clip_v2_catalog' }));
    expect(writeText).toHaveBeenLastCalledWith(second.sheetUrl);
    expect(
      (screen.getByRole('link', { name: 'Open clip_v2_catalog' }) as HTMLAnchorElement).href
    ).toBe(second.sheetUrl);
  });

  it('opens a catalog in the manager from its own menu, at its address', async () => {
    const { onClose } = renderList(listClient());
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the catalog manager' })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Actions for clip_v2_catalog/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open in manager' }));
    expect(window.location.search).toContain('updater=1');
    expect(window.location.search).toContain(`catalog=${encodeURIComponent(second.id)}`);
    expect(onClose).toHaveBeenCalled();
  });

  it('makes a new variation beside the others, starting from the last count, and offers its name', async () => {
    const client = listClient();
    renderList(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New variation' }));

    expect(screen.getByRole('heading', { name: 'New catalog variation' })).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ }) as HTMLInputElement)
        .value
    ).toBe('40');
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://third.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());

    expect(client.createProductCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ replacesMaterialId: null })
    );
    expect(await screen.findByText('clip_v3_catalog')).toBeTruthy();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy name clip_v3_catalog' }));
    expect(writeText).toHaveBeenLastCalledWith('clip_v3_catalog');
  });

  it('re-creates one variation from its menu, sending only that one', async () => {
    const client = listClient();
    renderList(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions for clip_v2_catalog' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Re-create catalog' }));
    expect((screen.getByLabelText(/^Link(?: · Required)?$/) as HTMLInputElement).value).toBe(
      second.sourceLink
    );
    const button = screen.getByRole('button', { name: 'Re-create' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await user.click(button);
    await waitFor(() =>
      expect(client.createProductCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ replacesMaterialId: second.id })
      )
    );
  });

  it('removes a variation to the trash and takes it off the list at once', async () => {
    const client = listClient();
    renderList(client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions for clip_v2_catalog' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove variation' }));

    await waitFor(() => expect(screen.queryByText('clip_v2_catalog')).toBeNull());
    expect(client.trashMaterial).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: TEAM_ID, materialId: second.id })
    );
    expect(await screen.findByText('clip_v2_catalog moved to the trash')).toBeTruthy();
  });

  it.each([true, false])(
    'asks before deleting a variation whose video is in R2, since it cannot come back, with R2 available: %s (050)',
    async available => {
      const client = listClient();
      const videoR2Client = {
        availability: vi.fn().mockResolvedValue({
          available,
          reason: available ? null : 'VIDEO_R2_NOT_CONFIGURED',
          canManage: true,
          contractVersion: 1
        }),
        listSignals: vi.fn().mockResolvedValue([
          {
            catalogMaterialId: second.id,
            enabled: true,
            link: 'r2',
            copyState: 'ready',
            reason: null,
            lastSuccessfulUpdateAt: null,
            revision: 2
          }
        ]),
        setPreference: vi.fn()
      } as unknown as NonNullable<Parameters<typeof ProductCatalogMenuDialog>[0]['videoR2Client']>;
      render(
        wrap(
          <ProductCatalogMenuDialog
            teamId={TEAM_ID}
            video={VIDEO}
            client={client}
            videoR2Client={videoR2Client}
            onClose={vi.fn()}
          />,
          owned
        )
      );
      await waitFor(() => expect(videoR2Client.listSignals).toHaveBeenCalled());
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Actions for clip_v2_catalog' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Remove variation' }));
      expect(await screen.findByText('Delete the catalog for good?')).toBeTruthy();
      expect(client.trashMaterial).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Delete for good' }));
      await waitFor(() =>
        expect(client.trashMaterial).toHaveBeenCalledWith(
          expect.objectContaining({ teamId: TEAM_ID, materialId: second.id })
        )
      );
    }
  );

  it('closes on Done after the first catalog, instead of opening the list', async () => {
    const api = listClient({
      listProductCatalogs: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([catalog])
    });
    const { onClose } = renderList(api);
    const link = await screen.findByLabelText(/^Link(?: · Required)?$/);
    fireEvent.change(link, { target: { value: 'https://offer.example.test/' } });
    await waitFor(() => expect(confirm().disabled).toBe(false));
    fireEvent.click(confirm());
    await screen.findByText('The catalog is ready');
    const done = screen
      .getAllByRole('button', { name: 'Done' })
      .find(button => button.textContent === 'Done')!;
    fireEvent.click(done);
    expect(onClose).toHaveBeenCalled();
  });

  it("says it is loading in the list's own window, not an empty one (070, T058)", async () => {
    let answer: (rows: ProductCatalogSummary[]) => void = () => undefined;
    renderList(
      listClient({
        listProductCatalogs: vi.fn().mockReturnValue(
          new Promise<ProductCatalogSummary[]>(resolve => {
            answer = resolve;
          })
        )
      })
    );
    const dialog = screen.getByRole('dialog', { name: 'Catalogs' });
    expect(within(dialog).getByRole('status').textContent).toContain('Loading…');
    expect(dialog.className).toContain('ui-modal--md');
    // No raw controls while it waits: the one way out is the inventory's button.
    expect(dialog.querySelector('button:not([data-slot="button"])')).toBeNull();
    answer([catalog, second]);
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
  });

  it('says what failed and offers to try again when the list cannot be read (070, T058)', async () => {
    const listProductCatalogs = vi
      .fn()
      .mockRejectedValueOnce(new Error('NETWORK'))
      .mockResolvedValue([catalog]);
    renderList(listClient({ listProductCatalogs }));
    expect(await screen.findByText('Could not load this video’s catalogs.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('clip catalog')).toBeTruthy();
  });

  it('opens straight on the form when the video has none', async () => {
    renderList(listClient({ listProductCatalogs: vi.fn().mockResolvedValue([]) }));
    expect(await screen.findByRole('heading', { name: 'Create catalog' })).toBeTruthy();
  });

  it('lets a member who cannot add files copy and open, but not make or remove', async () => {
    renderList(listClient(), viewing);
    expect(await screen.findByText('clip_v2_catalog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New variation' })).toBeNull();
    // The menu holds only «Open in manager» for them: no recreate, no remove.
    await userEvent.click(screen.getByRole('button', { name: 'Actions for clip_v2_catalog' }));
    expect(await screen.findByRole('menuitem', { name: 'Open in manager' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Remove|Recreate/u })).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Copy name clip_v2_catalog' })).toBeTruthy();
  });

  // 20270221110000: in an R2 space removing a catalog asks in the one delete window.
  it.each([
    ['a catalog nobody named', { deleted: 0, untoldCatalogs: 1 }, /Nothing was erased/u],
    ['the sheet is held', { deleted: 0, held: 1 }, /Not erased for good/u]
  ])(
    'in an R2 space names the catalog before deleting it, and is honest when %s',
    async (_case, deletion, said) => {
      const { rememberSpaceBackend, spaceStorageApi } =
        await import('../apps/web/src/api/space-storage');
      const { resetDeleteForeverForTests } =
        await import('../apps/web/src/team/deleteForeverPreference');
      resetDeleteForeverForTests();
      rememberSpaceBackend(TEAM_ID, 'r2');
      vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({
        leaving: [{ id: second.id, name: second.name }],
        standing: []
      });
      try {
        const trashMaterial = vi.fn().mockResolvedValue({
          operationId: 'op',
          state: 'succeeded',
          materialId: second.id,
          reused: false,
          deletion
        });
        renderList(listClient({ trashMaterial }));
        const user = userEvent.setup();
        await user.click(
          await screen.findByRole('button', { name: 'Actions for clip_v2_catalog' })
        );
        await user.click(await screen.findByRole('menuitem', { name: /Delete|Remove/ }));
        expect(await screen.findByRole('dialog', { name: /clip_v2_catalog/ })).toBeTruthy();
        expect(trashMaterial).not.toHaveBeenCalled();
        await user.click(screen.getByRole('checkbox', { name: /Delete forever/ }));
        const confirmButton = screen.getByRole('button', { name: 'Delete' });
        await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).not.toBe('true'));
        await user.click(confirmButton);
        expect(await screen.findByText(said)).toBeTruthy();
        expect(screen.queryByText(/deleted forever/iu)).toBeNull();
        expect(trashMaterial).toHaveBeenCalledWith(
          expect.objectContaining({
            materialId: second.id,
            permanent: true,
            withCatalogs: [second.id]
          })
        );
      } finally {
        resetDeleteForeverForTests();
        rememberSpaceBackend(TEAM_ID, 'drive');
      }
    }
  );
});
// @ts-nocheck — dialog fixture keeps the historical minimal settings shape.

describe('a creation still running behind the catalogs list (1.4.3)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
  });
  afterEach(() => vi.unstubAllEnvs());
  const pendingKey = 'product-catalog:47000000-0000-4000-8000-000000000021';
  const pending = {
    outcome: 'preparing_video',
    catalogIntentId: '47000000-0000-4000-8000-000000000001',
    videoSetId: '47000000-0000-4000-8000-000000000002',
    requestedCount: 5,
    registeredCount: 2,
    state: 'preparing'
  };
  function client(overrides: Partial<ListClient> = {}): ListClient {
    return {
      listProductCatalogs: vi.fn().mockResolvedValue([catalog]),
      trashMaterial: vi.fn(),
      getProductCatalogSettings: vi.fn().mockResolvedValue(settings),
      createProductCatalog: vi.fn().mockResolvedValue(created),
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      nextProductCatalogVariant: vi.fn().mockResolvedValue(3),
      ...overrides
    } as ListClient;
  }
  function renderList(listClient: ListClient) {
    render(
      wrap(
        <ProductCatalogMenuDialog
          teamId={TEAM_ID}
          video={VIDEO}
          client={listClient}
          onClose={vi.fn()}
        />
      )
    );
  }

  it('lists the running creation and opens it from there', async () => {
    localStorage.setItem(
      `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
      pendingKey
    );
    const listClient = client();
    renderList(listClient);
    expect(await screen.findByText('A catalog is being created')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show progress' }));
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(listClient.readProductCatalogVideo).toHaveBeenCalledWith(
      TEAM_ID,
      pendingKey,
      expect.anything()
    );
    // The next free number is not the running creation's name.
    expect(screen.queryByText(/_v3_catalog/)).toBeNull();
  });

  it.each([
    [
      'retrying after Soty went silent',
      { waitReason: 'AGENT_STALLED', retry: { attempt: 2, of: 3 } },
      /The next attempt \(2 of 3\) starts on its own as soon as Soty answers\./u
    ],
    [
      'out of attempts',
      { state: 'unknown', variantsFailed: true },
      /A video could not be made in three attempts\. Cancel the creation and create the catalog again\./u
    ]
  ])(
    'says when an R2 variation is %s, never an eternal «working» (057 T113)',
    async (_label, extra, text) => {
      const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
      rememberSpaceBackend(TEAM_ID, 'r2');
      try {
        localStorage.setItem(
          `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
          pendingKey
        );
        const listClient = client({
          readProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, ...extra })
        });
        renderList(listClient);
        await userEvent.click(await screen.findByRole('button', { name: 'Show progress' }));
        expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
        expect(await screen.findByText(text)).toBeTruthy();
        if ('retry' in extra)
          expect(screen.getByText(/Waiting for Soty to be opened on a computer/u)).toBeTruthy();
        else expect(screen.queryByText(/The next attempt/u)).toBeNull();
        expect(document.body.textContent ?? '').not.toMatch(/Google/u);
      } finally {
        rememberSpaceBackend(TEAM_ID, 'drive');
      }
    }
  );

  it('says why the server stopped a creation, not only that it is canceled (catalog-flow 2.2)', async () => {
    localStorage.setItem(
      `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
      pendingKey
    );
    const listClient = client({
      readProductCatalogVideo: vi
        .fn()
        .mockResolvedValue({ ...pending, state: 'canceled', cancelCode: 'STITCH_AUDIO_MISMATCH' })
    });
    renderList(listClient);
    await userEvent.click(await screen.findByRole('button', { name: 'Show progress' }));
    expect(
      await screen.findByText(
        /The videos were not made; their creation was stopped\. The parts of this video carry incompatible sound/u
      )
    ).toBeTruthy();
    expect(screen.queryByText('Catalog creation canceled.')).toBeNull();
  });

  it('shows a creation the person canceled as canceled, whatever else the answer carries', async () => {
    localStorage.setItem(
      `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
      pendingKey
    );
    const listClient = client({
      readProductCatalogVideo: vi
        .fn()
        .mockResolvedValue({ ...pending, state: 'canceled', cancelCode: 'not a code' })
    });
    renderList(listClient);
    await userEvent.click(await screen.findByRole('button', { name: 'Show progress' }));
    expect(await screen.findByText('Catalog creation canceled.')).toBeTruthy();
    expect(screen.queryByText(/their creation was stopped/u)).toBeNull();
  });

  it('shows no running creation when this browser has none', async () => {
    renderList(client());
    expect(await screen.findByText(catalog.name)).toBeTruthy();
    expect(screen.queryByText('A catalog is being created')).toBeNull();
  });

  describe('listed by the server, from any browser', () => {
    const serverKey = 'product-catalog:47000000-0000-4000-8000-000000000031';
    const unfinished = {
      idempotencyKey: serverKey,
      variant: 8,
      replacesMaterialId: null,
      createdAt: '2026-11-11T12:38:51.000Z',
      intentState: 'interrupted',
      safeErrorCode: null,
      sourceLink: 'https://offer.example.test/qa-n4a',
      productCount: 100,
      restitch: true,
      variationCount: 3,
      duration: { finalDurationMode: 'random-40-50', customFinalDurationSeconds: 2700 },
      copyVideoToR2: false,
      setState: 'preparing',
      requestedCount: 3,
      registeredCount: 1,
      workingCount: 0,
      queuedCount: 2,
      unknownCount: 0,
      agentSilent: false
    };

    it('shows a creation this browser never saw, and reopens it with what was submitted', async () => {
      const listClient = client({
        listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([unfinished])
      });
      renderList(listClient);
      expect(await screen.findByText('clip_v8_catalog')).toBeTruthy();
      expect(
        screen.getByText(/Waiting for Soty on the computer · Videos ready: 1 of 3/)
      ).toBeTruthy();
      await userEvent.click(
        screen.getByRole('button', { name: 'Show progress of clip_v8_catalog' })
      );
      expect(listClient.readProductCatalogVideo).toHaveBeenCalledWith(
        TEAM_ID,
        serverKey,
        expect.anything()
      );
      expect((screen.getByLabelText(/^Link(?: · Required)?$/) as HTMLInputElement).value).toBe(
        'https://offer.example.test/qa-n4a'
      );
      expect(((await screen.findByLabelText('Video variations')) as HTMLInputElement).value).toBe(
        '3'
      );
    });

    it('opens on the list, not the form, when the only thing is a running creation', async () => {
      renderList(
        client({
          listProductCatalogs: vi.fn().mockResolvedValue([]),
          listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([unfinished])
        })
      );
      expect(await screen.findByText('clip_v8_catalog')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    });

    it("titles the progress of a video's first creation as a creation, not a variation", async () => {
      renderList(
        client({
          listProductCatalogs: vi.fn().mockResolvedValue([]),
          listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([unfinished])
        })
      );
      await userEvent.click(
        await screen.findByRole('button', { name: 'Show progress of clip_v8_catalog' })
      );
      expect(await screen.findByRole('heading', { name: 'Create catalog' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'New catalog variation' })).toBeNull();
    });

    it('names a computer that went quiet', async () => {
      renderList(
        client({
          listUnfinishedProductCatalogCreations: vi
            .fn()
            .mockResolvedValue([{ ...unfinished, workingCount: 1, agentSilent: true }])
        })
      );
      expect(
        await screen.findByText(/Soty on the computer is not answering — open Soty/)
      ).toBeTruthy();
    });

    it('cancels from the row after a confirmation, and reads the list again', async () => {
      const cancelProductCatalogVideo = vi
        .fn()
        .mockResolvedValue({ ...pending, state: 'canceled' });
      const listUnfinishedProductCatalogCreations = vi
        .fn()
        .mockResolvedValueOnce([unfinished])
        .mockResolvedValue([]);
      renderList(client({ listUnfinishedProductCatalogCreations, cancelProductCatalogVideo }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'Cancel creating clip_v8_catalog' })
      );
      expect(cancelProductCatalogVideo).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Cancel creation' }));
      await waitFor(() =>
        expect(cancelProductCatalogVideo).toHaveBeenCalledWith(
          TEAM_ID,
          serverKey,
          expect.any(String)
        )
      );
      await waitFor(() => expect(screen.queryByText('clip_v8_catalog')).toBeNull());
      expect(listUnfinishedProductCatalogCreations).toHaveBeenCalledTimes(2);
    });

    it('offers Cancel for a creation whose videos are ready but whose catalog stopped', async () => {
      // Beta 2026-11-26: every video ready, the assembly refused, and the row had only
      // «Показати прогрес» — the way out was a dialog whose own Cancel did not send.
      const stopped = {
        ...unfinished,
        setState: 'ready',
        registeredCount: 3,
        queuedCount: 0,
        safeErrorCode: 'GLOBAL_IMAGE_READINESS_UNKNOWN'
      };
      const cancelProductCatalogVideo = vi
        .fn()
        .mockResolvedValue({ ...pending, state: 'canceled' });
      renderList(
        client({
          listUnfinishedProductCatalogCreations: vi
            .fn()
            .mockResolvedValueOnce([stopped])
            .mockResolvedValue([]),
          cancelProductCatalogVideo
        })
      );
      await userEvent.click(
        await screen.findByRole('button', { name: 'Cancel creating clip_v8_catalog' })
      );
      await userEvent.click(screen.getByRole('button', { name: 'Cancel creation' }));
      await waitFor(() => expect(cancelProductCatalogVideo).toHaveBeenCalledTimes(1));
    });
    it('does not offer Cancel while the server is assembling a creation whose videos are ready', async () => {
      renderList(
        client({
          listUnfinishedProductCatalogCreations: vi
            .fn()
            .mockResolvedValue([
              { ...unfinished, setState: 'ready', registeredCount: 3, intentState: 'planning' }
            ])
        })
      );
      expect(await screen.findByText('clip_v8_catalog')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel creating clip_v8_catalog' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Show progress of clip_v8_catalog' })).toBeTruthy();
    });

    it('falls back to this browser when the server list cannot be read', async () => {
      localStorage.setItem(
        `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
        pendingKey
      );
      renderList(
        client({
          listUnfinishedProductCatalogCreations: vi.fn().mockRejectedValue(new Error('down'))
        })
      );
      expect(await screen.findByText('A catalog is being created')).toBeTruthy();
    });

    it('trusts the server over this browser when the creation already finished', async () => {
      localStorage.setItem(
        `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
        pendingKey
      );
      renderList(client({ listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([]) }));
      expect(await screen.findByText(catalog.name)).toBeTruthy();
      expect(screen.queryByText('A catalog is being created')).toBeNull();
    });

    // Production, 2026-11-24: the catalog went to the trash while its videos were still
    // preparing; every «Каталог товарів» reopened its progress and «Готово» closed the window.
    it('opens a new form, not a deleted catalog, when the server has nothing for the video', async () => {
      const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
      localStorage.setItem(storageKey, pendingKey);
      localStorage.setItem(
        `${storageKey}:form`,
        JSON.stringify({
          key: pendingKey,
          link: 'https://offer.example.test/old',
          count: '100',
          restitch: true,
          videoDraft: { variationCount: '5', delayed: false, date: '', time: '12:00', zone: 'UTC' },
          name: 'clip_v1_catalog',
          savedAt: Date.now() - 3 * 60 * 60 * 1000
        })
      );
      const listClient = client({
        listProductCatalogs: vi.fn().mockResolvedValue([]),
        listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([])
      });
      renderList(listClient);
      expect(await screen.findByRole('heading', { name: 'Create catalog' })).toBeTruthy();
      expect(localStorage.getItem(storageKey)).toBeNull();
      expect(localStorage.getItem(`${storageKey}:form`)).toBeNull();
      expect(listClient.readProductCatalogVideo).not.toHaveBeenCalled();
      expect(screen.queryByText('Videos ready: 2 of 5')).toBeNull();
    });

    it('keeps a creation sent from here moments ago that the server has not listed yet', async () => {
      const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
      localStorage.setItem(storageKey, pendingKey);
      localStorage.setItem(
        `${storageKey}:form`,
        JSON.stringify({
          key: pendingKey,
          link: 'https://offer.example.test/new',
          count: '100',
          restitch: false,
          videoDraft: { variationCount: '5', delayed: false, date: '', time: '12:00', zone: 'UTC' },
          name: 'clip_v1_catalog',
          savedAt: Date.now() - 5_000
        })
      );
      const listClient = client({
        listProductCatalogs: vi.fn().mockResolvedValue([]),
        listUnfinishedProductCatalogCreations: vi.fn().mockResolvedValue([])
      });
      renderList(listClient);
      expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
      expect(localStorage.getItem(storageKey)).toBe(pendingKey);
    });
  });
});

describe('a catalog re-stitched with pictures from the space (030)', () => {
  it('carries the drawn screens to the app and speaks contract 2', async () => {
    const screens = [
      {
        slot: 'start',
        materialId: 'pic-1',
        checksum: 'a'.repeat(32),
        mimeType: 'image/png',
        fileName: 'a.png',
        sizeBytes: 10,
        transfer: { transferUrl: 'https://edge.test/range', grant: { ticket: 't' } }
      }
    ];
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue({ ...restitchDefaults, sourceMode: 'drive' }),
      canRestitch: vi.fn().mockResolvedValue('yes'),
      ensureRestitchImages: vi.fn().mockResolvedValue(undefined),
      prepareRestitchScreens: vi.fn().mockResolvedValue({ kind: 'ready', screens }),
      ensureRestitchedFolder: vi.fn().mockResolvedValue({
        folderId: 'cache-drive-folder',
        materialId: 'cache-material-id'
      }),
      startProcess: vi.fn().mockResolvedValue({
        operationId: 'restitch-op',
        sourceGrant: { ticket: 'source' },
        finalizeGrant: { ticket: 'finalize' }
      }),
      runAgentProcess: vi.fn().mockResolvedValue({
        operationId: 'restitch-op',
        state: 'succeeded',
        materialId: 'copy-id',
        reused: false
      })
    });
    renderDialog(client, { video: { ...VIDEO, parentFolderId: 'source-drive-folder' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await screen.findAllByRole('slider');
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    expect(await screen.findByText('The catalog is ready')).toBeTruthy();
    expect(client.prepareRestitchScreens).toHaveBeenCalledWith(
      TEAM_ID,
      expect.objectContaining({ sourceMode: 'drive' })
    );
    // The published library is never read for a space that draws from Drive.
    expect(client.ensureRestitchImages).not.toHaveBeenCalled();
    expect(client.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({ toolContractVersion: 2 })
    );
    expect(client.runAgentProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ screens, teamId: TEAM_ID })
      })
    );
  });

  it('tells a member whose app predates Drive pools to update it', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue({ ...restitchDefaults, sourceMode: 'drive' }),
      canRestitch: vi.fn().mockResolvedValue('yes'),
      prepareRestitchScreens: vi.fn().mockResolvedValue({ kind: 'too-old' }),
      runAgentProcess: vi.fn()
    });
    renderDialog(client, { video: { ...VIDEO, parentFolderId: 'source-drive-folder' } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() => expect(screen.queryByText('The catalog is ready')).toBeNull());
    expect(client.runAgentProcess).not.toHaveBeenCalled();
  });
});

describe('beta durable video creation', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
  });
  afterEach(() => vi.unstubAllEnvs());
  const pending = {
    outcome: 'preparing_video',
    catalogIntentId: '47000000-0000-4000-8000-000000000001',
    videoSetId: '47000000-0000-4000-8000-000000000002',
    requestedCount: 5,
    registeredCount: 2,
    state: 'preparing'
  };
  async function startVideo(client) {
    renderDialog(client);
    await userEvent.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      'https://offer.example.test/'
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    const variations = await screen.findByLabelText('Video variations');
    await userEvent.clear(variations);
    await userEvent.type(variations, '5');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await userEvent.click(confirm());
  }
  it('shows admitted K/N without a completed catalog and cancels the original operation', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      cancelProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, state: 'canceled' })
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(screen.queryByText('Catalog ready')).toBeNull();
    expect(client.createProductCatalog).not.toHaveBeenCalled();
    const input = client.createProductCatalogVideo.mock.calls[0][0];
    expect(input).toMatchObject({
      catalogVideoProtocolVersion: 1,
      restitchEnabled: true,
      videoVariationCount: 5
    });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel video generation' }));
    expect(await screen.findByText('Catalog creation canceled.')).toBeTruthy();
    expect(client.cancelProductCatalogVideo).toHaveBeenCalledWith(
      TEAM_ID,
      input.idempotencyKey,
      expect.any(String),
      expect.any(Object)
    );
  });
  it('reads at once when the create answers that another pass holds it, with no error (1.4.3)', async () => {
    // QA S2: a 409 from create, then a minute of a red form before «Каталог готовий».
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('GROUP_RECONCILING', false)),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(client.readProductCatalogVideo).toHaveBeenCalledWith(
      TEAM_ID,
      client.createProductCatalogVideo.mock.calls[0][0].idempotencyKey,
      expect.any(Object)
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('reopens a tracked creation with what the person submitted, not an empty form (1.4.3)', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      nextProductCatalogVariant: vi.fn().mockResolvedValue(20),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    expect(screen.getByText('clip_v20_catalog')).toBeTruthy();
    cleanup();
    // "Show progress" from the list; by now the next free number has moved on.
    vi.mocked(client.nextProductCatalogVariant!).mockResolvedValue(21);
    renderDialog(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect((screen.getByLabelText(/^Link(?: · Required)?$/) as HTMLInputElement).value).toBe(
      'https://offer.example.test/'
    );
    expect(
      screen
        .getByRole('radio', { name: 'Re-stitch with a picture' })
        .getAttribute('aria-checked') === 'true'
    ).toBe(true);
    expect(((await screen.findByLabelText('Video variations')) as HTMLInputElement).value).toBe(
      '5'
    );
    expect(screen.getByText('clip_v20_catalog')).toBeTruthy();
    expect(screen.queryByText('clip_v21_catalog')).toBeNull();
  });

  it('reopens on the picture it was sent with, where the person’s own end is a video', async () => {
    const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
    const { teamApi } = await import('../apps/web/src/api/team');
    const ownEnd = vi
      .spyOn(teamApi, 'getRestitchDefaults')
      .mockResolvedValue({ ...restitchDefaults, endKind: 'video' } as never);
    rememberSpaceBackend(TEAM_ID, 'r2');
    try {
      const key = 'product-catalog:47000000-0000-4000-8000-000000000013';
      const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
      localStorage.setItem(storageKey, key);
      localStorage.setItem(
        `${storageKey}:form`,
        JSON.stringify({
          key,
          link: 'https://offer.example.test/',
          count: '5',
          restitch: true,
          tail: 'image',
          copyVideoToR2: false,
          videoDraft: { variationCount: '5', delayed: false, date: '', time: '12:00', zone: 'UTC' },
          name: 'clip_v4_catalog'
        })
      );
      const client = dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
        readProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, registeredCount: 5 }),
        resumeProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, registeredCount: 5 })
      });
      renderDialog(client);
      expect(await screen.findByText('Videos ready: 5 of 5')).toBeTruthy();
      await waitFor(() => expect(ownEnd).toHaveBeenCalled());
      await act(async () => {});
      const checked = (name: string) =>
        screen.getByRole('radio', { name }).getAttribute('aria-checked');
      expect(checked('Re-stitch with a picture')).toBe('true');
      expect(checked('Re-stitch with a video')).toBe('false');
    } finally {
      rememberSpaceBackend(TEAM_ID, 'drive');
    }
  });

  it('forgets the remembered form together with the finished creation', async () => {
    const key = 'product-catalog:47000000-0000-4000-8000-000000000012';
    const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
    localStorage.setItem(storageKey, key);
    localStorage.setItem(
      `${storageKey}:form`,
      JSON.stringify({
        key,
        link: 'https://offer.example.test/',
        count: '5',
        restitch: false,
        copyVideoToR2: false,
        videoDraft: { variationCount: '1', delayed: false, date: '', time: '12:00', zone: 'UTC' },
        name: 'clip_v4_catalog'
      })
    );
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, state: 'canceled' })
    });
    renderDialog(client);
    await screen.findByRole('button', { name: 'Done' });
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(localStorage.getItem(`${storageKey}:form`)).toBeNull();
  });

  it('offers the form again when the server never received the remembered creation', async () => {
    // Production 2026-11-12 (DreamTeam, Windows): the create request never reached the server;
    // every reopen read nothing and showed «result not confirmed», Cancel said «impossible».
    const key = 'product-catalog:47000000-0000-4000-8000-000000000031';
    const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
    localStorage.setItem(storageKey, key);
    localStorage.setItem(
      `${storageKey}:form`,
      JSON.stringify({
        key,
        savedAt: Date.now() - 5 * 60_000,
        link: 'https://offer.example.test/never',
        count: '7',
        restitch: false,
        copyVideoToR2: false,
        videoDraft: { variationCount: '1', delayed: false, date: '', time: '12:00', zone: 'UTC' },
        name: 'clip_v9_catalog'
      })
    );
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(null)
    });
    renderDialog(client);
    expect(
      await screen.findByText(
        'The previous creation never reached the server, so nothing was created. You can create it again.'
      )
    ).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(localStorage.getItem(`${storageKey}:form`)).toBeNull();
    // The form keeps what the person had entered.
    expect(
      (screen.getByDisplayValue('https://offer.example.test/never') as HTMLInputElement).value
    ).toBe('https://offer.example.test/never');
    expect(client.createProductCatalogVideo).not.toHaveBeenCalled();
  });

  it('keeps waiting for a creation sent moments ago that the server has not recorded yet', async () => {
    const key = 'product-catalog:47000000-0000-4000-8000-000000000032';
    const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
    localStorage.setItem(storageKey, key);
    localStorage.setItem(
      `${storageKey}:form`,
      JSON.stringify({
        key,
        savedAt: Date.now(),
        link: 'https://offer.example.test/fresh',
        count: '7',
        restitch: false,
        copyVideoToR2: false,
        videoDraft: { variationCount: '1', delayed: false, date: '', time: '12:00', zone: 'UTC' },
        name: 'clip_v10_catalog'
      })
    );
    const read = vi.fn().mockResolvedValue(null);
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: read
    });
    renderDialog(client);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    expect(localStorage.getItem(storageKey)).toBe(key);
    expect(
      screen.queryByText(
        'The previous creation never reached the server, so nothing was created. You can create it again.'
      )
    ).toBeNull();
  });

  it('keeps reading a creation whose answer was lost while the server says it is still being made (057 T041)', async () => {
    // An R2 space: the create answer was lost and the creation is still held (or not due
    // again). Its read answers GROUP_RECONCILING until the server has continued it under the
    // same key: never «not received», never a second creation, then the catalog itself.
    const key = 'product-catalog:47000000-0000-4000-8000-000000000033';
    const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
    localStorage.setItem(storageKey, key);
    localStorage.setItem(
      `${storageKey}:form`,
      JSON.stringify({
        key,
        savedAt: Date.now() - 5 * 60_000,
        link: 'https://offer.example.test/lost',
        count: '7',
        restitch: false,
        copyVideoToR2: false,
        videoDraft: { variationCount: '1', delayed: false, date: '', time: '12:00', zone: 'UTC' },
        name: 'clip_v11_catalog'
      })
    );
    let held = true;
    const read = vi.fn(async () => {
      if (held) throw new TeamApiError('GROUP_RECONCILING', true);
      return created;
    });
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: read
    });
    renderDialog(client);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(localStorage.getItem(storageKey)).toBe(key);
    expect(screen.queryByText(/never reached the server/)).toBeNull();
    expect(screen.queryByText(/still being reconciled/)).toBeNull();
    held = false;
    expect(await screen.findByText('The catalog is ready', {}, { timeout: 8_000 })).toBeTruthy();
    expect(read).toHaveBeenCalledWith(TEAM_ID, key, expect.any(Object));
    expect(client.createProductCatalogVideo).not.toHaveBeenCalled();
  }, 15_000);

  it('lets the person close the window while the server and the agent prepare the videos', async () => {
    // 1.4.3 (beta 2026-11-11): a 40-minute re-stitch kept the window open; the ✕
    // was labelled "Cancel" and did nothing, Escape and the backdrop neither.
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    const { onClose } = renderDialog(client);
    await userEvent.type(
      screen.getByLabelText(/^Link(?: · Required)?$/),
      'https://offer.example.test/'
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await userEvent.click(confirm());
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it('names a computer agent that stopped answering and keeps cancellation at hand', async () => {
    // 1.4.3 (beta 2026-11-11): the agent was killed mid-run and the window
    // kept counting as if nothing had happened.
    const silent = { ...pending, agentSilent: true };
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(silent),
      readProductCatalogVideo: vi.fn().mockResolvedValue(silent)
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(screen.getByText(/Soty on the computer is not responding/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel video generation' })).toBeTruthy();
    expect(screen.queryByText(/result is not confirmed/)).toBeNull();
  });
  it('says the agent is not answering when this browser cannot reach it, before the server notices', async () => {
    // 1.4.3 (beta 2026-11-11): with the agent killed, the read threw on the
    // local attach and the window said "something went wrong" instead.
    const unreachable = { ...pending, agentUnreachable: true };
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(unreachable),
      readProductCatalogVideo: vi.fn().mockResolvedValue(unreachable)
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(screen.getByText(/Soty on the computer is not responding/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel video generation' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('stops naming a silent agent once every video is ready and the server assembles the catalog', async () => {
    // 1.4.3 (beta 2026-11-11): "not responding" stayed beside "Videos ready: 1 of 1".
    const ready = {
      ...pending,
      requestedCount: 1,
      registeredCount: 1,
      agentSilent: true,
      agentUnreachable: true
    };
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(ready),
      readProductCatalogVideo: vi.fn().mockResolvedValue(ready),
      resumeProductCatalogVideo: vi.fn().mockResolvedValue(ready)
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 1 of 1')).toBeTruthy();
    expect(screen.queryByText(/is not responding/)).toBeNull();
  });
  it('waits out the grace period before offering to continue a catalog whose videos are ready', async () => {
    // 1.4.3 on next: «Продовжити створення каталогу» flashed while the server was
    // already registering the catalog on its own, 16 s after the videos were ready.
    const ready = { ...pending, requestedCount: 2, registeredCount: 2 };
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(ready),
      readProductCatalogVideo: vi.fn().mockResolvedValue(ready),
      resumeProductCatalogVideo: vi.fn().mockResolvedValue(ready)
    });
    // The grace timer is armed when the count first reads 2 of 2: fake the clock first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await startVideo(client);
      expect(await screen.findByText('Videos ready: 2 of 2')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Continue catalog creation' })).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CATALOG_VIDEO_RESUME_GRACE_MS + 100);
      });
      expect(screen.getByRole('button', { name: 'Continue catalog creation' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not call a heartbeating agent silent', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(screen.queryByText(/is not responding/)).toBeNull();
  });
  it('unlocks the original inputs after a proved missing paired executor without retaining an unknown request', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('AGENT_REQUIRED', false))
    });
    await startVideo(client);
    await screen.findByText(/open the latest Soty app and connect it to this browser/);
    expect(screen.getByLabelText(/^Link(?: · Required)?$/).disabled).toBe(false);
    expect(screen.getByLabelText('Video variations').disabled).toBe(false);
    expect(confirm().disabled).toBe(false);
    const originalKey = client.createProductCatalogVideo.mock.calls[0][0].idempotencyKey;
    expect(Object.values(localStorage)).not.toContain(originalKey);
    expect(client.createProductCatalogVideo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/result is not confirmed/)).toBeNull();
  });
  it('unlocks after a locally proved preparation failure without treating an unknown provider response as rejected', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(catalogForegroundPreparationFailure(Error('INVALID_RESPONSE')))
    });
    await startVideo(client);
    await waitFor(() => expect(confirm().disabled).toBe(false));
    expect(screen.getByLabelText('Video variations').disabled).toBe(false);
    const originalKey = client.createProductCatalogVideo.mock.calls[0][0].idempotencyKey;
    expect(Object.values(localStorage)).not.toContain(originalKey);
    expect(client.createProductCatalogVideo).toHaveBeenCalledTimes(1);
  });
  it('re-reads on its own after the server finishes the catalog in the background', async () => {
    // The agent reports the video; the server then registers the catalog from a
    // cron pass, which announces nothing. The window must notice by itself.
    let serverDone = false;
    const read = vi.fn(async () => (serverDone ? created : pending));
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: read
    });
    await startVideo(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    serverDone = true;
    expect(await screen.findByText('The catalog is ready', {}, { timeout: 8_000 })).toBeTruthy();
  }, 15_000);
  it.each(['canceled', 'cancel_requested'])(
    'lets a %s creation go so the next one can start (BenGan, 1.4.2)',
    async state => {
      const key = 'product-catalog:47000000-0000-4000-8000-000000000011';
      const storageKey = `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`;
      localStorage.setItem(storageKey, key);
      const client = dialogClient({
        getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
        createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
        readProductCatalogVideo: vi.fn().mockResolvedValue({ ...pending, state })
      });
      renderDialog(client);
      const done = await screen.findByRole('button', { name: 'Done' });
      if (state === 'canceled') expect(localStorage.getItem(storageKey)).toBeNull();
      await userEvent.click(done);
      expect(localStorage.getItem(storageKey)).toBeNull();
      await userEvent.type(
        screen.getByLabelText(/^Link(?: · Required)?$/),
        'https://offer.example.test/'
      );
      await waitFor(() => expect(confirm().disabled).toBe(false));
      const reads = vi.mocked(client.readProductCatalogVideo!).mock.calls.length;
      cleanup();
      renderDialog(client);
      expect(await screen.findByRole('button', { name: 'Create' })).toBeTruthy();
      // Reopening shows the form; the forgotten operation is never read again.
      expect(vi.mocked(client.readProductCatalogVideo!).mock.calls.length).toBe(reads);
    }
  );
  it('does not call the result unconfirmed while the create request is still in flight', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn(
        () =>
          new Promise(resolve => {
            answer = resolve;
          })
      ),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    await waitFor(() => expect(client.createProductCatalogVideo).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/result is not confirmed/)).toBeNull();
    answer(pending);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
  });

  it('offers one cancel action while a video creation is tracked', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    // The modal's own × only closes the window; the generation's cancel is the one cancel action.
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Cancel video generation' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
  });

  it('says a slow server is temporary when cancelling times out', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      cancelProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel video generation' }));
    expect(await screen.findByText('The server is responding slowly. Try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel video generation' })).toBeTruthy();
  });

  it('keeps the progress and a calm note when a read fails on a loaded server mid-run', async () => {
    // 1.4.2 prod (Windows, 3 variations): "Videos ready: 1 of 3" sat beside a red
    // "something went wrong" while the agent kept stitching.
    const read = vi.fn().mockResolvedValue(pending);
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: read
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    for (const cause of [
      new TeamApiError('DRIVE_UNAVAILABLE', true),
      new TeamApiError('INVALID_RESPONSE', false),
      Object.assign(Error('WORKSPACE_READ_TIMEOUT'), { code: 'WORKSPACE_READ_TIMEOUT' }),
      new TypeError('Failed to fetch')
    ]) {
      read.mockRejectedValueOnce(cause);
      await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
      expect(await screen.findByText(/connection to the server dropped/)).toBeTruthy();
      expect(screen.getByText('Videos ready: 2 of 5')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/result is not confirmed/)).toBeNull();
    }
    read.mockResolvedValue({ ...pending, registeredCount: 3 });
    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Videos ready: 3 of 5')).toBeTruthy();
    expect(screen.queryByText(/connection to the server dropped/)).toBeNull();
  });

  it('still shows a final refusal as an error mid-run', async () => {
    const read = vi.fn().mockResolvedValue(pending);
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: read
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    read.mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false));
    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/connection to the server dropped/)).toBeNull();
  });

  it('an empty picture pool says its reason alone, and the creation can go on', async () => {
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('CATALOG_IMAGE_POOL_EMPTY', false)),
      readProductCatalogVideo: vi.fn().mockResolvedValue(pending)
    });
    await startVideo(client);
    expect((await screen.findByRole('alert')).textContent).toMatch(/product pictures/);
    expect(screen.queryByText(/result is not confirmed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue catalog creation' })).toBeTruthy();
  });

  it('recovers a lost reply on reopen through read only using the original key', async () => {
    const read = vi.fn().mockResolvedValue(pending);
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockRejectedValue(Error('PROCESS_RESULT_UNCERTAIN')),
      readProductCatalogVideo: read
    });
    await startVideo(client);
    await screen.findByText(/result is not confirmed/);
    const key = client.createProductCatalogVideo.mock.calls[0][0].idempotencyKey;
    cleanup();
    renderDialog(client);
    await waitFor(() => expect(read).toHaveBeenCalledWith(TEAM_ID, key, expect.any(Object)));
    expect(client.createProductCatalogVideo).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
  });

  it('reads a reopened creation calmly instead of calling it unconfirmed while the read is slow (1.4.3)', async () => {
    // QA round 7: under load «Результат ще не підтверджено…» flashed for 9 s
    // before «Каталог готовий», with no error behind it.
    const read = vi.fn().mockResolvedValue(pending);
    const client = dialogClient({
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchDefaults),
      createProductCatalogVideo: vi.fn().mockResolvedValue(pending),
      readProductCatalogVideo: read
    });
    await startVideo(client);
    await screen.findByText('Videos ready: 2 of 5');
    cleanup();
    read.mockImplementation(() => new Promise(() => undefined));
    renderDialog(client);
    expect(await screen.findByText('Checking the result of the creation…')).toBeTruthy();
    expect(screen.queryByText(/result is not confirmed/)).toBeNull();
  });
});

it('shows current N progress after the scheduled blank catalog was already created', async () => {
  vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
  try {
    const setId = '47000000-0000-4000-8000-000000000002';
    const generation = {
      videoSetId: setId,
      requestedCount: 5,
      registeredCount: 0,
      state: 'preparing',
      catalogVideoCells: 'deferred_blank',
      providerCas: 'unsupported'
    };
    const observation = { ...generation, registeredCount: 2 };
    const response = {
      ...created,
      videoGeneration: generation,
      videoGenerationObservation: observation
    };
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readCatalogPublication: vi.fn().mockResolvedValue({
        catalogId: catalog.id,
        revision: 1,
        mode: 'scheduled',
        dueAt: '2030-01-01T12:00:00.000Z',
        timeZone: 'UTC',
        target: { kind: 'video_set', videoSetId: setId, recipeRevision: 1 },
        job: {
          id: catalog.id,
          state: 'waiting',
          revision: 1,
          writerFence: null,
          blockedReason: null
        },
        active: null,
        serverNow: Date.parse('2029-12-31T00:00:00Z')
      }),
      readProductCatalogVideo: vi.fn().mockResolvedValue(response),
      cancelProductCatalogVideo: vi.fn().mockResolvedValue({
        ...response,
        videoGenerationObservation: { ...observation, state: 'canceled', publicationHeld: true }
      })
    });
    localStorage.setItem(
      `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
      'product-catalog:47000000-0000-4000-8000-000000000010'
    );
    renderDialog(client);
    expect(await screen.findByText('Videos ready: 2 of 5')).toBeTruthy();
    expect(screen.getByText(catalog.name)).toBeTruthy();
    expect(screen.getByText(/catalog is created with empty video fields/)).toBeTruthy();
    // 1.4.3: a restitched deferred catalog names its scheduled time too.
    expect(await screen.findByText(/Creative-link publication is scheduled for/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel video generation' }));
    expect(
      await screen.findByText('Video generation canceled. The created catalog is preserved.')
    ).toBeTruthy();
    expect(screen.getByText(catalog.name)).toBeTruthy();
    expect(client.createProductCatalogVideo).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('catalog assembly once every video is ready (1.4.3)', () => {
  const key = 'product-catalog:47000000-0000-4000-8000-000000000020';
  const allReady = {
    outcome: 'preparing_video',
    catalogIntentId: '47000000-0000-4000-8000-000000000021',
    videoSetId: '47000000-0000-4000-8000-000000000022',
    requestedCount: 3,
    registeredCount: 3,
    state: 'preparing'
  };
  beforeEach(() => {
    vi.stubEnv('VITE_APP_ENVIRONMENT', 'beta');
    localStorage.setItem(
      `soty:catalog-video-create:v1:${preferenceUserId}:${TEAM_ID}:${VIDEO.id}`,
      key
    );
  });
  afterEach(() => vi.unstubAllEnvs());
  it('assembles the catalog on a plain read instead of waiting for the background pass', async () => {
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: vi.fn().mockResolvedValue(allReady),
      resumeProductCatalogVideo: vi.fn().mockResolvedValue(allReady)
    });
    renderDialog(client);
    await waitFor(() =>
      expect(client.resumeProductCatalogVideo).toHaveBeenCalledWith(TEAM_ID, key, expect.anything())
    );
  });
  it('keeps reading quietly when another executor is already assembling it', async () => {
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: vi.fn().mockResolvedValue(allReady),
      resumeProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('GROUP_RECONCILING', true))
    });
    renderDialog(client);
    await waitFor(() => expect(client.resumeProductCatalogVideo).toHaveBeenCalled());
    expect(await screen.findByText('Videos ready: 3 of 3')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('says why the catalog was not assembled when the server names the reason', async () => {
    // Beta 2026-11-26: every video was ready, the picture pool could not be confirmed, and the
    // window stood at «Готово відео: 1 з 1» with a «Продовжити» that changed nothing.
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: vi.fn().mockResolvedValue(allReady),
      resumeProductCatalogVideo: vi
        .fn()
        .mockRejectedValue(new TeamApiError('GLOBAL_IMAGE_READINESS_UNKNOWN', false))
    });
    renderDialog(client);
    expect(
      await screen.findByText(
        'The catalog pictures cannot be confirmed right now, so the catalog was not assembled. The videos are kept — continue the creation in a few minutes.'
      )
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue catalog creation' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel video generation' })).toBeTruthy();
  });
  it('sends a cancel pressed while a read is still under way', async () => {
    // Beta 2026-11-26: the dialog kept reading and resuming, and a cancel pressed during a
    // read was turned into one more read — nine presses, no cancel request on the server.
    const waiting = { ...allReady, registeredCount: 2 };
    const read = vi
      .fn()
      .mockResolvedValueOnce(waiting)
      // Every later read hangs, as a slow server does, and ignores its abort signal.
      .mockImplementation(() => new Promise(() => undefined));
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: read,
      cancelProductCatalogVideo: vi.fn().mockResolvedValue({ ...waiting, state: 'canceled' })
    });
    renderDialog(client);
    expect(await screen.findByText('Videos ready: 2 of 3')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(client.cancelProductCatalogVideo).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel video generation' }));
    await waitFor(() =>
      expect(client.cancelProductCatalogVideo).toHaveBeenCalledWith(
        TEAM_ID,
        key,
        expect.any(String),
        expect.any(Object)
      )
    );
    expect(await screen.findByText('Catalog creation canceled.')).toBeTruthy();
    // The read that was put aside leaves no error behind and is not repeated after the cancel.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('sends the cancel after a resume that is still under way, not another read', async () => {
    const client = dialogClient({
      createProductCatalogVideo: vi.fn(),
      readProductCatalogVideo: vi.fn().mockResolvedValue(allReady),
      resumeProductCatalogVideo: vi.fn().mockImplementation(() => new Promise(() => undefined)),
      cancelProductCatalogVideo: vi.fn().mockResolvedValue({ ...allReady, state: 'canceled' })
    });
    renderDialog(client);
    await waitFor(() => expect(client.resumeProductCatalogVideo).toHaveBeenCalledTimes(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel video generation' }));
    await waitFor(() => expect(client.cancelProductCatalogVideo).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Catalog creation canceled.')).toBeTruthy();
    expect(client.readProductCatalogVideo).toHaveBeenCalledTimes(1);
  });
});

// 1.8.2 feedback: in a team the catalog settings overwrote one another. The name template, the
// count and the «add video later» time are each person's own in a space.
describe('the person’s own catalog settings', () => {
  const ownKey = (kind: string, user = preferenceUserId) =>
    `soty.catalog-preference.v1:${kind}:${user}:${TEAM_ID}`;
  const countField = () =>
    screen.getByRole('textbox', { name: /^Products(?: · Required)?$/ }) as HTMLInputElement;

  it('names the catalog by the own template over the space’s', async () => {
    localStorage.setItem(
      ownKey('name'),
      JSON.stringify([
        { kind: 'text', text: 'MY_' },
        { kind: 'field', field: 'creative' },
        { kind: 'text', text: '_v' },
        { kind: 'field', field: 'variant' }
      ])
    );
    const client = dialogClient({
      nextProductCatalogVariant: vi.fn().mockResolvedValue(2),
      readNameTemplates: vi.fn().mockResolvedValue({
        catalog: [
          { kind: 'field', field: 'creative' },
          { kind: 'text', text: '_space_v' },
          { kind: 'field', field: 'variant' }
        ]
      })
    });
    renderDialog(client);
    expect(await screen.findByText('MY_clip_v2')).toBeTruthy();
    expect(screen.queryByText('clip_space_v2')).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Link(?: · Required)?$/), 'https://offer.example.test/');
    await waitFor(() => expect(confirm().disabled).toBe(false));
    await user.click(confirm());
    await waitFor(() => expect(client.createProductCatalog).toHaveBeenCalled());
    expect(
      vi.mocked(client.createProductCatalog).mock.calls[0]![0].nameTemplate?.catalog[0]
    ).toEqual({ kind: 'text', text: 'MY_' });
  });

  it('starts from the count this person used last, and remembers what they type', async () => {
    localStorage.setItem(ownKey('count'), '35');
    renderDialog(dialogClient());
    expect(countField().value).toBe('35');
    fireEvent.change(countField(), { target: { value: '60' } });
    expect(localStorage.getItem(ownKey('count'))).toBe('60');
    // Another member of the space keeps their own.
    expect(localStorage.getItem(ownKey('count', 'catalog-user-b'))).toBeNull();
  });

  it('a catalog made again keeps its own count over the remembered one', async () => {
    localStorage.setItem(ownKey('count'), '35');
    renderDialog(dialogClient(), { replaces: catalog });
    expect(countField().value).toBe(String(catalog.productCount));
  });

  it('a new variation takes the video’s last count over the remembered one', async () => {
    localStorage.setItem(ownKey('count'), '35');
    render(
      wrap(
        <CreateProductCatalogDialog
          teamId={TEAM_ID}
          video={VIDEO}
          initialCount={70}
          client={dialogClient()}
          onClose={vi.fn()}
        />
      )
    );
    expect(countField().value).toBe('70');
  });

  it('opens «later» at the time used last, today or tomorrow, and remembers a change', async () => {
    localStorage.setItem(
      ownKey('publication'),
      JSON.stringify({ delayed: true, time: '23:59', zone: 'UTC' })
    );
    renderDialog(dialogClient({ createProductCatalogVideo: vi.fn() } as Partial<DialogClient>));
    expect(
      (screen.getByRole('switch', { name: 'Schedule the video link' }) as HTMLInputElement).checked
    ).toBe(true);
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('23:59');
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
    expect(JSON.parse(localStorage.getItem(ownKey('publication'))!)).toEqual({
      delayed: false,
      time: '23:59',
      zone: 'UTC'
    });
  });
});
