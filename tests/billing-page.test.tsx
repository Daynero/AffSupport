// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '../apps/web/src/analytics/service';
import { crewPeopleApi } from '../apps/web/src/api/crew-people';
import BillingPage from '../apps/web/src/billing/BillingPage';
import { billingRoute } from '../apps/web/src/billing/route';
import {
  BILLING_SPACE,
  billingInvoice,
  billingOverview,
  billingSubscription,
  fakeBilling,
  type FakeBilling
} from './fixtures/billing';

const ORDER = billingRoute({
  screen: 'order',
  space: BILLING_SPACE,
  order: { kind: 'plan', planCode: 'solo', buyers: 1, helpers: 0, storageGb: 0, period: 'month' }
});

/** The page under the real address bar: `navigateTo` moves it, as in the product. */
function Page({ client }: { client: FakeBilling }) {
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
  return <BillingPage route={route} client={client} />;
}
const open = (client: FakeBilling, route: string) => {
  history.replaceState(null, '', route);
  return render(<Page client={client} />);
};
const address = () => location.pathname + location.search;

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('choosing a plan', () => {
  it('counts the price from the list and carries the choice to the order', async () => {
    const client = fakeBilling();
    open(client, '/billing');
    const lead = await screen.findByRole('button', { name: /Команда/u, pressed: false });
    fireEvent.click(lead);
    const more = screen.getByRole('button', { name: 'Більше людей' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('button', { name: /^Далі/u }));
    await waitFor(() => expect(address()).toContain('plan=lead'));
    // One more of a team is a whole place, and the address says it as it always did.
    expect(address()).toContain('buyers=3');
    expect(await screen.findByRole('heading', { name: 'Оплата' })).toBeTruthy();
  });

  it('reports each screen once per arrival, and nothing that was chosen on it', async () => {
    const track = vi.spyOn(analytics, 'track');
    open(fakeBilling(), '/billing?new=1&plan=lead');
    const next = await screen.findByRole('button', { name: /^Далі/u });
    fireEvent.click(screen.getByRole('button', { name: 'Більше людей' }));
    fireEvent.click(next);
    await screen.findByRole('heading', { name: 'Оплата' });
    expect(track.mock.calls.filter(([name]) => name === 'billing_screen_viewed')).toEqual([
      ['billing_screen_viewed', { screen_identifier: 'plans' }],
      ['billing_screen_viewed', { screen_identifier: 'order' }]
    ]);
  });

  it('says the storage in gigabytes, not as a place on the slider', async () => {
    open(fakeBilling(), '/billing');
    fireEvent.click(await screen.findByRole('button', { name: 'Більше пам’яті' }));
    await waitFor(() =>
      expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('10\u00a0ГБ')
    );
  });

  it('comes back from the order to the plan as it was left', async () => {
    open(fakeBilling(), '/billing');
    fireEvent.click(await screen.findByRole('button', { name: /Команда/u, pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Більше людей' }));
    fireEvent.click(screen.getByRole('button', { name: /^Далі/u }));
    await screen.findByRole('heading', { name: 'Оплата' });
    // The address before the order keeps the choice, for «Назад» of the browser too.
    fireEvent.click(screen.getByRole('button', { name: /^Назад/u }));
    await waitFor(() => expect(address()).toContain('buyers=3'));
    expect(address()).not.toContain('screen=order');
    expect(await screen.findByRole('button', { name: /Команда/u, pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Далі/u }));
    await screen.findByRole('heading', { name: 'Оплата' });
    expect(address()).toContain('buyers=3');
  });

  it('counts people, whatever each of them brings to the plan', async () => {
    open(fakeBilling(), '/billing');
    const chosen = (await screen.findByRole('button', { name: /Соло/u, pressed: true })).closest(
      'section'
    )!;
    expect(within(chosen).getByText('1 людина')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Більше людей' }));
    expect(within(chosen).getByText('2 людини')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Далі/u }));
    await waitFor(() => expect(address()).toContain('helpers=1'));
    expect(document.body.textContent).not.toMatch(/баєр|помічник|сховищ/iu);
  });

  it('adds to a plan that stays with no payment, and offers no other instead', async () => {
    const stays = { planCode: 'lead', buyers: 4, source: 'manual', monthCents: null } as const;
    const plan = billingSubscription({
      ...stays,
      endsOn: '2099-12-31',
      daysLeft: 9999,
      stays: true
    });
    const client = fakeBilling(
      billingOverview({
        spaces: [{ id: BILLING_SPACE, name: 'Goor', storage: true, subscription: plan }]
      })
    );
    const buy = vi.spyOn(crewPeopleApi, 'buy').mockResolvedValue({ role: 'none' });
    // Asked for the plans, the page still shows what there is.
    open(client, `/billing?space=${BILLING_SPACE}&view=plans`);
    expect(await screen.findByText('Команда, 4 людини')).toBeTruthy();
    expect(screen.queryByText(/2099|9\s?999/u)).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Продовжити|Змінити тариф)/u })).toBeNull();
    const person = screen.getByRole('button', { name: /^Докупити: \+1 людина, \+30/u });
    await act(async () => fireEvent.click(person));
    await act(async () => fireEvent.click(person));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Докупити: \+10/u }))
    );
    expect(buy.mock.calls).toEqual([
      [BILLING_SPACE, { people: 5, gb: 150 }],
      [BILLING_SPACE, { people: 6, gb: 180 }],
      [BILLING_SPACE, { people: 6, gb: 190 }]
    ]);
  });

  it('offers a space whose plan ended the plan it had, not the recommended one', async () => {
    const at = (day: string) => `2026-12-${day}T10:00:00.000Z`;
    const invoices = [
      billingInvoice({
        planCode: 'lead',
        buyers: 3,
        helpers: 1,
        status: 'paid',
        createdAt: at('01')
      }),
      billingInvoice({
        id: '22222222-2222-4222-8222-222222222223',
        kind: 'adjust',
        planCode: null,
        buyers: 0,
        helpers: 1,
        status: 'paid',
        createdAt: at('05')
      })
    ];
    open(
      fakeBilling(billingOverview({ invoices })),
      billingRoute({ screen: 'plans', space: BILLING_SPACE })
    );
    expect(await screen.findByRole('button', { name: /Команда/u, pressed: true })).toBeTruthy();
    expect(screen.getByText('Скінчився')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Продовжити/u }));
    await waitFor(() => expect(address()).toContain('plan=lead'));
    expect(address()).toContain('buyers=3');
    expect(address()).toContain('helpers=2');
  });

  it('sells nothing while paying is closed', async () => {
    open(fakeBilling({ enabled: false }), '/billing');
    expect(await screen.findByText('Оплата зараз недоступна.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Далі/u })).toBeNull();
  });
});

