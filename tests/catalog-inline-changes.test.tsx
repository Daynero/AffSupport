// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CatalogUpdateProfile } from '@video-compressor/shared';
import { TeamApiError, type CatalogRegistryRow } from '../apps/web/src/api/team';
import { useCatalogInlineChanges } from '../apps/web/src/team/catalog-updater/useCatalogInlineChanges';
import { analytics } from '../apps/web/src/analytics/service';
import { CatalogIconControls } from '../apps/web/src/team/catalog-updater/CatalogIconControls';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
const ACTOR = '47000000-0000-4000-8000-000000000001';
const profile: CatalogUpdateProfile = {
  catalogId: 'one',
  version: 1,
  updatedAt: '',
  restitch: false,
  randomLinkVariation: true,
  refreshImages: true,
  refreshTexts: true,
  growProducts: true
};
const row = { catalogId: 'one', profile, updateInterval: null } as CatalogRegistryRow;
beforeEach(() => {
  localStorage.setItem('language', 'en');
  setPrivateCacheScope(ACTOR, 'owner');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup(patch = vi.fn().mockResolvedValue({ ...profile, restitch: true, version: 2 })) {
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn().mockResolvedValue([row]),
    listCatalogUpdateProfiles: vi.fn().mockResolvedValue([profile]),
    patchCatalogUpdateProfile: patch
  };
  const hook = renderHook(() =>
    useCatalogInlineChanges({ teamId: 'team', client, rows: [row], reload: vi.fn() })
  );
  return { ...hook, client };
}
it('writes one field at a time and sends a second change made meanwhile right after it', async () => {
  let resolve!: (value: CatalogUpdateProfile) => void;
  const patch = vi.fn(
    () =>
      new Promise<CatalogUpdateProfile>(done => {
        resolve = done;
      })
  );
  const { result } = setup(patch);
  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  act(() => {
    first = result.current.change('one', 'restitch', true);
    second = result.current.change('one', 'refreshTexts', false);
  });
  expect(result.current.blocked('one')).toBe(true);
  expect(result.current.states.one).toMatchObject({
    phase: 'pending',
    field: 'restitch',
    queued: { refreshTexts: false }
  });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch).toHaveBeenCalledWith(
    'team',
    'one',
    1,
    { restitch: true },
    expect.objectContaining({ expectedActorId: ACTOR, signal: expect.any(AbortSignal) })
  );
  await act(async () => {
    resolve({ ...profile, restitch: true, version: 2 });
    expect(await first).toBe(true);
  });
  expect(patch).toHaveBeenCalledTimes(2);
  expect(patch).toHaveBeenLastCalledWith(
    'team',
    'one',
    2,
    { refreshTexts: false },
    expect.objectContaining({ expectedActorId: ACTOR })
  );
  await act(async () => {
    resolve({ ...profile, restitch: true, refreshTexts: false, version: 3 });
    expect(await second).toBe(true);
  });
  expect(result.current.snapshotFor('one')?.profile).toMatchObject({
    restitch: true,
    refreshTexts: false
  });
  expect(result.current.undo[0]?.before).toBe(false);
  expect(result.current.blocked('one')).toBe(false);
});
it('reads back an uncertain response and never blindly sends the mutation again', async () => {
  const patch = vi.fn().mockRejectedValue(new TypeError('network'));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, restitch: true, version: 2 }]);
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(client.listCatalogUpdateProfiles).toHaveBeenCalledTimes(1);
  expect(result.current.states.one?.phase).toBe('saved');
  expect(result.current.snapshotFor('one')?.profile.version).toBe(2);
});
it('keeps an unknown write locked when readback also fails', async () => {
  const { result, client } = setup(vi.fn().mockRejectedValue(new TypeError('network')));
  client.listCatalogUpdateProfiles.mockRejectedValue(new TypeError('offline'));
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.states.one?.phase).toBe('unknown');
  expect(result.current.blocked('one')).toBe(true);
});
it('keeps an unknown write while it cannot be read, and recovers its Undo after actual commit', async () => {
  const patch = vi.fn().mockRejectedValue(new TypeError('reply lost'));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockRejectedValue(new TypeError('offline'));
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.states.one?.phase).toBe('unknown');
  await act(async () => {
    await result.current.reconcile('one');
  });
  expect(result.current.states.one?.phase).toBe('unknown');
  expect(result.current.blocked('one')).toBe(true);
  expect(patch).toHaveBeenCalledTimes(1);
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, version: 2, restitch: true }]);
  await act(async () => {
    await result.current.reconcile('one');
  });
  expect(result.current.states.one?.phase).toBe('saved');
  expect(result.current.undo).toMatchObject([{ before: false, after: true, version: 2 }]);
  expect(patch).toHaveBeenCalledTimes(1);
});
it('blocks another write while the previous result is unknown', async () => {
  const patch = vi.fn().mockRejectedValue(new TypeError('reply lost'));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockRejectedValue(new TypeError('offline'));
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  await act(async () => {
    await result.current.change('one', 'refreshTexts', false);
  });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(result.current.states.one?.phase).toBe('unknown');
});
it('rechecks an unknown Undo without sending the inverse twice', async () => {
  const { result, client } = setup();
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  // The read before the undo works; the one after the lost reply does not.
  client.listCatalogUpdateProfiles
    .mockResolvedValueOnce([{ ...profile, restitch: true, version: 2 }])
    .mockRejectedValue(new TypeError('offline'));
  client.patchCatalogUpdateProfile.mockRejectedValue(new TypeError('reply lost'));
  await act(async () => {
    await result.current.undoChange(result.current.undo[0]!);
  });
  expect(result.current.states.one?.phase).toBe('unknown');
  await act(async () => {
    await result.current.reconcile('one');
  });
  expect(result.current.states.one?.phase).toBe('unknown');
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, version: 3 }]);
  await act(async () => {
    await result.current.reconcile('one');
  });
  expect(result.current.states.one?.phase).toBe('saved');
  expect(result.current.undo).toHaveLength(0);
  expect(client.patchCatalogUpdateProfile).toHaveBeenCalledTimes(2);
});
it('keeps a failed Undo preflight retryable because no inverse was sent', async () => {
  const { result, client } = setup();
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  client.listCatalogUpdateProfiles.mockRejectedValue(new TypeError('offline'));
  await act(async () => {
    await result.current.undoChange(result.current.undo[0]!);
  });
  expect(result.current.states.one?.phase).toBe('error');
  expect(result.current.blocked('one')).toBe(false);
  expect(client.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
});
it('loads the actual version after conflict without overwriting it', async () => {
  const patch = vi.fn().mockRejectedValue(new TeamApiError('STALE_RESULT', false));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockResolvedValue([
    { ...profile, version: 5, refreshTexts: false }
  ]);
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.states.one?.phase).toBe('conflict');
  expect(result.current.snapshotFor('one')?.profile.refreshTexts).toBe(false);
  expect(patch).toHaveBeenCalledTimes(1);
});
it('undo reads the current version and refuses to overwrite a later change', async () => {
  const { result, client } = setup();
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  const entry = result.current.undo[0]!;
  client.listCatalogUpdateProfiles.mockResolvedValue([
    { ...profile, restitch: true, version: 3, refreshImages: false }
  ]);
  await act(async () => {
    await result.current.undoChange(entry);
  });
  expect(client.patchCatalogUpdateProfile).toHaveBeenCalledTimes(1);
  expect(result.current.undo[0]?.invalid).toBe(true);
  expect(result.current.snapshotFor('one')?.profile.refreshImages).toBe(false);
});
it('undo restores only the changed field with the verified version', async () => {
  const { result, client } = setup();
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  const entry = result.current.undo[0]!;
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, restitch: true, version: 2 }]);
  client.patchCatalogUpdateProfile.mockResolvedValue({ ...profile, version: 3 });
  await act(async () => {
    await result.current.undoChange(entry);
  });
  expect(client.patchCatalogUpdateProfile).toHaveBeenLastCalledWith(
    'team',
    'one',
    2,
    {
      restitch: false
    },
    expect.objectContaining({ expectedActorId: ACTOR })
  );
  expect(result.current.undo).toHaveLength(0);
});
it('keeps a known refusal at the confirmed value', async () => {
  const { result } = setup(vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false)));
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.snapshotFor('one')?.profile.restitch).toBe(false);
  expect(result.current.undo).toHaveLength(0);
  expect(result.current.states.one?.phase).toBe('error');
});
it('places video first and moves focus without changing data', async () => {
  const onChange = vi.fn();
  render(<CatalogIconControls profile={profile} name="Catalog" onChange={onChange} />);
  const toolbar = screen.getByRole('toolbar');
  const buttons = toolbar.querySelectorAll('button');
  expect(buttons[0]?.dataset.catalogField).toBe('restitch');
  expect([...buttons].filter(button => button.tabIndex === 0)).toHaveLength(1);
  buttons[0]?.focus();
  fireEvent.keyDown(buttons[0]!, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(buttons[1]);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(buttons[1]!);
  await waitFor(() => expect(onChange).toHaveBeenCalledWith('refreshImages', false));
});
it('accepts fresh runtime facts from the registry when the profile version is unchanged', async () => {
  const patch = vi
    .fn()
    .mockResolvedValue({ ...profile, restitch: true, version: 2, restitchStatus: 'waiting' });
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    patchCatalogUpdateProfile: patch
  };
  const props = { rows: [row] };
  const { result, rerender } = renderHook(
    ({ rows }) => useCatalogInlineChanges({ teamId: 'team', client, rows, reload: vi.fn() }),
    { initialProps: props }
  );
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('waiting');
  rerender({
    rows: [
      {
        ...row,
        profile: {
          ...profile,
          version: 2,
          restitch: false,
          restitchStatus: 'ready',
          lastSuccessfulAt: '2026-10-18T10:00:00Z',
          lastResult: 'success'
        }
      }
    ]
  });
  expect(result.current.snapshotFor('one')?.profile.restitch).toBe(true);
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('ready');
  expect(result.current.snapshotFor('one')?.profile.lastSuccessfulAt).toBe('2026-10-18T10:00:00Z');
});
it('does not intercept browser or assistive-technology modified arrow keys', () => {
  render(<CatalogIconControls profile={profile} name="Catalog" onChange={vi.fn()} />);
  const toolbar = screen.getByRole('toolbar');
  const first = toolbar.querySelector('button')!;
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight', ctrlKey: true, altKey: true });
  expect(document.activeElement).toBe(first);
});

