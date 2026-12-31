// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TrashView, type TrashViewClient } from '../apps/web/src/team/catalog/TrashView';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import {
  publishSpaceStorageSignal,
  subscribeSpaceStorageSignals
} from '../apps/web/src/team/storage/spaceSignals';
import { translate } from '../apps/web/src/i18n';

/**
 * The trash shows what the server has: erasing a video erases its catalogs that lie there as rows of
 * their own, and those rows used to stay on screen until the page was loaded again.
 */
const R2 = '91000000-0000-4000-8000-0000000000a1';
const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);
const idOf = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Lying {
  id: string;
  name: string;
  /** The video this catalog belongs to. */
  of?: string;
  held?: boolean;
}

/** A space's trash as the server keeps it: the newest first, by pages, erased with companions. */
function server(lying: Lying[]) {
  let rows = lying;
  const reach = (ids: readonly string[]) =>
    rows.filter(row => ids.includes(row.id) || (row.of && ids.includes(row.of)));
  const erase = (chosen: Lying[]) => {
    const gone = chosen.filter(row => !row.held);
    rows = rows.filter(row => !gone.includes(row));
    return { deleted: gone.length, held: chosen.length - gone.length, remaining: 0 };
  };
  const api = {
    listTrashedMaterials: vi.fn(
      async ({ limit = 50, beforeId }: { limit?: number; beforeId?: string | null }) => {
        const from = beforeId ? lying.findIndex(row => row.id === beforeId) + 1 : 0;
        return lying
          .slice(from)
          .filter(row => rows.includes(row))
          .slice(0, limit)
          .map(row => ({
            id: row.id,
            name: row.name,
            kind: 'file' as const,
            trashedAt: new Date(Date.UTC(2026, 11, 30) - lying.indexOf(row) * 1_000).toISOString(),
            deleteAfter: null,
            parentPathHint: null
          }));
      }
    ),
    // A catalog brings its video back, a video its catalogs.
    restoreMaterial: vi.fn(async ({ materialId }: { materialId: string }) => {
      const row = rows.find(one => one.id === materialId)!;
      rows = rows.filter(one => one !== row && one.id !== row.of && one.of !== row.id);
      return { operationId: 'op', state: 'succeeded', materialId, reused: false };
    }),
    emptyTrash: vi.fn(async (_team: string, ids?: readonly string[], told?: readonly string[]) => {
      if (!ids) return erase(rows);
      const chosen = reach(ids);
      const untold = chosen.filter(row => !ids.includes(row.id) && !told?.includes(row.id)).length;
      return untold ? { deleted: 0, held: 0, remaining: 0, untoldCatalogs: untold } : erase(chosen);
    })
  };
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockImplementation(async (_team, ids) => ({
    leaving: [],
    standing: [],
    waiting: (ids ? reach(ids) : rows).filter(row => row.of).map(({ id, name }) => ({ id, name }))
  }));
  return { api, drop: (id: string) => (rows = rows.filter(row => row.id !== id)) };
}

const video = (n: number, more: Partial<Lying> = {}) => ({
  id: idOf(n),
  name: `v${n}.mp4`,
  ...more
});
const catalog = (n: number, of: number) => ({ id: idOf(n), name: `c${n}`, of: idOf(of) });

async function open(api: TrashViewClient, first: string) {
  render(
    <ToastProvider>
      <TrashView teamId={R2} client={api} />
    </ToastProvider>
  );
  await screen.findByText(first);
}
const names = () =>
  [...document.querySelectorAll('.team-trash-row-name-text')].map(node => node.textContent);
const choose = (name: string) =>
  userEvent.click(screen.getByRole('checkbox', { name: t('teamExplorerSelectNamed', { name }) }));
const confirm = async (label: string) =>
  userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: label }));
const forever = async () => {
  const bar = await screen.findByRole('toolbar', { name: t('teamExplorerSelectionRegion') });
  await userEvent.click(within(bar).getByRole('button', { name: t('spaceStorageDeleteForever') }));
  await confirm(t('spaceStorageDeleteForever'));
};

beforeEach(() => {
  rememberSpaceBackend(R2, 'r2');
  setPrivateCacheScope('91000000-0000-4000-8000-0000000000a9', 'trash-owner');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  setPrivateCacheScope(null, 'trash-ended');
});

