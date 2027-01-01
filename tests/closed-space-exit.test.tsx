// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpaceAccess, TeamMaterialRow } from '@video-compressor/shared';
import {
  TeamApiError,
  type ClosedSpaceFiles,
  type SpaceRemovalPreview
} from '../apps/web/src/api/team';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import * as download from '../apps/web/src/team/materials/download-material';
import {
  ClosedSpaceExit,
  type ClosedSpaceClient
} from '../apps/web/src/team/tariffs/ClosedSpaceExit';
import { makeClient } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub';
import './support/preload-workspace';

const SPACE = '20000000-0000-4000-8000-000000000001';
const row = (id: string, name: string, more: Partial<TeamMaterialRow> = {}) =>
  ({
    id,
    teamId: SPACE,
    name,
    kind: 'video',
    sizeBytes: 2048,
    driveFileId: id,
    parentFolderId: null,
    ...more
  }) as TeamMaterialRow;
const folder = row('folder', 'Summer', { kind: 'folder', sizeBytes: null });
const outer = row('outer', 'outer.mp4');
const inner = row('inner', 'inner.mkv');
const page = (rows: TeamMaterialRow[], more: Partial<ClosedSpaceFiles> = {}): ClosedSpaceFiles => ({
  backend: 'r2',
  driveFolderId: null,
  rows,
  total: rows.length,
  next: null,
  ...more
});
const preview = (more: Partial<SpaceRemovalPreview> = {}) =>
  ({
    role: 'owner',
    otherMembers: 0,
    files: 3,
    catalogs: 0,
    tasks: 0,
    launches: 0,
    accounts: 0,
    storedVideos: 0,
    storedPictures: 0,
    sharedLinks: 0,
    pendingInvitations: 0,
    tariff: false,
    driveFolder: null,
    purgeAfter: '2026-12-31T12:00:00Z',
    ...more
  }) as SpaceRemovalPreview;

