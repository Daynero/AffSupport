// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamPoolView } from '@video-compressor/shared';
import {
  clearSpaceStorageCaches,
  rememberSpaceBackend,
  spaceStorageApi
} from '../apps/web/src/api/space-storage';
import { AuthContextOverride, type AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import {
  openingOrder,
  poolBar,
  poolScale,
  toBuyGb,
  withChange,
  withChanges
} from '../apps/web/src/team/pool/poolMath';
import { SpacePlanSection } from '../apps/web/src/team/pool/SpacePlanSection';
import { clearPoolPlanReads } from '../apps/web/src/team/pool/usePoolPlan';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import type { TeamTariff } from '../packages/shared/src/team/tariffs';
import {
  buyer,
  calmPool,
  fakePool,
  KATIA,
  MAKSYM,
  OLENA,
  poolBilling,
  poolTariff,
  poolView,
  poolWith,
  POOL_SPACE,
  ROMA,
  ZHEKA,
  type FakePool,
  type FakePoolState
} from './fixtures/team-pool';
import { calmShare, shareSummary } from './fixtures/team-share';

vi.mock('../apps/web/src/team/tariffs/SpaceTariffSection', () => ({
  SpaceTariffSection: () => <div data-testid="old-sections" />
}));
vi.mock('../apps/web/src/team/pool/MySharePanel', () => ({
  MySharePanel: () => <div data-testid="my-share" />
}));

const asking = { used: 57, wantsGb: 20 };
const requestPool = () => poolWith({ [ZHEKA]: asking });
const shortPool = (rest: Partial<FakePoolState> = {}) =>
  poolWith({ [OLENA]: { gb: 55 }, [ZHEKA]: asking, [MAKSYM]: { used: 22, gb: 36 } }, rest);
const emptyPool = (rest: Partial<FakePoolState> = {}) =>
  poolWith({ [OLENA]: { gb: 55 }, [MAKSYM]: { used: 22, gb: 44 } }, rest);

function open(
  state: FakePoolState | FakePool = calmPool(),
  {
    billing = poolBilling(),
    tariff = {},
    space = POOL_SPACE
  }: {
    billing?: ReturnType<typeof poolBilling>;
    tariff?: Partial<TeamTariff>;
    space?: string;
  } = {}
) {
  const pool = 'read' in state ? state : fakePool(state);
  const { pays } = pool.state;
  const me = { user: { id: pays ? ROMA : OLENA, email: 'me@example.test' } } as AuthContextValue;
  const client = { getTeamTariff: async () => poolTariff(tariff) };
  const view = render(
    <AuthContextOverride value={me}>
      <ToastProvider>
        <SpacePlanSection
          teamId={space}
          spaceName="Rara"
          owner={pays}
          client={client}
          pool={pool}
          billing={billing}
        />
      </ToastProvider>
    </AuthContextOverride>
  );
  return { ...view, pool, billing };
}

const row = (name: string) =>
  screen.getByRole('slider', { name: `Частка: ${name}` }).closest('li')!;
const slider = (name: string) => screen.getByRole('slider', { name: `Частка: ${name}` });
const names = () =>
  [...document.querySelectorAll('.pool-who-name')].map(element => element.textContent);
/** A number that runs is there twice: the one said aloud is where it will stop. */
const text = (selector: string) => {
  const copy = document.querySelector(selector)?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('[aria-hidden="true"]').forEach(part => part.remove());
  return copy?.textContent?.replaceAll('\u00a0', ' ').trim();
};
const free = () => text('.pool-left-gb');
/** The space before a unit is one that does not break. */
const words = (name: string) =>
  new RegExp(`^${name.replace(/[$.]/gu, '\\$&').replaceAll(' ', '\\s')}$`, 'u');
const button = (name: string | RegExp, scope: HTMLElement = document.body) =>
  within(scope).queryByRole('button', { name: typeof name === 'string' ? words(name) : name });
const findButton = (name: string) => screen.findByRole('button', { name: words(name) });
/** Both stay in their places when they are not on: out of reach, for the layout's sake. */
const undoOf = (name: string) =>
  row(name).querySelector<HTMLElement>('.pool-undo:not([inert]) button');
const pay = () =>
  [...document.querySelectorAll<HTMLElement>('.pool-swap-side[data-on] button')].find(item =>
    item.textContent?.startsWith('Оплатити')
  );
/** The share by the keyboard: it goes to the server when the keys rest, or the focus leaves. */
function press(name: string, key: string, times = 1) {
  const thumb = slider(name);
  thumb.focus();
  for (let i = 0; i < times; i += 1) fireEvent.keyDown(thumb, { key });
  fireEvent.keyUp(thumb, { key });
  fireEvent.blur(thumb);
}
const signal = () =>
  act(async () => {
    publishSpaceStorageSignal({ teamId: POOL_SPACE, kind: 'usage', folderId: null, revision: 2 });
  });
/** Somebody else's change arrives by the signal. */
const outside = async (pool: FakePool, state: FakePoolState) => {
  pool.state = state;
  await signal();
};

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  // Numbers stand at their value at once, as with less motion asked for.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduce'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {}
  }));
  clearSpaceStorageCaches();
  rememberSpaceBackend(POOL_SPACE, 'r2');
  clearTeamPoolReads();
  clearPoolPlanReads();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the numbers of the pool', () => {
  const whole = (view: TeamPoolView) => {
    const shares = view.people.reduce((sum, person) => sum + person.gb, 0);
    expect(shares + view.commonGb + view.freeGb).toBe(view.paidGb + view.overGb);
    const bar = poolBar(view);
    const parts = bar.people.reduce((sum, part) => sum + part.to - part.from, 0);
    expect(parts + view.freeGb / bar.totalGb + bar.common.to - bar.common.from).toBeCloseTo(1);
  };

  it('add up to what is paid in every state and after every change', () => {
    const states = [
      calmPool(),
      requestPool(),
      shortPool(),
      emptyPool(),
      calmPool({ paidGb: 212 }),
      calmPool({ paidGb: 150 })
    ];
    for (const state of states) {
      const view = poolView(state);
      whole(view);
      whole(withChange(view, { kind: 'gb', id: OLENA, value: 40 }));
      whole(withChange(view, { kind: 'gb', id: OLENA, value: 45 + view.freeGb }));
      whole(
        withChanges(view, [
          { kind: 'gb', id: ZHEKA, value: 58 },
          { kind: 'gb', id: MAKSYM, value: 32 }
        ])
      );
    }
  });

  it('compare on one track, and what is not paid yet stands before the common files', () => {
    const view = poolView(shortPool());
    expect(poolScale(view)).toBe(100);
    expect(poolScale(poolView(calmPool({ paidGb: 260 })))).toBe(200);
    const bar = poolBar(view, 20);
    expect(bar.totalGb).toBe(212);
    expect(bar.unpaid.to).toBe(bar.common.from);
    expect((bar.unpaid.to - bar.unpaid.from) * 212).toBeCloseTo(20);
  });

  it('say how much to buy in what storage is sold by', () => {
    expect(toBuyGb(poolView(shortPool()), 20)).toBe(20);
    expect(toBuyGb(poolView(shortPool()), 20, 20)).toBe(0);
    expect(toBuyGb(poolView(requestPool()), 20)).toBe(0);
    expect(toBuyGb(poolView(emptyPool()), 0)).toBe(10);
    expect(toBuyGb(poolView(calmPool()), 0)).toBe(0);
    expect(toBuyGb(poolView(calmPool({ paidGb: 150 })), 0)).toBe(20);
  });

  it('leave the request as it was when the share goes down, and lessen it when it goes up', () => {
    const view = poolView(requestPool());
    const wants = (value: number) =>
      withChange(view, { kind: 'gb', id: ZHEKA, value }).people.find(p => p.id === ZHEKA)!.wantsGb;
    expect([wants(58), wants(68), wants(84)]).toEqual([20, 12, 0]);
    expect(openingOrder(view.people)[0]).toBe(ZHEKA);
  });
});