describe('the trash after an act', () => {
  it('lets go of the catalog erased with its video, and says the space use changed', async () => {
    const { api } = server([video(1), catalog(2, 1), video(3)]);
    const told: string[] = [];
    const stop = subscribeSpaceStorageSignals(R2, signal => told.push(signal.kind));
    await open(api, 'v1.mp4');
    await choose('v1.mp4');
    await forever();
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
    expect(told).toContain('usage');
    stop();
  });

  it('drops those rows at once, before the list is read again', async () => {
    const { api } = server([video(1), catalog(2, 1), video(3)]);
    await open(api, 'v1.mp4');
    api.listTrashedMaterials.mockImplementation(() => new Promise(() => undefined));
    await choose('v1.mp4');
    await forever();
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
  });

  it('lets go of the catalogs of several videos', async () => {
    const { api } = server([video(1), catalog(2, 1), video(3), catalog(4, 3), video(5)]);
    await open(api, 'v1.mp4');
    await choose('v1.mp4');
    await choose('v3.mp4');
    await forever();
    await waitFor(() => expect(names()).toEqual(['v5.mp4']));
  });

  it('keeps the row the server did not erase', async () => {
    const { api } = server([video(1, { held: true }), catalog(2, 1), video(3)]);
    await open(api, 'v1.mp4');
    await choose('v1.mp4');
    await forever();
    await waitFor(() => expect(names()).toEqual(['v1.mp4', 'v3.mp4']));
  });

  it('keeps what stayed when the whole trash is emptied', async () => {
    const { api } = server([video(1), catalog(2, 1), video(3, { held: true })]);
    await open(api, 'v1.mp4');
    await userEvent.click(screen.getByRole('button', { name: t('spaceStorageEmptyTrash') }));
    await confirm(t('spaceStorageEmptyTrash'));
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
  });

  it('is empty when everything was erased', async () => {
    const { api } = server([video(1), catalog(2, 1)]);
    await open(api, 'v1.mp4');
    await userEvent.click(screen.getByRole('button', { name: t('spaceStorageEmptyTrash') }));
    await confirm(t('spaceStorageEmptyTrash'));
    expect(await screen.findByText(t('teamTrashEmpty'))).toBeTruthy();
  });

  it('shows what was erased although the answer was lost', async () => {
    const { api } = server([video(1), catalog(2, 1), video(3)]);
    const erase = api.emptyTrash.getMockImplementation()!;
    api.emptyTrash.mockImplementation(async (...asked) => {
      await erase(...asked);
      throw new Error('timeout');
    });
    await open(api, 'v1.mp4');
    await choose('v1.mp4');
    await forever();
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
  });

  it('lets go of the video that came back with its catalog', async () => {
    const { api } = server([catalog(2, 1), video(1), video(3)]);
    await open(api, 'c2');
    await choose('c2');
    const bar = await screen.findByRole('toolbar', { name: t('teamExplorerSelectionRegion') });
    await userEvent.click(within(bar).getByRole('button', { name: t('teamFileRestore') }));
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
  });

  it('keeps the pages already opened', async () => {
    const { api } = server([
      ...Array.from({ length: 70 }, (_, at) => video(at + 1)),
      catalog(100, 60),
      ...Array.from({ length: 60 }, (_, at) => video(at + 200))
    ]);
    await open(api, 'v1.mp4');
    expect(names()).toHaveLength(50);
    await userEvent.click(screen.getByRole('button', { name: t('teamTrashLoadMore') }));
    await waitFor(() => expect(names()).toHaveLength(100));
    // The next page alone was read, not everything before it.
    expect(api.listTrashedMaterials).toHaveBeenCalledTimes(2);
    await choose('v60.mp4');
    await forever();
    await waitFor(() => expect(names()).not.toContain('v60.mp4'));
    await waitFor(() => expect(names()).toHaveLength(100));
    expect(names()).not.toContain('c100');
    expect(names()[0]).toBe('v1.mp4');
  }, 20_000);

  it('follows what another window erased', async () => {
    const { api, drop } = server([video(1), video(3)]);
    await open(api, 'v1.mp4');
    drop(idOf(1));
    act(() =>
      publishSpaceStorageSignal({ teamId: R2, kind: 'content', folderId: null, revision: null })
    );
    await waitFor(() => expect(names()).toEqual(['v3.mp4']));
  });
});
