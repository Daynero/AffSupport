// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingTrialClient } from '../apps/web/src/api/billing-trial';
import type { BillingTrialAdminClient } from '../apps/web/src/api/billing-trial-admin';
import type { CrewShares as Shares, CrewSharesClient } from '../apps/web/src/api/crew-shares';
import { parseCrewShares } from '../apps/web/src/api/crew-shares';
import { TeamApiError } from '../apps/web/src/api/team';
import BillingPage from '../apps/web/src/billing/BillingPage';
import { billingRoute } from '../apps/web/src/billing/route';
import { BillingTrialCard } from '../apps/web/src/pages/admin/BillingTrialCard';
import { CrewShares } from '../apps/web/src/team/crew/CrewShares';
import { ToastProvider } from '../apps/web/src/components/toast';
import { SpaceTariffSection } from '../apps/web/src/team/tariffs/SpaceTariffSection';
import { parseTeamTariff } from '../packages/shared/src/team/tariffs';
import {
  BILLING_SPACE,
  billingInvoice,
  billingOverview,
  billingSubscription,
  fakeBilling,
  type FakeBilling
} from './fixtures/billing';

function Page({ client, trial }: { client: FakeBilling; trial: BillingTrialClient }) {
  const [route, setRoute] = React.useState(location.pathname + location.search);
  React.useEffect(() => {
    const moved = () => setRoute(location.pathname + location.search);
    window.addEventListener('popstate', moved);
    window.addEventListener('wishly-navigation', moved);
    return () => {
      window.removeEventListener('popstate', moved);
      window.removeEventListener('wishly-navigation', moved);
    };
  }, []);
  return <BillingPage route={route} client={client} trial={trial} />;
}
const open = (client: FakeBilling, trial: BillingTrialClient, route: string) => {
  history.replaceState(null, '', route);
  return render(<Page client={client} trial={trial} />);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole('button', { name })).toBeNull();

/** The server's side of a press, as the invoice shows it after. */
function playing(client: FakeBilling) {
  const presses: string[] = [];
  const trial: BillingTrialClient = {
    play: async (id, action) => {
      presses.push(action);
      const due = client.invoices.get(id)!.dueCents;
      client.set(
        id,
        {
          pay: { status: 'paid' as const, receivedCents: due, underpaid: false },
          half: { status: 'review' as const, receivedCents: due / 2, underpaid: true },
          pending: { status: 'processing' as const },
          fail: { status: 'failed' as const },
          refund: { status: 'refunded' as const }
        }[action]
      );
      return true;
    },
    rewind: () => Promise.reject(new Error('not here'))
  };
  return { trial, presses };
}

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('an invoice of the trial', () => {
  const invoice = billingInvoice({ trial: true, planCode: 'lead', buyers: 2, dueCents: 5000 });
  const place = billingRoute({ screen: 'invoice', invoice: invoice.id, transaction: null });
  const start = (change = {}) => {
    const client = fakeBilling();
    client.invoices.set(invoice.id, { ...invoice, ...change });
    const overview = vi.spyOn(client, 'overview');
    return { client, overview, ...playing(client) };
  };

  it('is paid, and then returned, and the page hears of both', async () => {
    const { client, trial, presses, overview } = start();
    open(client, trial, place);
    fireEvent.click(await screen.findByRole('button', { name: 'Оплатити $50' }));
    expect(await screen.findByRole('button', { name: 'Повернути гроші' })).toBeTruthy();
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(2));
    fireEvent.click(button('Повернути гроші'));
    expect(await screen.findByRole('heading', { name: 'Гроші повернено' })).toBeTruthy();
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(3));
    expect(presses).toEqual(['pay', 'refund']);
  });

  it('goes by halves, and the rest is asked for', async () => {
    const { client, trial, presses } = start();
    open(client, trial, place);
    fireEvent.click(await screen.findByRole('button', { name: 'Половина суми' }));
    fireEvent.click(await screen.findByRole('button', { name: /\$25/u }));
    expect(await screen.findByRole('button', { name: 'Повернути гроші' })).toBeTruthy();
    expect(presses).toEqual(['half', 'pay']);
  });

  it('waits for money on its way, and says when it is refused', async () => {
    const { client, trial, presses } = start();
    open(client, trial, place);
    fireEvent.click(await screen.findByRole('button', { name: 'Гроші в дорозі' }));
    await waitFor(() => noButton('Гроші в дорозі'));
    fireEvent.click(button('Відмова'));
    expect(await screen.findByRole('heading', { name: 'Оплата не пройшла' })).toBeTruthy();
    expect(presses).toEqual(['pending', 'fail']);
  });

  it('says it when the press is not taken or did not get there', async () => {
    const { client } = start();
    const play = vi
      .fn<BillingTrialClient['play']>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('offline'));
    open(client, { play, rewind: vi.fn() }, place);
    fireEvent.click(await screen.findByRole('button', { name: 'Оплатити $50' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Оплата зараз недоступна.');
    fireEvent.click(button('Оплатити $50'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).not.toBe('Оплата зараз недоступна.')
    );
  });

  it('gives none of it to a real one', async () => {
    const { client, trial } = start({ trial: undefined, checkoutUrl: 'https://pay.example/1' });
    open(client, trial, place);
    await screen.findByRole('button', { name: 'Оплатити $50' });
    noButton('Половина суми');
    expect(screen.queryByText('Обкатка')).toBeNull();
  });
});