describe('who sees what', () => {
  it('the one who pays: the plan and the pool', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Команда' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Пул' })).toBeTruthy();
    expect(screen.queryByTestId('old-sections')).toBeNull();
    expect(names()).toEqual(['Рома', 'Олена', 'Жека', 'Максим']);
    expect(free()).toBe('24 ГБ');
    expect(button('Найбільші файли')).toBeTruthy();
    expect(button('Керує пулом', row('Рома'))).toBeTruthy();
  });

  it('a manager who does not pay: the pool alone, and no choice of who runs it', async () => {
    open(calmPool({ managerId: OLENA, pays: false }));
    expect(await screen.findByRole('heading', { name: 'Пул' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Команда' })).toBeNull();
    expect(within(row('Олена')).getByText('Керує пулом').closest('button')).toBeNull();
    expect(within(row('Рома')).getByText('Власник')).toBeTruthy();
    expect(button('Найбільші файли')).toBeNull();
  });

  it('a buyer: their own share', async () => {
    const pool = fakePool(calmPool({ pays: false }));
    pool.read = async () => ({ pool: true, scope: 'share' }) as never;
    open(pool);
    expect(await screen.findByTestId('my-share')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Пул' })).toBeNull();
  });

  it('no pool, an answer that failed, or Google Drive: the sections as they were', async () => {
    const none = fakePool();
    none.read = async () => ({ pool: false });
    const first = open(none);
    expect(first.container.querySelector('.ui-skeleton')).toBeTruthy();
    expect(await screen.findByTestId('old-sections')).toBeTruthy();
    cleanup();

    clearTeamPoolReads();
    const broken = fakePool();
    broken.read = () => Promise.reject(new Error('network'));
    open(broken);
    expect(await screen.findByTestId('old-sections')).toBeTruthy();
    cleanup();

    const drive = '05791360-0000-4000-8000-0000000000bb';
    rememberSpaceBackend(drive, 'drive');
    const pool = fakePool();
    pool.read = vi.fn(pool.read);
    open(pool, { space: drive });
    expect(screen.getByTestId('old-sections')).toBeTruthy();
    expect(pool.read).not.toHaveBeenCalled();
  });

  it('a word and «Повторити» for a buyer whose share could not be read', async () => {
    const pool = fakePool(calmPool({ pays: false }));
    const { read } = pool;
    pool.read = vi.fn().mockRejectedValue(new Error('offline'));
    open(pool);
    expect(await screen.findByText('Не вдалося прочитати сховище.')).toBeTruthy();
    pool.read = read;
    fireEvent.click(button('Повторити')!);
    expect(await screen.findByRole('heading', { name: 'Пул' })).toBeTruthy();
    expect(screen.queryByText('Не вдалося прочитати сховище.')).toBeNull();
  });

  it('the space’s memory and nothing else for a member of a space without a pool', async () => {
    vi.spyOn(spaceStorageApi, 'storageSummary').mockResolvedValue(shareSummary(calmShare()));
    const pool = fakePool(calmPool({ pays: false }));
    pool.read = async () => ({ pool: false });
    const { container } = open(pool);
    expect(await screen.findByTestId('space-storage-panel')).toBeTruthy();
    expect(container.querySelectorAll('section.space-storage-settings')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Пул' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Команда' })).toBeNull();
    expect(screen.queryByTestId('old-sections')).toBeNull();
  });
});

