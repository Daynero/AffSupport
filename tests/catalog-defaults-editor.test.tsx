// @vitest-environment jsdom
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CatalogDefaultsEditor,
  type CatalogDefaultsClient
} from '../apps/web/src/team/catalog-updater/CatalogDefaultsEditor';

const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));

const permissions = vi.hoisted(() => ({ editable: true }));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({ can: () => permissions.editable }),
  useOptionalTeam: () => null,
  useLegacyCatalogImageSettings: () => true
}));
beforeEach(() => {
  setPrivateCacheScope('47000000-0000-4000-8000-000000000001', 'owner');
  localStorage.setItem('language', 'en');
  permissions.editable = true;
  track.mockClear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function client() {
  const values = {
    Restitch: false,
    RandomLinkVariation: true,
    RefreshImages: true,
    RefreshTexts: true,
    Grow: false
  };
  const api = {} as CatalogDefaultsClient;
  for (const suffix of Object.keys(values) as Array<keyof typeof values>) {
    Object.assign(api, {
      [`getCatalogUpdater${suffix === 'Restitch' ? 'RestitchDefault' : suffix}`]: vi.fn(
        async () => values[suffix]
      ),
      [`setCatalogUpdater${suffix}`]: vi.fn(async (_team: string, value: boolean) => {
        values[suffix] = value;
        return value;
      })
    });
  }
  return api;
}

describe('catalog defaults explicit save', () => {
  it('shows active rule names while folded and completes the committed read result', async () => {
    const { unmount } = render(<CatalogDefaultsEditor teamId="space" client={client()} />);
    await waitFor(() =>
      expect(track.mock.calls.some(([event]) => event === 'operation_completed')).toBe(true)
    );
    const trigger = screen.getByRole('button', { name: /Updates for new catalogs/ });
    expect(trigger.textContent).toContain('Change images');
    expect(trigger.textContent).toContain('Change names, descriptions and prices');
    expect(trigger.textContent).not.toContain('Prepare a new video copy');
    expect(track.mock.calls.at(-1)?.[1]).toMatchObject({ action_identifier: 'result_visible' });
    expect(screen.queryByText('Defaults saved')).toBeNull();
    unmount();
    expect(track.mock.calls.some(([event]) => event === 'operation_cancelled')).toBe(false);
  });

  it('keeps edits local until Save and Cancel restores persisted defaults', async () => {
    const api = client();
    const user = userEvent.setup();
    render(<CatalogDefaultsEditor teamId="space" client={api} open />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Change images' });
    await user.click(checkbox);
    expect(api.setCatalogUpdaterRefreshImages).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((checkbox as HTMLInputElement).checked).toBe(true);
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(api.setCatalogUpdaterRefreshImages).toHaveBeenCalledWith(
        'space',
        false,
        expect.objectContaining({ expectedActorId: '47000000-0000-4000-8000-000000000001' })
      )
    );
    expect(api.setCatalogUpdaterRestitch).not.toHaveBeenCalled();
    expect(api.setCatalogUpdaterRefreshTexts).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save settings' }).hasAttribute('disabled')).toBe(
        true
      )
    );
  });

  it('preserves failed fields and retries only those after a partial save', async () => {
    const api = client();
    const original = api.setCatalogUpdaterRefreshTexts!;
    api.setCatalogUpdaterRefreshTexts = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(original);
    const user = userEvent.setup();
    render(<CatalogDefaultsEditor teamId="space" client={api} open />);
    await user.click(await screen.findByRole('checkbox', { name: 'Change images' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Change names, descriptions and prices' })
    );
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByRole('alert');
    expect(screen.getAllByText('Not saved').length).toBeGreaterThan(0);
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.queryByText('Defaults saved')).toBeNull();
    expect(
      (
        screen.getByRole('checkbox', {
          name: 'Change names, descriptions and prices'
        }) as HTMLInputElement
      ).checked
    ).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.setCatalogUpdaterRefreshTexts).toHaveBeenCalledTimes(2));
    expect(api.setCatalogUpdaterRefreshImages).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft and its indicator when folded and reopened', async () => {
    const user = userEvent.setup();
    render(<CatalogDefaultsEditor teamId="space" client={client()} />);
    const trigger = screen.getByRole('button', { name: /Updates for new catalogs/ });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await user.click(trigger);
    await user.click(await screen.findByRole('checkbox', { name: 'Change images' }));
    await user.click(trigger);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Change images' })).toBeNull();
    await user.click(trigger);
    expect(
      (screen.getByRole('checkbox', { name: 'Change images' }) as HTMLInputElement).checked
    ).toBe(false);
  });

  it('offers a retry for failed loading and keeps permission-restricted controls read only', async () => {
    permissions.editable = false;
    const api = client();
    api.getCatalogUpdaterRestitchDefault = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(false);
    const user = userEvent.setup();
    render(<CatalogDefaultsEditor teamId="space" client={api} open />);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Change images' });
    expect(checkbox.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
  });
});

