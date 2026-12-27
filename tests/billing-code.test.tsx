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

/** What the server says to an activated code; everything else it is asked is empty. */
const answers = (reply: unknown) =>
  rpc.mockImplementation((name: string) =>
    Promise.resolve({ data: name === 'redeem_promo_code' ? reply : null, error: null })
  );
const activated = () => rpc.mock.calls.filter(([name]) => name === 'redeem_promo_code');

describe('a code the program does not take', () => {
  const GIFT = 'GIFT14D';
  const granted = { ok: true, planCode: 'start', endsOn: '2027-01-06', outcome: 'granted' };
  /** Neither the check nor a payment that goes with the code takes it. */
  const refusing = (code: BillingRefusal) => {
    const client = fakeBilling();
    const { create } = client;
    client.checkCode = async () => ({ ok: false, code });
    client.create = async request =>
      request.referral ? { ok: false, code, amountCents: null } : create(request);
    return client;
  };

  it('with a plan in it turns the plan on, and the price is asked again', async () => {
    answers(granted);
    const client = refusing('CODE_IS_PLAN');
    const quote = vi.spyOn(client, 'quote');
    const overview = vi.spyOn(client, 'overview');
    open(client, ORDER);
    await type('gift 14d');
    const [quotes, overviews] = [quote.mock.calls.length, overview.mock.calls.length];
    apply();
    expect(await screen.findByText('Тариф підключено')).toBeTruthy();
    expect(activated()).toEqual([['redeem_promo_code', { p_code: GIFT }]]);
    expect((await field()).value).toBe('');
    await waitFor(() => expect(quote.mock.calls.length).toBeGreaterThan(quotes));
    expect(overview.mock.calls.length).toBeGreaterThan(overviews);
    expect(client.requests).toHaveLength(0);
  });

  it('with a plan in it stops the payment it was left for: the price is another now', async () => {
    answers(granted);
    const client = refusing('CODE_IS_PLAN');
    open(client, ORDER);
    await type(GIFT);
    await pay();
    expect(await screen.findByText('Тариф підключено')).toBeTruthy();
    expect(client.requests).toHaveLength(0);
    expect(location.pathname + location.search).toBe(ORDER);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Оплатити/u }).hasAttribute('disabled')).toBe(
        false
      )
    );
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral ?? null).toBeNull();
  });

  it('is bound by itself until the program is open, and the same press pays', async () => {
    answers({ ok: true, outcome: 'referral_bound' });
    const client = refusing('REFERRAL_OFF');
    open(client, ORDER);
    await type(FRIEND_CODE);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(client.requests[0]!.referral ?? null).toBeNull();
    expect(activated()).toEqual([['redeem_promo_code', { p_code: FRIEND_CODE }]]);
  });

  it('is sent once when the payment is pressed before its answer', async () => {
    let say: (reply: unknown) => void = () => undefined;
    rpc.mockImplementation((name: string) =>
      name === 'redeem_promo_code'
        ? new Promise(done => {
            say = data => done({ data, error: null });
          })
        : Promise.resolve({ data: null, error: null })
    );
    const client = refusing('REFERRAL_OFF');
    open(client, ORDER);
    await type(FRIEND_CODE);
    apply();
    await waitFor(() => expect(activated()).toHaveLength(1));
    await pay();
    expect(client.requests).toHaveLength(0);
    say({ ok: true, outcome: 'referral_bound' });
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(activated()).toHaveLength(1);
  });

  it('says beside the field why it was not activated; read, it stops nothing', async () => {
    answers({ ok: false, code: 'PROMO_EXPIRED' });
    const client = refusing('CODE_IS_PLAN');
    open(client, ORDER);
    await type(GIFT);
    await pay();
    expect((await screen.findByRole('alert')).textContent).toBe('Код уже не діє');
    expect((await field()).value).toBe(GIFT);
    expect(client.requests).toHaveLength(0);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(activated()).toHaveLength(1);
  });

  it('a friend’s code while the program is off does not hold the payment', async () => {
    answers({ ok: false, code: 'CODE_AT_PAYMENT' });
    const client = refusing('REFERRAL_OFF');
    open(client, ORDER);
    await type(FRIEND_CODE);
    await pay();
    expect((await screen.findByRole('alert')).textContent).toBe('Цей код тут не діє');
    expect(client.requests).toHaveLength(0);
    await pay();
    await waitFor(() => expect(client.requests).toHaveLength(1));
    expect(activated()).toHaveLength(1);
  });
});

describe('a code typed before the sign-in', () => {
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