it('saves schedule atomically and reconciles an uncertain response including its anchor', async () => {
  const schedule = { timeZone: 'Europe/Kyiv', weekday: 7, time: '18:00' };
  const patch = vi.fn().mockRejectedValue(new TypeError('network'));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, schedule, version: 2 }]);
  client.listTeamProductCatalogs.mockResolvedValue([{ ...row, updateInterval: '1w' }]);
  let confirmed: boolean | undefined;
  await act(async () => {
    confirmed = await result.current.change('one', 'schedule', { interval: '1w', schedule });
  });
  expect(confirmed).toBe(true);
  expect(patch).toHaveBeenCalledWith(
    'team',
    'one',
    1,
    { updateInterval: '1w', schedule },
    expect.objectContaining({ expectedActorId: ACTOR })
  );
  expect(result.current.snapshotFor('one')?.profile.schedule).toEqual(schedule);
  expect(result.current.undo[0]?.before).toEqual({ interval: null, schedule: null });
});
it('reports a conflict when readback has a different clock', async () => {
  const schedule = { timeZone: 'Europe/Kyiv', weekday: 7, time: '18:00' };
  const { result, client } = setup(vi.fn().mockRejectedValue(new TypeError('network')));
  client.listCatalogUpdateProfiles.mockResolvedValue([
    { ...profile, schedule: { ...schedule, time: '19:00' }, version: 2 }
  ]);
  client.listTeamProductCatalogs.mockResolvedValue([{ ...row, updateInterval: '1w' }]);
  let confirmed: boolean | undefined;
  await act(async () => {
    confirmed = await result.current.change('one', 'schedule', { interval: '1w', schedule });
  });
  expect(confirmed).toBe(false);
  expect(result.current.states.one.phase).toBe('conflict');
});

