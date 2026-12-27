// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import {
  SAFE_UPDATE_CHOICE,
  effectiveUpdateChoice,
  initialUpdateChoice,
  parseRememberedUpdate,
  summarizeUpdateChoice,
  updateAvailability,
  updateProfileForRow,
  withoutUpdateProfile,
  type UpdateContext
} from '../apps/web/src/team/product-catalog/catalogUpdateRules';

/*
 * 091 US6: the update choice of the quick window — the pure rules first, then the window itself.
 */

const video = { kind: 'video', creatives: 1, restitch: false } as const;
const several = { kind: 'video', creatives: 3, restitch: false } as const;
const picture = { kind: 'image', creatives: 1, restitch: false } as const;
const context = (
  rows: UpdateContext['rows'],
  extra: Partial<UpdateContext> = {}
): UpdateContext => ({
  r2: true,
  legacyImages: false,
  rows,
  ...extra
});

describe('the pure rules', () => {
  it('starts from the person, then the space, then the safe answer', () => {
    const space = { refreshTexts: true, changeIds: true, growProducts: true, growCount: 7 };
    expect(initialUpdateChoice({}, null)).toEqual(SAFE_UPDATE_CHOICE);
    expect(initialUpdateChoice({}, space)).toMatchObject({ refreshTexts: true, growCount: 7 });
    expect(initialUpdateChoice({ refreshTexts: false, updateInterval: '6h' }, space)).toMatchObject(
      {
        refreshTexts: false,
        changeIds: true,
        updateInterval: '6h'
      }
    );
  });

  it('keeps of the memory only what is ours', () => {
    expect(
      parseRememberedUpdate({
        refreshTexts: false,
        growCount: null,
        updateInterval: '3h',
        stray: true
      })
    ).toEqual({ refreshTexts: false, growCount: null, updateInterval: '3h' });
    expect(parseRememberedUpdate({ growCount: 0, updateInterval: '0h', changeIds: 'yes' })).toEqual(
      {}
    );
    expect(parseRememberedUpdate('x')).toEqual({});
  });

  it('several videos grow only with re-stitching in R2', () => {
    expect(updateAvailability(context([several])).growProducts.unavailable).toBe(
      'growNeedsRestitch'
    );
    expect(
      updateAvailability(context([{ ...several, restitch: true }])).growProducts.unavailable
    ).toBeUndefined();
    expect(
      updateAvailability(context([{ ...several, restitch: true }], { r2: false })).growProducts
        .unavailable
    ).toBe('growNeedsRestitch');
    // One plain video among them keeps the choice open: that row grows, the others do not.
    expect(updateAvailability(context([several, video])).growProducts.unavailable).toBeUndefined();
  });

  it('a picture catalog keeps the texts, the IDs and the schedule only', () => {
    const availability = updateAvailability(context([picture], { legacyImages: true }));
    expect(availability.refreshTexts.unavailable).toBeUndefined();
    expect(availability.changeIds.unavailable).toBeUndefined();
    expect(availability.growProducts.unavailable).toBe('images');
    expect(availability.refreshImages.unavailable).toBe('images');
  });

  it('shows the links toggle only outside R2 and the images toggle only with their own settings', () => {
    const r2 = updateAvailability(context([video]));
    expect(r2.randomLinkVariation.shown).toBe(false);
    expect(r2.refreshImages.shown).toBe(false);
    const drive = updateAvailability(context([video], { r2: false, legacyImages: true }));
    expect(drive.randomLinkVariation.shown).toBe(true);
    expect(drive.refreshImages.shown).toBe(true);
  });

  it('what cannot be on reads as off', () => {
    const on = { ...SAFE_UPDATE_CHOICE, growProducts: true, refreshTexts: true };
    expect(effectiveUpdateChoice(on, context([several]))).toMatchObject({
      growProducts: false,
      refreshTexts: true
    });
  });

  it('builds the key of a row, schedule off included', () => {
    const choice = {
      ...SAFE_UPDATE_CHOICE,
      refreshTexts: true,
      growProducts: true,
      growCount: 4,
      randomLinkVariation: true,
      refreshImages: true
    };
    expect(updateProfileForRow(choice, video, { r2: true, legacyImages: false })).toEqual({
      refreshTexts: true,
      changeIds: false,
      growProducts: true,
      growCount: 4,
      restitch: false,
      updateInterval: null
    });
    expect(
      updateProfileForRow(
        { ...choice, updateInterval: '6h' },
        { ...picture, restitch: false },
        { r2: false, legacyImages: true }
      )
    ).toEqual({
      refreshTexts: true,
      changeIds: false,
      growProducts: false,
      growCount: null,
      randomLinkVariation: false,
      refreshImages: false,
      restitch: false,
      updateInterval: '6h'
    });
  });

  it('strips the key from rows, or says there was none', () => {
    expect(withoutUpdateProfile([{ a: 1 }])).toBeNull();
    expect(withoutUpdateProfile([{ a: 1, updateProfile: {} }, { b: 2 }])).toEqual([
      { a: 1 },
      { b: 2 }
    ]);
  });

  it('says for the analytics what is on, the schedule, and whether the person changed it', () => {
    const started = { ...SAFE_UPDATE_CHOICE, refreshTexts: true, changeIds: true };
    const ctx = context([video]);
    expect(summarizeUpdateChoice(started, started, ctx)).toEqual({
      toggles: ['changeIds', 'refreshTexts'],
      growCount: null,
      interval: null,
      changed: false
    });
    expect(
      summarizeUpdateChoice({ ...started, refreshTexts: false, updateInterval: '6h' }, started, ctx)
    ).toEqual({ toggles: ['changeIds'], growCount: null, interval: '6h', changed: true });
  });
});

