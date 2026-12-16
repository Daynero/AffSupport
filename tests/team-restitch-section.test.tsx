// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { RestitchSourcesListing } from '@video-compressor/shared';
import type { TeamContextSnapshot } from '../apps/web/src/api/team';

/**
 * The space's re-stitching settings, as a member meets them (015, redrawn by 030).
 *
 * What is worth proving here is the states a person can actually be in — nobody has set this
 * up (it works anyway, 071), somebody has, it is switched off, I am not allowed to, I inherit
 * the owner's, the space still points at an old library — and that saving writes the form and
 * the pools, never a library and never a picture, and always as a re-stitch. The timeline's own
 * behaviour is tested in restitch-timeline.test.tsx.
 */

vi.mock('../apps/web/src/api/useSubresourceUrl', () => ({ useSubresourceUrl: () => null }));
const track = vi.hoisted(() => vi.fn());
// Only the refused-picture test below turns the R2 space on; every other test is a Drive space.
const r2 = vi.hoisted(() => ({ on: false, forget: vi.fn<(url: string) => boolean>() }));
vi.mock('../apps/web/src/api/space-storage', async importActual => {
  const actual = await importActual<typeof import('../apps/web/src/api/space-storage')>();
  return { ...actual, isR2Space: (teamId: string) => r2.on || actual.isR2Space(teamId) };
});
vi.mock('../apps/web/src/team/storage/spaceMediaUrls', async importActual => {
  const actual = await importActual<typeof import('../apps/web/src/team/storage/spaceMediaUrls')>();
  return { ...actual, forgetSpaceMediaAddress: (url: string) => r2.forget(url) };
});
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));

const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { CatalogFreshness, CatalogFreshnessContext } =
  await import('../apps/web/src/team/catalog/CatalogFreshness');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { AgentContextOverride } = await import('../apps/web/src/AgentContext');
const { RestitchDefaultsSection } =
  await import('../apps/web/src/team/workspace/RestitchDefaultsSection');
type RestitchDefaultsClient = Parameters<typeof RestitchDefaultsSection>[0]['client'];
const { agentContextStub } = await import('./support/agent-stub.js');

const TEAM_ID = '21000000-0000-4000-8000-000000000001';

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
  updatedAt: '2026-10-08T00:00:00.000Z',
  updatedBy: 'someone'
};

const listing: RestitchSourcesListing = {
  sourceMode: 'drive',
  legacyImageCount: 0,
  pools: {
    start: {
      state: 'ready',
      overLimit: false,
      eligibleCount: 3,
      sources: [
        {
          materialId: 'folder-1',
          driveFileId: null,
          kind: 'folder',
          name: 'Openers',
          availability: 'available',
          imageCount: 3,
          skipped: { format: 0, size: 0, animated: 0 }
        }
      ]
    },
    end: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] }
  }
};

const legacyListing: RestitchSourcesListing = {
  ...listing,
  sourceMode: 'legacy',
  legacyImageCount: 2,
  pools: {
    start: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] },
    end: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] }
  }
};

function client(overrides: Partial<RestitchDefaultsClient> = {}): RestitchDefaultsClient {
  return {
    getRestitchDefaults: vi.fn().mockResolvedValue(stored),
    setRestitchDefaults: vi.fn().mockResolvedValue(stored),
    listRestitchSources: vi.fn().mockResolvedValue(listing),
    setRestitchSources: vi.fn().mockResolvedValue(listing),
    setMemberRestitchSources: vi.fn().mockResolvedValue(listing),
    listMaterials: vi.fn().mockResolvedValue([]),
    ...overrides
  };
}

beforeEach(() => {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  localStorage.setItem('language', 'en');
  track.mockReset();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  r2.on = false;
  r2.forget.mockReset();
});

