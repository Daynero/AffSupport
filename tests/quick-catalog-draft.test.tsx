// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { TeamApiError } from '../apps/web/src/api/team';

/*
 * The quick launch's table is work: closing the window, a reload or a batch that never got
 * through must not take it away (fable-audit, launches №11, catalogs C2, C6, C8).
 */
const api = vi.hoisted(() => ({
  submit: vi.fn(),
  cancel: vi.fn(),
  read: vi.fn(),
  cancelRow: vi.fn(),
  retryRow: vi.fn(),
  list: vi.fn()
}));
vi.mock('../apps/web/src/api/quick-catalogs', () => ({ quickCatalogApi: api }));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    launchApi: { ...actual.launchApi, nameTemplates: vi.fn(async () => null) }
  };
});
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: ({
    config,
    onChange
  }: {
    config: { materialId?: string };
    onChange: (patch: object) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange({ materialId: 'c0790000-0000-4000-8000-0000000000aa', creativeAlias: 'A' })
      }
    >
      {config.materialId ? `has ${config.materialId.slice(-2)}` : 'pick creative'}
    </button>
  )
}));
const USER = 'c0790000-0000-4000-8000-000000000009';
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>();
  return { ...actual, useOptionalAuth: () => ({ user: { id: USER } }) };
});

const { QuickCatalogs, pastedLinks } = await import('../apps/web/src/team/launches/QuickCatalogs');
const { readQuickCatalogDraft, settleSentDraft, writeQuickCatalogDraft } =
  await import('../apps/web/src/team/launches/quickCatalogDraft');

const TEAM = 'c0790000-0000-4000-8000-000000000001';
const R2_TEAM = 'c0790000-0000-4000-8000-000000000057';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
const OTHER = 'c0790000-0000-4000-8000-000000000003';
const storageKey = `soty.quick-catalogs.${TEAM}.${ACTOR}`;
const seed = {
  mode: 'quick' as const,
  kind: 'video' as const,
  materials: [{ id: 'c0790000-0000-4000-8000-0000000000bb', name: 'B.mp4' }]
};
const open = (props: object = {}) =>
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
const link = (row: number) =>
  screen.getByRole<HTMLInputElement>('textbox', { name: `Tracking link ${row}` });
const links = () =>
  screen
    .queryAllByRole<HTMLInputElement>('textbox', { name: /^Tracking link/u })
    .map(input => input.value);
const paste = (text: string) =>
  fireEvent.paste(link(1), { clipboardData: { getData: () => text } });