const api = vi.hoisted(() => ({
  submit: vi.fn(),
  cancel: vi.fn(),
  read: vi.fn(),
  cancelRow: vi.fn(),
  retryRow: vi.fn(),
  list: vi.fn()
}));
vi.mock('../apps/web/src/api/quick-catalogs', () => ({ quickCatalogApi: api }));
const team = vi.hoisted(() => ({
  process: true,
  nameTemplates: vi.fn(),
  linkTaskWork: vi.fn(),
  getCatalogUpdaterChangeIds: vi.fn(),
  getCatalogUpdaterRefreshTexts: vi.fn(),
  getCatalogUpdaterGrow: vi.fn(),
  getCatalogUpdaterGrowCount: vi.fn(),
  getCatalogUpdaterRandomLinkVariation: vi.fn(),
  getCatalogUpdaterRefreshImages: vi.fn()
}));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    launchApi: { ...actual.launchApi, nameTemplates: team.nameTemplates },
    teamApi: {
      ...actual.teamApi,
      linkTaskWork: team.linkTaskWork,
      getCatalogUpdaterChangeIds: team.getCatalogUpdaterChangeIds,
      getCatalogUpdaterRefreshTexts: team.getCatalogUpdaterRefreshTexts,
      getCatalogUpdaterGrow: team.getCatalogUpdaterGrow,
      getCatalogUpdaterGrowCount: team.getCatalogUpdaterGrowCount,
      getCatalogUpdaterRandomLinkVariation: team.getCatalogUpdaterRandomLinkVariation,
      getCatalogUpdaterRefreshImages: team.getCatalogUpdaterRefreshImages
    }
  };
});
vi.mock('../apps/web/src/team/TeamContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/team/TeamContext')>();
  return {
    ...actual,
    useOptionalTeam: () => ({ can: () => team.process, activeTeamId: null, teams: [] })
  };
});
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: ({ onChange }: { onChange: (patch: object) => void }) => (
    <>
      <button
        type="button"
        onClick={() =>
          onChange({ materialId: 'c0790000-0000-4000-8000-0000000000aa', creativeAlias: 'A' })
        }
      >
        pick creative
      </button>
      <button
        type="button"
        onClick={() =>
          onChange({
            materialId: 'c0790000-0000-4000-8000-0000000000aa',
            creativeAlias: 'A',
            creativeKind: 'video',
            creatives: ['aa', 'bb'].map((id, index) => ({
              materialId: `c0790000-0000-4000-8000-0000000000${id}`,
              alias: index ? 'B' : 'A',
              copies: 50,
              pinned: null
            }))
          })
        }
      >
        pick two videos
      </button>
    </>
  )
}));
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>();
  return {
    ...actual,
    useOptionalAuth: () => ({ user: { id: 'c0790000-0000-4000-8000-000000000009' } })
  };
});
vi.mock('../apps/web/src/team/product-catalog/spaceCatalogVariants', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('../apps/web/src/team/product-catalog/spaceCatalogVariants')
    >();
  return { ...actual, useSpaceCatalogVariantRunner: () => false };
});

const { QuickCatalogs } = await import('../apps/web/src/team/launches/QuickCatalogs');
const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');

const TEAM = 'c0790000-0000-4000-8000-000000000001';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
const TASK = 'c0790000-0000-4000-8000-0000000000bb';
const memoryKey = `soty.quick-catalog-settings.${TEAM}.${ACTOR}`;

const open = (props: Partial<React.ComponentProps<typeof QuickCatalogs>> = {}) =>
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={vi.fn()}
      {...props}
    />
  );
