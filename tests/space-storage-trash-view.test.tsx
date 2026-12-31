// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TrashView, type TrashViewClient } from '../apps/web/src/team/catalog/TrashView';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { translate } from '../apps/web/src/i18n';

/**
 * 057 beta acceptance 2026-11-28: the trash of an R2 space said «These files are in the Google
 * Drive trash, Drive decides…» and offered no way to empty it. It is Soty's own 30-day trash
 * (FR-048), and «Empty trash» frees the space at once where the trash is shown.
 */
const R2 = '57000000-0000-4000-8000-0000000000a1';
const DRIVE = '57000000-0000-4000-8000-0000000000a2';

beforeEach(() => {
  setPrivateCacheScope('57000000-0000-4000-8000-0000000000a9', 'trash-owner');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPrivateCacheScope(null, 'trash-ended');
});

function client(): TrashViewClient & { emptyTrash: ReturnType<typeof vi.fn> } {
  return {
    listTrashedMaterials: vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: '57000000-0000-4000-8000-0000000000b1',
          name: 'old.mp4',
          kind: 'file' as const,
          trashedAt: '2026-11-20T10:00:00.000Z',
          deleteAfter: null,
          parentPathHint: 'Root'
        }
      ])
      .mockResolvedValue([]),
    restoreMaterial: vi.fn(),
    emptyTrash: vi.fn().mockResolvedValue({ deleted: 1 })
  };
}

describe('the trash of a space on Soty storage', () => {
  it('never mentions Drive, says how long it stays in a column, and empties it after a confirmation', async () => {
    rememberSpaceBackend(R2, 'r2');
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    expect(screen.queryByText(/Google Drive/)).toBeNull();
    // The «Left» column says how long it stays; no paragraph repeats it under the heading.
    expect(screen.getByText(translate('en', 'teamTrashColumnLeft'))).toBeTruthy();
    expect(screen.getByText(translate('en', 'teamTrashUnderHour'))).toBeTruthy();
    expect(screen.getByText(translate('en', 'teamTrashNoSpace'))).toBeTruthy();
    expect(screen.queryByText(/7 days/)).toBeNull();
    expect(screen.queryByText(/30 days/)).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: translate('en', 'spaceStorageEmptyTrash') })
    );
    expect(api.emptyTrash).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', {
      name: translate('en', 'spaceStorageEmptyTrash')
    });
    await userEvent.click(buttons.at(-1)!);
    await waitFor(() => expect(api.emptyTrash).toHaveBeenCalledWith(R2));
    await waitFor(() => expect(screen.queryByText('old.mp4')).toBeNull());
  });
});

describe('a trashed table or video whose catalog was on a schedule', () => {
  it('says on its row that the schedule is paused, and only there', async () => {
    rememberSpaceBackend(DRIVE, 'drive');
    const api: TrashViewClient = {
      listTrashedMaterials: vi.fn().mockResolvedValue([
        {
          id: '57000000-0000-4000-8000-0000000000c1',
          name: 'offer.mp4',
          kind: 'file' as const,
          trashedAt: '2026-12-09T20:01:00.000Z',
          parentPathHint: 'Videos'
        },
        {
          id: '57000000-0000-4000-8000-0000000000c2',
          name: 'notes.txt',
          kind: 'file' as const,
          trashedAt: '2026-12-09T20:00:00.000Z',
          parentPathHint: 'Videos'
        }
      ]),
      restoreMaterial: vi.fn(),
      listCatalogScheduleHolds: vi.fn().mockResolvedValue(['57000000-0000-4000-8000-0000000000c1'])
    };
    render(
      <ToastProvider>
        <TrashView teamId={DRIVE} client={api} />
      </ToastProvider>
    );
    const held = (await screen.findByText('offer.mp4')).closest('tr, [role="row"]');
    const paused = await screen.findByText(translate('en', 'teamTrashSchedulePaused'));
    expect(held?.contains(paused)).toBe(true);
    expect(screen.getAllByText(translate('en', 'teamTrashSchedulePaused'))).toHaveLength(1);
    expect(api.listCatalogScheduleHolds).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: DRIVE })
    );
  });

  it('still lists the trash when the schedule note cannot be read', async () => {
    rememberSpaceBackend(DRIVE, 'drive');
    const api: TrashViewClient = {
      listTrashedMaterials: vi.fn().mockResolvedValue([
        {
          id: '57000000-0000-4000-8000-0000000000c1',
          name: 'offer.mp4',
          kind: 'file' as const,
          trashedAt: '2026-12-09T20:01:00.000Z',
          parentPathHint: 'Videos'
        }
      ]),
      restoreMaterial: vi.fn(),
      listCatalogScheduleHolds: vi.fn().mockRejectedValue(new Error('PGRST202'))
    };
    render(
      <ToastProvider>
        <TrashView teamId={DRIVE} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('offer.mp4')).toBeTruthy();
    await waitFor(() => expect(api.listCatalogScheduleHolds).toHaveBeenCalled());
    expect(screen.queryByText(translate('en', 'teamTrashSchedulePaused'))).toBeNull();
  });
});