const receipt = (key: string) => ({
  id: OTHER,
  attemptKey: key,
  canceled: false,
  rows: [
    {
      ordinal: 1,
      catalogId: null,
      state: 'pending' as const,
      name: null,
      url: null,
      errorCode: null
    }
  ]
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  for (const mock of Object.values(api)) mock.mockReset();
  api.read.mockResolvedValue(null);
  api.cancel.mockResolvedValue(null);
  rememberSpaceBackend(R2_TEAM, 'r2');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the table of the quick launch', () => {
  it('comes back after the window was closed, the last keystroke included', () => {
    const { unmount } = open();
    paste('https://one.example https://two.example');
    fireEvent.click(screen.getAllByRole('button', { name: 'pick creative' })[0]!);
    fireEvent.change(link(2), { target: { value: 'https://two.example/last' } });
    unmount();
    open();
    expect(links()).toEqual(['https://one.example', 'https://two.example/last']);
    expect(screen.getByRole('button', { name: 'has aa' })).toBeTruthy();
  });

  it('is written before a reload, which unmounts nothing', () => {
    open();
    fireEvent.change(link(1), { target: { value: 'https://one.example' } });
    window.dispatchEvent(new Event('pagehide'));
    expect(readQuickCatalogDraft(TEAM, ACTOR).rows).toHaveLength(1);
  });

  it('waits beside a form opened for files from Explorer, and joins it on a press', () => {
    const first = open();
    paste('https://one.example https://two.example');
    first.unmount();
    // Only looked at: the earlier table is the form again.
    const looked = open({ seed });
    expect(links()).toEqual(['']);
    expect(screen.getByText('Unfinished rows: 2')).toBeTruthy();
    looked.unmount();
    const second = open({ seed });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    expect(links()).toEqual(['', 'https://one.example', 'https://two.example']);
    second.unmount();
    open();
    expect(links()).toEqual(['', 'https://one.example', 'https://two.example']);
  });

  it('cleared, can be put back, also from the next opening, or let go for good', () => {
    const first = open();
    paste('https://one.example https://two.example');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(links()).toEqual(['']);
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    expect(links()).toEqual(['https://one.example', 'https://two.example']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    first.unmount();
    // Cleared is cleared: the form is not filled with it anew, the rows only wait.
    const second = open();
    expect(links()).toEqual(['']);
    expect(screen.getByText('Unfinished rows: 2')).toBeTruthy();
    const strip = document.querySelector<HTMLElement>('.quick-catalog-parked')!;
    fireEvent.click(within(strip).getByRole('button', { name: 'Remove' }));
    second.unmount();
    expect(readQuickCatalogDraft(TEAM, ACTOR)).toEqual({ rows: [], parked: [], sent: null });
  });

  it('keeps the links past a hundred rows for the next batch', () => {
    open();
    paste(Array.from({ length: 130 }, (_, index) => `https://${index}.example`).join('\n'));
    expect(links()).toHaveLength(100);
    expect(screen.getByText('Unfinished rows: 30')).toBeTruthy();
  });

  it('takes a link without its scheme, as the full window does, and sends it whole', async () => {
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    open();
    fireEvent.change(link(1), { target: { value: 'offer.example/?sub=1' } });
    fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    expect(api.submit.mock.calls[0]![3][0].sourceLink).toBe('https://offer.example/?sub=1');
    // The person's own day, not the UTC one.
    const now = new Date();
    expect(api.submit.mock.calls[0]![5]).toBe(
      [now.getFullYear(), now.getMonth() + 1, now.getDate()]
        .map(part => String(part).padStart(2, '0'))
        .join('-')
    );
    await waitFor(() => expect(readQuickCatalogDraft(TEAM, ACTOR).sent).toBeNull());
    expect(pastedLinks('a.example/1\nb.example')).toEqual([
      'https://a.example/1',
      'https://b.example'
    ]);
    expect(pastedLinks('Offer a.example https://b.example')).toEqual(['https://b.example']);
  });

  it('sends again by itself what did not get through, under the same key', async () => {
    api.submit.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    open();
    fireEvent.change(link(1), { target: { value: 'https://one.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    expect(await screen.findByText('Sending again…')).toBeTruthy();
    expect(readQuickCatalogDraft(TEAM, ACTOR).sent?.rows).toHaveLength(1);
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(2));
    expect(api.submit.mock.calls[1]!.slice(2, 4)).toEqual(api.submit.mock.calls[0]!.slice(2, 4));
    await waitFor(() => expect(readQuickCatalogDraft(TEAM, ACTOR).sent).toBeNull());
    expect(screen.queryByText('Sending again…')).toBeNull();
  });

  it('canceled, keeps the rows not made yet, though the window closes at once', async () => {
    const two = (key: string) => {
      const [first] = receipt(key).rows;
      return {
        ...receipt(key),
        rows: [
          { ...first!, state: 'ready' as const, catalogId: OTHER, name: 'One' },
          { ...first!, ordinal: 2 }
        ]
      };
    };
    api.submit.mockImplementation(async (_team, _actor, key: string) => two(key));
    api.read.mockImplementation(async (_team, key: string) => two(key));
    const Window = () => {
      const [shown, setShown] = React.useState(true);
      return shown ? (
        <QuickCatalogs
          teamId={R2_TEAM}
          actorId={ACTOR}
          defaults={undefined}
          canRename={false}
          onClose={() => setShown(false)}
        />
      ) : null;
    };
    render(<Window />);
    paste('https://one.example https://two.example');
    for (const button of screen.getAllByRole('button', { name: 'pick creative' }))
      fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
    await waitFor(() => expect(readQuickCatalogDraft(R2_TEAM, ACTOR).sent).toBeNull());
    // Under way it is no draft: the form opened again would make the same catalogs twice.
    expect(readQuickCatalogDraft(R2_TEAM, ACTOR).rows).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel(?: all.*)?$/u }));
    expect(links()).toEqual([]);
    expect(readQuickCatalogDraft(R2_TEAM, ACTOR).rows.map(row => row.sourceLink)).toEqual([
      'https://two.example'
    ]);
  });

  it('a batch the server never got gives its table back after a reload', async () => {
    writeQuickCatalogDraft(TEAM, ACTOR, {
      rows: [],
      parked: [],
      sent: {
        key: OTHER,
        rows: [{ sourceLink: 'https://one.example', kind: 'video', creatives: [] }]
      }
    });
    localStorage.setItem(storageKey, OTHER);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the table' }));
    expect(links()).toEqual(['https://one.example']);
  });
});

describe('the kept draft', () => {
  const row = { sourceLink: 'https://one.example', kind: null, creatives: [] };

  it('is per person, forgets what the server has, and never breaks on a spoilt note', () => {
    writeQuickCatalogDraft(TEAM, ACTOR, {
      rows: [row],
      parked: [],
      sent: { key: 'k', rows: [row] }
    });
    expect(readQuickCatalogDraft(TEAM, OTHER).rows).toEqual([]);
    settleSentDraft(TEAM, ACTOR, 'other');
    expect(readQuickCatalogDraft(TEAM, ACTOR).sent?.key).toBe('k');
    settleSentDraft(TEAM, ACTOR, 'k');
    expect(readQuickCatalogDraft(TEAM, ACTOR)).toEqual({ rows: [row], parked: [], sent: null });
    localStorage.setItem(`soty.quick-catalog-draft.${TEAM}.${ACTOR}`, '{"version":1,"at":');
    expect(readQuickCatalogDraft(TEAM, ACTOR)).toEqual({ rows: [], parked: [], sent: null });
  });
});
