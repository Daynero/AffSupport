// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TrashView, type TrashViewClient } from '../apps/web/src/team/catalog/TrashView';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { TRASH_DAYS, trashLeft, trashRange } from '../apps/web/src/team/explorer/trashRows';
import { translate } from '../apps/web/src/i18n';

const team = vi.hoisted(() => ({ rights: null as string[] | null }));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useOptionalTeam: () => team.rights && { can: (right: string) => team.rights!.includes(right) }
}));

/**
 * 090, FR-040: the trash says where a file was, when it was deleted and how long it has left,
 * and several rows can be restored or deleted for good at once.
 */
const R2 = '90000000-0000-4000-8000-0000000000a1';
const DRIVE = '90000000-0000-4000-8000-0000000000a2';
const DAY = 24 * 60 * 60 * 1000;
const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

function row(n: number, ageDays: number, parent: string | null = 'Videos') {
  return {
    id: `90000000-0000-4000-8000-0000000000b${n}`,
    name: `clip-${n}.mp4`,
    kind: 'file' as const,
    trashedAt: new Date(Date.now() - ageDays * DAY).toISOString(),
    deleteAfter: null as string | null,
    parentPathHint: parent
  };
}

function client(rows = [row(1, 0), row(2, 1), row(3, TRASH_DAYS - 0.5)]): TrashViewClient & {
  restoreMaterial: ReturnType<typeof vi.fn>;
  emptyTrash: ReturnType<typeof vi.fn>;
} {
  const gone = new Set<string>();
  return {
    // The list is read again after every act: it answers what is there by then.
    listTrashedMaterials: vi.fn(async () => rows.filter(one => !gone.has(one.id))),
    restoreMaterial: vi.fn(async (input: { materialId: string }) => {
      gone.add(input.materialId);
      return {
        operationId: `op-${input.materialId}`,
        state: 'succeeded',
        materialId: input.materialId,
        reused: false
      };
    }),
    emptyTrash: vi.fn(async (_team: string, ids?: readonly string[]) => {
      for (const id of ids ?? rows.map(one => one.id)) gone.add(id);
      return { deleted: 2 };
    })
  };
}

function open(api: TrashViewClient, teamId = R2) {
  render(
    <ToastProvider>
      <TrashView teamId={teamId} client={api} />
    </ToastProvider>
  );
}

const choose = (name: string) =>
  userEvent.click(screen.getByRole('checkbox', { name: t('teamExplorerSelectNamed', { name }) }));

beforeEach(() => {
  team.rights = null;
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
  rememberSpaceBackend(R2, 'r2');
  rememberSpaceBackend(DRIVE, 'drive');
  setPrivateCacheScope('90000000-0000-4000-8000-0000000000a9', 'trash-owner');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  setPrivateCacheScope(null, 'trash-ended');
});