function renderSection(
  value: RestitchDefaultsClient,
  team: TeamContextSnapshot = owned,
  connection: 'connected' | 'disconnected' = 'connected'
) {
  return render(
    <AgentContextOverride value={agentContextStub({ capabilities: ['stitcher'], connection })}>
      <TeamProvider initialTeams={[team]} realtime={false}>
        <ToastProvider>
          <RestitchDefaultsSection teamId={TEAM_ID} client={value} />
        </ToastProvider>
      </TeamProvider>
    </AgentContextOverride>
  );
}

const emptyListing: RestitchSourcesListing = {
  sourceMode: 'drive',
  legacyImageCount: 0,
  pools: {
    start: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] },
    end: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] }
  }
};

describe('a space’s re-stitching settings', () => {
  it('offers preparation in an R2 space without asking for a drive (owner, 2026-12-04)', async () => {
    renderSection(client(), {
      ...owned,
      storageBackend: 'r2',
      connectionState: 'none'
    });
    expect(await screen.findByRole('switch', { name: 'Start' })).toBeTruthy();
    expect(screen.getByText('Re-stitched videos in seconds')).toBeTruthy();
    expect(screen.queryByText('Connect a drive first — the prepared files live there.')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Google Drive/);
  });

  it('speaks of a video after the clip, and counts its videos on the strip, for a video end (086)', async () => {
    const twoImages = {
      ...listing,
      pools: { ...listing.pools, end: { ...listing.pools.start } }
    };
    const { container } = renderSection(
      client({
        getRestitchDefaults: vi.fn().mockResolvedValue({ ...stored, endKind: 'video' }),
        listRestitchSources: vi.fn().mockResolvedValue(twoImages),
        restitchPoolVideos: vi.fn().mockResolvedValue({ count: 2, sources: {} })
      }),
      { ...owned, storageBackend: 'r2', connectionState: 'none' }
    );
    expect(await screen.findByText(/a long video after it/)).toBeTruthy();
    expect(screen.queryByText(/a long picture after it/)).toBeNull();
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.restitch-timeline-badge')].map(b => b.textContent)
      ).toEqual(['3', '2'])
    );
  });

  it('a Drive space without its drive is still told to connect one', async () => {
    renderSection(client(), { ...owned, connectionState: 'none' });
    expect(
      await screen.findByText('Connect a drive first — the prepared files live there.')
    ).toBeTruthy();
  });

  it('works out of the box when nobody has set it up, with Soty’s standard pictures', async () => {
    renderSection(
      client({
        getRestitchDefaults: vi.fn().mockResolvedValue(null),
        listRestitchSources: vi.fn().mockResolvedValue(emptyListing)
      })
    );
    expect(
      await screen.findByText(
        'Finished video: 1 frame of picture + your video + 40–50 min of picture'
      )
    ).toBeTruthy();
    // Both ends are on, and with nothing of their own each falls back to Soty's picture.
    expect(screen.getAllByText('Soty’s standard picture')).toHaveLength(2);
    expect(screen.getByRole('switch', { name: 'Start' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Final' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText(/Re-stitching is off/)).toBeNull();
    expect(screen.getByRole('slider', { name: 'Longest final picture' })).toBeTruthy();
  });

  it('offers no operation to choose, and saves a re-stitch whatever was stored', async () => {
    const value = client({
      getRestitchDefaults: vi.fn().mockResolvedValue({ ...stored, operation: 'unstitch' })
    });
    renderSection(value);
    expect(await screen.findByText(/This space was set to “Remove the stitching”/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Re-stitch' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Stitch' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalled());
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[0]?.[1]).toMatchObject({
      operation: 'restitch'
    });
  });

  it('shows the pools in the panel of the clip they belong to, read from the space', async () => {
    const value = client();
    renderSection(value);
    // Both ends side by side: the final one's pool is empty, so Soty's picture stands in.
    expect(
      await screen.findByText('No pictures of your own yet — Soty uses its standard one.')
    ).toBeTruthy();
    expect(await screen.findByText('Openers')).toBeTruthy();
    expect(screen.getByText(/3 pictures in the selection pool/)).toBeTruthy();
    expect(value.listRestitchSources).toHaveBeenCalledWith(TEAM_ID, 'owner');
    // The form is the saved settings', not a library's: the stored fit is what is selected.
    expect(screen.getByRole('radio', { name: 'Fit completely' })).toHaveProperty('checked', true);
  });

  it('draws the stored length on the strip and saves what the handles moved to', async () => {
    const value = client();
    renderSection(value);
    const high = await screen.findByRole('slider', { name: 'Longest final picture' });
    const low = screen.getByRole('slider', { name: 'Shortest final picture' });
    expect(high.getAttribute('aria-valuetext')).toBe('30–40 minutes, random each time');
    // No second control for the same value: no switch, no field, no preset buttons.
    expect(screen.queryByRole('radio', { name: /Different each time|Always the same/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /minutes/ })).toBeNull();
    const user = userEvent.setup();
    low.focus();
    await user.keyboard('{PageDown}{PageDown}{PageDown}{PageDown}');
    high.focus();
    await user.keyboard('{PageUp}{PageUp}');
    expect(high.getAttribute('aria-valuetext')).toBe('10–50 minutes, random each time');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalled());
    // Not one of the old windows: the launch's word, with the range and its middle.
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[0]?.[1]).toMatchObject({
      finalDurationMode: 'random-centered',
      customFinalDurationSeconds: 30 * 60,
      finalDurationRangeSeconds: [600, 3000]
    });
  });

  it('brings the handles together into one exact length, and keeps an old window by name', async () => {
    const value = client();
    renderSection(value);
    const high = await screen.findByRole('slider', { name: 'Longest final picture' });
    const user = userEvent.setup();
    high.focus();
    await user.keyboard('{PageDown}{PageDown}');
    expect(high.getAttribute('aria-valuetext')).toBe('30 minutes');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalledTimes(1));
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[0]?.[1]).toMatchObject({
      finalDurationMode: 'custom',
      customFinalDurationSeconds: 30 * 60
    });
    high.focus();
    await user.keyboard('{PageUp}{PageUp}{PageUp}{PageUp}');
    screen.getByRole('slider', { name: 'Shortest final picture' }).focus();
    await user.keyboard('{PageUp}{PageUp}{PageUp}{PageUp}');
    // 50 and 50 → bring the low back to 40: the old 40–50 window, under its own name.
    await user.keyboard('{PageDown}{PageDown}');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalledTimes(2));
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[1]?.[1]).toMatchObject({
      finalDurationMode: 'random-40-50'
    });
  });

  it('reads a stored range back onto the handles', async () => {
    renderSection(
      client({
        getRestitchDefaults: vi.fn().mockResolvedValue({
          ...stored,
          finalDurationMode: 'random-centered',
          customFinalDurationSeconds: 1200,
          finalDurationRangeSeconds: [300, 2100]
        })
      })
    );
    expect(
      (await screen.findByRole('slider', { name: 'Shortest final picture' })).getAttribute(
        'aria-valuenow'
      )
    ).toBe('5');
    expect(
      screen.getByRole('slider', { name: 'Longest final picture' }).getAttribute('aria-valuenow')
    ).toBe('35');
  });

  it('says plainly when both ends are off, and saves exactly that', async () => {
    const value = client();
    renderSection(value);
    const user = userEvent.setup();
    // The end is switched on the strip only (086); its card chooses what follows the video.
    await user.click(await screen.findByRole('switch', { name: 'Final' }));
    expect(screen.getByRole('switch', { name: 'Final' }).getAttribute('aria-checked')).toBe(
      'false'
    );
    await user.click(screen.getByRole('switch', { name: 'Picture at the start' }));
    expect(await screen.findByText(/Re-stitching is off/)).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalled());
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[0]?.[1]).toMatchObject({
      startEnabled: false,
      endEnabled: false
    });
  });

  it('reads the switches the person chose, not the ones rewritten for older agents', async () => {
    // Effective settings turn a slot that falls back to Soty's picture off for agents ≤1.6.x
    // and name it in `builtin`; the screen shows it on.
    renderSection(
      client({
        getRestitchDefaults: vi.fn().mockResolvedValue({
          ...stored,
          startEnabled: false,
          builtin: { version: 1, start: true, end: false }
        })
      })
    );
    expect(await screen.findByRole('switch', { name: 'Picture at the start' })).toHaveProperty(
      'checked',
      true
    );
  });

  it('prefers the space’s own row when the space settings hand it over', async () => {
    const value = client();
    const readRow = vi.fn().mockResolvedValue({ ...stored, fitMode: 'stretch' as const });
    render(
      <AgentContextOverride value={agentContextStub({ capabilities: ['stitcher'] })}>
        <TeamProvider initialTeams={[owned]} realtime={false}>
          <ToastProvider>
            <RestitchDefaultsSection teamId={TEAM_ID} client={value} readRow={readRow} />
          </ToastProvider>
        </TeamProvider>
      </AgentContextOverride>
    );
    expect(await screen.findByRole('radio', { name: 'Stretch' })).toHaveProperty('checked', true);
    expect(readRow).toHaveBeenCalledWith(TEAM_ID);
    expect(value.getRestitchDefaults).not.toHaveBeenCalled();
  });

  it('says on the panel whether the save was kept, and keeps the choice when it was not', async () => {
    const value = client({
      setRestitchDefaults: vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(stored)
    });
    renderSection(value, owned, 'disconnected');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Fill and crop' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByText('Could not save')).getAttribute('role')).toBe('alert');
    expect(screen.getByRole('radio', { name: 'Fill and crop' })).toHaveProperty('checked', true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('saves the form with no ids and no pictures, and works without the app running', async () => {
    const value = client();
    renderSection(value, owned, 'disconnected');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Fill and crop' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setRestitchDefaults).toHaveBeenCalled());
    expect(vi.mocked(value.setRestitchDefaults).mock.calls[0]?.[1]).toMatchObject({
      operation: 'restitch',
      sourceMode: 'drive',
      startImageIds: [],
      endImageIds: [],
      fitMode: 'cover',
      finalDurationMode: 'random-30-40',
      startEnabled: true,
      endEnabled: true,
      startDurationMode: 'one-frame',
      customStartDurationMs: 100
    });
    await waitFor(() => expect(value.listRestitchSources).toHaveBeenCalledTimes(2));
    expect(track).toHaveBeenCalledWith('setting_changed', {
      setting_name: 'team_restitch_defaults',
      setting_value: 'restitch',
      file_count: 3
    });
  });

  it('writes a pool the moment a source is removed', async () => {
    const value = client();
    renderSection(value);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Remove Openers from the pictures' })
    );
    await waitFor(() =>
      expect(value.setRestitchSources).toHaveBeenCalledWith(TEAM_ID, 'start', [])
    );
    expect(value.setMemberRestitchSources).not.toHaveBeenCalled();
  });

  it('tells a space saved the old way to pick from the space, naming the pictures this computer has', async () => {
    const legacyDefaults = {
      ...stored,
      sourceMode: 'legacy' as const,
      startImageIds: ['old-1'],
      endImageIds: ['old-2']
    };
    const value = client({
      getRestitchDefaults: vi.fn().mockResolvedValue(legacyDefaults),
      listRestitchSources: vi.fn().mockResolvedValue(legacyListing),
      localLibrary: vi.fn().mockResolvedValue({
        settings: {
          imageEmbedding: {
            startImages: [{ id: 'old-1', fileName: 'opener.png' }],
            endImages: [
              { id: 'old-2', fileName: 'closer.jpg' },
              { id: 'other', fileName: 'x.png' }
            ]
          }
        }
      })
    });
    renderSection(value);
    expect(await screen.findByText(/still points at 2 pictures/)).toBeTruthy();
    expect(await screen.findByText(/opener\.png, closer\.jpg/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pick from the space' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Move the old pictures into the space' })
    ).toBeTruthy();
  });

  it('moves the old pictures into the space on the owner’s word and re-reads the pools', async () => {
    const legacyDefaults = {
      ...stored,
      sourceMode: 'legacy' as const,
      startImageIds: ['old-1'],
      endImageIds: []
    };
    const transferLegacyImages = vi.fn(
      async (_team: string, _defaults: unknown, onProgress?: (d: number, t: number) => void) => {
        onProgress?.(1, 1);
        return { moved: 1, missing: 0 };
      }
    );
    const value = client({
      getRestitchDefaults: vi.fn().mockResolvedValueOnce(legacyDefaults).mockResolvedValue(stored),
      listRestitchSources: vi.fn().mockResolvedValueOnce(legacyListing).mockResolvedValue(listing),
      transferLegacyImages
    });
    renderSection(value, owned, 'disconnected');
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Move the old pictures into the space' })
    );
    await waitFor(() =>
      expect(transferLegacyImages).toHaveBeenCalledWith(
        TEAM_ID,
        legacyDefaults,
        expect.any(Function)
      )
    );
    await waitFor(() => expect(screen.queryByText(/still points at/)).toBeNull());
    expect(await screen.findByText('Openers')).toBeTruthy();
  });

  it('inherits owner settings by default, showing the owner’s pools without controls', async () => {
    const value = client({
      getMemberRestitchPreference: vi.fn().mockResolvedValue({
        ownerId: 'owner',
        sourceUserId: 'owner',
        useOwner: true,
        personalConfigured: false
      }),
      setMemberRestitchUseOwner: vi.fn()
    });
    renderSection(value, viewing);
    expect(await screen.findByRole('checkbox', { name: "Use owner's settings" })).toHaveProperty(
      'checked',
      true
    );
    expect(await screen.findByText('Openers')).toBeTruthy();
    // Read, not editable: the handles do not move for someone who inherits.
    expect(
      screen.getByRole('slider', { name: 'Longest final picture' }).getAttribute('aria-disabled')
    ).toBe('true');
    expect(screen.getByText(/These are the owner’s pools/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add pictures' })).toBeNull();
    expect(value.listRestitchSources).toHaveBeenCalledWith(TEAM_ID, 'owner');
  });

  it('opens personal settings and pools when a member unchecks inheritance', async () => {
    const setMemberRestitchUseOwner = vi.fn().mockResolvedValue(undefined);
    const value = client({
      getMemberRestitchPreference: vi.fn().mockResolvedValue({
        ownerId: 'owner',
        sourceUserId: 'owner',
        useOwner: true,
        personalConfigured: false
      }),
      setMemberRestitchUseOwner,
      setMemberRestitchDefaults: vi.fn().mockResolvedValue(stored)
    });
    renderSection(value, viewing);
    await userEvent
      .setup()
      .click(await screen.findByRole('checkbox', { name: "Use owner's settings" }));
    await waitFor(() => expect(setMemberRestitchUseOwner).toHaveBeenCalledWith(TEAM_ID, false));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    await waitFor(() => expect(value.listRestitchSources).toHaveBeenCalledWith(TEAM_ID, 'self'));
  });

  it('saves personal settings and pools without touching the owner’s', async () => {
    const value = client({
      getMemberRestitchPreference: vi.fn().mockResolvedValue({
        ownerId: 'owner',
        sourceUserId: 'member',
        useOwner: false,
        personalConfigured: true
      }),
      setMemberRestitchUseOwner: vi.fn(),
      setMemberRestitchDefaults: vi.fn().mockResolvedValue(stored)
    });
    renderSection(value, viewing);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(value.setMemberRestitchDefaults).toHaveBeenCalled());
    expect(value.setRestitchDefaults).not.toHaveBeenCalled();
    await user.click(
      await screen.findByRole('button', { name: 'Remove Openers from the pictures' })
    );
    await waitFor(() =>
      expect(value.setMemberRestitchSources).toHaveBeenCalledWith(TEAM_ID, 'start', [])
    );
    expect(value.setRestitchSources).not.toHaveBeenCalled();
  });

  it('only the preparation needs the app running, and says so there', async () => {
    renderSection(client(), owned, 'disconnected');
    expect(
      await screen.findByText('This needs the Soty app running on this computer.')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
  });
});