describe('a share', () => {
  it('shows the new number at once and names the old one to the server', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    let answered = () => {};
    pool.gate = new Promise<void>(done => (answered = done));
    press('Олена', 'ArrowRight', 3);
    await waitFor(() => expect(free()).toBe('21 ГБ'));
    expect(slider('Олена').getAttribute('aria-valuenow')).toBe('48');
    expect(pool.calls).toEqual([['move', OLENA, 'storage', 48, 45, false]]);
    await act(async () => answered());
    expect(free()).toBe('21 ГБ');
  });

  it('goes back with a short word when the server refuses', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    pool.refuse = 'POOL_EMPTY';
    press('Олена', 'ArrowRight');
    await waitFor(() => expect(pool.calls).toHaveLength(1));
    await waitFor(() => expect(free()).toBe('24 ГБ'));
    expect(slider('Олена').getAttribute('aria-valuenow')).toBe('45');
    expect(
      document.querySelectorAll('.toast, [role="alert"], [role="status"]').length
    ).toBeGreaterThan(0);
    expect(undoOf('Олена')).toBeNull();
  });

  it('shows the numbers of somebody quicker and says nothing', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    pool.state = poolWith({ [OLENA]: { gb: 50 } });
    press('Олена', 'ArrowRight');
    await waitFor(() => expect(free()).toBe('19 ГБ'));
    expect(slider('Олена').getAttribute('aria-valuenow')).toBe('50');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is put back by «Повернути», which is there for six seconds', async () => {
    const { pool } = open(requestPool());
    await screen.findByRole('heading', { name: 'Пул' });
    press('Жека', 'ArrowRight', 5);
    await waitFor(() => expect(undoOf('Жека')).toBeTruthy());
    await waitFor(() => expect(pool.state.people[2]!.wantsGb).toBe(15));
    fireEvent.click(undoOf('Жека')!);
    await waitFor(() =>
      expect(pool.calls.at(-1)).toEqual(['move', ZHEKA, 'storage', 60, 65, true])
    );
    await waitFor(() => expect(pool.state.people[2]).toMatchObject({ gb: 60, wantsGb: 20 }));
    expect(undoOf('Жека')).toBeNull();

    vi.useFakeTimers();
    press('Олена', 'ArrowRight');
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(undoOf('Олена')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1_100));
    expect(undoOf('Олена')).toBeNull();
  });

  it('keeps «Повернути» through a press that moves nothing', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    press('Олена', 'ArrowRight');
    await waitFor(() => expect(undoOf('Олена')).toBeTruthy());
    const mouse = { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' } as const;
    act(() => {
      slider('Жека').dispatchEvent(new PointerEvent('pointerdown', { ...mouse, buttons: 1 }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { ...mouse, buttons: 0 }));
    });
    expect(undoOf('Олена')).toBeTruthy();
    expect(pool.calls).toHaveLength(1);
  });

  it('shows the numbers of the server when whoever is being moved has left', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    slider('Олена').focus();
    fireEvent.keyDown(slider('Олена'), { key: 'ArrowRight' });
    expect(free()).toBe('23 ГБ');
    const calm = calmPool();
    await outside(pool, { ...calm, people: calm.people.filter(person => person.id !== OLENA) });
    await waitFor(() => expect(names()).not.toContain('Олена'));
    expect(free()).toBe('69 ГБ');
  });

  it('stays under the hand while the others are renewed', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    slider('Олена').focus();
    fireEvent.keyDown(slider('Олена'), { key: 'ArrowRight' });
    fireEvent.keyDown(slider('Олена'), { key: 'ArrowRight' });
    expect(free()).toBe('22 ГБ');
    await outside(pool, poolWith({ [MAKSYM]: { gb: 34 } }));
    expect(slider('Олена').getAttribute('aria-valuenow')).toBe('47');
    expect(slider('Максим').getAttribute('aria-valuenow')).toBe('34');
    expect(free()).toBe('18 ГБ');
    expect(pool.calls).toEqual([]);
  });

  it('is said to be nearly full by a sign, not by a colour alone', async () => {
    open(requestPool());
    await screen.findByRole('heading', { name: 'Пул' });
    expect(within(row('Жека')).getByRole('img', { name: 'Майже заповнено' })).toBeTruthy();
    expect(within(row('Олена')).queryByRole('img', { name: 'Майже заповнено' })).toBeNull();
  });
});