describe('one item out of the trash for good (owner, 2026-12-04)', () => {
  const ITEM = '57000000-0000-4000-8000-0000000000b1';

  it('deletes only that item, after a confirmation, and takes its row away', async () => {
    rememberSpaceBackend(R2, 'r2');
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: translate('en', 'spaceStorageDeleteForever') })
    );
    expect(api.emptyTrash).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', {
      name: translate('en', 'spaceStorageDeleteForever')
    });
    await userEvent.click(buttons.at(-1)!);
    await waitFor(() => expect(api.emptyTrash).toHaveBeenCalledWith(R2, [ITEM], [ITEM]));
    await waitFor(() => expect(screen.queryByText('old.mp4')).toBeNull());
  });

  it('says so and keeps the row when a task or a catalog still holds the file', async () => {
    rememberSpaceBackend(R2, 'r2');
    const api = client();
    api.emptyTrash.mockResolvedValue({ deleted: 0 });
    const [kept] = await api.listTrashedMaterials({ teamId: R2 });
    vi.mocked(api.listTrashedMaterials).mockResolvedValue([kept!]);
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: translate('en', 'spaceStorageDeleteForever') })
    );
    const buttons = await screen.findAllByRole('button', {
      name: translate('en', 'spaceStorageDeleteForever')
    });
    await userEvent.click(buttons.at(-1)!);
    expect(
      await screen.findByText(translate('en', 'teamTrashDeleteKept', { name: 'old.mp4' }))
    ).toBeTruthy();
    expect(screen.getByText('old.mp4')).toBeTruthy();
  });
});

describe('the trash of a Drive space', () => {
  it('says Drive decides the restore time and offers no emptying', async () => {
    rememberSpaceBackend(DRIVE, 'drive');
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={DRIVE} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    expect(screen.getByText(/Google Drive trash/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: translate('en', 'spaceStorageEmptyTrash') })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: translate('en', 'spaceStorageDeleteForever') })
    ).toBeNull();
  });
});