describe('a pool this computer cannot read a picture of (20261231943000)', () => {
  const PICTURE = { slot: 'start', materialId: 'picture-1', checksum: 'ab'.repeat(16) };
  const warning = 'Soty cannot read any picture in this pool. Replace the pictures.';

  it('says so on the pool when every picture of it is refused', async () => {
    const value = client({
      screenRefusals: vi.fn().mockResolvedValue([PICTURE, { ...PICTURE }]),
      restitchPoolRefused: vi.fn().mockResolvedValue({ images: 3, refused: 3 })
    });
    renderSection(value);
    expect((await screen.findByText(warning)).closest('.team-restitch-pool-start')).toBeTruthy();
    // Only the slot that has refusals is asked about, each refusal once.
    expect(value.restitchPoolRefused).toHaveBeenCalledTimes(1);
    expect(value.restitchPoolRefused).toHaveBeenCalledWith(TEAM_ID, 'owner', 'start', [
      { materialId: 'picture-1', checksum: 'ab'.repeat(16) }
    ]);
  });

  it('says nothing while a picture of the pool is still usable, or without the app', async () => {
    const some = client({
      screenRefusals: vi.fn().mockResolvedValue([PICTURE]),
      restitchPoolRefused: vi.fn().mockResolvedValue({ images: 3, refused: 1 })
    });
    renderSection(some);
    await waitFor(() => expect(some.restitchPoolRefused).toHaveBeenCalled());
    expect(screen.queryByText(warning)).toBeNull();
    cleanup();

    const away = client({
      screenRefusals: vi.fn().mockResolvedValue([PICTURE]),
      restitchPoolRefused: vi.fn().mockResolvedValue({ images: 3, refused: 3 })
    });
    renderSection(away, owned, 'disconnected');
    expect(await screen.findByText('Openers')).toBeTruthy();
    expect(away.restitchPoolRefused).not.toHaveBeenCalled();
    expect(screen.queryByText(warning)).toBeNull();
  });
});