const fill = () => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
};
const submitRows = (call = 0) => api.submit.mock.calls[call]![3] as Record<string, unknown>[];
const accepted = (_t: string, _a: string, key: string) =>
  Promise.resolve({ id: TASK, attemptKey: key, canceled: false, rows: [] });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  rememberSpaceBackend(TEAM, 'r2');
  team.process = true;
  for (const fn of Object.values(api)) fn.mockReset();
  api.read.mockResolvedValue(null);
  api.submit.mockImplementation(accepted);
  team.nameTemplates.mockReset().mockResolvedValue(null);
  team.linkTaskWork.mockReset().mockResolvedValue(undefined);
  team.getCatalogUpdaterChangeIds.mockReset().mockResolvedValue(true);
  team.getCatalogUpdaterRefreshTexts.mockReset().mockResolvedValue(true);
  team.getCatalogUpdaterGrow.mockReset().mockResolvedValue(false);
  team.getCatalogUpdaterGrowCount.mockReset().mockResolvedValue(null);
  team.getCatalogUpdaterRandomLinkVariation.mockReset().mockResolvedValue(false);
  team.getCatalogUpdaterRefreshImages.mockReset().mockResolvedValue(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const group = () => screen.getByRole('group', { name: 'Updates' });
const toggle = (name: RegExp | string) => within(group()).getByRole('button', { name });
const ready = () =>
  waitFor(() => expect(group().getAttribute('data-catalog-update-choice')).toBe('ready'));

describe('the window', () => {
  it('starts from the space defaults and sends them as the update choice', async () => {
    open();
    await ready();
    expect(toggle('Names, texts and prices').getAttribute('aria-pressed')).toBe('true');
    expect(toggle('Product IDs').getAttribute('aria-pressed')).toBe('true');
    expect(toggle('1–5 new products').getAttribute('aria-pressed')).toBe('false');
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect(submitRows()[0]!.updateProfile).toEqual({
      refreshTexts: true,
      changeIds: true,
      growProducts: false,
      growCount: null,
      refreshImages: false,
      restitch: false,
      updateInterval: null
    });
  });

  // The button stands near the window's left edge: a panel kept to its right edge crosses it.
  it('opens the schedule from the start edge of its button', async () => {
    open();
    await ready();
    fireEvent.click(within(group()).getByRole('button', { name: /^Schedule/ }));
    const panel = await screen.findByRole('dialog', { name: 'Schedule' });
    expect(panel.className).toContain('ui-popover--bottom-start');
  });

  it('sends what the person chose, remembers it, and opens with it next time', async () => {
    const first = open();
    await ready();
    fireEvent.click(toggle('Names, texts and prices'));
    fireEvent.click(within(group()).getByRole('button', { name: /^Schedule/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Every 6 hours' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(memoryKey)!).update).toEqual({
        refreshTexts: false,
        updateInterval: '6h'
      })
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect(submitRows()[0]!.updateProfile).toMatchObject({
      refreshTexts: false,
      changeIds: true,
      updateInterval: '6h'
    });
    first.unmount();
    open();
    await ready();
    expect(toggle('Names, texts and prices').getAttribute('aria-pressed')).toBe('false');
    expect(within(group()).getByRole('button', { name: /Every 6 hours/ })).toBeTruthy();
  });

  it('without the right to process there is no row and no key', async () => {
    team.process = false;
    open();
    expect(screen.queryByRole('group', { name: 'Updates' })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect('updateProfile' in submitRows()[0]!).toBe(false);
    expect(team.getCatalogUpdaterChangeIds).not.toHaveBeenCalled();
  });

  it('goes on after 5 seconds without the defaults, and then sends no key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    team.getCatalogUpdaterGrow.mockReturnValue(new Promise(() => undefined));
    open();
    fill();
    const button = screen.getByRole('button', { name: 'Create 1 catalog' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(group().getAttribute('data-catalog-update-choice')).toBe('late');
    fireEvent.click(button);
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect('updateProfile' in submitRows()[0]!).toBe(false);
  });

  it('crosses out growth for several videos until they are re-stitched, with the reason', async () => {
    open();
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
      target: { value: 'https://example.invalid/offer' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
    const growth = toggle('1–5 new products');
    expect(growth.getAttribute('aria-disabled')).toBe('true');
    expect(growth.getAttribute('title')).toMatch(/re-stitch/i);
  });

  it('asks once more without the key when the server does not know it', async () => {
    api.submit
      .mockRejectedValueOnce(new TeamApiError('INVALID_INPUT', false))
      .mockImplementation(accepted);
    open();
    await ready();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(2));
    expect('updateProfile' in submitRows(0)[0]!).toBe(true);
    expect('updateProfile' in submitRows(1)[0]!).toBe(false);
    expect(api.submit.mock.calls[1]![2]).toBe(api.submit.mock.calls[0]![2]);
    expect((await screen.findByRole('status')).textContent).toBe('Set up updates in the manager');
  });

  it('does not ask twice when there was no key to take away', async () => {
    team.process = false;
    api.submit.mockRejectedValue(new TeamApiError('INVALID_INPUT', false));
    open();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(api.submit).toHaveBeenCalledOnce();
  });

  it('still links the batch to the task it started from', async () => {
    open({ seed: { mode: 'quick', kind: 'video', materials: [], taskId: TASK } });
    await ready();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(team.linkTaskWork).toHaveBeenCalledOnce());
    expect(team.linkTaskWork.mock.calls[0]![1]).toBe(TASK);
  });
});
