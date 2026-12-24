// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseSpaceLinksClose,
  parseSpaceLinksCount,
  parseSpaceOpenLinks
} from '@video-compressor/shared';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { translate } from '../apps/web/src/i18n';
import { MATERIAL_ACTION_BY_ID, type MaterialRef } from '../apps/web/src/team/materials/actions';
import { CloseLinksDialog } from '../apps/web/src/team/materials/CloseLinksDialog';
import {
  closeLinksKey,
  translateCloseLinks
} from '../apps/web/src/team/materials/close-links-words';
import {
  closeLinks,
  countLinks,
  type CloseLinksClient
} from '../apps/web/src/team/materials/closeLinks';
import { OpenLinkMark } from '../apps/web/src/team/materials/OpenLinkMark';
import { closableLinksOf, refreshOpenLinks } from '../apps/web/src/team/materials/openLinks';
import { resolveMaterialActions } from '../apps/web/src/team/materials/useMaterialActionList';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let nextTeam = 900;
let team = '';

beforeEach(() => {
  team = uuid(++nextTeam);
  rememberSpaceBackend(team, 'r2');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const done = (closed: number, remaining = 0, inAds = 0, notYours = 0, closedNow = closed) => ({
  closed,
  closedNow,
  remaining,
  inAds,
  notYours
});
function clientOf(over: Partial<CloseLinksClient> = {}): CloseLinksClient {
  return {
    countShareLinks: vi.fn(async () => ({ closable: 24, inAds: 0, notYours: 0 })),
    closeShareLinks: vi.fn(async () => done(24)),
    ...over
  };
}

describe('what the server answers', () => {
  it('is taken whole or not at all', () => {
    const row = { material_id: uuid(1), open_count: 3, closable_count: 2 };
    expect(parseSpaceOpenLinks([row])).toEqual({
      ok: true,
      value: [{ materialId: uuid(1), open: 3, closable: 2 }]
    });
    expect(parseSpaceOpenLinks(row).ok).toBe(false);
    expect(parseSpaceOpenLinks([{ ...row, closable_count: 4 }]).ok).toBe(false);
    expect(parseSpaceLinksCount({ closable: 1, inAds: 0 }).ok).toBe(false);
    expect(parseSpaceLinksClose(done(1)).ok).toBe(true);
    expect(parseSpaceLinksClose({ ...done(1), remaining: -1 }).ok).toBe(false);
    expect(parseSpaceLinksClose({ ...done(1), closedNow: undefined }).ok).toBe(false);
  });
});

describe('closing', () => {
  const input = (ids: string[], onProgress = vi.fn()) => ({
    teamId: team,
    ids,
    request: uuid(7),
    includeAds: false,
    onProgress
  });

  it('goes on portion by portion under one press', async () => {
    const answers = [done(500, 703), done(1000, 203), done(1203)];
    const closeShareLinks = vi.fn(async () => answers.shift()!);
    const onProgress = vi.fn();
    const result = await closeLinks(input([uuid(1)], onProgress), clientOf({ closeShareLinks }));
    expect(result).toEqual({ closed: 1203, remaining: 0, inAds: 0, notYours: 0 });
    expect(onProgress.mock.calls.flat()).toEqual([500, 1000, 1203]);
    expect(closeShareLinks).toHaveBeenCalledTimes(3);
    expect(closeShareLinks).toHaveBeenCalledWith(team, [uuid(1)], uuid(7), false);
  });

  it('stops and says what is left when a portion closes nothing', async () => {
    const answers = [done(10, 5), done(10, 5, 0, 0, 0)];
    const closeShareLinks = vi.fn(async () => answers.shift()!);
    expect(await closeLinks(input([uuid(1)]), clientOf({ closeShareLinks }))).toMatchObject({
      closed: 10,
      remaining: 5
    });
    expect(closeShareLinks).toHaveBeenCalledTimes(2);
  });

  it('goes on through a portion of files in the trash, which the total leaves out', async () => {
    const answers = [done(1, 701, 0, 0, 500), done(1, 201, 0, 0, 500), done(1, 0, 0, 0, 201)];
    const closeShareLinks = vi.fn(async () => answers.shift()!);
    expect(await closeLinks(input([uuid(1)]), clientOf({ closeShareLinks }))).toMatchObject({
      closed: 1,
      remaining: 0
    });
  });

  it('asks again after a lost answer, and not after a refusal', async () => {
    vi.useFakeTimers();
    const closeShareLinks = vi
      .fn<CloseLinksClient['closeShareLinks']>()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValue(done(3));
    const closing = closeLinks(input([uuid(1)]), clientOf({ closeShareLinks }));
    await vi.runAllTimersAsync();
    expect(await closing).toMatchObject({ closed: 3, remaining: 0 });

    const refused = vi.fn(async () => {
      throw new TeamApiError('PERMISSION_DENIED', false);
    });
    await expect(
      closeLinks(input([uuid(1)]), clientOf({ closeShareLinks: refused }))
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('takes a selection of more than 500 in parts', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => uuid(index + 1));
    const countShareLinks = vi.fn(async (_team: string, part: readonly string[]) => ({
      closable: part.length,
      inAds: 1,
      notYours: 0
    }));
    expect(await countLinks(team, ids, clientOf({ countShareLinks }))).toEqual({
      closable: 501,
      inAds: 2,
      notYours: 0
    });
    const answers = [done(500, 0, 1), done(501, 0, 1)];
    const closeShareLinks = vi.fn(async () => answers.shift()!);
    expect(await closeLinks(input(ids), clientOf({ closeShareLinks }))).toMatchObject({
      closed: 501,
      inAds: 2
    });
  });
});

describe('the mark and the offer', () => {
  it('ask once for a screen, and follow what the server says', async () => {
    const read = vi
      .spyOn(spaceStorageApi, 'openShareLinks')
      .mockResolvedValue([{ materialId: uuid(1), open: 1, closable: 1 }]);
    render(
      <>
        <OpenLinkMark teamId={team} id={uuid(1)} />
        <OpenLinkMark teamId={team} id={uuid(2)} />
      </>
    );
    expect(
      await screen.findAllByRole('img', { name: translate('en', 'openLinkMark') })
    ).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(team, [uuid(1), uuid(2)]);
    expect(closableLinksOf(team, uuid(1))).toBe(1);

    read.mockResolvedValue([]);
    act(() => refreshOpenLinks(team));
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  });

  it('drops an answer asked for before a link was closed', async () => {
    let answer: (
      rows: Awaited<ReturnType<typeof spaceStorageApi.openShareLinks>>
    ) => void = () => {};
    const read = vi
      .spyOn(spaceStorageApi, 'openShareLinks')
      .mockImplementationOnce(() => new Promise(resolve => (answer = resolve)))
      .mockResolvedValue([]);
    render(<OpenLinkMark teamId={team} id={uuid(3)} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    act(() => refreshOpenLinks(team));
    await act(async () => answer([{ materialId: uuid(3), open: 1, closable: 1 }]));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('are never asked of a Drive space', async () => {
    const read = vi.spyOn(spaceStorageApi, 'openShareLinks').mockResolvedValue([]);
    const drive = uuid(++nextTeam);
    rememberSpaceBackend(drive, 'drive');
    render(<OpenLinkMark teamId={drive} id={uuid(1)} />);
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
  });

  it('offers the action only where there is something to close, a folder in its own words', () => {
    const labels = (material: Partial<MaterialRef>, storageBackend: 'r2' | 'drive' = 'r2') =>
      resolveMaterialActions(
        { id: uuid(1), teamId: team, name: 'a', kind: 'file', availability: 'ready', ...material },
        {
          host: 'explorer-row',
          permissions: null,
          isOwner: false,
          agentAvailability: 'ready',
          storageConnected: true,
          restitchConfigured: true,
          catalogSettingsReady: true,
          storageBackend
        },
        { closeLink: () => undefined }
      ).groups.flatMap(group => group.actions.map(entry => entry.action.labelKey));
    expect(labels({})).toEqual([]);
    expect(labels({ closableLinks: 1 })).toEqual(['materialActionCloseLink']);
    expect(labels({ closableLinks: 1 }, 'drive')).toEqual([]);
    expect(labels({ kind: 'folder', closableLinks: 9 })).toEqual([
      'materialActionCloseFolderLinks'
    ]);
    expect(MATERIAL_ACTION_BY_ID.get('closeLink')?.inlinePriority).toBeNull();
  });
});

describe('the question', () => {
  const show = (client: CloseLinksClient, onClose = vi.fn()) => {
    render(
      <ToastProvider>
        <CloseLinksDialog
          teamId={team}
          materials={[{ id: uuid(1) }]}
          onClose={onClose}
          client={client}
        />
      </ToastProvider>
    );
    return onClose;
  };
  const confirm = () =>
    screen.findByRole('button', { name: translateCloseLinks('en', 'closeLinksConfirm') });

  it('says how many before anything is closed, then what was closed', async () => {
    const user = userEvent.setup();
    const client = clientOf();
    const onClose = show(client);
    await screen.findByText('Close 24 links?');
    expect(client.closeShareLinks).not.toHaveBeenCalled();
    await user.click(await confirm());
    await screen.findByText('24 links closed.');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks about links in catalogs and launches apart, and leaves them by default', async () => {
    const user = userEvent.setup();
    const client = clientOf({
      countShareLinks: async () => ({ closable: 4, inAds: 2, notYours: 1 }),
      closeShareLinks: vi.fn(async () => done(4, 0, 2, 1))
    });
    show(client);
    await screen.findByText('Close 4 links?');
    await screen.findByText('1 link of another member stays open.');
    const ads = screen.getByRole('checkbox');
    expect((ads as HTMLInputElement).checked).toBe(false);
    await user.click(ads);
    await screen.findByText('Close 6 links?');
    await user.click(ads);
    await user.click(await confirm());
    await screen.findByText('4 links closed. 3 links are still open.');
    expect(client.closeShareLinks).toHaveBeenCalledWith(team, [uuid(1)], expect.any(String), false);
  });

  it('tells a break as it is and goes on under the same press', async () => {
    const user = userEvent.setup();
    const closeShareLinks = vi
      .fn<CloseLinksClient['closeShareLinks']>()
      .mockResolvedValueOnce(done(10, 14))
      .mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false))
      .mockResolvedValue(done(24));
    const onClose = show(clientOf({ closeShareLinks }));
    await user.click(await confirm());
    await screen.findByText(translateCloseLinks('en', 'closeLinksStopped'));
    expect(screen.getByText('10 of 24 closed')).toBeTruthy();
    // Ten are closed and some are not: neither «will no longer open» nor a second «Close».
    expect(screen.queryByText(translateCloseLinks('en', 'closeLinksBody'))).toBeNull();
    expect(
      screen.getByRole('button', { name: translateCloseLinks('en', 'closeLinksFinish') })
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: translate('en', 'retry') }));
    await screen.findByText('24 links closed.');
    expect(new Set(closeShareLinks.mock.calls.map(call => call[2])).size).toBe(1);
  });

  it('offers no button when nothing is open', async () => {
    show(clientOf({ countShareLinks: async () => ({ closable: 0, inAds: 0, notYours: 0 }) }));
    await screen.findByText(translateCloseLinks('en', 'closeLinksNothing'));
    expect(
      screen.queryByRole('button', { name: translateCloseLinks('en', 'closeLinksConfirm') })
    ).toBeNull();
  });

  it('counts in the right form', () => {
    const title = (count: number) =>
      translateCloseLinks('uk', closeLinksKey('uk', count, 'title')).replace(
        '{count}',
        String(count)
      );
    expect([1, 24, 25].map(title)).toEqual([
      'Закрити 1 посилання?',
      'Закрити 24 посилання?',
      'Закрити 25 посилань?'
    ]);
  });
});