describe('the pools follow the catalog (030)', () => {
  it('re-reads the pools when the catalog says it moved, through the one realtime seam', async () => {
    const value = client();
    const freshness = new CatalogFreshness();
    render(
      <AgentContextOverride value={agentContextStub({ capabilities: ['stitcher'] })}>
        <TeamProvider initialTeams={[owned]} realtime={false}>
          <CatalogFreshnessContext.Provider value={freshness}>
            <ToastProvider>
              <RestitchDefaultsSection teamId={TEAM_ID} client={value} />
            </ToastProvider>
          </CatalogFreshnessContext.Provider>
        </TeamProvider>
      </AgentContextOverride>
    );
    expect(await screen.findByText('Openers')).toBeTruthy();
    await waitFor(() => expect(freshness.isFresh(TEAM_ID)).toBe(true));
    expect(value.listRestitchSources).toHaveBeenCalledTimes(1);
    // A folder renamed, a picture binned: the explorer invalidates, and the panel re-reads.
    act(() => freshness.invalidate(TEAM_ID));
    await waitFor(() => expect(value.listRestitchSources).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(freshness.isFresh(TEAM_ID)).toBe(true));
  });
});

describe('only the space’s real settings are drawn (owner 2026-12-07)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => {
      resolve = done;
    });
    return { promise, resolve };
  }

  const fiftyToSixty = { ...stored, finalDurationMode: 'random-50-60' as const };

  it('shows a skeleton, not Soty’s defaults, until the settings arrive — then the truth', async () => {
    const row = deferred<typeof fiftyToSixty>();
    const value = client({ getRestitchDefaults: vi.fn().mockReturnValue(row.promise) });
    const { container } = renderSection(value);

    // The strip keeps its shape, but nothing on it is a guess.
    expect(container.querySelector('.restitch-timeline.is-loading')).toBeTruthy();
    expect(screen.queryByText('Soty')).toBeNull();
    expect(screen.queryByText('Soty’s standard picture')).toBeNull();
    expect(document.body.textContent).not.toMatch(/40–50/);
    expect(screen.queryByRole('switch', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button', { name: /Speed up the space/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Fill and crop' })).toHaveProperty('checked', false);
    expect(container.querySelector('img')).toBeNull();

    await act(async () => row.resolve(fiftyToSixty));
    expect(await screen.findByText('Openers')).toBeTruthy();
    expect(container.querySelector('.restitch-timeline.is-loading')).toBeNull();
    expect(screen.getByText(/50–60 min of picture/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Fit completely' })).toHaveProperty('checked', true);
  });

  it('a second visit draws what was read at once, and refreshes underneath', async () => {
    const value = client({
      getRestitchDefaults: vi.fn().mockResolvedValue(fiftyToSixty)
    });
    // The settings dialog stays; the tab is left and opened again inside it.
    const view = (open: boolean) => (
      <AgentContextOverride value={agentContextStub({ capabilities: ['stitcher'] })}>
        <TeamProvider initialTeams={[owned]} realtime={false}>
          <ToastProvider>
            {open && <RestitchDefaultsSection teamId={TEAM_ID} client={value} />}
          </ToastProvider>
        </TeamProvider>
      </AgentContextOverride>
    );
    const { container, rerender } = render(view(true));
    expect(await screen.findByText(/50–60 min of picture/)).toBeTruthy();
    rerender(view(false));
    expect(screen.queryByText('Openers')).toBeNull();

    // The next read takes its time; the tab does not wait for it.
    const later = deferred<typeof stored>();
    vi.mocked(value.getRestitchDefaults).mockReturnValue(later.promise);
    rerender(view(true));
    expect(container.querySelector('.restitch-timeline.is-loading')).toBeNull();
    expect(screen.getByText('Openers')).toBeTruthy();
    expect(screen.getByText(/50–60 min of picture/)).toBeTruthy();
    await act(async () => later.resolve({ ...fiftyToSixty, finalDurationMode: 'random-30-40' }));
    expect(await screen.findByText(/30–40 min of picture/)).toBeTruthy();
  });

  it('says it could not read the settings, rather than show the defaults', async () => {
    renderSection(client({ getRestitchDefaults: vi.fn().mockRejectedValue(new Error('down')) }));
    expect(await screen.findByText('Could not read the re-stitching settings.')).toBeTruthy();
    expect(screen.queryByText('Soty')).toBeNull();
    expect(document.body.textContent).not.toMatch(/40–50/);
  });
});