describe('a request', () => {
  it('is given whole when there is enough', async () => {
    const { pool } = open(requestPool());
    expect(await screen.findByText('просить ще 20 ГБ')).toBeTruthy();
    expect(names()[0]).toBe('Жека');
    fireEvent.click(button('Дати 20 ГБ')!);
    await waitFor(() => expect(free()).toBe('4 ГБ'));
    expect(pool.calls).toEqual([['move', ZHEKA, 'storage', 80, 60, false]]);
    await waitFor(() => expect(pool.state.people[2]!.wantsGb).toBe(0));
    expect(button(/^Дати/u)).toBeNull();
    // The rows keep the places they had at the opening.
    expect(names()[0]).toBe('Жека');
  });

  it('is given in part, and the rest is still asked', async () => {
    const { pool } = open(shortPool());
    fireEvent.click(await findButton('Дати 8 ГБ'));
    expect(await screen.findByText('Усе роздано')).toBeTruthy();
    expect(free()).toBeUndefined();
    expect(pool.state.people[2]).toMatchObject({ gb: 68, wantsGb: 12 });
    expect(await screen.findByText('просить ще 12 ГБ')).toBeTruthy();
    expect(button(/^Дати/u)).toBeNull();
  });

  it('is declined', async () => {
    const { pool } = open(requestPool());
    fireEvent.click(await screen.findByRole('button', { name: 'Відхилити' }));
    await waitFor(() => expect(pool.calls).toEqual([['decline', ZHEKA, 'storage']]));
    expect(button('Відхилити')).toBeNull();
  });

  it('that comes later does not move the rows', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    await outside(pool, requestPool());
    expect(await screen.findByText('просить ще 20 ГБ')).toBeTruthy();
    expect(names()).toEqual(['Рома', 'Олена', 'Жека', 'Максим']);
  });

  it('for a helper’s place is answered with a free one', async () => {
    const { pool } = open(poolWith({ [MAKSYM]: { wantsSeats: 1 } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Дати місце' }));
    await waitFor(() => expect(pool.calls).toEqual([['move', MAKSYM, 'seats', 2, 1, false]]));
    expect(button('Дати місце')).toBeNull();
  });
});

describe('buying more', () => {
  it('puts what is short on the counter, unpaid, and leads to the payment', async () => {
    open(shortPool());
    const buy = await screen.findByRole('button', { name: /^Докупити 20\s?ГБ/u });
    await waitFor(() => expect(buy.textContent).toContain('$1,40'));
    fireEvent.click(buy);
    await waitFor(() => expect(pay()?.textContent).toContain('$1,40'));
    expect(text('.pool-left > .pool-unpaid')).toBe('+20 ГБ');
    expect(button(/^Докупити/u)).toBeNull();
    // One yellow button on the screen, and it is the payment now.
    expect(document.querySelectorAll('.ui-button--solid.ui-color-primary')).toHaveLength(1);
    expect(button('Дати 8 ГБ')).toBeTruthy();
    fireEvent.click(pay()!);
    expect(location.pathname).toBe('/billing');
    expect(location.search).toContain('order=adjust&buyers=4&helpers=6&gb=80');
  });

  it('never shows the price of an earlier choice that came late', async () => {
    const billing = poolBilling();
    const { quote } = billing;
    const late: (() => void)[] = [];
    billing.quote = async (space, order) => {
      const answer = await quote(space, order);
      if (order.kind === 'adjust' && order.storageGb === 70)
        await new Promise<void>(done => late.push(done));
      return answer;
    };
    open(calmPool(), { billing });
    const more = await screen.findByRole('button', { name: 'Більше сховища' });
    fireEvent.click(more);
    await waitFor(() => expect(late).toHaveLength(1));
    fireEvent.click(more);
    await waitFor(() => expect(pay()?.textContent).toContain('$1,40'));
    await act(async () => late[0]!());
    expect(pay()?.textContent).toContain('$1,40');
  });

  it('dims the sum of the choice before while the server counts this one', async () => {
    const billing = poolBilling();
    const { quote } = billing;
    let release = () => {};
    billing.quote = async (space, order) => {
      const answer = await quote(space, order);
      if (order.kind === 'adjust' && order.storageGb === 80)
        await new Promise<void>(done => (release = done));
      return answer;
    };
    const stale = () => pay()?.querySelector('.pool-pay-words')?.hasAttribute('data-stale');
    open(calmPool(), { billing });
    const more = await screen.findByRole('button', { name: 'Більше сховища' });
    fireEvent.click(more);
    await waitFor(() => expect(pay()?.textContent).toContain('$0,70'));
    expect(stale()).toBe(false);
    fireEvent.click(more);
    expect(stale()).toBe(true);
    await waitFor(() => expect(billing.quote).toBeTruthy());
    await act(async () => new Promise<void>(done => setTimeout(done, 300)));
    expect(stale()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(stale()).toBe(false));
    expect(pay()?.textContent).toContain('$1,40');
  });

  it('tells nobody a price the server has not named', async () => {
    const billing = poolBilling();
    billing.quote = async () => {
      throw new Error('offline');
    };
    open(shortPool(), { billing });
    const buy = await screen.findByRole('button', { name: /^Докупити 20\s?ГБ$/u });
    await act(async () => new Promise<void>(done => setTimeout(done, 300)));
    expect(buy.querySelector('.pool-buy-price')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('button', { name: /^Докупити 20\s?ГБ$/u })).toBe(buy);
  });

  it('reads the plan again when it could not be read, and what is paid is not to pay', async () => {
    const { pool, billing } = open(shortPool());
    fireEvent.click(await screen.findByRole('button', { name: /^Докупити 20/u }));
    await waitFor(() => expect(pay()?.textContent).toContain('$'));
    const { overview } = billing;
    let down = true;
    billing.overview = async () => {
      if (down) throw new Error('offline');
      return overview();
    };
    billing.overviewNow = poolBilling({ storageGb: 80 }).overviewNow;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await outside(pool, shortPool({ paidGb: 212 }));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(free()).toBe('28 ГБ');
    down = false;
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(pay()).toBeUndefined());
    expect(document.querySelector('.pool-left > .pool-unpaid')).toBeNull();
  });

  it('says that the plan has no more where only «Відхилити» is left', async () => {
    // Six thousand gigabytes are the last step of the price list; nothing of the pool is left.
    const most = poolBilling({ storageGb: 6_000 });
    open(poolWith({ [ZHEKA]: { used: 6_000, gb: 6_024, wantsGb: 50 } }, { paidGb: 6_132 }), {
      billing: most
    });
    expect(await screen.findByText('Тариф більшого не дає')).toBeTruthy();
    expect(button('Відхилити', row('Жека'))).toBeTruthy();
    expect(button(/^Докупити/u, row('Жека'))).toBeNull();
  });

  it('lets the manager ask the owner for more than before, and take it back', async () => {
    const asked = { managerId: OLENA, pays: false, buy: { gb: 10, by: OLENA } };
    const { pool } = open(
      poolWith(
        { [OLENA]: { gb: 55 }, [ZHEKA]: { used: 57, wantsGb: 90 }, [MAKSYM]: { gb: 36 } },
        asked
      )
    );
    const more = await screen.findByRole('button', { name: /^Попросити докупити/u });
    const gb = Number(/(\d+)\s?ГБ/u.exec(more.textContent!)![1]);
    expect(gb).toBeGreaterThan(10);
    fireEvent.click(more);
    expect(await screen.findByText('Попрошено: Рома')).toBeTruthy();
    expect(pool.calls).toEqual([['ask', 'buy', gb]]);
    fireEvent.click(button('Скасувати')!);
    await waitFor(() => expect(pool.calls.at(-1)).toEqual(['ask', 'buy', 0]));
    expect(await screen.findByRole('button', { name: /^Попросити докупити/u })).toBeTruthy();
  });

  it('takes the choice off when the payment has come', async () => {
    const { pool, billing } = open(shortPool());
    fireEvent.click(await screen.findByRole('button', { name: /^Докупити 20/u }));
    await waitFor(() => expect(pay()?.textContent).toContain('$'));
    billing.overviewNow = poolBilling({ storageGb: 80 }).overviewNow;
    await outside(pool, shortPool({ paidGb: 212 }));
    await waitFor(() => expect(free()).toBe('28 ГБ'));
    await waitFor(() => expect(pay()).toBeUndefined());
    expect(document.querySelector('.pool-left > .pool-unpaid')).toBeNull();
    expect(button('Дати 20 ГБ')).toBeTruthy();
  });

  it('is asked of the owner by a manager who does not pay', async () => {
    const { pool } = open(shortPool({ managerId: OLENA, pays: false }));
    fireEvent.click(await findButton('Попросити докупити 20 ГБ'));
    expect(await screen.findByText('Попрошено: Рома')).toBeTruthy();
    expect(pool.calls).toEqual([['ask', 'buy', 20]]);
    expect(button(/^Попросити/u)).toBeNull();
  });

  it('shows the owner what the manager asks for, with the same button', async () => {
    const { pool } = open(emptyPool({ managerId: OLENA, buy: { gb: 20, by: OLENA } }));
    expect(await screen.findByText('Олена просить докупити')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /^Докупити 20/u })).toBeTruthy();
    fireEvent.click(button('Відхилити')!);
    await waitFor(() => expect(pool.calls).toEqual([['decline', OLENA, 'buy']]));
  });

  it('offers nothing while paying is closed', async () => {
    const billing = poolBilling();
    billing.overviewNow = { enabled: false };
    open(shortPool(), { billing });
    expect(await screen.findByRole('heading', { name: 'Команда' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Пул' })).toBeTruthy();
    expect(button('Більше сховища')).toBeNull();
    expect(button(/^Докупити/u)).toBeNull();
    expect(button('Дати 8 ГБ')).toBeTruthy();
  });

  it('keeps the word of the days of grace beside the date', async () => {
    open(calmPool(), { tariff: { state: 'grace' } });
    expect(await screen.findByText('Після строку')).toBeTruthy();
  });
});

describe('helpers and whoever runs the pool', () => {
  it('gives a free place and takes back an empty one, never a taken one', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    expect(button('Олена: забрати порожнє місце помічника')).toBeNull();
    fireEvent.click(button('Олена: додати місце помічника')!);
    await waitFor(() => expect(pool.calls).toEqual([['move', OLENA, 'seats', 3, 2, false]]));
    expect(button(/додати місце помічника/u)).toBeNull();
    fireEvent.click(button('Жека: забрати порожнє місце помічника')!);
    await waitFor(() => expect(pool.calls.at(-1)).toEqual(['move', ZHEKA, 'seats', 1, 2, false]));
    expect(button('Рома: додати місце помічника')).toBeTruthy();
  });

  it('shows an invited helper in the place they will take', async () => {
    open(
      poolWith({
        [ROMA]: { seats: 1, invited: [{ id: buyer(21).id, email: 'nazar@example.test' }] }
      })
    );
    await screen.findByRole('heading', { name: 'Пул' });
    const seat = within(row('Рома')).getByRole('img', { name: 'nazar@example.test, запрошено' });
    expect(seat.classList.contains('is-invited')).toBe(true);
    expect(button('Рома: забрати порожнє місце помічника')).toBeNull();
  });

  it('chooses a buyer or a helper, and the owner again', async () => {
    const { pool } = open();
    await screen.findByRole('heading', { name: 'Пул' });
    fireEvent.click(button('Керує пулом')!);
    fireEvent.click(await screen.findByText(/^Катя/u));
    await waitFor(() => expect(pool.calls).toEqual([['setManager', KATIA]]));
    expect(await within(row('Олена')).findByRole('button', { name: 'Керує Катя' })).toBeTruthy();
    expect(within(row('Рома')).getByText('Власник')).toBeTruthy();
    fireEvent.click(button('Керує Катя')!);
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByText('Рома'));
    await waitFor(() => expect(pool.calls.at(-1)).toEqual(['setManager', null]));
  });
});

