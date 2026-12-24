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

import type { BillingRefusal } from '../packages/shared/src/team/billing-replies';
import { analytics } from '../apps/web/src/analytics/service';
import { parseReferralCheck } from '../apps/web/src/api/billing';
import { afterSignIn } from '../apps/web/src/auth/promo-after-sign-in';
import BillingPage from '../apps/web/src/billing/BillingPage';
import { billingRoute } from '../apps/web/src/billing/route';
import {
  pendingFieldCode,
  pendingReferralCode,
  rememberPromoCode,
  rememberReferralCode
} from '../apps/web/src/lib/acquisition';
import {
  BILLING_SPACE,
  billingInvoice,
  billingOverview,
  billingSubscription,
  fakeBilling,
  FRIEND_CODE,
  PARTNER_CODE,
  type FakeBilling
} from './fixtures/billing';

const plan = (planCode: string, buyers = 1) =>
  billingRoute({
    screen: 'order',
    space: BILLING_SPACE,
    order: { kind: 'plan', planCode, buyers, helpers: 0, storageGb: 0, period: 'month' }
  });
const ORDER = plan('solo');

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
const field = async () => (await screen.findByRole('textbox', { name: 'Код' })) as HTMLInputElement;
const type = async (value: string) => fireEvent.change(await field(), { target: { value } });
const apply = () => fireEvent.click(screen.getByRole('button', { name: 'Застосувати' }));
const spec = () => document.querySelector('.billing-spec')?.textContent ?? '';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'uk');
  rpc.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a code on the order', () => {
  it('of a friend is checked, says what it gives and goes with the payment', async () => {
    const client = fakeBilling();
    open(client, ORDER);
    await type(' k7mn p4qr ');
    expect(spec()).toContain('60');
    apply();
    expect(await screen.findByText('Чарунок удвічі більше 60 днів')).toBeTruthy();
    expect(screen.getByText(FRIEND_CODE)).toBeTruthy();
    await waitFor(() => expect(spec()).toContain('120'));
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral).toBe(FRIEND_CODE);
  });

  it('of a friend adds one person’s cells to a team, and says so', async () => {
    open(fakeBilling(), plan('lead', 3));
    await type(FRIEND_CODE);
    apply();
    expect(await screen.findByText(/^\+60 чарунок на день 60 днів$/u)).toBeTruthy();
    await waitFor(() => expect(spec()).toContain('240'));
  });

  it('of a partner, also in Ukrainian, gives cells at once and leaves the daily ones', async () => {
    const client = fakeBilling();
    open(client, ORDER);
    await type('школа');
    apply();
    expect(await screen.findByText(/^\+1\s?000 чарунок$/u)).toBeTruthy();
    expect(spec()).not.toContain('120');
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral).toBe(PARTNER_CODE);
  });

  it('is taken back with one press, and the payment goes without it', async () => {
    const client = fakeBilling();
    open(client, ORDER);
    await type(FRIEND_CODE);
    apply();
    fireEvent.click(await screen.findByRole('button', { name: 'Прибрати код' }));
    expect((await field()).value).toBe('');
    await waitFor(() => expect(spec()).not.toContain('120'));
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral ?? null).toBeNull();
  });

  it('left in the field unchecked goes with the payment, which asks about it itself', async () => {
    const client = fakeBilling();
    const check = vi.spyOn(client, 'checkCode');
    open(client, ORDER);
    await type(FRIEND_CODE);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral).toBe(FRIEND_CODE);
    expect(check).not.toHaveBeenCalled();
  });

  it('comes from the link into the field, and is not applied by itself', async () => {
    rememberReferralCode(PARTNER_CODE);
    const client = fakeBilling();
    const check = vi.spyOn(client, 'checkCode');
    open(client, ORDER);
    expect((await field()).value).toBe(PARTNER_CODE);
    expect(check).not.toHaveBeenCalled();
  });

  it('is not asked for with cells, nor from a person who has paid', async () => {
    const paid = billingSubscription({ source: 'billing' });
    const spaces = [{ id: BILLING_SPACE, name: 'Goor', storage: true, subscription: paid }];
    const cells = { kind: 'cells', cells: 500 } as const;
    open(fakeBilling(), billingRoute({ screen: 'order', space: BILLING_SPACE, order: cells }));
    await screen.findByRole('button', { name: /^Оплатити/u });
    expect(screen.queryByRole('textbox', { name: 'Код' })).toBeNull();
    cleanup();
    open(fakeBilling(billingOverview({ spaces })), ORDER);
    await screen.findByRole('button', { name: /^Оплатити/u });
    expect(screen.queryByRole('textbox', { name: 'Код' })).toBeNull();
  });
});