describe('a connected folder shows its first picture (owner 2026-12-07)', () => {
  const picture = (id: string, name: string) => ({
    id,
    teamId: TEAM_ID,
    name,
    kind: 'file' as const,
    category: 'image' as const,
    mimeType: 'image/png'
  });

  it('on the strip and on its card, from the explorer’s thumbnails', async () => {
    const folder = deferred();
    const value = client({
      listMaterials: vi.fn().mockReturnValue(folder.promise),
      mintThumbnailSession: vi.fn().mockResolvedValue({
        token: 'session',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        teamId: TEAM_ID,
        endpoint: 'https://thumbs.example'
      }),
      thumbnailUrl: (_session, materialId) => `https://thumbs.example/${materialId}`
    });
    const { container } = renderSection(value);
    expect(await screen.findByText('Openers')).toBeTruthy();

    // While the folder is read: a neutral shimmer, neither Soty's picture nor a folder glyph.
    const clip = () => container.querySelector('.restitch-timeline-clip.is-start');
    expect(clip()?.querySelector('.restitch-timeline-shimmer')).toBeTruthy();
    expect(clip()?.querySelector('img')).toBeNull();
    expect(clip()?.querySelector('.lucide-folder')).toBeNull();

    await act(async () =>
      folder.resolve([
        { id: 'sub', teamId: TEAM_ID, name: 'A folder', kind: 'folder', category: null },
        picture('second', 'arrow 10.png'),
        picture('first', 'arrow 2.png')
      ])
    );
    await waitFor(() =>
      expect(clip()?.querySelector('img')?.getAttribute('src')).toBe('https://thumbs.example/first')
    );
    expect(value.listMaterials).toHaveBeenCalledWith(TEAM_ID, 'folder-1');
    const tile = container.querySelector('.team-restitch-tile .team-restitch-tile-picture img');
    expect(tile?.getAttribute('src')).toBe('https://thumbs.example/first');
  });

  it('asks once more under the current grant when the storage refuses the cover (401)', async () => {
    r2.on = true;
    let grant = 1;
    // The browser has no bytes: the first grant is refused, the second is served.
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(url: string) {
        const ok = url.endsWith('grant=2');
        queueMicrotask(() => (ok ? this.onload : this.onerror)?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    r2.forget.mockImplementation(() => {
      grant += 1;
      return true;
    });
    const value = client({
      listMaterials: vi.fn().mockResolvedValue([picture('first', 'arrow 2.png')]),
      mintThumbnailSession: vi.fn().mockResolvedValue({
        token: 'session',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        teamId: TEAM_ID,
        endpoint: 'https://thumbs.example'
      }),
      thumbnailUrl: (_session, materialId) => `https://thumbs.example/${materialId}?grant=${grant}`
    });
    const { container } = renderSection(value);
    const tileSrc = () =>
      container
        .querySelector('.team-restitch-tile .team-restitch-tile-picture img')
        ?.getAttribute('src');
    await waitFor(() => expect(tileSrc()).toBe('https://thumbs.example/first?grant=2'));
    expect(r2.forget).toHaveBeenCalledWith('https://thumbs.example/first?grant=1');
    // Grant 2 was served, so nothing asks again.
    expect(r2.forget).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('does not ask a third time when the fresh grant is refused as well', async () => {
    r2.on = true;
    let grant = 1;
    class FakeImage {
      onerror: (() => void) | null = null;
      set src(_url: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    r2.forget.mockImplementation(() => {
      grant += 1;
      return true;
    });
    const value = client({
      listMaterials: vi.fn().mockResolvedValue([picture('first', 'arrow 2.png')]),
      mintThumbnailSession: vi.fn().mockResolvedValue({
        token: 'session',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        teamId: TEAM_ID,
        endpoint: 'https://thumbs.example'
      }),
      thumbnailUrl: (_session, materialId) => `https://thumbs.example/${materialId}?grant=${grant}`
    });
    const { container } = renderSection(value);
    await waitFor(() => expect(r2.forget).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(done => setTimeout(done, 50));
    });
    expect(r2.forget).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('.team-restitch-tile .team-restitch-tile-picture img')
        ?.getAttribute('src')
    ).toBe('https://thumbs.example/first?grant=2');
    vi.unstubAllGlobals();
  });

  function deferred() {
    let resolve!: (value: unknown[]) => void;
    const promise = new Promise<unknown[]>(done => {
      resolve = done;
    });
    return { promise, resolve };
  }
});