const closedClient = (more: Partial<ClosedSpaceClient> = {}): ClosedSpaceClient => ({
  ...makeClient(),
  closedSpaceFiles: vi.fn(async (_team, { folderId }) =>
    folderId === 'folder' ? page([inner]) : page([folder, outer])
  ),
  closedSpaceDeleteFiles: vi.fn().mockResolvedValue({ deleted: 1, held: 0, remaining: 0 }),
  ...more
});
const show = (client: ClosedSpaceClient, onRemoved = vi.fn()) => {
  render(
    <ToastProvider>
      <ClosedSpaceExit space={{ id: SPACE, name: 'Old' }} client={client} onRemoved={onRemoved} />
    </ToastProvider>
  );
  return onRemoved;
};
const choose = async (name: string) =>
  fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the files of a closed space', () => {
  it('are listed folder by folder, page by page', async () => {
    const after = { sortKey: 'k', id: 'outer' };
    const client = closedClient({
      closedSpaceFiles: vi.fn(async (_team, input) =>
        input.folderId
          ? page([inner])
          : input.after
            ? page([outer, row('last', 'last.png')])
            : page([folder, outer], { next: after })
      )
    });
    show(client);
    expect(await screen.findByText('outer.mp4')).toBeTruthy();
    // In the thousands a plan is sold in, as the Explorer writes the same file.
    expect(screen.getByText('2.05 KB')).toBeTruthy();
    press('Show more');
    expect(await screen.findByText('last.png')).toBeTruthy();
    // What came twice is shown once.
    expect(screen.getAllByText('outer.mp4')).toHaveLength(1);
    press('Summer');
    expect(await screen.findByText('inner.mkv')).toBeTruthy();
    expect(screen.queryByText('outer.mp4')).toBeNull();
    expect(client.closedSpaceFiles).toHaveBeenLastCalledWith(
      SPACE,
      expect.objectContaining({ folderId: 'folder' })
    );
  });

  it('say when they could not be read, and read again', async () => {
    const closedSpaceFiles = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(page([outer]));
    show(closedClient({ closedSpaceFiles }));
    expect(await screen.findByText('The files could not be read. Try again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('outer.mp4')).toBeTruthy();
  });

  it('are downloaded by the browser alone, a folder with what is in it', async () => {
    const save = vi.spyOn(download, 'downloadMaterial').mockResolvedValue('browser_handoff');
    show(closedClient());
    await choose('Summer');
    await choose('outer.mp4');
    press('Download');
    expect(await screen.findByText('Files downloaded: 2. With metadata: 1.')).toBeTruthy();
    expect(save.mock.calls.map(([call]) => [call.materialId, call.metadata])).toEqual([
      ['outer', 'clean'],
      // The browser cannot clean this one, and Soty on the computer is not asked.
      ['inner', 'original']
    ]);
    await expect(save.mock.calls[0]![0].downloadWithAgent({} as never)).rejects.toThrow(
      'AGENT_REQUIRED'
    );
  });

  it('come whole when the browser turned out unable to clean them', async () => {
    const save = vi
      .spyOn(download, 'downloadMaterial')
      .mockRejectedValueOnce(new Error('AGENT_REQUIRED'))
      .mockResolvedValue('browser_handoff');
    show(closedClient());
    await choose('outer.mp4');
    press('Download');
    expect(await screen.findByText('Files downloaded: 1. With metadata: 1.')).toBeTruthy();
    expect(save.mock.calls.map(([call]) => call.metadata)).toEqual(['clean', 'original']);
  });

  it('that did not come are named, and taken again alone', async () => {
    const save = vi
      .spyOn(download, 'downloadMaterial')
      .mockRejectedValueOnce(new Error('DRIVE_UNAVAILABLE'))
      .mockResolvedValue('browser_handoff');
    show(closedClient());
    await choose('Summer');
    await choose('outer.mp4');
    press('Download');
    expect(
      await screen.findByText(
        /^Files downloaded: 1\. With metadata: 1\. Not downloaded: outer\.mp4\. Storage is not responding/u
      )
    ).toBeTruthy();
    press('Repeat');
    expect(await screen.findByText('Files downloaded: 1.')).toBeTruthy();
    expect(save.mock.calls.map(([call]) => call.materialId)).toEqual(['outer', 'inner', 'outer']);
  });

  it('are deleted for good after a question, portion by portion, and say how far it is', async () => {
    let finish: (value: unknown) => void = () => {};
    const closedSpaceDeleteFiles = vi
      .fn()
      .mockResolvedValueOnce({ deleted: 40, held: 1, remaining: 2 })
      .mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
    const client = closedClient({ closedSpaceDeleteFiles });
    show(client);
    await choose('Summer');
    press('Delete');
    expect(closedSpaceDeleteFiles).not.toHaveBeenCalled();
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete forever' })
    );
    // The question does not stay over the page for as many calls as a big folder takes.
    expect(await screen.findByText('Deleting: 41 of 43')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => finish({ deleted: 1, held: 1, remaining: 0 }));
    expect(
      await screen.findByText(
        'Deleted: 41. Tasks or catalogs still hold 2: they go with the space.'
      )
    ).toBeTruthy();
    expect(screen.queryByText('Deleting: 41 of 43')).toBeNull();
    expect(closedSpaceDeleteFiles.mock.calls).toEqual([
      [SPACE, ['folder']],
      [SPACE, ['folder']]
    ]);
    await waitFor(() => expect(client.closedSpaceFiles).toHaveBeenCalledTimes(2));
  });

  it('say what is gone already when a later portion fails', async () => {
    const closedSpaceDeleteFiles = vi
      .fn()
      .mockResolvedValueOnce({ deleted: 300, held: 0, remaining: 700 })
      .mockRejectedValueOnce(new Error('network'));
    const client = closedClient({ closedSpaceDeleteFiles });
    show(client);
    await choose('Summer');
    press('Delete');
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete forever' })
    );
    expect(await screen.findByText(/^Deleted forever: 300\. \S/u)).toBeTruthy();
    await waitFor(() => expect(client.closedSpaceFiles).toHaveBeenCalledTimes(2));
  });

  it('are asked for again when the database cancelled a call, and after no other failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const cut = () => new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true, { cancelled: true });
    const closedSpaceDeleteFiles = vi
      .fn()
      .mockRejectedValueOnce(cut())
      .mockRejectedValueOnce(cut())
      .mockResolvedValueOnce({ deleted: 25, held: 0, remaining: 5 })
      .mockRejectedValueOnce(cut())
      .mockResolvedValueOnce({ deleted: 5, held: 0, remaining: 0 })
      .mockRejectedValueOnce(cut())
      .mockRejectedValueOnce(cut())
      .mockRejectedValueOnce(cut())
      .mockRejectedValue(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true));
    show(closedClient({ closedSpaceDeleteFiles }));
    const erase = async () => {
      await choose('Summer');
      press('Delete');
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete forever' })
      );
    };
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const calls = (count: number) => expect(closedSpaceDeleteFiles).toHaveBeenCalledTimes(count);
    await erase();
    calls(1);
    await pass(1000);
    calls(2);
    await pass(2000);
    calls(4);
    await pass(1000);
    calls(5);
    expect(await screen.findByText('Deleted forever: 30')).toBeTruthy();
    // Cancelled three times in a row: the person is told.
    await erase();
    await pass(3000);
    calls(8);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await erase();
    await pass(3000);
    calls(9);
    expect(new Set(closedSpaceDeleteFiles.mock.calls.map(call => String(call[1])))).toEqual(
      new Set(['folder'])
    );
  });

  it('are not asked for ever when nothing moves', async () => {
    const closedSpaceDeleteFiles = vi.fn().mockResolvedValue({ deleted: 0, held: 0, remaining: 5 });
    show(closedClient({ closedSpaceDeleteFiles }));
    await choose('outer.mp4');
    press('Delete');
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete forever' })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(closedSpaceDeleteFiles).toHaveBeenCalledTimes(2);
  });

  it('are on Google Drive: the folder opens there, and nothing is listed here', async () => {
    show(
      closedClient({
        closedSpaceFiles: vi
          .fn()
          .mockResolvedValue(page([], { backend: 'drive', driveFolderId: 'drive-root' }))
      })
    );
    const link = await screen.findByRole('link', { name: 'Open the Drive folder' });
    expect(link.getAttribute('href')).toBe('https://drive.google.com/drive/folders/drive-root');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete space…' })).toBeTruthy();
  });
});

