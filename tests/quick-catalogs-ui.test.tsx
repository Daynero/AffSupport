// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';

/*
 * 079 quick catalogs: a remembered attempt the server never received must not wait for ever,
 * a refused submit goes back to the form, and a refused cancel is not retried every 2 s.
 */

const api = vi.hoisted(() => ({ submit: vi.fn(), cancel: vi.fn(), read: vi.fn() }));
vi.mock('../apps/web/src/api/quick-catalogs', () => ({ quickCatalogApi: api }));
const names = vi.hoisted(() => ({ nameTemplates: vi.fn() }));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return { ...actual, launchApi: { ...actual.launchApi, nameTemplates: names.nameTemplates } };
});
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: ({ onChange }: { onChange: (patch: object) => void }) => (
    <button
      type="button"
      onClick={() =>
        onChange({ materialId: 'c0790000-0000-4000-8000-0000000000aa', creativeAlias: 'A' })
      }
    >
      pick creative
    </button>
  )
}));

const { QuickCatalogs, useQuickCatalogCancellation } =
  await import('../apps/web/src/team/launches/QuickCatalogs');

const TEAM = 'c0790000-0000-4000-8000-000000000001';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
const KEY = 'c0790000-0000-4000-8000-000000000003';
const storageKey = `soty.quick-catalogs.${TEAM}.${ACTOR}`;

const renderCatalogs = () =>
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={vi.fn()}
    />
  );

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  api.submit.mockReset();
  api.cancel.mockReset();
  api.read.mockReset();
  names.nameTemplates.mockReset();
  names.nameTemplates.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('offers to start over when the server has nothing under the remembered key', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
});

it('returns a refused submit to the form instead of a pending that never ends', async () => {
  api.submit.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Generate 1 catalog' })).toBeTruthy();
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect((screen.getByRole('textbox', { name: 'Tracking link 1' }) as HTMLInputElement).value).toBe(
    'https://example.invalid/offer'
  );
});

it('names each row the way the server will, and counts what it will make', async () => {
  names.nameTemplates.mockResolvedValue({
    version: '1',
    campaign: null,
    catalog: [
      { kind: 'field', field: 'creative' },
      { kind: 'text', text: '_n' },
      { kind: 'field', field: 'ordinal' }
    ]
  });
  renderCatalogs();
  expect(screen.getByText('Catalog 1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_n1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(screen.getByText('Catalog 2')).toBeTruthy();
  expect(screen.getByText('A_n2')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Generate 2 catalogs' })).toBeTruthy();
});

it('without a space template the row shows the standing catalog name', async () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
});

it('says on the row what a started row still lacks, and skips empty rows', async () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 catalog' }));
  expect(screen.getByRole('alert').textContent).toBe('Add a creative');
  expect(api.submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'pick creative' })[0]!);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows each row in place: ready with its link, the rest still working, and copies all links', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: 'c0790000-0000-4000-8000-0000000000c1',
        state: 'ready',
        name: 'A_v1_catalog',
        url: 'https://catalog.example.invalid/a.xlsx',
        errorCode: null
      },
      { ordinal: 2, catalogId: null, state: 'running', name: null, url: null, errorCode: null }
    ]
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  renderCatalogs();
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
  expect(screen.getByText('Catalog 2')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy all links' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith('A_v1_catalog — https://catalog.example.invalid/a.xlsx')
  );
});

function Cancellation() {
  useQuickCatalogCancellation(TEAM, ACTOR);
  return null;
}

it('drops a cancel fence the server refuses for good, keeps one that may still succeed', async () => {
  vi.useFakeTimers();
  const prefix = `soty.quick-catalog-cancel.${TEAM}.${ACTOR}.`;
  localStorage.setItem(prefix + 'refused', '1');
  localStorage.setItem(prefix + 'offline', '1');
  api.cancel.mockImplementation(async (_team: string, _actor: string, key: string) => {
    throw new TeamApiError(
      key === 'refused' ? 'PERMISSION_DENIED' : 'TEAM_TRANSPORT_UNAVAILABLE',
      key !== 'refused'
    );
  });
  render(<Cancellation />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4100);
  });
  expect(localStorage.getItem(prefix + 'refused')).toBeNull();
  expect(localStorage.getItem(prefix + 'offline')).toBe('1');
  const refusedCalls = api.cancel.mock.calls.filter(call => call[2] === 'refused').length;
  expect(refusedCalls).toBe(1);
});
