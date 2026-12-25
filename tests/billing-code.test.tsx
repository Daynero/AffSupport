// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));

import { afterSignIn } from '../apps/web/src/auth/promo-after-sign-in';
import BillingPage from '../apps/web/src/billing/BillingPage';
import { billingRoute } from '../apps/web/src/billing/route';
import { pendingFieldCode, rememberPromoCode } from '../apps/web/src/lib/acquisition';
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

function Page({ client }: { client: FakeBilling }) {
  const [route, setRoute] = React.useState(location.pathname + location.search);
  React.useEffect(() => {
    const moved = () => setRoute(location.pathname + location.search);
    window.addEventListener('wishly-navigation', moved);
    return () => window.removeEventListener('wishly-navigation', moved);
  }, []);
  return <BillingPage route={route} client={client} />;
}
const open = (client: FakeBilling, route: string) => {
  history.replaceState(null, '', route);
  return render(<Page client={client} />);
};
const pay = async () => fireEvent.click(await screen.findByRole('button', { name: /^Оплатити/u }));
const type = async (value: string) =>
  fireEvent.change(await screen.findByRole('textbox'), { target: { value } });
/** What the server says to the code; everything else it is asked is empty. */
const answers = (reply: unknown) =>
  rpc.mockImplementation((name: string) =>
    Promise.resolve({ data: name === 'redeem_promo_code' ? reply : null, error: null })
  );
const sent = () => rpc.mock.calls.filter(([name]) => name === 'redeem_promo_code');
const BOUND = { ok: true, outcome: 'referral_bound' };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'uk');
  rpc.mockReset();
});
afterEach(cleanup);

describe('a code left in the field', () => {
  it('goes to the server before the money does', async () => {
    const client = fakeBilling();
    const create = vi.spyOn(client, 'create');
    answers(BOUND);
    open(client, ORDER);
    await type('FRIEND1');
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(sent()).toEqual([['redeem_promo_code', { p_code: 'FRIEND1' }]]);
    expect(rpc.mock.invocationCallOrder[0]!).toBeLessThan(create.mock.invocationCallOrder[0]!);
  });

  it('is waited for when «Застосувати» was pressed right before', async () => {
    const client = fakeBilling();
    let reply = (_: unknown) => {};
    rpc.mockReturnValue(new Promise(done => (reply = done)));
    open(client, ORDER);
    await type('FRIEND1');
    const button = await screen.findByRole('button', { name: /^Оплатити/u });
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    fireEvent.click(button);
    expect(client.requests).toHaveLength(0);
    reply({ data: BOUND, error: null });
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(sent()).toHaveLength(1);
  });

  it('that is refused stops the first press only', async () => {
    const client = fakeBilling();
    answers({ ok: false, code: 'PROMO_NOT_FOUND' });
    open(client, ORDER);
    await type('WRONG11');
    await pay();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(client.requests).toHaveLength(0);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(sent()).toHaveLength(1);
  });

  it('that did not reach the server is sent again, not dropped', async () => {
    const client = fakeBilling();
    rpc.mockRejectedValueOnce(new Error('network'));
    open(client, ORDER);
    await type('FRIEND1');
    await pay();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(client.requests).toHaveLength(0);
    answers(BOUND);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(sent()).toHaveLength(2);
  });

  it('that switched a plan on asks the price again and takes no money for the old one', async () => {
    const client = fakeBilling();
    const quote = vi.spyOn(client, 'quote');
    answers({ ok: true, planCode: 'start', endsOn: '2027-01-06', outcome: 'granted' });
    open(client, ORDER);
    await type('GIFT14D');
    await screen.findByRole('button', { name: /^Оплатити/u });
    const before = quote.mock.calls.length;
    await pay();
    await waitFor(() => expect(quote.mock.calls.length).toBeGreaterThan(before));
    expect(client.requests).toHaveLength(0);
  });
});

describe('a code typed before the sign-in', () => {
  it('leaves the person with their order, and a friend’s code does not come back to the field', async () => {
    const client = fakeBilling();
    rememberPromoCode('FRIEND1');
    answers(BOUND);
    open(client, ORDER);
    await screen.findByRole('button', { name: /^Оплатити/u });
    await afterSignIn();
    expect(location.pathname + location.search).toBe(ORDER);
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe(''));
    expect(pendingFieldCode()).toBeNull();
  });

  it('says its refusal beside the field of the order', async () => {
    rememberPromoCode('WRONG11');
    answers({ ok: false, code: 'PROMO_EXPIRED' });
    open(fakeBilling(), ORDER);
    await screen.findByRole('button', { name: /^Оплатити/u });
    await afterSignIn();
    expect(location.pathname).toBe('/billing');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('still leads to the space from anywhere else', async () => {
    rememberPromoCode('GIFT14D');
    answers({ ok: true, planCode: 'start', endsOn: '2027-01-06', outcome: 'granted' });
    history.replaceState(null, '', '/team');
    await afterSignIn();
    expect(location.pathname + location.search).toBe('/team?new=1');
  });
});

describe('money that is not settled', () => {
  const going = billingInvoice({ teamId: null, status: 'processing' });
  it.each([
    ['the choice of a plan', '/billing', undefined],
    ['the order', ORDER, undefined],
    ['the space', '/billing', billingSubscription()]
  ])('is above %s, once, with the way to its invoice', async (_name, route, subscription) => {
    const spaces = [
      { id: BILLING_SPACE, name: 'Goor', storage: true, subscription: subscription ?? null }
    ];
    open(fakeBilling(billingOverview({ spaces, invoices: [going] })), route);
    expect(await screen.findAllByText('Гроші йдуть')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Рахунок' }));
    expect(location.search).toBe(`?invoice=${going.id}`);
  });

  it('says how much has come when it is less', async () => {
    const short = billingInvoice({ status: 'review', underpaid: true, receivedCents: 1900 });
    open(fakeBilling(billingOverview({ invoices: [short] })), '/billing');
    expect(await screen.findByText('Надійшло менше')).toBeTruthy();
    expect(screen.getByText('$19 із $20')).toBeTruthy();
  });
});