const REFUSALS: [BillingRefusal, string][] = [
  ['PROMO_NOT_FOUND', 'Код не знайдено'],
  ['PROMO_RATE_LIMITED', 'Забагато спроб. Спробуйте за годину: код діє лише з першою оплатою.'],
  ['REFERRAL_OFF', 'Коди зараз не діють'],
  ['REFERRAL_SELF', 'Це ваш власний код'],
  ['REFERRAL_MUTUAL', 'Цей друг уже ввів ваш код'],
  ['REFERRAL_ALREADY_BOUND', 'Ви вже ввели код друга'],
  ['REFERRAL_NOT_FIRST', 'Код діє лише з першою оплатою']
];

describe('a code that is refused', () => {
  it.each(REFUSALS)('%s is said beside the field by the check', async (code, words) => {
    const track = vi.spyOn(analytics, 'track');
    const client = fakeBilling();
    client.checkCode = async () => ({ ok: false, code });
    open(client, ORDER);
    await type('WRONG11');
    apply();
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    const input = await field();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.value).toBe('WRONG11');
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(JSON.stringify(track.mock.calls)).not.toContain('WRONG11');
  });

  it.each(REFUSALS)('%s from the payment itself keeps the order as it was', async (code, words) => {
    const client = fakeBilling();
    const { create } = client;
    client.create = async request =>
      request.referral ? { ok: false, code, amountCents: null } : create(request);
    open(client, ORDER);
    await type(FRIEND_CODE);
    apply();
    await screen.findByText('Чарунок удвічі більше 60 днів');
    await pay();
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    expect((await field()).value).toBe(FRIEND_CODE);
    expect(location.pathname + location.search).toBe(ORDER);
    // Read, it no longer holds the payment.
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral ?? null).toBeNull();
  });

  it('that nobody has answered is sent again, not dropped', async () => {
    const client = fakeBilling();
    client.checkCode = vi.fn().mockRejectedValue(new Error('network'));
    open(client, ORDER);
    await type(FRIEND_CODE);
    apply();
    expect(await screen.findByRole('alert')).toBeTruthy();
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral).toBe(FRIEND_CODE);
  });

  it('is not sent at all when it cannot be a code', async () => {
    const client = fakeBilling();
    open(client, ORDER);
    await type('ab');
    await pay();
    expect((await screen.findByRole('alert')).textContent).toBe('Код не знайдено');
    expect(client.requests).toHaveLength(0);
  });

  it('is an unknown failure when the server says something else', () => {
    expect(parseReferralCheck({ ok: false, code: 'SOMETHING' })).toEqual({
      ok: false,
      code: 'UNKNOWN'
    });
    expect(parseReferralCheck(null)).toEqual({ ok: false, code: 'UNKNOWN' });
  });
});

describe('a code typed before the sign-in', () => {
  /** What the server says to the code; everything else it is asked is empty. */
  const answers = (reply: unknown) =>
    rpc.mockImplementation((name: string) =>
      Promise.resolve({ data: name === 'redeem_promo_code' ? reply : null, error: null })
    );

  it('that belongs to the order waits in its field without an error', async () => {
    rememberPromoCode(FRIEND_CODE);
    answers({ ok: false, code: 'CODE_AT_PAYMENT' });
    open(fakeBilling(), ORDER);
    await screen.findByRole('button', { name: /^Оплатити/u });
    await afterSignIn();
    expect(location.pathname + location.search).toBe(ORDER);
    await waitFor(async () => expect((await field()).value).toBe(FRIEND_CODE));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pendingReferralCode()).toBe(FRIEND_CODE);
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
    expect(pendingFieldCode()).toBeNull();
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
