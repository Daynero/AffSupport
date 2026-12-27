// @vitest-environment jsdom
import React, { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { TeamPool, TeamTariff } from '@video-compressor/shared';
import {
  clearSpaceStorageCaches,
  rememberSpaceBackend,
  spaceStorageApi
} from '../apps/web/src/api/space-storage';
import { TeamApiError, type TeamMemberSummary } from '../apps/web/src/api/team';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { ToastProvider, useToasts } from '../apps/web/src/components/toast';
import { teamErrorMessageFor, setAmbientShare } from '../apps/web/src/team/errors';
import {
  InvitationPanel,
  type InvitationPanelClient
} from '../apps/web/src/team/members/InvitationPanel';
import type { SeatControls } from '../apps/web/src/team/members/seats';
import { roomForUpload } from '../apps/web/src/team/explorer/uploadRoom';
import { useCatalogRoom } from '../apps/web/src/team/pool/CatalogRoom';
import { MySharePanel } from '../apps/web/src/team/pool/MySharePanel';
import {
  ownLeft,
  pushFailure,
  quotaRefusalText,
  shortageGb
} from '../apps/web/src/team/pool/quotaRefusal';
import { RefusalAlert } from '../apps/web/src/team/pool/RefusalAlert';
import { clearTeamPoolReads, useTeamPool } from '../apps/web/src/team/pool/useTeamPool';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import { SpaceStorageDialog } from '../apps/web/src/team/storage/SpaceStorageDialog';
import { SpaceStorageWarning } from '../apps/web/src/team/storage/SpaceStorageWarning';
import {
  clearSpaceStorageReads,
  useStorageWords
} from '../apps/web/src/team/storage/useSpaceStorage';
import {
  calmPool,
  KATIA,
  MAKSYM,
  OLENA,
  POOL_SPACE,
  poolView,
  poolWith,
  ROMA,
  ZHEKA,
  type FakePoolState
} from './fixtures/team-pool';
import { calmShare, GB, gb, shareSummary, shareView, type FakeShare } from './fixtures/team-share';

/**
 * What a buyer and their helper see of the team's pool: their own share, a refusal for room and
 * the way to ask for more, and whose helper is invited. Each of them once more in a space without
 * a pool, where nothing may change.
 */

const FOLDER = '05791360-0000-4000-8000-0000000000f0';
const calm = calmShare();

/** The server: the buyer's share, `pool` for who runs it, `none` for a space without a pool. */
let server: { as: 'share' | 'pool' | 'none'; share: FakeShare; refuse: string | null };
const now = (): TeamPool =>
  server.as === 'none'
    ? { pool: false }
    : server.as === 'pool'
      ? poolView(pool)
      : shareView(server.share);
const usage = () =>
  act(async () =>
    publishSpaceStorageSignal({ teamId: POOL_SPACE, kind: 'usage', folderId: null, revision: 2 })
  );

/** What `pool` reads. */
let pool: FakePoolState;
let read: MockInstance<typeof teamPoolApi.read>;
let ask: MockInstance<typeof teamPoolApi.ask>;
let items: MockInstance<typeof spaceStorageApi.storageItems>;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  clearSpaceStorageCaches();
  clearSpaceStorageReads();
  clearTeamPoolReads();
  rememberSpaceBackend(POOL_SPACE, 'r2');
  server = { as: 'share', share: calm, refuse: null };
  pool = calmPool();
  read = vi.spyOn(teamPoolApi, 'read').mockImplementation(async () => now());
  ask = vi.spyOn(teamPoolApi, 'ask').mockImplementation(async (_team, kind, amount) => {
    if (server.refuse) throw new TeamApiError(server.refuse as never, false);
    server.share = { ...server.share, [kind === 'seats' ? 'wantsSeats' : 'wantsGb']: amount };
    return now();
  });
  vi.spyOn(spaceStorageApi, 'storageSummary').mockImplementation(async () =>
    shareSummary(server.share, server.as === 'share' ? 'share' : undefined)
  );
  items = vi.spyOn(spaceStorageApi, 'storageItems').mockResolvedValue({
    category: 'materials',
    total: 0,
    nextCursor: null,
    items: []
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearSpaceStorageCaches();
  clearSpaceStorageReads();
  clearTeamPoolReads();
  setAmbientShare(false);
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** The step of the ask on screen; the others are there but cannot be reached. */
const step = () => {
  const on = document.querySelectorAll<HTMLElement>('.share-ask-step.is-on');
  expect(on).toHaveLength(1);
  for (const off of document.querySelectorAll('.share-ask-step:not(.is-on)'))
    expect(off.hasAttribute('inert')).toBe(true);
  return within(on[0]!);
};
const press = (name: string) => fireEvent.click(step().getByRole('button', { name }));

function Panel({ onOpenItem }: { onOpenItem?: (item: unknown) => void }) {
  const { view, act: run } = useTeamPool(POOL_SPACE);
  if (!view?.pool || view.scope !== 'share') return null;
  return (
    <MySharePanel
      teamId={POOL_SPACE}
      view={view}
      act={run}
      {...(onOpenItem ? { onOpenItem } : {})}
    />
  );
}
const panel = async (props: React.ComponentProps<typeof Panel> = {}) => {
  render(
    <ToastProvider>
      <Panel {...props} />
    </ToastProvider>
  );
  // By its heading: the first query by role on a cold, busy machine takes most of a second.
  const title = await screen.findByText('Your files');
  return title.closest('section')!;
};
const number = () => document.querySelector<HTMLElement>('.share-card-number')!;
/** What is said of a number, not the frame it passes through. */
const told = () => [...number().querySelectorAll('.sr-only')].map(item => item.textContent);

describe('the buyer’s own share', () => {
  it('shows what it holds, the largest files and the helpers, and nothing of the pool', async () => {
    const card = await panel();
    expect(told()).toEqual(['41 GB', 'of 60 GB']);
    expect(number().dataset.near).toBeUndefined();
    const meter = within(card).getByRole('meter', { name: 'Your files' });
    expect(meter.getAttribute('aria-valuenow')).toBe('68');
    const legend = [...card.querySelectorAll('.share-card-legend li')].map(row => row.textContent);
    expect(legend).toEqual([
      'Materials30 GB',
      'Catalogs8 GB',
      'Processing results2 GB',
      'Trash1 GB'
    ]);
    const files = within(card).getByRole('region', { name: 'Largest files' });
    expect(
      within(files)
        .getAllByRole('button')
        .map(row => row.textContent)
    ).toEqual(['clip.mp46.2 GB', 'cover.png1.4 GB', 'old.mp4900 MB']);
    const helpers = within(card).getByRole('region', { name: 'Helpers' });
    expect(
      within(helpers)
        .getAllByRole('listitem')
        .map(row => row.textContent)
    ).toEqual(['ККатя', 'Helper’s place']);
    expect(card.textContent).not.toMatch(/pool|Олена|Максим|\$/iu);
  });

  it('turns red from nine tenths, and asking is the main action once it is full', async () => {
    server.share = { ...calm, used: [47, 7, 0, 0, 0, 0] };
    await panel();
    expect(number().dataset.near).toBe('true');
    expect(number().querySelector('svg')).toBeTruthy();
    // The settings page greys every paragraph in its cards, the red one too.
    expect(number().closest('p')).toBeNull();
    const button = () => step().getByRole('button', { name: 'Ask for more' });
    expect(button().className).toContain('ui-color-neutral');
    server.share = { ...calm, used: [52, 7.9, 0, 0, 0, 0] };
    await usage();
    await waitFor(() => expect(button().className).toContain('ui-color-primary'));
  });

  it('asks for 20 GB on the spot and takes it back', async () => {
    await panel();
    press('Ask for more');
    expect(
      step()
        .getAllByRole('button')
        .map(item => item.textContent || item.ariaLabel)
    ).toEqual(['+10 GB', '+20 GB', '+50 GB', 'Close']);
    press('+20 GB');
    // At once, before the server has answered.
    expect(step().getByRole('status').textContent).toBe('Asked for 20 GB');
    expect(ask).toHaveBeenLastCalledWith(POOL_SPACE, 'storage', 20);
    await waitFor(() => expect(server.share.wantsGb).toBe(20));
    press('Cancel');
    await waitFor(() => expect(step().getByRole('button', { name: 'Ask for more' })).toBeTruthy());
    expect(ask).toHaveBeenLastCalledWith(POOL_SPACE, 'storage', 0);
    expect(server.share.wantsGb).toBe(0);
  });

  const place = () =>
    within(
      screen.getByRole('region', { name: 'Helpers' }).querySelector<HTMLElement>('.share-ask')!
    );
  it('asks for a helper’s place where none stands empty, and takes it back', async () => {
    server.share = calmShare({ seats: 1 });
    await panel();
    fireEvent.click(place().getByRole('button', { name: 'Ask for a place' }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith(POOL_SPACE, 'seats', 1));
    expect(await place().findByText('Asked for a place')).toBeTruthy();
    fireEvent.click(place().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(ask).toHaveBeenLastCalledWith(POOL_SPACE, 'seats', 0));
    expect(server.share.wantsGb).toBe(0);
  });

  it('with no helper and no place still offers to ask, and never to the helper', async () => {
    server.share = calmShare({ seats: 0, helpers: [] });
    await panel();
    expect(place().getByRole('button', { name: 'Ask for a place' })).toBeTruthy();
    cleanup();
    clearTeamPoolReads();
    server.share = calmShare({ seats: 1 });
    render(
      <AuthContextOverride value={{ user: { id: KATIA } } as AuthContextValue}>
        <Panel />
      </AuthContextOverride>
    );
    await screen.findByRole('region', { name: 'Your files' });
    expect(screen.queryByRole('button', { name: 'Ask for a place' })).toBeNull();
  });

  it('goes back and says why when the server refuses the ask', async () => {
    server.refuse = 'PERMISSION_DENIED';
    await panel();
    press('Ask for more');
    press('+50 GB');
    await waitFor(() => expect(step().getByRole('button', { name: 'Ask for more' })).toBeTruthy());
    expect(await screen.findByText('You do not have permission for this.')).toBeTruthy();
  });

  it('Escape closes the choice and asks for nothing', async () => {
    await panel();
    press('Ask for more');
    fireEvent.keyDown(step().getByRole('button', { name: '+10 GB' }), { key: 'Escape' });
    expect(step().getByRole('button', { name: 'Ask for more' })).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });

  it('runs to the new size when the manager gave more, and the ask is answered', async () => {
    server.share = { ...calm, used: [50, 7, 0, 0, 0, 0], wantsGb: 20 };
    await panel();
    expect(step().getByRole('status').textContent).toBe('Asked for 20 GB');
    server.share = { ...server.share, gb: 80, wantsGb: 0 };
    await usage();
    await waitFor(() => expect(told()).toEqual(['57 GB', 'of 80 GB']));
    await waitFor(() => expect(number().textContent).toContain('of 80 GBof 80 GB'));
    expect(number().dataset.near).toBeUndefined();
    expect(step().getByRole('button', { name: 'Ask for more' })).toBeTruthy();
  });

  it('opens a file in the folder it lies in, and a deleted one in the trash', async () => {
    const id = '05791360-0000-4000-8000-000000000101';
    items.mockResolvedValue({
      category: 'materials',
      total: 1,
      nextCursor: null,
      items: [{ id, parentFolderId: FOLDER } as never]
    });
    const onOpenItem = vi.fn();
    const card = await panel({ onOpenItem });
    fireEvent.click(within(card).getByRole('button', { name: /clip\.mp4/u }));
    await waitFor(() =>
      expect(onOpenItem).toHaveBeenCalledWith({
        kind: 'file',
        id,
        parentFolderId: FOLDER,
        trashed: false
      })
    );
    await waitFor(() =>
      expect(
        (within(card).getByRole('button', { name: /old\.mp4/u }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(within(card).getByRole('button', { name: /old\.mp4/u }));
    await waitFor(() =>
      expect(onOpenItem).toHaveBeenLastCalledWith(expect.objectContaining({ trashed: true }))
    );
    expect(items).toHaveBeenCalledTimes(1);
  });
});

describe('the memory window', () => {
  const open = async () => {
    render(
      <ToastProvider>
        <SpaceStorageDialog teamId={POOL_SPACE} open onClose={() => {}} canDelete />
      </ToastProvider>
    );
    await screen.findByTestId('space-storage-panel');
  };

  it('speaks of the share and lets the buyer ask for more', async () => {
    server.share = { ...calm, used: [52, 7.9, 0, 0, 0, 0] };
    await open();
    expect(screen.getByRole('heading', { name: 'Your files' })).toBeTruthy();
    expect(document.body.textContent).toContain('Little room left in your share');
    await waitFor(() => expect(document.querySelector('.share-ask')).toBeTruthy());
    press('Ask for more');
    press('+10 GB');
    await waitFor(() => expect(server.share.wantsGb).toBe(10));
  });

  it('without a pool is the space’s, with no question about a pool', async () => {
    server.as = 'none';
    server.share = { ...calm, used: [52, 7.9, 0, 0, 0, 0] };
    await open();
    expect(screen.queryByText('Your files')).toBeNull();
    expect(document.body.textContent).not.toMatch(/your share/iu);
    expect(document.querySelector('.share-ask')).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the warning before something is added', () => {
  const warn = (addGb: number) =>
    render(
      <ToastProvider>
        <SpaceStorageWarning teamId={POOL_SPACE} addBytes={addGb * GB} />
      </ToastProvider>
    );

  it('names the shortage of the share and asks for it, rounded up to ten', async () => {
    warn(33);
    const alert = (await screen.findByText('Doesn’t fit your share')).closest<HTMLElement>(
      '[data-storage-level]'
    )!;
    expect(alert.textContent).toContain('Needs ≈ 33 GB, 19 GB left.');
    await waitFor(() => expect(document.querySelector('.share-ask')).toBeTruthy());
    press('Ask for 20 GB more');
    await waitFor(() => expect(ask).toHaveBeenLastCalledWith(POOL_SPACE, 'storage', 20));
    expect(step().getByRole('status').textContent).toBe('Asked for 20 GB');
  });

  it('without a pool offers only to free up space', async () => {
    server.as = 'none';
    warn(33);
    const button = await screen.findByRole('button', { name: 'Free up space' });
    const alert = button.closest<HTMLElement>('[data-storage-level]')!;
    expect(alert.dataset.storageLevel).toBe('full');
    expect(alert.textContent).not.toMatch(/your share/iu);
    expect(within(alert).getAllByRole('button')).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
  });
});

const refused = (details?: object) =>
  new TeamApiError('STORAGE_QUOTA_EXCEEDED', false, details as never);
const NUMBERS = { needBytes: gb(84), freeBytes: gb(14) };

describe('a drop on the explorer', () => {
  function Dropping({ addGb }: { addGb: number }) {
    const words = useStorageWords();
    const { push } = useToasts();
    const [told, setTold] = useState('');
    const drop = async () =>
      setTold(String(await roomForUpload(POOL_SPACE, addGb * GB, words, push)));
    return (
      <button onClick={() => void drop()}>
        drop<output>{told}</output>
      </button>
    );
  }
  const drop = async (answer: 'true' | 'false') => {
    fireEvent.click(screen.getByRole('button', { name: /^drop/u }));
    await waitFor(() => expect(screen.getByText(answer)).toBeTruthy());
  };

  it('is held back for the shortage, and goes as soon as more was given', async () => {
    server.share = { ...calm, used: [58, 0, 0, 0, 0, 0] };
    const summary = vi.mocked(spaceStorageApi.storageSummary);
    render(
      <ToastProvider>
        <Dropping addGb={7} />
      </ToastProvider>
    );
    await drop('false');
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for 10 GB more' }));
    await screen.findByText('Asked for 10 GB');
    // No screen reads the storage here, so nobody has heard that more was given.
    server.share = { ...server.share, gb: 100, wantsGb: 0 };
    summary.mockClear();
    await drop('true');
    expect(summary).toHaveBeenCalledTimes(1);
  });
});

describe('a catalog that does not fit, for who runs the pool', () => {
  const room = (addGb: number, cause: unknown) =>
    renderHook(() => useCatalogRoom(POOL_SPACE, { addBytes: addGb * GB, cause }));

  it('is counted against their own share before the start', async () => {
    server.as = 'pool';
    pool = poolWith({ [ROMA]: { used: 12, gb: 24 } });
    const tight = room(84, null);
    await waitFor(() => expect(tight.result.current?.freeBytes).toBe(12n * 1_000_000_000n));
    expect(tight.result.current?.needBytes).toBe(84n * 1_000_000_000n);
    const fits = room(5, null);
    await usage();
    expect(fits.result.current).toBeNull();
  });

  it('opens again after a refusal once they have given themselves more', async () => {
    server.as = 'pool';
    pool = poolWith({ [ROMA]: { used: 10, gb: 24 } });
    const cause = refused({ ...NUMBERS, share: true });
    const { result } = room(84, cause);
    await waitFor(() => expect(result.current?.freeBytes).toBe(14n * 1_000_000_000n));
    pool = poolWith({ [ROMA]: { used: 10, gb: 44 } });
    await usage();
    await waitFor(() => expect(result.current?.freeBytes).toBe(34n * 1_000_000_000n));
    pool = poolWith({ [ROMA]: { used: 10, gb: 100 } }, { paidGb: 300 });
    await usage();
    await waitFor(() => expect(result.current).toBeNull(), { timeout: 4_000 });
  });
});

describe('a refusal for room', () => {
  it('counts what to ask for up to the next ten', () => {
    const count = (need: number, free: number) =>
      shortageGb(BigInt(Math.round(need * GB)), BigInt(Math.round(free * GB)));
    expect(count(84, 14)).toBe(70);
    expect(count(84.1, 14)).toBe(80);
    expect(count(1, 0.9)).toBe(10);
    expect(count(5, 5)).toBeUndefined();
    expect(shortageGb(null, 0n)).toBeUndefined();
  });

  it('is told of the share by the server’s word or by the space on screen', () => {
    const t = (key: string) => key;
    expect(teamErrorMessageFor(refused({ ...NUMBERS, share: true }), t as never)).toBe(
      'shareErrorQuota'
    );
    const before = teamErrorMessageFor(refused(NUMBERS), t as never);
    expect(before).not.toBe('shareErrorQuota');
    setAmbientShare(true);
    expect(teamErrorMessageFor(refused(NUMBERS), t as never)).toBe('shareErrorQuota');
    setAmbientShare(false);
    expect(teamErrorMessageFor(refused(NUMBERS), t as never)).toBe(before);
  });

  const alert = (cause: unknown) =>
    render(
      <ToastProvider>
        <RefusalAlert teamId={POOL_SPACE} cause={cause} live="alert">
          As before
        </RefusalAlert>
      </ToastProvider>
    );

  it('in a window asks for exactly the shortage', async () => {
    alert(refused({ ...NUMBERS, share: true }));
    await screen.findByText('Doesn’t fit your share. Needs 84 GB, 14 GB left.');
    await waitFor(() => expect(document.querySelector('.share-ask')).toBeTruthy());
    press('Ask for 70 GB more');
    await waitFor(() => expect(server.share.wantsGb).toBe(70));
  });

  it('sends who runs the pool to the settings of the space', async () => {
    server.as = 'pool';
    alert(refused(NUMBERS));
    const link = await screen.findByRole('link', { name: 'Space settings' });
    expect(link.getAttribute('href')).toContain(POOL_SPACE);
    expect(document.querySelector('.share-ask')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Needs 84 GB, 14 GB left.');
  });

  it('without a pool, and for any other failure, keeps the words it had', async () => {
    server.as = 'none';
    alert(refused(NUMBERS));
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.getByRole('alert').textContent).toBe('As before');
    cleanup();
    read.mockClear();
    server.as = 'share';
    alert(new TeamApiError('RATE_LIMITED', true));
    expect(screen.getByRole('alert').textContent).toBe('As before');
    expect(read).not.toHaveBeenCalled();
  });

  function Failing({ cause }: { cause: unknown }) {
    const words = useStorageWords();
    const { push } = useToasts();
    return (
      <button onClick={() => pushFailure(POOL_SPACE, cause, 'As before', words, push)}>fail</button>
    );
  }
  const fail = (cause: unknown) => {
    render(
      <ToastProvider>
        <Failing cause={cause} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'fail' }));
  };

  it('on a toast asks with one press and says it did', async () => {
    fail(refused({ ...NUMBERS, share: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for 70 GB more' }));
    await screen.findByText('Asked for 70 GB');
    expect(ask).toHaveBeenCalledWith(POOL_SPACE, 'storage', 70);
  });

  it('says a share with nothing left in gigabytes', async () => {
    fail(refused({ ...NUMBERS, freeBytes: '0', share: true }));
    expect(await screen.findByText(/Needs 84 GB, 0 GB left/u)).toBeTruthy();
  });

  it('on a toast never makes less of what is already asked for', async () => {
    fail(refused({ ...NUMBERS, share: true }));
    const button = await screen.findByRole('button', { name: 'Ask for 70 GB more' });
    // Meanwhile more was asked for in another window.
    server.share = { ...calm, wantsGb: 90 };
    fireEvent.click(button);
    await screen.findByText('Asked for 90 GB');
    expect(ask).not.toHaveBeenCalled();
    expect(server.share.wantsGb).toBe(90);
  });

  it('tells who runs the pool of their own share, where it is the share that ran out', async () => {
    const words = { t: (key: string) => key, bytes: (value: unknown) => String(value) } as never;
    const own = (used: number) => poolView(poolWith({ [ROMA]: { used, gb: 24 } }));
    const bare = { needBytes: null, freeBytes: null, share: false };
    expect(ownLeft(own(12))).toBe(12n * 1_000_000_000n);
    expect(ownLeft(own(30))).toBe(0n);
    // A bare code: a share with nothing left is what ran out, one with room is not.
    expect(quotaRefusalText(bare, own(24), words)).toBe('shareErrorQuota');
    expect(quotaRefusalText(bare, own(12), words)).toBeNull();
    server.as = 'pool';
    alert(refused({ ...NUMBERS, share: true }));
    expect(
      await screen.findByText('Doesn’t fit your share. Needs 84 GB, 14 GB left.')
    ).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Space settings' })).toBeTruthy();
  });

  it('says that there is room now, once more was given', async () => {
    alert(refused({ ...NUMBERS, share: true }));
    await screen.findByText('Doesn’t fit your share. Needs 84 GB, 14 GB left.');
    server.share = { ...calm, gb: 140 };
    await usage();
    expect(await screen.findByText('There is enough room now. Try again.')).toBeTruthy();
    expect(document.querySelector('.share-ask')).toBeNull();
  });

  it('on a toast without a pool is the old one, with nothing to press for the pool', async () => {
    server.as = 'none';
    fail(refused(NUMBERS));
    await screen.findByText('As before');
    expect(screen.queryByRole('button', { name: /Ask for|Space settings/u })).toBeNull();
  });
});

describe('whose helper is invited', () => {
  const people: TeamMemberSummary[] = (
    [
      [ROMA, 'Roma'],
      [OLENA, 'Olena'],
      [ZHEKA, 'Zheka'],
      [MAKSYM, 'Maksym'],
      [KATIA, 'Katia']
    ] as const
  ).map(([userId, displayName]) => ({ userId, displayName }) as TeamMemberSummary);
  const seats = (buyers: number): SeatControls => ({
    seats: {
      buyers: { used: 4, total: buyers },
      helpers: { used: 1, total: 6 },
      members: {
        [ROMA]: 'buyer',
        [OLENA]: 'buyer',
        [ZHEKA]: 'buyer',
        [MAKSYM]: 'buyer',
        [KATIA]: 'helper'
      },
      invitations: {}
    } as SeatControls['seats'],
    move: () => {}
  });
  const tariff = {
    state: 'active',
    planCode: 'lead',
    planNameUk: 'Команда',
    planNameEn: 'Team',
    seatsTotal: 10,
    seatsUsed: 5,
    pendingInvites: 0,
    canInvite: true,
    endsOn: '2027-01-14',
    endsAt: null,
    graceUntil: null,
    daysLeft: 21,
    isOwner: false,
    updaterPausedByTariff: false
  } as unknown as TeamTariff;
  let create: ReturnType<typeof vi.fn>;
  const invite = async (me: string, controls: SeatControls | null = seats(4)) => {
    create = vi.fn(async (input: { email: string }) => ({
      id: 'invitation-1',
      targetEmail: input.email,
      state: 'pending',
      expiresAt: '2027-01-14T00:00:00Z'
    }));
    const client = {
      listInvitations: vi.fn().mockResolvedValue([]),
      createInvitation: create,
      getTeamTariff: vi.fn().mockResolvedValue(tariff)
    } as unknown as InvitationPanelClient;
    render(
      <AuthContextOverride
        value={{ user: { id: me, email: 'me@example.test' } } as AuthContextValue}
      >
        <ToastProvider>
          <InvitationPanel
            teamId={POOL_SPACE}
            client={client}
            canManage
            seats={controls}
            members={people}
          />
        </ToastProvider>
      </AuthContextOverride>
    );
    await screen.findByText(/^Buyers/u);
  };
  const send = () => {
    fireEvent.change(document.querySelector('input[type="email"]')!, {
      target: { value: 'new@example.test' }
    });
    fireEvent.submit(document.querySelector('form')!);
  };
  const field = (label: string) => screen.findByRole('button', { name: new RegExp(label, 'u') });

  it('starts from the buyer who invites, and says it to the server', async () => {
    await invite(ZHEKA);
    expect((await field('Whose helper')).textContent).toContain('Zheka');
    send();
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ helperOf: ZHEKA }))
    );
  });

  it('offers a helper only the buyer they work for', async () => {
    await invite(KATIA);
    const select = await field('Whose helper');
    expect(select.textContent).toContain('Zheka');
    fireEvent.click(select);
    expect((await screen.findAllByRole('option')).map(item => item.textContent)).toEqual(['Zheka']);
    fireEvent.click(screen.getByRole('option', { name: 'Zheka' }));
    send();
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ helperOf: ZHEKA }))
    );
  });

  it('lets who runs the pool choose any buyer', async () => {
    server.as = 'pool';
    await invite(OLENA);
    fireEvent.click(await field('Whose helper'));
    const names = (await screen.findAllByRole('option')).map(item => item.textContent);
    expect(names.length).toBeGreaterThan(2);
    fireEvent.click(screen.getByRole('option', { name: 'Максим' }));
    send();
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ helperOf: MAKSYM }))
    );
  });

  it('while a buyer’s seat is free invites a buyer unless a helper is chosen', async () => {
    await invite(ZHEKA, seats(5));
    const select = await field('Place');
    expect(select.textContent).toContain('Buyer');
    fireEvent.click(select);
    expect((await screen.findAllByRole('option')).map(item => item.textContent)).toEqual([
      'Buyer',
      'Helper · Zheka'
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Buyer' }));
    send();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).not.toHaveProperty('helperOf');
  });

  it('says in words that there is no helper’s place left', async () => {
    server.as = 'pool';
    await invite(OLENA);
    await field('Whose helper');
    create.mockRejectedValue(new TeamApiError('HELPER_SEATS_FULL', false));
    send();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Олена: no helper’s place left, and none in the pool.');
  });

  it('lets a buyer ask for a place right in the refusal', async () => {
    server.share = calmShare({ seats: 1 });
    await invite(ZHEKA);
    await field('Whose helper');
    create.mockRejectedValue(new TeamApiError('HELPER_SEATS_FULL', false));
    send();
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Ask for a place' }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith(POOL_SPACE, 'seats', 1));
    expect(await within(alert).findByText('Asked for a place')).toBeTruthy();
  });

  it('offers no place to ask for to a helper: it is their buyer’s to ask', async () => {
    server.share = calmShare({ seats: 1 });
    await invite(KATIA);
    await field('Whose helper');
    create.mockRejectedValue(new TeamApiError('HELPER_SEATS_FULL', false));
    send();
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('.share-ask')).toBeNull();
  });

  it('without a pool the form is the one it was', async () => {
    server.as = 'none';
    await invite(ROMA);
    await waitFor(() => expect(read).toHaveBeenCalled());
    const form = document.querySelector('form')!;
    expect(form.textContent).not.toMatch(/Whose helper|Place/u);
    expect(form.querySelectorAll('.col-span-full')).toHaveLength(0);
    send();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toEqual({
      teamId: POOL_SPACE,
      email: 'new@example.test',
      initialRole: 'editor'
    });
  });
});
