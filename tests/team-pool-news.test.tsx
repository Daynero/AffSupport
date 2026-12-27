// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { TeamPool } from '@video-compressor/shared';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { ToastProvider } from '../apps/web/src/components/toast';
import { usePoolNews } from '../apps/web/src/team/pool/usePoolNews';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import {
  calmPool,
  fakePool,
  MAKSYM,
  OLENA,
  POOL_SPACE,
  poolWith,
  ZHEKA,
  type FakePool,
  type FakePoolState
} from './fixtures/team-pool';
import { calmShare, shareView, type FakeShare } from './fixtures/team-share';

/**
 * The pool where people work: the number of those who ask, and a word when somebody asks or when
 * what was asked for is given.
 */

let pool: FakePool;
let share: FakeShare | null;
let read: MockInstance<typeof teamPoolApi.read>;

const signal = () =>
  act(async () => {
    publishSpaceStorageSignal({ teamId: POOL_SPACE, kind: 'usage', folderId: null, revision: 2 });
  });
/** Signals one after another are read together: the clock goes over that while. */
const outside = async (change: { pool?: FakePoolState; share?: FakeShare }) => {
  if (change.pool) pool.state = change.pool;
  if (change.share) share = change.share;
  await signal();
  await act(async () => vi.advanceTimersByTimeAsync(2_100));
};

function Header({ settingsOpen }: { settingsOpen: boolean }) {
  return <output data-testid="asking">{usePoolNews(POOL_SPACE, settingsOpen)}</output>;
}
async function open(settingsOpen = false) {
  const page = (on: boolean) => (
    <ToastProvider>
      <Header settingsOpen={on} />
    </ToastProvider>
  );
  const view = render(page(settingsOpen));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  return { settings: (on: boolean) => view.rerender(page(on)) };
}
const asking = () => screen.getByTestId('asking').textContent;
const said = () => [...document.querySelectorAll('.ui-toast-text')].map(toast => toast.textContent);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.setItem('language', 'uk');
  clearSpaceStorageCaches();
  clearTeamPoolReads();
  rememberSpaceBackend(POOL_SPACE, 'r2');
  pool = fakePool(calmPool());
  share = null;
  read = vi
    .spyOn(teamPoolApi, 'read')
    .mockImplementation(async (team): Promise<TeamPool> =>
      share ? shareView(share) : pool.read(team)
    );
  vi.spyOn(teamPoolApi, 'move').mockImplementation((...args) => pool.move(...args));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearSpaceStorageCaches();
  clearTeamPoolReads();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('who runs the pool', () => {
  it('sees how many ask, and what was asked before is not told again', async () => {
    pool.state = poolWith(
      { [ZHEKA]: { wantsGb: 20 }, [MAKSYM]: { wantsSeats: 1 } },
      { managerId: OLENA, buy: { gb: 10, by: OLENA } }
    );
    await open();
    expect(asking()).toBe('3');
    expect(said()).toEqual([]);
  });

  it('is told of an ask and gives it with one press', async () => {
    await open();
    expect(asking()).toBe('0');
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 20 } }) });
    expect(asking()).toBe('1');
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/Жека.*20\sГБ/u);
    fireEvent.click(screen.getByRole('button', { name: /^Дати 20\sГБ$/u }));
    await waitFor(() => expect(pool.calls).toEqual([['move', ZHEKA, 'storage', 80, 60, false]]));
    await waitFor(() => expect(asking()).toBe('0'));
  });

  it('is told of the same ask once, and again when it grows', async () => {
    await open();
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 10 } }) });
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 10, used: 47 } }) });
    expect(said()).toHaveLength(1);
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 20, used: 47 } }) });
    expect(said().at(-1)).toMatch(/20\sГБ/u);
  });

  it('is led to the settings where the pool has less than is asked', async () => {
    await open();
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 90 } }) });
    expect(screen.queryByRole('button', { name: /^Дати/u })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Налаштування простору' }));
    expect(`${location.pathname}${location.search}`).toContain(POOL_SPACE);
    expect(`${location.pathname}${location.search}`).toContain('settings');
    expect(pool.calls).toEqual([]);
  });

  it('gives a helper’s place the same way', async () => {
    await open();
    await outside({ pool: poolWith({ [MAKSYM]: { wantsSeats: 1 } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Дати місце' }));
    await waitFor(() => expect(pool.calls).toEqual([['move', MAKSYM, 'seats', 2, 1, false]]));
  });

  it('is told why, when what is pressed is refused', async () => {
    await open();
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 20 } }) });
    pool.refuse = 'POOL_EMPTY';
    fireEvent.click(screen.getByRole('button', { name: /^Дати 20/u }));
    await waitFor(() => expect(document.querySelector('.ui-toast-error')).toBeTruthy());
  });

  it('who pays is told what the manager asks to buy; a manager who does not is not', async () => {
    await open();
    await outside({ pool: calmPool({ managerId: OLENA, buy: { gb: 10, by: OLENA } }) });
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain('Олена просить докупити');
    expect(asking()).toBe('1');
    cleanup();
    clearTeamPoolReads();
    pool.state = calmPool({ managerId: OLENA, pays: false });
    await open();
    await outside({
      pool: calmPool({ managerId: OLENA, pays: false, buy: { gb: 10, by: OLENA } })
    });
    expect(said()).toEqual([]);
    expect(asking()).toBe('0');
  });

  it('with the settings open is told nothing: the pool itself is on screen', async () => {
    const { settings } = await open(true);
    await outside({ pool: poolWith({ [ZHEKA]: { wantsGb: 20 } }) });
    expect(asking()).toBe('1');
    expect(said()).toEqual([]);
    settings(false);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(said()).toEqual([]);
  });
});

describe('a buyer', () => {
  it('is told what was given of what they asked for', async () => {
    share = calmShare({ wantsGb: 20, wantsSeats: 1 });
    await open();
    expect(asking()).toBe('0');
    await outside({ share: calmShare({ gb: 80, wantsSeats: 1 }) });
    expect(said()).toEqual([expect.stringContaining('Вам дали ще 20 ГБ')]);
    await outside({ share: calmShare({ gb: 80, seats: 3 }) });
    expect(said().at(-1)).toContain('Вам дали місце помічника');
  });

  it('is told nothing of a change they did not ask for, and the header reads none', async () => {
    share = calmShare();
    await open();
    expect(read).toHaveBeenCalledTimes(1);
    await outside({ share: calmShare({ gb: 80 }) });
    expect(said()).toEqual([]);
    // Nobody asks and nobody can be asked: an upload of a hundred files costs no reads.
    expect(read).toHaveBeenCalledTimes(1);
  });
});