// The server cuts a big deletion by time (`remaining`), so the tab asks again.
describe('a deletion the server does in portions', () => {
  const ITEM = '57000000-0000-4000-8000-0000000000b1';

  async function press(api: ReturnType<typeof client>, label: 'empty' | 'forever') {
    rememberSpaceBackend(R2, 'r2');
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    const name = translate(
      'en',
      label === 'empty' ? 'spaceStorageEmptyTrash' : 'spaceStorageDeleteForever'
    );
    await userEvent.click(screen.getByRole('button', { name }));
    const buttons = await screen.findAllByRole('button', { name });
    await userEvent.click(buttons.at(-1)!);
  }

  it('goes on while something remains, then says it is empty', async () => {
    const api = client();
    api.emptyTrash
      .mockResolvedValueOnce({ deleted: 2, remaining: 3 })
      .mockResolvedValueOnce({ deleted: 3, remaining: 0 });
    await press(api, 'empty');
    expect(await screen.findByText(translate('en', 'spaceStorageTrashEmptied'))).toBeTruthy();
    expect(api.emptyTrash).toHaveBeenCalledTimes(2);
  });

  it('stops when a portion erases nothing, and says how much is left', async () => {
    const api = client();
    api.emptyTrash
      .mockResolvedValueOnce({ deleted: 2, remaining: 3 })
      .mockResolvedValue({ deleted: 0, held: 1, remaining: 3 });
    await press(api, 'empty');
    expect(
      await screen.findByText(translate('en', 'spaceStorageTrashKept', { count: 4 }))
    ).toBeTruthy();
    expect(api.emptyTrash).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(translate('en', 'spaceStorageTrashEmptied'))).toBeNull();
  });

  it('empties a trash of hundreds in portions and says what tasks hold', async () => {
    const api = client();
    let left = 210;
    api.emptyTrash.mockImplementation(async () => {
      left -= 30;
      return left
        ? { deleted: 30, held: 0, remaining: left }
        : { deleted: 26, held: 4, heldByTasks: 3, remaining: 0 };
    });
    await press(api, 'empty');
    expect(
      await screen.findByText(
        translate('en', 'spaceStorageTrashKeptByTasks', { count: 4, tasks: 3 })
      )
    ).toBeTruthy();
    expect(api.emptyTrash).toHaveBeenCalledTimes(7);
  });

  it('says nothing more was erased when a later portion is refused for an unnamed catalog', async () => {
    const api = client();
    api.emptyTrash
      .mockResolvedValueOnce({ deleted: 1, remaining: 2 })
      .mockResolvedValue({ deleted: 0, untoldCatalogs: 1 });
    await press(api, 'forever');
    expect(await screen.findByText(translate('en', 'deleteEraseRefused'))).toBeTruthy();
    expect(
      screen.queryByText(translate('en', 'spaceStorageDeleted', { name: 'old.mp4' }))
    ).toBeNull();
  });

  it('does the same for one chosen item, without calling a kept one deleted', async () => {
    const api = client();
    api.emptyTrash
      .mockResolvedValueOnce({ deleted: 1, remaining: 1 })
      .mockResolvedValue({ deleted: 0, remaining: 1 });
    await press(api, 'forever');
    expect(
      await screen.findByText(translate('en', 'teamTrashDeleteKept', { name: 'old.mp4' }))
    ).toBeTruthy();
    expect(api.emptyTrash).toHaveBeenCalledTimes(2);
    expect(api.emptyTrash).toHaveBeenLastCalledWith(R2, [ITEM], [ITEM]);
    expect(
      screen.queryByText(translate('en', 'spaceStorageDeleted', { name: 'old.mp4' }))
    ).toBeNull();
  });
});

describe('erasing a video whose catalog already lies in the trash', () => {
  const ITEM = '57000000-0000-4000-8000-0000000000b1';
  const CATALOG = '57000000-0000-4000-8000-0000000000b2';

  it('names that catalog before the button is pressed, when emptying it all too', async () => {
    rememberSpaceBackend(R2, 'r2');
    const effect = vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({
      leaving: [],
      standing: [],
      waiting: [{ id: CATALOG, name: 'TR 1' }]
    });
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: translate('en', 'spaceStorageEmptyTrash') })
    );
    expect(await screen.findByText('The catalog “TR 1” goes too.')).toBeTruthy();
    expect(effect).toHaveBeenCalledWith(R2, null);
    await userEvent.click(screen.getByRole('button', { name: translate('en', 'cancel') }));
    await userEvent.click(
      await screen.findByRole('button', { name: translate('en', 'spaceStorageDeleteForever') })
    );
    expect(await screen.findByText('The catalog “TR 1” goes too.')).toBeTruthy();
    expect(effect).toHaveBeenCalledWith(R2, [ITEM]);
    expect(api.emptyTrash).not.toHaveBeenCalled();
  });
});

describe('a video in the trash that holds a catalog', () => {
  it('says which catalog comes and goes with it', async () => {
    rememberSpaceBackend(R2, 'r2');
    const api = client();
    api.trashCatalogs = vi.fn(async (_team: string, ids: readonly string[]) => [
      { root: ids[0]!, id: '57000000-0000-4000-8000-0000000000c1', name: 'TR 1' }
    ]);
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('With the catalog “TR 1”')).toBeTruthy();
  });
});