it('uses the authoritative calendar due time rather than forecasting a confirmed result', async () => {
  const schedule = { timeZone: 'Europe/Kyiv', weekday: 7, time: '18:00' };
  const nextRunAt = '2026-11-08T16:00:00Z';
  const saved = { ...profile, schedule, version: 2 };
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi
      .fn()
      .mockResolvedValue([{ ...row, profile: saved, updateInterval: '1w', nextRunAt }]),
    listCatalogUpdateProfiles: vi.fn().mockResolvedValue([saved]),
    patchCatalogUpdateProfile: vi.fn().mockResolvedValue(saved)
  };
  const { result } = renderHook(() =>
    useCatalogInlineChanges({ teamId: 'team', client, rows: [row], reload: vi.fn() })
  );
  await act(async () => {
    await result.current.change('one', 'schedule', { interval: '1w', schedule });
  });
  expect(result.current.states.one.phase).toBe('saved');
  expect(result.current.snapshotFor('one')?.nextRunAt).toBe(nextRunAt);
  expect(client.listTeamProductCatalogs).toHaveBeenCalledTimes(1);
});

it('keeps a typed server refusal in the correlated diagnostic flow and the schedule picker', async () => {
  const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
  const { result } = setup(vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false)));
  await act(async () => {
    await expect(
      result.current.saveSchedule('one', { interval: '15h', schedule: null })
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
  const failure = track.mock.calls.find(([event]) => event === 'operation_failed');
  expect(failure?.[1]).toMatchObject({
    flow_step: 'catalog_manager_profile',
    action_identifier: 'save_requested',
    error_code: 'PERMISSION_DENIED',
    attempt_id: expect.any(String),
    flow_id: expect.any(String)
  });
  expect(result.current.states.one).toMatchObject({ phase: 'error', code: 'PERMISSION_DENIED' });
});

it('ignores late save acknowledgement from the previous team and clears its undo/state', async () => {
  let resolve!: (profile: CatalogUpdateProfile) => void;
  const patch = vi.fn().mockReturnValue(
    new Promise<CatalogUpdateProfile>(r => {
      resolve = r;
    })
  );
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    patchCatalogUpdateProfile: patch
  };
  const reload = vi.fn();
  const onChanged = vi.fn();
  const hook = renderHook(
    ({ teamId }) => useCatalogInlineChanges({ teamId, client, rows: [row], reload, onChanged }),
    { initialProps: { teamId: 'old' } }
  );
  let pending!: Promise<boolean>;
  act(() => {
    pending = hook.result.current.change('one', 'restitch', true);
  });
  hook.rerender({ teamId: 'new' });
  await act(async () => {
    resolve({ ...profile, version: 2, restitch: true });
    await pending;
  });
  expect(await pending).toBe(false);
  expect(hook.result.current.undo).toEqual([]);
  expect(hook.result.current.states).toEqual({});
  expect(reload).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
});
it('does not refresh or publish a save result after unmount', async () => {
  let resolve!: (profile: CatalogUpdateProfile) => void;
  const patch = vi.fn().mockReturnValue(
    new Promise<CatalogUpdateProfile>(r => {
      resolve = r;
    })
  );
  const hook = setup(patch);
  let pending!: Promise<boolean>;
  act(() => {
    pending = hook.result.current.change('one', 'restitch', true);
  });
  hook.unmount();
  resolve({ ...profile, version: 2, restitch: true });
  expect(await pending).toBe(false);
});