describe('teams of other sizes', () => {
  it('one buyer without helpers, and many of them', async () => {
    open({ ...calmPool({ paidGb: 40, seats: 0, commonGb: 0 }), people: [buyer(1, { gb: 40 })] });
    await screen.findByRole('heading', { name: 'Пул' });
    expect(names()).toEqual(['Баєр 1']);
    // Not «Вільно 0 ГБ»: right after the purchase it read as if nothing had been bought.
    expect(screen.getByText('Усе роздано')).toBeTruthy();
    expect(free()).toBeUndefined();
    expect(button(/^Докупити 10/u)).toBeTruthy();
    cleanup();
    clearTeamPoolReads();
    open({
      ...calmPool({ paidGb: 400 }),
      people: Array.from({ length: 14 }, (_, index) => buyer(index + 1))
    });
    await screen.findByRole('heading', { name: 'Пул' });
    expect(names()).toHaveLength(14);
  });

  it('a person without a name, and shares over what is paid', async () => {
    open({
      ...calmPool({ paidGb: 30, commonGb: 2 }),
      people: [buyer(1, { name: null, used: 30, gb: 36 })]
    });
    await screen.findByRole('heading', { name: 'Пул' });
    expect(names()[0]).toBeTruthy();
    expect(text('.pool-over')).toBe('понад тариф 8 ГБ');
    expect(free()).toBe('0 ГБ');
  });
});