it('deletes the closed space with people in it, naming them', async () => {
  const client = closedClient({
    getSpaceRemovalPreview: vi.fn().mockResolvedValue(preview({ otherMembers: 2 })),
    deleteSpace: vi.fn().mockResolvedValue(true)
  });
  const onRemoved = show(client);
  await screen.findByText('outer.mp4');
  press('Delete space…');
  expect(await screen.findByText('Other people in the space')).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Delete space' });
  button.focus();
  vi.useFakeTimers();
  fireEvent.keyDown(button, { key: ' ', code: 'Space' });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  vi.useRealTimers();
  await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
  expect(client.deleteSpace).toHaveBeenCalledWith(SPACE);
});

describe('the page of a closed space', () => {
  const access = (...teams: Array<Record<string, unknown>>) =>
    ({
      mode: 'blocked',
      teams: teams.map((team, index) => ({
        teamId: `20000000-0000-4000-8000-00000000000${index + 1}`,
        name: `Space ${index + 1}`,
        role: 'owner',
        accessState: 'blocked',
        ownerName: 'Olena',
        tariff: { state: 'blocked', isOwner: true, endsOn: null, tariffToday: '2026-12-24' },
        ...team
      }))
    }) as unknown as SpaceAccess;
  const open = (address: string, value: SpaceAccess) => {
    window.history.replaceState(null, '', address);
    const client = makeClient({ closedSpaceFiles: closedClient().closedSpaceFiles });
    render(
      <AuthContextOverride value={adminAuthStub({ isAdmin: false })}>
        <ToastProvider>
          <TeamProvider realtime={false}>
            <TeamSpace
              client={client}
              accessClient={{ getMySpaceAccess: async () => value }}
              directAddMode="disabled"
            />
          </TeamProvider>
        </ToastProvider>
      </AuthContextOverride>
    );
    return client;
  };
  const CAN = 'For now you can download or delete the files. The rest works again with a plan.';

  it('tells its owner what is left and shows the files', async () => {
    open('/team?all=1', access({ exit: true }));
    expect(await screen.findByText(CAN)).toBeTruthy();
    expect(await screen.findByText('outer.mp4')).toBeTruthy();
  });

  it('shows a member nothing of it', async () => {
    const client = open(
      '/team?all=1',
      access({ role: 'editor', tariff: { state: 'blocked', isOwner: false } })
    );
    expect(await screen.findByRole('button', { name: /remind/iu })).toBeTruthy();
    expect(screen.queryByText(CAN)).toBeNull();
    expect(client.closedSpaceFiles).not.toHaveBeenCalled();
  });

  it('shows nothing to the owner of a space Soty closed on purpose', async () => {
    const client = open('/team?all=1', access({ exit: false }));
    expect(
      await screen.findByText('Soty closed access to this space. Write to support.')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Technical support' })).toBeTruthy();
    expect(screen.queryByText(/plan/iu)).toBeNull();
    expect(screen.queryByText(CAN)).toBeNull();
    expect(client.closedSpaceFiles).not.toHaveBeenCalled();
  });

  it('leads to the files of one when several are closed', async () => {
    const client = open('/team?all=1', access({ exit: true }, { exit: true }));
    const [, second] = await screen.findAllByRole('button', { name: 'Files' });
    expect(client.closedSpaceFiles).not.toHaveBeenCalled();
    fireEvent.click(second!);
    expect(await screen.findByText('outer.mp4')).toBeTruthy();
    expect(window.location.pathname).toContain('20000000-0000-4000-8000-000000000002');
  });
});