it('does not confirm a save acknowledgement with an unexpected settings version', async () => {
  const hook = setup(vi.fn().mockResolvedValue({ ...profile, restitch: true, version: 1 }));
  let confirmed = true;
  await act(async () => {
    confirmed = await hook.result.current.change('one', 'restitch', true);
  });
  expect(confirmed).toBe(false);
  expect(hook.client.listCatalogUpdateProfiles).toHaveBeenCalledTimes(1);
  expect(hook.result.current.undo).toHaveLength(0);
});

it('does not replace a newer readback runtime with an older same-version registry response', async () => {
  const saved = { ...profile, version: 2, restitch: true, restitchStatus: 'ready' as const };
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    listCatalogManagerSnapshot: vi.fn().mockResolvedValue({
      rows: [{ ...row, profile: saved, runtimeObservedAt: '2026-11-05T12:02:00Z' }],
      invalidRowCount: 0
    }),
    patchCatalogUpdateProfile: vi.fn().mockRejectedValue(new TypeError('lost reply'))
  };
  const { result, rerender } = renderHook(
    ({ rows }) => useCatalogInlineChanges({ teamId: 'team', client, rows, reload: vi.fn() }),
    { initialProps: { rows: [row] } }
  );
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('ready');
  rerender({
    rows: [
      {
        ...row,
        profile: { ...saved, restitchStatus: 'waiting' },
        runtimeObservedAt: '2026-11-05T12:01:00Z'
      } as CatalogRegistryRow
    ]
  });
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('ready');
  rerender({
    rows: [
      {
        ...row,
        profile: { ...saved, restitchStatus: 'blocked' },
        runtimeObservedAt: '2026-11-05T12:03:00Z'
      } as CatalogRegistryRow
    ]
  });
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('blocked');
  rerender({
    rows: [
      {
        ...row,
        profile: { ...saved, restitchStatus: 'waiting' },
        runtimeObservedAt: '2026-11-05T12:01:00Z'
      } as CatalogRegistryRow
    ]
  });
  expect(result.current.snapshotFor('one')?.profile.restitchStatus).toBe('blocked');
});