describe('a plan of the trial', () => {
  const plan = billingSubscription({ planCode: 'lead', buyers: 3, daysLeft: 12 });
  const home = billingRoute({ screen: 'home', space: BILLING_SPACE });
  const overview = (rest = {}, subscription = plan) =>
    billingOverview({
      trial: true,
      bonusCents: 300,
      maxSpaces: 3,
      spaces: [{ id: BILLING_SPACE, name: 'Goor', storage: true, subscription }],
      ...rest
    });

  it('goes ahead by days, and sells neither cells nor a second space', async () => {
    const rewind = vi.fn(async () => overview({}, { ...plan, daysLeft: 5 }));
    open(fakeBilling(overview()), { play: vi.fn(), rewind }, home);
    fireEvent.click(await screen.findByRole('button', { name: '7 днів' }));
    expect(await screen.findByText(/залишилось 5 днів|5 днів/u)).toBeTruthy();
    expect(rewind).toHaveBeenCalledWith(7);
    expect(screen.queryByText('Додати чарунки')).toBeNull();
    expect(screen.queryByText('Бонус')).toBeNull();
    noButton('Додати простір');
  });

  it('says why it cannot go ahead', async () => {
    const rewind = () => Promise.reject(new TeamApiError('CREW_NOT_ALONE', false));
    open(fakeBilling(overview()), { play: vi.fn(), rewind }, home);
    fireEvent.click(await screen.findByRole('button', { name: '1 день' }));
    expect((await screen.findByRole('alert')).textContent).toContain('чужих просторів');
  });

  it('leaves a plan somebody was given as it was', async () => {
    open(
      fakeBilling(overview({}, { ...plan, source: 'manual' })),
      { play: vi.fn(), rewind: vi.fn() },
      home
    );
    await screen.findByRole('heading', { name: 'Goor' });
    noButton('7 днів');
    expect(screen.queryByText('Обкатка')).toBeNull();
  });
});

const amount = (gb: number, buyers: number, helpers: number) => ({ gb, buyers, helpers });
const reply = (free = amount(40, 1, 0)) => ({
  role: 'head',
  held: true,
  until: '2027-01-28',
  needs: amount(60, 3, 1),
  pool: amount(120, 4, 2),
  free,
  spaces: [
    { id: 'a', name: 'Goor', owner: 'daynero', own: true, usedGb: 12, usedBuyers: 1, people: 2 },
    { id: 'b', name: 'Обід', owner: 'sova', own: false, usedGb: 30, usedBuyers: 2, people: 2 }
  ].map((space, index) => ({ ...space, ...(index ? amount(30, 2, 1) : amount(50, 1, 1)) }))
});