describe('the first screen', () => {
  const second = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Rara',
    storage: true,
    subscription: null
  };
  const paid = {
    id: BILLING_SPACE,
    name: 'Goor',
    storage: true,
    subscription: billingSubscription()
  };

  it('is the only space itself', async () => {
    open(fakeBilling(billingOverview({ spaces: [paid], maxSpaces: 5 })), '/billing');
    expect(await screen.findByRole('heading', { name: 'Goor' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Додати простір' }));
    expect(address()).toBe('/billing?new=1');
  });

  it('is the list when there are several', async () => {
    open(fakeBilling(billingOverview({ spaces: [paid, second], maxSpaces: 5 })), '/billing');
    expect(await screen.findByRole('heading', { name: 'Мої простори' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Тариф' })[1]!);
    expect(address()).toContain(`space=${second.id}`);
  });

  it('leads a plan bought ahead to the place a space is made in', async () => {
    const waiting = billingSubscription();
    for (const spaces of [[], [paid]]) {
      open(fakeBilling(billingOverview({ spaces, waiting, maxSpaces: 5 })), '/billing');
      fireEvent.click(await screen.findByRole('button', { name: 'Створити простір' }));
      expect(address()).toBe('/team?new=1');
      cleanup();
    }
  });
});

describe('the order', () => {
  it('makes one invoice of two presses', async () => {
    const client = fakeBilling();
    open(client, ORDER);
    const pay = await screen.findByRole('button', { name: /^Оплатити/u });
    fireEvent.click(pay);
    fireEvent.click(pay);
    await waitFor(() => expect(address()).toContain('invoice='));
    expect(client.requests).toHaveLength(1);
    expect(client.invoices.size).toBe(1);
  });

  it('asks again under the same id after an answer that did not come', async () => {
    const client = fakeBilling();
    const create = client.create;
    let lost = true;
    client.create = async request => {
      const reply = await create(request);
      if (lost) {
        lost = false;
        throw new Error('network');
      }
      return reply;
    };
    open(client, ORDER);
    fireEvent.click(await screen.findByRole('button', { name: /^Оплатити/u }));
    expect(await screen.findByText('Не вдалося. Спробуйте ще раз.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^Оплатити/u }));
    await waitFor(() => expect(address()).toContain('invoice='));
    expect(new Set(client.requests.map(request => request.requestId)).size).toBe(1);
    expect(client.invoices.size).toBe(1);
  });

  it('shows the new price before it takes it', async () => {
    const client = fakeBilling();
    const { create, quote } = client;
    let price = 2000;
    client.quote = async (space, order) => {
      const reply = await quote(space, order);
      return reply.ok ? { ...reply, priceCents: price, amountCents: price } : reply;
    };
    client.create = async request => {
      if (request.expectedCents !== 2500) {
        price = 2500;
        return { ok: false, code: 'PRICE_CHANGED', amountCents: 2500 };
      }
      return create(request);
    };
    open(client, ORDER);
    fireEvent.click(await screen.findByRole('button', { name: 'Оплатити $20' }));
    expect(await screen.findByText('Ціна змінилася. Перевірте суму.')).toBeTruthy();
    expect(address()).toBe(ORDER);
    fireEvent.click(await screen.findByRole('button', { name: 'Оплатити $25' }));
    await waitFor(() => expect(address()).toContain('invoice='));
    expect(client.requests.at(-1)?.expectedCents).toBe(2500);
  });

  it('says how many days go before it takes the money, on both screens', async () => {
    const client = fakeBilling(
      billingOverview({
        spaces: [
          { id: BILLING_SPACE, name: 'Goor', storage: true, subscription: billingSubscription() }
        ]
      })
    );
    const { quote } = client;
    let lostDays = 40;
    client.quote = async (space, order) => {
      const reply = await quote(space, order);
      return reply.ok ? { ...reply, lostDays } : reply;
    };
    open(client, ORDER);
    expect(await screen.findByText(/^Згорить із «/u)).toBeTruthy();
    expect(screen.getByText('40 днів')).toBeTruthy();
    cleanup();
    open(client, `/billing?space=${BILLING_SPACE}&view=plans`);
    expect(await screen.findByText('Згорить 40 днів')).toBeTruthy();
    cleanup();
    lostDays = 0;
    open(client, ORDER);
    await screen.findByRole('button', { name: /^Оплатити/u });
    expect(screen.queryByText(/Згорить/u)).toBeNull();
  });

  it('asks for a friend’s code at the first payment only', async () => {
    open(fakeBilling(), ORDER);
    expect(await screen.findByRole('textbox', { name: 'Код' })).toBeTruthy();
    cleanup();
    open(
      fakeBilling(
        billingOverview({
          spaces: [
            { id: BILLING_SPACE, name: 'Goor', storage: true, subscription: billingSubscription() }
          ]
        })
      ),
      ORDER
    );
    await screen.findByRole('button', { name: /^Оплатити/u });
    expect(screen.queryByRole('textbox', { name: 'Код' })).toBeNull();
  });

  it('is a change of the plan one has when it comes from the pricing page, or a new space', async () => {
    const client = fakeBilling(
      billingOverview({
        maxSpaces: 2,
        spaces: [
          { id: BILLING_SPACE, name: 'Goor', storage: false, subscription: billingSubscription() }
        ]
      })
    );
    const { quote } = client;
    const asked: unknown[] = [];
    client.quote = async (space, order) => {
      asked.push([space, order.kind === 'plan' && order.storageGb]);
      const reply = await quote(space, order);
      return reply.ok && space ? { ...reply, creditCents: 800, amountCents: 5200 } : reply;
    };
    const order = {
      kind: 'plan',
      planCode: 'lead',
      buyers: 3,
      helpers: 0,
      storageGb: 50,
      period: 'month'
    } as const;
    open(client, billingRoute({ screen: 'order', space: undefined, order, pick: true }));
    // Its files are in Google Drive: the storage of the order is not for it.
    expect(await screen.findByRole('button', { name: 'Оплатити $52' })).toBeTruthy();
    expect(asked).toEqual([[BILLING_SPACE, 0]]);
    expect(address()).toContain(`space=${BILLING_SPACE}`);

    fireEvent.click(screen.getByRole('button', { name: /Goor/u }));
    fireEvent.click(await screen.findByRole('option', { name: 'Новий простір' }));
    await waitFor(() => expect(address()).toContain('new=1'));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toEqual([null, 50]);
    fireEvent.click(await screen.findByRole('button', { name: /^Оплатити \$(?!52$)/u }));
    await waitFor(() => expect(address()).toContain('invoice='));
    expect(client.requests).toMatchObject([{ space: null, order: { storageGb: 50 } }]);
  });

  it('takes no press before the numbers of this order are here', async () => {
    const client = fakeBilling();
    const { quote } = client;
    const asked: (() => void)[] = [];
    client.quote = async (space, order) => {
      await new Promise<void>(resolve => asked.push(resolve));
      return quote(space, order);
    };
    const answer = async (turn: number) => {
      await waitFor(() => expect(asked).toHaveLength(turn));
      await act(async () => asked[turn - 1]!());
    };
    const { create } = client;
    const changed = vi.fn<FakeBilling['create']>(async () => ({
      ok: false,
      code: 'PRICE_CHANGED',
      amountCents: null
    }));
    client.create = changed;
    open(client, ORDER);
    await answer(1);
    // The price has moved: the order is asked for anew, and waits for the answer.
    fireEvent.click(await screen.findByRole('button', { name: /^Оплатити/u }));
    await waitFor(() => expect(asked).toHaveLength(2));
    client.create = create;
    fireEvent.click(screen.getByRole('button', { name: /^Оплатити/u }));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(client.requests).toHaveLength(0);
    await answer(2);
    fireEvent.click(await screen.findByRole('button', { name: /^Оплатити/u }));
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]).toMatchObject({ dueCents: 2000, seen: expect.any(String) });
  });

  it('names the sum on the button when the bonus account pays a part', async () => {
    const client = fakeBilling(billingOverview({ bonusCents: 500 }));
    open(client, ORDER);
    fireEvent.click(await screen.findByRole('checkbox', { name: /бонусн/iu }));
    fireEvent.click(await screen.findByRole('button', { name: 'Оплатити $15' }));
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]).toMatchObject({ expectedCents: 2000, dueCents: 1500 });
  });

  it('shows no storage for a space whose files are in Google Drive', async () => {
    const spaces = (storage: boolean) => [
      { id: BILLING_SPACE, name: 'Goor', storage, subscription: billingSubscription() }
    ];
    for (const storage of [true, false]) {
      open(fakeBilling(billingOverview({ spaces: spaces(storage) })), '/billing');
      await screen.findByText('Goor');
      expect(screen.queryAllByText('Пам’ять').length > 0).toBe(storage);
      cleanup();
      open(
        fakeBilling(billingOverview({ spaces: spaces(storage) })),
        `/billing?space=${BILLING_SPACE}&view=plans`
      );
      await screen.findAllByText(/Соло/u);
      expect(screen.queryAllByRole('slider').length > 0).toBe(storage);
      expect(screen.queryAllByText(/^\d+ ГБ$/u).length > 0).toBe(storage);
      cleanup();
    }
  });

  it('offers crypto only from its least sum', async () => {
    open(
      fakeBilling(),
      billingRoute({ screen: 'order', space: BILLING_SPACE, order: { kind: 'cells', cells: 500 } })
    );
    const crypto = await screen.findByRole('radio', { name: /USDT/u });
    expect((crypto as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('Від $10')).toBeTruthy();
  });
});

describe('the invoice', () => {
  const place = (id: string) => billingRoute({ screen: 'invoice', invoice: id, transaction: null });

  it('says that paying is closed, not that the server is away', async () => {
    open(fakeBilling({ enabled: false }), place('22222222-2222-4222-8222-222222222222'));
    expect(await screen.findByText('Оплата зараз недоступна.')).toBeTruthy();
  });

  it('turns to «paid» in every tab it is open in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = fakeBilling();
    const invoice = billingInvoice({ checkoutUrl: 'https://pay.example/1' });
    client.invoices.set(invoice.id, invoice);
    const first = open(client, place(invoice.id));
    const second = render(<Page client={client} />);
    for (const tab of [first, second])
      expect(await within(tab.container).findByText('Рахунок чекає')).toBeTruthy();
    client.set(invoice.id, { status: 'paid', paidAt: new Date().toISOString() });
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    for (const tab of [first, second])
      expect(within(tab.container).getByText('Сплачено $20')).toBeTruthy();
  });

  it('says «checking» to a person who came back from the page they paid on', async () => {
    const client = fakeBilling();
    const invoice = billingInvoice({ checkoutUrl: 'https://pay.example/1' });
    client.invoices.set(invoice.id, invoice);
    sessionStorage.setItem('soty.billing.sent.v1', invoice.id);
    open(client, place(invoice.id));
    expect(await screen.findByRole('heading', { name: 'Перевіряємо оплату' })).toBeTruthy();
  });

  it('shows the money when it came before the cancel did', async () => {
    const client = fakeBilling();
    const invoice = billingInvoice({ checkoutUrl: 'https://pay.example/1' });
    client.invoices.set(invoice.id, invoice);
    open(client, place(invoice.id));
    const cancel = await screen.findByRole('button', { name: 'Скасувати рахунок' });
    client.set(invoice.id, { status: 'paid', paidAt: new Date().toISOString() });
    fireEvent.click(cancel);
    expect(await screen.findByText('Сплачено $20')).toBeTruthy();
    expect(address()).toBe(place(invoice.id));
  });

  it('opens Paddle’s window over the page for its own transaction only', async () => {
    const mine = `txn_${'a'.repeat(26)}`;
    const paddle = {
      Environment: { set: vi.fn() },
      Initialize: vi.fn(),
      Checkout: { open: vi.fn() }
    };
    vi.stubGlobal('Paddle', paddle);
    vi.stubEnv('VITE_PADDLE_CLIENT_TOKEN', 'test_0123456789');
    try {
      const client = fakeBilling();
      const invoice = billingInvoice();
      const landing = (transaction: string) =>
        billingRoute({ screen: 'invoice', invoice: invoice.id, transaction: null }) +
        `&_ptxn=${transaction}`;
      client.invoices.set(invoice.id, {
        ...invoice,
        checkoutUrl: `https://soty.example${landing(mine)}`
      });
      const foreign = open(client, landing(`txn_${'b'.repeat(26)}`));
      await screen.findByRole('button', { name: 'Оплатити $20' });
      expect(paddle.Initialize).not.toHaveBeenCalled();
      foreign.unmount();

      open(client, landing(mine));
      await waitFor(() =>
        expect(paddle.Checkout.open).toHaveBeenCalledWith(
          expect.objectContaining({ transactionId: mine })
        )
      );
      expect(paddle.Environment.set).toHaveBeenCalledWith('sandbox');
      // A refresh shows the invoice, not the window again.
      expect(address()).toBe(place(invoice.id));
      const { eventCallback } = paddle.Initialize.mock.calls[0]![0] as {
        eventCallback: (event: { name: string }) => void;
      };
      act(() => eventCallback({ name: 'checkout.completed' }));
      expect(screen.queryByRole('button', { name: 'Оплатити $20' })).toBeNull();
      expect(paddle.Checkout.open).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('names what is still to pay when less has come', async () => {
    const client = fakeBilling();
    const invoice = billingInvoice({
      status: 'review',
      underpaid: true,
      method: 'crypto',
      receivedCents: 1500,
      checkoutUrl: 'https://pay.example/1'
    });
    client.invoices.set(invoice.id, invoice);
    open(client, place(invoice.id));
    expect(await screen.findByText('$15 із $20')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Доплатити $5' })).toBeTruthy();
  });
});