it('does not present an older acknowledgement as the visible settings after a newer version was observed', async () => {
  let finish!: (value: CatalogUpdateProfile) => void;
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    patchCatalogUpdateProfile: vi.fn(
      () =>
        new Promise<CatalogUpdateProfile>(resolve => {
          finish = resolve;
        })
    )
  };
  const { result, rerender } = renderHook(
    ({ rows }) => useCatalogInlineChanges({ teamId: 'team', client, rows, reload: vi.fn() }),
    { initialProps: { rows: [row] } }
  );
  let save!: Promise<boolean>;
  act(() => {
    save = result.current.change('one', 'restitch', true);
  });
  rerender({ rows: [{ ...row, profile: { ...profile, version: 3, restitch: false } }] });
  expect(result.current.snapshotFor('one')?.profile.version).toBe(3);
  let confirmed = true;
  await act(async () => {
    finish({ ...profile, version: 2, restitch: true });
    confirmed = await save;
  });
  expect(confirmed).toBe(false);
  expect(result.current.states.one.phase).toBe('conflict');
  expect(result.current.snapshotFor('one')?.profile).toMatchObject({ version: 3, restitch: false });
  expect(result.current.undo).toEqual([]);
});

it('retains observed runtime facts when a newer settings acknowledgement has no runtime observation', async () => {
  const initial = {
    ...row,
    runtimeObservedAt: '2026-11-05T12:00:00Z',
    profile: {
      ...profile,
      lastResult: 'partial' as const,
      lastSuccessfulAt: '2026-11-04T12:00:00Z'
    }
  };
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    patchCatalogUpdateProfile: vi.fn().mockResolvedValue({ ...profile, version: 2, restitch: true })
  };
  const { result } = renderHook(() =>
    useCatalogInlineChanges({ teamId: 'team', client, rows: [initial], reload: vi.fn() })
  );
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.snapshotFor('one')).toMatchObject({
    runtimeObservedAt: initial.runtimeObservedAt,
    profile: {
      version: 2,
      restitch: true,
      lastResult: 'partial',
      lastSuccessfulAt: '2026-11-04T12:00:00Z'
    }
  });
});
it('accepts a newer runtime observation independently of an older embedded settings version', async () => {
  const initial = {
    ...row,
    runtimeObservedAt: '2026-11-05T12:00:00Z',
    profile: { ...profile, lastResult: 'running' as const }
  };
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn(),
    patchCatalogUpdateProfile: vi.fn().mockResolvedValue({ ...profile, version: 2, restitch: true })
  };
  const { result, rerender } = renderHook(
    ({ rows }) => useCatalogInlineChanges({ teamId: 'team', client, rows, reload: vi.fn() }),
    { initialProps: { rows: [initial as CatalogRegistryRow] } }
  );
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  rerender({
    rows: [
      {
        ...initial,
        runtimeObservedAt: '2026-11-05T12:01:00Z',
        profile: { ...profile, lastResult: 'success' }
      } as CatalogRegistryRow
    ]
  });
  expect(result.current.snapshotFor('one')).toMatchObject({
    runtimeObservedAt: '2026-11-05T12:01:00Z',
    profile: { version: 2, restitch: true, lastResult: 'success' }
  });
});