describe('the shares of a team', () => {
  const head = parseCrewShares(reply())!;
  const show = (client: CrewSharesClient) => render(<CrewShares teamId="a" client={client} />);
  const row = async (name: string) =>
    within((await screen.findByText(name)).closest('li') as HTMLElement);

  it('are read whole or not at all', () => {
    expect(head).toMatchObject({ role: 'head', shared: { pool: { gb: 120 } } });
    expect(parseCrewShares({ ...reply(), free: null })).toBeNull();
    expect(parseCrewShares({ ...reply(), needs: { gb: 1 } })).toBeNull();
    // Joined a moment ago and given nothing yet.
    const spaces = [...reply().spaces, { id: 'c', name: 'Нова', gb: null }];
    expect(parseCrewShares({ ...reply(), spaces })).toEqual(head);
    expect(parseCrewShares({ role: 'head', held: false, needs: amount(1, 1, 0) })).toEqual({
      role: 'head',
      needs: amount(1, 1, 0),
      shared: null
    });
    expect(parseCrewShares({ role: 'joined', ...amount(5, 1, 0) })).toEqual({
      role: 'joined',
      ...amount(5, 1, 0)
    });
    expect(parseCrewShares({ role: 'none' })).toEqual({ role: 'none' });
    expect(parseCrewShares(null)).toBeNull();
  });

  it('move a place at once, one after another, and end as the server says', async () => {
    const sent: Parameters<CrewSharesClient['give']>[] = [];
    const done: (() => void)[] = [];
    const give = (...args: Parameters<CrewSharesClient['give']>) => {
      sent.push(args);
      return new Promise<Shares>(resolve =>
        done.push(() => resolve(parseCrewShares(reply(amount(40, 0, 1)))!))
      );
    };
    show({ read: async () => head, give });
    const second = await row('Обід');
    fireEvent.click(second.getByRole('button', { name: 'Обід: Більше баєрів' }));
    // Nothing is free any more, so nobody can add one.
    expect(second.getByRole('button', { name: 'Обід: Більше баєрів' })).toHaveProperty(
      'disabled',
      true
    );
    fireEvent.click(second.getByRole('button', { name: 'Обід: Менше помічників' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    done[0]!();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toEqual([
      ['a', 'b', amount(30, 3, 1)],
      ['a', 'b', amount(30, 3, 0)]
    ]);
    done[1]!();
    await waitFor(() => expect(second.getAllByText('2')).toBeTruthy());
  });

  it('do not take a place somebody sits on', async () => {
    show({ read: async () => head, give: vi.fn() });
    const own = await row('Goor');
    expect(own.getByRole('button', { name: 'Goor: Менше баєрів' })).toHaveProperty(
      'disabled',
      true
    );
    expect(own.getByRole('button', { name: 'Goor: Менше помічників' })).toHaveProperty(
      'disabled',
      true
    );
  });

  it('go back when the server refuses, and it says why', async () => {
    const read = vi.fn(async () => head);
    show({
      read,
      give: () => Promise.reject(new TeamApiError('CREW_NO_SEATS', false))
    });
    const second = await row('Обід');
    fireEvent.click(second.getByRole('button', { name: 'Обід: Більше баєрів' }));
    expect((await screen.findByRole('alert')).textContent).toContain('місць уже немає');
    expect(read).toHaveBeenCalledTimes(2);
    expect(second.getByRole('button', { name: 'Обід: Більше баєрів' })).toHaveProperty(
      'disabled',
      false
    );
  });

  it('show whoever joined their own, and a space of no team nothing', async () => {
    const give = vi.fn();
    show({ read: async () => ({ role: 'joined', ...amount(30, 2, 1) }), give });
    expect(await screen.findByText('30 ГБ · 2 баєри · 1 помічник')).toBeTruthy();
    cleanup();
    const read = vi.fn(async () => null);
    const { container } = show({ read, give });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('say what the team needs before there is a plan for it', async () => {
    show({
      read: async () => ({ role: 'head', needs: amount(60, 3, 1), shared: null }),
      give: vi.fn()
    });
    expect(await screen.findByText('Команді треба: 60 ГБ · 3 баєри · 1 помічник')).toBeTruthy();
  });
});

describe('the plan of a space on a team', () => {
  const RENEW = 'Продовжити чи додати місця — написати адміністратору';
  const answer = {
    state: 'active',
    planCode: 'lead',
    planNameUk: 'Команда',
    planNameEn: 'Team',
    seatsTotal: 3,
    seatsUsed: 2,
    isOwner: true,
    current: true
  };
  const show = (onTeam?: unknown) =>
    render(
      <ToastProvider>
        <SpaceTariffSection
          teamId={BILLING_SPACE}
          spaceName="Alpha"
          client={{ getTeamTariff: async () => parseTeamTariff({ ...answer, onTeam })! }}
        />
      </ToastProvider>
    );

  it('says whose it is and that the days of one’s own wait, and offers nothing to renew', async () => {
    show({ home: 'Soty', stands: true, ownDaysLeft: 6 });
    expect(await screen.findByText('Команда · Soty')).toBeTruthy();
    expect(screen.getByText('Власний тариф чекає: 6 днів')).toBeTruthy();
    expect(screen.queryByText(RENEW)).toBeNull();
  });

  it('says how many are left when they go by, and nothing when there are none', async () => {
    show({ home: 'Soty', stands: false, ownDaysLeft: 6 });
    expect(await screen.findByText('Власний тариф: 6 днів')).toBeTruthy();
    cleanup();
    for (const ownDaysLeft of [null, 0, -9]) {
      show({ home: 'Soty', stands: true, ownDaysLeft });
      expect(await screen.findByText('Команда · Soty')).toBeTruthy();
      expect(screen.queryByText(/Власний тариф/)).toBeNull();
      cleanup();
    }
  });

  it('is as it was for a space on its own plan, and for an answer without a name', async () => {
    for (const onTeam of [undefined, null, { stands: true }]) {
      show(onTeam);
      expect(await screen.findByText('Команда')).toBeTruthy();
      expect(screen.getByText(RENEW)).toBeTruthy();
      cleanup();
    }
  });
});

describe('the trial in the administration', () => {
  const person = {
    userId: 'u1',
    email: 'head@example.com',
    startedOn: null,
    teamId: 'a',
    spaceName: 'Goor',
    planCode: 'lead',
    endsOn: '2027-01-28'
  };
  const admin = (rest: Partial<BillingTrialAdminClient> = {}): BillingTrialAdminClient => ({
    read: async () => ({ enabled: false, people: [person] }),
    setEnabled: vi.fn(async on => ({ enabled: on, people: [person] })),
    setPerson: vi.fn(async (_id, on) => ({ enabled: true, people: on ? [person] : [] })),
    find: async () => null,
    needs: vi.fn(async () => amount(340, 12, 5)),
    ...rest
  });

  it('switches, takes a person off, and counts what everybody needs', async () => {
    const client = admin();
    render(<BillingTrialCard tariffs={[]} client={client} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Обкатка тарифів' }));
    await waitFor(() => expect(client.setEnabled).toHaveBeenCalledWith(true));
    fireEvent.click(button('Порахувати'));
    expect(await screen.findByText('340 ГБ · 12 баєрів · 5 помічників')).toBeTruthy();
    fireEvent.click(button('Прибрати'));
    await waitFor(() => expect(client.setPerson).toHaveBeenCalledWith('u1', false));
    await waitFor(() => expect(screen.queryByText('head@example.com')).toBeNull());
  });

  it('keeps a width for every column, so a phone scrolls and cuts no button', async () => {
    render(<BillingTrialCard tariffs={[]} client={admin()} />);
    const table = await screen.findByRole('table');
    expect(table.style.getPropertyValue('--ui-table-columns')).not.toContain('minmax(0');
  });

  it('says so when nobody has this address, and has no card on an older server', async () => {
    const { container } = render(<BillingTrialCard tariffs={[]} client={admin()} />);
    fireEvent.change(await screen.findByLabelText(/email/iu), {
      target: { value: 'nobody@example.com' }
    });
    fireEvent.submit(container.querySelector('form')!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    cleanup();
    const read = vi.fn(async () => null);
    const old = render(<BillingTrialCard tariffs={[]} client={admin({ read })} />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(old.container.textContent).toBe('');
  });
});