describe('the time a deleted file has left', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const HOUR = DAY / 24;
  const at = (ms: number) => new Date(now + ms).toISOString();
  /** A row of a server that says the date: it goes in `ms`. */
  const until = (ms: number) => trashLeft({ trashedAt: at(0), deleteAfter: at(ms) }, 'en', now);
  /** A row of an older server: thrown away `days` ago, seven days of term. */
  const old = (days: number) =>
    trashLeft({ trashedAt: at(-days * DAY), deleteAfter: null }, 'en', now);

  it('counts whole days above one day, then hours, both up', () => {
    expect(until(7 * DAY)).toEqual({ key: 'teamTrashDaysMany', count: 7, soon: false });
    expect(until(DAY + HOUR)).toMatchObject({ count: 2, soon: false });
    expect(until(DAY)).toEqual({ key: 'teamTrashHours', count: 24, soon: false });
    // This computer's clock is a minute behind the server's.
    expect(until(DAY + 60_000)).toMatchObject({ key: 'teamTrashHours', count: 24 });
    expect(until(7 * DAY + 60_000)).toMatchObject({ count: 7 });
    expect(until(3 * HOUR + 1)).toMatchObject({ count: 4, soon: false });
    expect(until(3 * HOUR)).toEqual({ key: 'teamTrashHours', count: 3, soon: true });
    expect(until(HOUR)).toMatchObject({ key: 'teamTrashHours', count: 1 });
    expect(until(HOUR - 1)).toMatchObject({ key: 'teamTrashUnderHour', soon: true });
    expect(until(-DAY)).toMatchObject({ key: 'teamTrashUnderHour', soon: true });
  });

  it('keeps the seven days for a server that says no date', () => {
    expect(old(0)).toMatchObject({ count: TRASH_DAYS });
    expect(old(6.5)).toEqual({ key: 'teamTrashHours', count: 12, soon: false });
  });

  it('says the days in Ukrainian in all three forms', () => {
    const words = (days: number) => {
      const left = trashLeft({ trashedAt: at(0), deleteAfter: at(days * DAY) }, 'uk', now);
      return translate('uk', left.key, { count: left.count });
    };
    expect(words(21)).toBe('21 день');
    expect(words(2)).toBe('2 дні');
    expect(words(7)).toBe('7 днів');
    expect(words(11)).toBe('11 днів');
  });

  it('takes the run between the anchor and the pressed row, either way round', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(trashRange(ids, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(trashRange(ids, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(trashRange(ids, null, 'c')).toEqual(['c']);
  });
});

describe('the trash rows', () => {
  it('say where from, when and how long is left — the last hours as a warning', async () => {
    const soon = (ms: number) => new Date(Date.now() + ms - 60_000).toISOString();
    const hour = DAY / 24;
    open(
      client([
        { ...row(1, 0), deleteAfter: soon(7 * DAY) },
        { ...row(2, 0), deleteAfter: soon(DAY) },
        { ...row(3, 0), deleteAfter: soon(hour / 2) }
      ])
    );
    expect(await screen.findByText('clip-1.mp4')).toBeTruthy();
    expect(screen.getAllByText('Videos').length).toBe(3);
    expect(screen.getByText(t('teamTrashDaysMany', { count: 7 }))).toBeTruthy();
    expect(screen.getByText(t('teamTrashHours', { count: 24 }))).toBeTruthy();
    expect(screen.getByText(t('teamTrashUnderHour'))).toBeTruthy();
    expect(screen.getByText(t('teamTrashNoSpace'))).toBeTruthy();
  });

  it('promise no time and no free trash in a Drive space', async () => {
    open(client(), DRIVE);
    expect(await screen.findByText('clip-1.mp4')).toBeTruthy();
    expect(screen.queryByText(t('teamTrashDaysMany', { count: TRASH_DAYS }))).toBeNull();
    expect(screen.queryByText(t('teamTrashNoSpace'))).toBeNull();
  });
});

describe('several rows in the trash', () => {
  it('are restored one after another, with one sentence saying how many', async () => {
    const api = client();
    open(api);
    await screen.findByText('clip-1.mp4');
    await choose('clip-1.mp4');
    await choose('clip-2.mp4');
    const bar = await screen.findByRole('toolbar', { name: t('teamExplorerSelectionRegion') });
    await userEvent.click(within(bar).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(api.restoreMaterial).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(t('teamTrashRestoredMany', { count: 2 }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('clip-1.mp4')).toBeNull());
    expect(screen.getByText('clip-3.mp4')).toBeTruthy();
  });

  it('say how many came back and how many did not', async () => {
    const api = client();
    const restored = api.restoreMaterial.getMockImplementation()!;
    api.restoreMaterial.mockImplementation(async (input: { materialId: string }) => ({
      ...(input.materialId.endsWith('2') ? {} : await restored(input)),
      operationId: `op-${input.materialId}`,
      state: input.materialId.endsWith('2') ? 'failed' : 'succeeded',
      materialId: input.materialId,
      reused: false
    }));
    open(api);
    await screen.findByText('clip-1.mp4');
    await choose('clip-1.mp4');
    await choose('clip-2.mp4');
    await userEvent.click(
      within(
        await screen.findByRole('toolbar', { name: t('teamExplorerSelectionRegion') })
      ).getByRole('button', { name: 'Restore' })
    );
    expect(
      await screen.findByText(t('teamTrashRestoredPartial', { done: 1, failed: 1 }))
    ).toBeTruthy();
    // The one that did not come back is still there, and still chosen.
    expect(screen.getByText('clip-2.mp4')).toBeTruthy();
    expect(screen.queryByText('clip-1.mp4')).toBeNull();
  });

  it('are deleted for good only after a question whose focus is on Cancel', async () => {
    const api = client();
    open(api);
    await screen.findByText('clip-1.mp4');
    await choose('clip-1.mp4');
    await choose('clip-2.mp4');
    await userEvent.click(
      within(
        await screen.findByRole('toolbar', { name: t('teamExplorerSelectionRegion') })
      ).getByRole('button', { name: 'Delete forever' })
    );
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(t('teamTrashDeleteForeverManyTitle', { count: 2 }))
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    );
    expect(api.emptyTrash).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete forever' }));
    await waitFor(() =>
      expect(api.emptyTrash).toHaveBeenCalledWith(
        R2,
        ['90000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000b2'],
        ['90000000-0000-4000-8000-0000000000b1', '90000000-0000-4000-8000-0000000000b2']
      )
    );
    expect(await screen.findByText(t('teamTrashDeletedMany', { count: 2 }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('clip-2.mp4')).toBeNull());
  });

  it('offer the same two acts on a right-click, headed by the count', async () => {
    const api = client();
    open(api);
    await screen.findByText('clip-1.mp4');
    await choose('clip-1.mp4');
    await choose('clip-2.mp4');
    const target = screen.getByText('clip-2.mp4').closest<HTMLElement>('[data-material-id]')!;
    fireEvent.contextMenu(target);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Restore (2)' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Delete forever (2)' })).toBeTruthy();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Restore (2)' }));
    await waitFor(() => expect(api.restoreMaterial).toHaveBeenCalledTimes(2));
  });
});

describe('the trash of a person', () => {
  it('without the right to delete is only read: the server would refuse the rest', async () => {
    team.rights = ['view'];
    const api = client();
    open(api);
    const name = await screen.findByText('clip-1.mp4');
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
    expect(screen.queryByRole('button', { name: t('spaceStorageEmptyTrash') })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const line = name.closest<HTMLElement>('[data-material-id]')!;
    expect(within(line).queryAllByRole('button')).toEqual([]);
    fireEvent.click(line);
    expect(screen.queryByRole('toolbar', { name: t('teamExplorerSelectionRegion') })).toBeNull();
    fireEvent.contextMenu(line);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('with that right has all of it', async () => {
    team.rights = ['view', 'delete'];
    open(client());
    await screen.findByText('clip-1.mp4');
    expect(screen.getAllByRole('button', { name: 'Restore' })).toHaveLength(3);
    expect(screen.getByRole('button', { name: t('spaceStorageEmptyTrash') })).toBeTruthy();
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThanOrEqual(3);
  });
});