it('refuses a retained inline callback immediately after an actor switch', async () => {
  const { result, client } = setup();
  const oldChange = result.current.change;
  act(() => setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner'));
  await act(async () => {
    expect(await oldChange('one', 'restitch', true)).toBe(false);
  });
  expect(client.patchCatalogUpdateProfile).not.toHaveBeenCalled();
});

it('keeps a current mutation usable after StrictMode effect cleanup and restart', async () => {
  const patch = vi.fn().mockResolvedValue({ ...profile, restitch: true, version: 2 });
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn().mockResolvedValue([row]),
    patchCatalogUpdateProfile: patch
  };
  const { result } = renderHook(
    () => useCatalogInlineChanges({ teamId: 'team', client, rows: [row], reload: vi.fn() }),
    { wrapper: ({ children }) => <React.StrictMode>{children}</React.StrictMode> }
  );
  await act(async () => {
    expect(await result.current.change('one', 'restitch', true)).toBe(true);
  });
  expect(patch).toHaveBeenCalledTimes(1);
});

it('keeps the pending-exit guard in its initiating actor scope even before React cleanup', async () => {
  let finish!: (value: CatalogUpdateProfile) => void;
  const patch = vi.fn(
    () =>
      new Promise<CatalogUpdateProfile>(resolve => {
        finish = resolve;
      })
  );
  const { result } = setup(patch);
  let pending!: Promise<boolean>;
  act(() => {
    pending = result.current.change('one', 'restitch', true);
  });
  const ownExit = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ownExit);
  expect(ownExit.defaultPrevented).toBe(true);
  act(() => {
    setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner');
    const replacementExit = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(replacementExit);
    expect(replacementExit.defaultPrevented).toBe(false);
  });
  await act(async () => {
    finish({ ...profile, version: 2, restitch: true });
    await pending;
  });
});

it('says a write that never arrived is not saved, leaves the catalog open and sends the same one again', async () => {
  const patch = vi.fn().mockRejectedValueOnce(new TypeError('offline'));
  const { result } = setup(patch);
  await act(async () => {
    expect(await result.current.change('one', 'restitch', true)).toBe(false);
  });
  expect(result.current.states.one).toMatchObject({
    phase: 'error',
    code: 'NOT_SAVED',
    field: 'restitch',
    intended: true
  });
  expect(result.current.blocked('one')).toBe(false);
  expect(result.current.uncertain('one')).toBe(false);
  patch.mockResolvedValue({ ...profile, restitch: true, version: 2 });
  await act(async () => {
    await result.current.retry('one');
  });
  // The same version: had the first one landed after all, the server would refuse this one.
  expect(patch.mock.calls.map(call => call.slice(2, 4))).toEqual([
    [1, { restitch: true }],
    [1, { restitch: true }]
  ]);
  expect(result.current.states.one?.phase).toBe('saved');
});

it('checks an unknown write by itself when the connection is back, without sending anything', async () => {
  const patch = vi.fn().mockRejectedValue(new TypeError('offline'));
  const { result, client } = setup(patch);
  client.listCatalogUpdateProfiles.mockRejectedValue(new TypeError('offline'));
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  expect(result.current.uncertain('one')).toBe(true);
  client.listCatalogUpdateProfiles.mockResolvedValue([profile]);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() =>
    expect(result.current.states.one).toMatchObject({ phase: 'error', code: 'NOT_SAVED' })
  );
  expect(result.current.blocked('one')).toBe(false);
  expect(patch).toHaveBeenCalledTimes(1);
});