it('does not read back or publish an old save after the actor changes', async () => {
  const api = client();
  let finish!: (value: boolean) => void;
  api.setCatalogUpdaterRefreshImages = vi.fn(
    () =>
      new Promise<boolean>(resolve => {
        finish = resolve;
      })
  );
  const user = userEvent.setup();
  render(<CatalogDefaultsEditor teamId="space" client={api} open />);
  await user.click(await screen.findByRole('checkbox', { name: 'Change images' }));
  await user.click(screen.getByRole('button', { name: 'Save settings' }));
  expect(api.setCatalogUpdaterRefreshImages).toHaveBeenCalledTimes(1);
  await act(async () => {
    setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner');
  });
  await screen.findByRole('checkbox', { name: 'Change images' });
  const reads = vi.mocked(api.getCatalogUpdaterRefreshImages!).mock.calls.length;
  await act(async () => {
    finish(false);
  });
  expect(api.getCatalogUpdaterRefreshImages).toHaveBeenCalledTimes(reads);
  expect(screen.queryByText('Defaults saved')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not keep the previous actor exit warning before its effect cleanup', async () => {
  const user = userEvent.setup();
  render(<CatalogDefaultsEditor teamId="space" client={client()} open />);
  await user.click(await screen.findByRole('checkbox', { name: 'Change images' }));
  const own = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(own);
  expect(own.defaultPrevented).toBe(true);
  act(() => {
    setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner');
    const other = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });
});

it('asks how many products only while new catalogs grow, and saves the number with the tick', async () => {
  const api = client();
  let count: number | null = null;
  api.getCatalogUpdaterGrowCount = vi.fn(async () => count);
  api.setCatalogUpdaterGrowCount = vi.fn(async (_team: string, value: number | null) => {
    count = value;
    return value;
  });
  const user = userEvent.setup();
  render(<CatalogDefaultsEditor teamId="space" client={api} open />);
  // With the question below it, the tick is named without «1–5».
  const grow = await screen.findByRole('checkbox', { name: 'Add new products' });
  // Off: there is nothing to count.
  expect(screen.queryByRole('radio', { name: 'My number' })).toBeNull();
  await user.click(grow);
  await user.click(screen.getByRole('radio', { name: 'My number' }));
  const field = screen.getByRole('textbox', { name: 'Number of products' });
  await user.clear(field);
  // An empty number cannot be saved, even though the tick itself changed.
  expect(screen.getByRole('button', { name: 'Save settings' })).toHaveProperty('disabled', true);
  await user.type(field, '8');
  await user.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => expect(api.setCatalogUpdaterGrowCount).toHaveBeenCalled());
  expect(vi.mocked(api.setCatalogUpdaterGrowCount!).mock.calls[0]!.slice(0, 2)).toEqual([
    'space',
    8
  ]);
  expect(vi.mocked(api.setCatalogUpdaterGrow!).mock.calls[0]!.slice(0, 2)).toEqual(['space', true]);
  await screen.findByText('Defaults saved');
});