it('a retry after the first write landed late is refused by its version, not written twice', async () => {
  const patch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockRejectedValue(new TeamApiError('STALE_RESULT', false));
  const { result, client } = setup(patch);
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  client.listCatalogUpdateProfiles.mockResolvedValue([{ ...profile, restitch: true, version: 2 }]);
  await act(async () => {
    await result.current.retry('one');
  });
  expect(patch.mock.calls[1]![2]).toBe(1);
  expect(result.current.snapshotFor('one')?.profile).toMatchObject({ restitch: true, version: 2 });
  expect(result.current.blocked('one')).toBe(false);
});

it('keeps only the last of quick presses on one switch', async () => {
  let resolve!: (value: CatalogUpdateProfile) => void;
  const patch = vi.fn(
    () =>
      new Promise<CatalogUpdateProfile>(done => {
        resolve = done;
      })
  );
  const { result } = setup(patch);
  let presses!: Promise<boolean[]>;
  act(() => {
    presses = Promise.all([
      result.current.change('one', 'restitch', true),
      result.current.change('one', 'restitch', false),
      result.current.change('one', 'restitch', true)
    ]);
  });
  await act(async () => {
    resolve({ ...profile, restitch: true, version: 2 });
    expect(await presses).toEqual([true, true, true]);
  });
  // What was asked last is what the first write saved: there is nothing left to send.
  expect(patch).toHaveBeenCalledTimes(1);
  expect(result.current.states.one?.phase).toBe('saved');
});

it('keeps what was waiting behind a failed write, and one retry sends all of it', async () => {
  let refuse!: (reason: unknown) => void;
  const patch = vi.fn().mockImplementationOnce(
    () =>
      new Promise<CatalogUpdateProfile>((_, reject) => {
        refuse = reject;
      })
  );
  const { result } = setup(patch);
  let both!: Promise<boolean[]>;
  act(() => {
    both = Promise.all([
      result.current.change('one', 'restitch', true),
      result.current.change('one', 'refreshTexts', false)
    ]);
  });
  await act(async () => {
    refuse(new TypeError('offline'));
    expect(await both).toEqual([false, false]);
  });
  expect(result.current.states.one).toMatchObject({
    phase: 'error',
    code: 'NOT_SAVED',
    queued: { refreshTexts: false }
  });
  patch
    .mockResolvedValueOnce({ ...profile, restitch: true, version: 2 })
    .mockResolvedValueOnce({ ...profile, restitch: true, refreshTexts: false, version: 3 });
  await act(async () => {
    await result.current.retry('one');
  });
  await waitFor(() => expect(result.current.states.one?.phase).toBe('saved'));
  expect(patch.mock.calls.slice(1).map(call => call.slice(2, 4))).toEqual([
    [1, { restitch: true }],
    [2, { refreshTexts: false }]
  ]);
});

it('undoes everything the server switched off with one press, not only the pressed one', async () => {
  const on = { ...profile, restitch: true };
  // R2, several videos: with the video off the server turns adding products off too.
  const patch = vi
    .fn()
    .mockResolvedValueOnce({ ...on, restitch: false, growProducts: false, version: 2 });
  const client = {
    getCatalogUpdater: vi.fn(),
    listTeamProductCatalogs: vi.fn().mockResolvedValue([row]),
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValue([{ ...on, restitch: false, growProducts: false, version: 2 }]),
    patchCatalogUpdateProfile: patch
  };
  const rows = [{ ...row, profile: on }];
  const { result } = renderHook(() =>
    useCatalogInlineChanges({ teamId: 'team', client, rows, reload: vi.fn() })
  );
  await act(async () => {
    await result.current.change('one', 'restitch', false);
  });
  expect(result.current.undo[0]?.along).toEqual([
    { field: 'growProducts', before: true, after: false }
  ]);
  patch.mockResolvedValueOnce({ ...on, version: 3 });
  await act(async () => {
    await result.current.undoChange(result.current.undo[0]!);
  });
  expect(patch.mock.calls[1]!.slice(2, 4)).toEqual([2, { restitch: true, growProducts: true }]);
  expect(result.current.snapshotFor('one')?.profile).toMatchObject({
    restitch: true,
    growProducts: true
  });
  expect(result.current.undo).toEqual([]);
});

it('sends what an earlier failure left together with the next change', async () => {
  let refuse!: (reason: unknown) => void;
  const patch = vi.fn().mockImplementationOnce(
    () =>
      new Promise<CatalogUpdateProfile>((_, reject) => {
        refuse = reject;
      })
  );
  const { result } = setup(patch);
  let both!: Promise<boolean[]>;
  act(() => {
    both = Promise.all([
      result.current.change('one', 'restitch', true),
      result.current.change('one', 'refreshTexts', false)
    ]);
  });
  await act(async () => {
    refuse(new TypeError('offline'));
    expect(await both).toEqual([false, false]);
  });
  const first = { ...profile, restitch: true, version: 2 };
  const second = { ...first, refreshTexts: false, version: 3 };
  patch
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce({ ...second, growProducts: false, version: 4 });
  await act(async () => {
    expect(await result.current.change('one', 'growProducts', false)).toBe(true);
  });
  expect(patch.mock.calls.slice(1).map(call => call.slice(2, 4))).toEqual([
    [1, { restitch: true }],
    [2, { refreshTexts: false }],
    [3, { growProducts: false }]
  ]);
  expect(result.current.states.one?.phase).toBe('saved');
});

it('does not repeat a refused change by itself, but shows it again after the next one is saved', async () => {
  const patch = vi
    .fn()
    .mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false))
    .mockResolvedValueOnce({ ...profile, refreshTexts: false, version: 2 });
  const { result } = setup(patch);
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  await act(async () => {
    expect(await result.current.change('one', 'refreshTexts', false)).toBe(true);
  });
  expect(patch.mock.calls.map(call => call[3])).toEqual([
    { restitch: true },
    { refreshTexts: false }
  ]);
  expect(result.current.states.one).toMatchObject({
    phase: 'error',
    field: 'restitch',
    code: 'PERMISSION_DENIED'
  });
});

it('shows every refusal of one catalog in turn, not only the last', async () => {
  const patch = vi
    .fn()
    .mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false))
    .mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false))
    .mockResolvedValueOnce({ ...profile, growProducts: false, version: 2 })
    .mockResolvedValueOnce({ ...profile, growProducts: false, refreshTexts: false, version: 3 });
  const { result } = setup(patch);
  await act(async () => void (await result.current.change('one', 'restitch', true)));
  await act(async () => void (await result.current.change('one', 'refreshTexts', false)));
  await act(async () => void (await result.current.change('one', 'growProducts', false)));
  expect(result.current.states.one).toMatchObject({ phase: 'error', field: 'refreshTexts' });
  // Answered by asking for it again: the older one is still there to be read.
  await act(async () => void (await result.current.change('one', 'refreshTexts', false)));
  expect(result.current.states.one).toMatchObject({ phase: 'error', field: 'restitch' });
  expect(patch).toHaveBeenCalledTimes(4);
});

it('can still undo the first of two changes of one catalog', async () => {
  const first = { ...profile, restitch: true, version: 2 };
  const second = { ...first, refreshTexts: false, version: 3 };
  const patch = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const { result, client } = setup(patch);
  await act(async () => {
    await result.current.change('one', 'restitch', true);
  });
  await act(async () => {
    await result.current.change('one', 'refreshTexts', false);
  });
  expect(result.current.undo.map(entry => entry.version)).toEqual([3, 3]);
  client.listCatalogUpdateProfiles.mockResolvedValue([second]);
  patch.mockResolvedValueOnce({ ...second, restitch: false, version: 4 });
  await act(async () => {
    expect(await result.current.undoChange(result.current.undo[0]!)).toBe(true);
  });
  expect(patch.mock.calls[2]!.slice(2, 4)).toEqual([3, { restitch: false }]);
  expect(result.current.undo).toMatchObject([{ field: 'refreshTexts', version: 4 }]);
});
