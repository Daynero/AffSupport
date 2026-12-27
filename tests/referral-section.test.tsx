// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../apps/web/src/api/team', () => ({ untypedTeamRpc: vi.fn() }));

import {
  parseMyReferrals,
  ReferralRequestError,
  type ReferralRequestErrorCode
} from '../apps/web/src/api/referrals';
import { primeCellsVisible } from '../apps/web/src/credits/access';
import { setBillingOpenForTests } from '../apps/web/src/lib/billing-open';
import ReferralPage, { type ReferralClient } from '../apps/web/src/referral/ReferralPage';
import { BILLING_CATALOG } from './fixtures/billing';

const WALLET = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

const totals = {
  pending: 0,
  confirmed: 0,
  accrued: 104.4,
  onHold: 12,
  available: 43.4,
  debt: 0,
  monthly: 9,
  requested: 0,
  paid: 40,
  spent: 9
};
const person = {
  code: 'K7M2PQ9X',
  percent: 15,
  months: 12,
  holdDays: 30,
  minPayoutUsd: 20,
  payoutsEnabled: true,
  payoutFeeUsd: 3,
  nextPayoutOn: null as string | null,
  totals,
  openRequests: [] as unknown[],
  payouts: [
    {
      number: 1,
      status: 'done',
      amountUsd: 40,
      feeUsd: 3,
      sentUsd: 37,
      txHash: HASH,
      requestedAt: '2027-01-02T10:00:00Z',
      decidedAt: '2027-01-03T10:00:00Z'
    }
  ] as unknown[],
  removed: [{ n: 4, name: null, amountUsd: 3, on: '2027-01-05', reason: 'refund' }] as unknown[],
  people: [
    { n: 1, name: 'Petro', source: 'personal', plan: 'solo', monthly: 3, year: null },
    {
      n: 2,
      name: null,
      source: 'personal',
      plan: 'solo',
      monthly: 2.5,
      year: { done: 3, total: 10 }
    },
    { n: 3, name: null, source: 'personal', plan: null, monthly: 0, year: null }
  ] as unknown[],
  partner: null as unknown
};
const nobody = {
  ...person,
  totals: { ...totals, accrued: 0, onHold: 0, available: 0, monthly: 0, paid: 0, spent: 0 },
  payouts: [],
  removed: [],
  people: []
};
const publicCodes = [
  { code: 'KAVA', current: true, active: true, people: 12 },
  { code: 'KAVA2026', current: false, active: true, people: 5 },
  { code: 'OLDCODE', current: false, active: false, people: 1 }
];
const partner = {
  ...person,
  partner: {
    publicCode: 'KAVA' as string | null,
    publicLimit: 20,
    publicCodes,
    cells: 60,
    studentLimit: 30,
    studentMonths: 1,
    issued30: 27,
    issued: 40,
    activated: 20,
    paying: 5,
    codes: [
      { code: 'STU-FREE', validUntil: '2027-02-01', usedOn: null, state: 'free' },
      { code: 'STU-USED', validUntil: '2027-02-01', usedOn: '2027-01-04', state: 'used' },
      { code: 'STU-LATE', validUntil: '2026-12-01', usedOn: null, state: 'expired' }
    ]
  }
};

const refuse = (code: ReferralRequestErrorCode) =>
  vi.fn().mockRejectedValue(new ReferralRequestError(code));

/** The page over a server that answers with `answers` in turn and then keeps to the last one. */
function show(answers: unknown, extra: Partial<ReferralClient> = {}) {
  const queue = (Array.isArray(answers) ? answers : [answers]).map(parseMyReferrals);
  const mine = vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0]!));
  const never = () => Promise.reject(new Error('not expected'));
  render(
    <ReferralPage
      client={{
        mine,
        requestPayout: never,
        createStudentCodes: never,
        setPublicCode: never,
        ...extra
      }}
      origin="https://soty.test"
    />
  );
  return mine;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const said = (text: string | RegExp) => screen.getAllByText(text).length > 0;
const wallet = () => screen.getByLabelText<HTMLInputElement>('USDT wallet (TRC-20)');

async function openWithdraw() {
  fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
  await screen.findByRole('dialog');
}
function send(address = WALLET) {
  fireEvent.change(wallet(), { target: { value: address } });
  fireEvent.click(button('Send request'));
}

let written: ReturnType<typeof vi.fn>;
beforeEach(() => {
  written = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: written },
    configurable: true
  });
  localStorage.setItem('language', 'en');
  // A person with a paid space, who is shown чарунки.
  primeCellsVisible(true);
});
afterEach(() => {
  cleanup();
  setBillingOpenForTests(null);
});

describe('the referral page', () => {
  it('shows the account, the people without any address, the payouts and what was taken back', async () => {
    show(person);
    expect(await screen.findByText('K7M2PQ9X')).toBeTruthy();
    expect(said('$43.40')).toBe(true);
    expect(said('≈ $9 a month')).toBe(true);
    expect(screen.getByRole('img', { name: /Available \$43\.40, Paid out \$40/ })).toBeTruthy();

    expect(screen.getByText('Petro')).toBeTruthy();
    expect(screen.getByText('Member 2')).toBeTruthy();
    expect(screen.getByText('3 of 10')).toBeTruthy();
    expect(document.querySelectorAll('.referral-pips > i')).toHaveLength(10);
    expect(document.querySelectorAll('.referral-pips > i[data-on]')).toHaveLength(3);
    expect(screen.getByText('No plan yet')).toBeTruthy();

    expect(screen.getByText('sent $37.00')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the transfer' }).getAttribute('href')).toContain(
      HASH
    );
    expect(screen.getByText('−$3')).toBeTruthy();
    expect(document.body.textContent).not.toContain('@');
  });

  it('copies the link with the code', async () => {
    show(person);
    fireEvent.click(await screen.findByRole('button', { name: /Copy link/ }));
    await waitFor(() => expect(written).toHaveBeenCalledWith('https://soty.test/?ref=K7M2PQ9X'));
    await waitFor(() =>
      expect(screen.getAllByRole('status').map(node => node.textContent)).toContain('Copied')
    );
  });

  it('says a refused payout is back on the account', async () => {
    show({
      ...person,
      payouts: [
        {
          number: 2,
          status: 'rejected',
          amountUsd: 21,
          feeUsd: 3,
          decidedAt: '2027-01-08T10:00:00Z'
        }
      ]
    });
    expect(await screen.findByText('back on the account')).toBeTruthy();
  });

  it('offers to try again when the server is silent', async () => {
    show([null, person]);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('K7M2PQ9X')).toBeTruthy();
  });

  it('keeps a long list of people folded until asked', async () => {
    const people = Array.from({ length: 14 }, (_, index) => ({
      n: index + 1,
      name: null,
      plan: null,
      monthly: 0,
      year: null
    }));
    show({ ...person, people });
    expect(await screen.findByText('Member 11')).toBeTruthy();
    expect(screen.queryByText('Member 12')).toBeNull();
    fireEvent.click(button('Show all 14'));
    expect(screen.getByText('Member 14')).toBeTruthy();
  });
});

describe('an empty cabinet', () => {
  it('leads with the link and shows what one invitation brings', async () => {
    setBillingOpenForTests({ enabled: true, catalog: BILLING_CATALOG });
    show(nobody);
    expect(await screen.findByText('Nobody yet')).toBeTruthy();
    expect(button(/Copy link/).className).toContain('solid');
    expect(screen.getByText('Withdraw from $20')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
    // 15% of $20 for one buyer, a month and for the whole term.
    expect(screen.getByText('One invitation')).toBeTruthy();
    expect(screen.getByText('$36 over 12 months')).toBeTruthy();
  });

  it('leaves the examples out while the price list is unknown', async () => {
    show(nobody);
    expect(await screen.findByText('Nobody yet')).toBeTruthy();
    expect(screen.queryByText('One invitation')).toBeNull();
  });
});

describe('when a withdrawal is not offered', () => {
  it('says how much is missing to the minimum', async () => {
    show({ ...person, totals: { ...totals, available: 15 } });
    expect(await screen.findByText('$5 more to withdraw')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });

  it('names the day of the next payout', async () => {
    const day = new Date();
    day.setDate(day.getDate() + 7);
    show({ ...person, nextPayoutOn: day.toISOString().slice(0, 10) });
    expect(await screen.findByText(/^Next payout from /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });

  it('has no button while payouts are switched off', async () => {
    show({ ...person, payoutsEnabled: false });
    expect(await screen.findByText('K7M2PQ9X')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });

  it('shows an open request in place of the button', async () => {
    show({
      ...person,
      totals: { ...totals, available: 0 },
      openRequests: [{ kind: 'usdt', number: 7, amountUsd: 43.4, feeUsd: 3, purpose: null }]
    });
    expect(await screen.findByText('Request #7')).toBeTruthy();
    expect(screen.getByText('You get ≈ $40.40')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });

  it('says a debt as it is', async () => {
    show({ ...person, totals: { ...totals, available: 0, debt: 6.5 } });
    expect(await screen.findByText(/^Debt \$6\.50/)).toBeTruthy();
  });
});

describe('withdrawing', () => {
  it('shows the fee and what arrives, sends once and shows the request', async () => {
    const requestPayout = vi.fn().mockResolvedValue({ number: 8, amountUsd: 43.4, feeUsd: 3 });
    show(
      [
        person,
        {
          ...person,
          totals: { ...totals, available: 0 },
          openRequests: [{ kind: 'usdt', number: 8, amountUsd: 43.4, feeUsd: 3 }]
        }
      ],
      { requestPayout }
    );
    await openWithdraw();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByText('≈ $40.40').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('Fee when withdrawing $100')).toBeTruthy();
    send(` ${WALLET} `);
    fireEvent.submit(wallet().closest('form')!);

    expect(await screen.findByText('Request #8 accepted')).toBeTruthy();
    expect(requestPayout).toHaveBeenCalledExactlyOnceWith(WALLET, 3);
    fireEvent.click(button('Done'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Request #8')).toBeTruthy();
    // Short on the screen and nowhere in the address or the storage.
    expect(screen.getByText('TQn9Y2…bLSE')).toBeTruthy();
    expect(document.body.textContent).not.toContain(WALLET);
    expect(location.href + JSON.stringify({ ...localStorage })).not.toContain(WALLET);
  });

  it('checks the shape of the wallet before asking the server', async () => {
    const requestPayout = vi.fn();
    show(person, { requestPayout });
    await openWithdraw();
    send('abc');
    expect((await screen.findByRole('alert')).textContent).toContain(
      '34 characters, starting with T'
    );
    expect(wallet().getAttribute('aria-invalid')).toBe('true');
    expect(requestPayout).not.toHaveBeenCalled();
    fireEvent.change(wallet(), { target: { value: 'abcd' } });
    expect(wallet().getAttribute('aria-invalid')).not.toBe('true');
  });

  it('puts the server’s word about the wallet under the field', async () => {
    show(person, { requestPayout: refuse('PAYOUT_WALLET_INVALID') });
    await openWithdraw();
    send();
    expect(await screen.findByText('Check the wallet address')).toBeTruthy();
    expect(wallet().value).toBe(WALLET);
    expect(wallet().getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the new fee when it changed on the way and sends it next time', async () => {
    const requestPayout = vi
      .fn()
      .mockRejectedValueOnce(new ReferralRequestError('PAYOUT_FEE_CHANGED'))
      .mockResolvedValue({ number: 9, amountUsd: 43.4, feeUsd: 5 });
    show([person, { ...person, payoutFeeUsd: 5 }], { requestPayout });
    await openWithdraw();
    send();
    expect(await screen.findByText('The fee has changed. Check the amount.')).toBeTruthy();
    await waitFor(() => expect(said('≈ $38.40')).toBe(true));
    expect(wallet().value).toBe(WALLET);
    fireEvent.click(button('Send request'));
    expect(await screen.findByText('Request #9 accepted')).toBeTruthy();
    expect(requestPayout.mock.calls.map(call => call[1])).toEqual([3, 5]);
  });

  it.each([
    ['REFERRAL_REQUEST_OPEN', 'A request is already waiting for the transfer'],
    ['PAYOUT_TOO_SOON', 'It is too early for the next payout'],
    ['PAYOUT_BELOW_MINIMUM', 'Withdraw from $20'],
    ['REFERRAL_BALANCE_LOW', 'Withdraw from $20'],
    ['PAYOUT_DISABLED', 'Withdrawal is unavailable now']
  ] as const)('closes and reads the account again after %s', async (code, words) => {
    const mine = show(person, { requestPayout: refuse(code) });
    await openWithdraw();
    send();
    expect(await screen.findByText(words)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mine).toHaveBeenCalledTimes(2);
  });

  it('keeps what was typed when the request did not get through', async () => {
    show(person, { requestPayout: vi.fn().mockRejectedValue(new Error('network')) });
    await openWithdraw();
    send();
    expect(await screen.findByText('Could not send. Try again.')).toBeTruthy();
    expect(wallet().value).toBe(WALLET);
    expect((button('Send request') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a partner’s public code', () => {
  const field = () => screen.getByLabelText<HTMLInputElement>('Code');
  const edit = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Change the public code' }));
    return screen.findByRole('dialog');
  };
  const save = (code: string) => {
    fireEvent.change(field(), { target: { value: code } });
    fireEvent.click(button('Save'));
  };

  it('stands first, with the codes before it folded under it', async () => {
    show(partner);
    expect(await screen.findByText('KAVA')).toBeTruthy();
    expect(screen.getByText('+60 cells for whoever comes')).toBeTruthy();
    const fold = button(/Also work/);
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Came: 5')).toBeTruthy();
    fireEvent.click(button('Copy the link with code KAVA2026'));
    await waitFor(() => expect(written).toHaveBeenCalledWith('https://soty.test/?ref=KAVA2026'));
    // Switched off by an administrator: said so, nothing to copy.
    expect(screen.queryByRole('button', { name: 'Copy the link with code OLDCODE' })).toBeNull();
    expect(screen.getByText('off')).toBeTruthy();
  });

  it('says nothing about чарунки to somebody who does not have them', async () => {
    primeCellsVisible(false);
    show(partner);
    expect(await screen.findByText('KAVA')).toBeTruthy();
    expect(screen.queryByText(/for whoever comes/)).toBeNull();
  });

  it('says how many are left before saving, and takes a new one', async () => {
    const setPublicCode = vi.fn().mockResolvedValue({
      publicCode: 'НОВИЙ1',
      publicLimit: 20,
      publicCodes: [
        { code: 'НОВИЙ1', current: true, active: true, people: 0 },
        ...publicCodes.map(item => ({ ...item, current: false }))
      ]
    });
    show(partner, { setPublicCode });
    const dialog = await edit();
    expect(within(dialog).getByText('17 of 20 left')).toBeTruthy();
    save(' новий 1');
    await waitFor(() => expect(setPublicCode).toHaveBeenCalledExactlyOnceWith('НОВИЙ1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('НОВИЙ1')).toBeTruthy();
    // The one before it stands among those that still work.
    fireEvent.click(button(/Also work/));
    expect(button('Copy the link with code KAVA')).toBeTruthy();
  });

  it('brings an earlier code back by a press', async () => {
    const setPublicCode = vi.fn().mockResolvedValue({
      publicCode: 'KAVA2026',
      publicLimit: 20,
      publicCodes: publicCodes.map(item => ({ ...item, current: item.code === 'KAVA2026' }))
    });
    show(partner, { setPublicCode });
    const dialog = await edit();
    expect(within(dialog).queryByRole('button', { name: 'Bring back code OLDCODE' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bring back code KAVA2026' }));
    await waitFor(() => expect(setPublicCode).toHaveBeenCalledExactlyOnceWith('KAVA2026'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['PUBLIC_CODE_TAKEN', 'This code is taken'],
    ['PUBLIC_CODE_RESERVED', 'This code cannot be used'],
    ['PUBLIC_CODES_LIMIT', 'All 20 codes are used'],
    ['PUBLIC_CODE_OFF', 'This code is off'],
    ['INVALID_INPUT', '4–24 letters or digits']
  ] as const)('words %s under the field', async (code, words) => {
    show(partner, { setPublicCode: refuse(code) });
    await edit();
    save('SHOP2027');
    expect((await screen.findByRole('alert')).textContent).toContain(words);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().value).toBe('SHOP2027');
  });

  it('does not ask the server about a code that cannot be one', async () => {
    const setPublicCode = vi.fn();
    show(partner, { setPublicCode });
    await edit();
    save('a-b');
    expect(await screen.findByText('4–24 letters or digits')).toBeTruthy();
    expect(setPublicCode).not.toHaveBeenCalled();
  });

  it('offers to create the first one', async () => {
    show({ ...partner, partner: { ...partner.partner, publicCode: null, publicCodes: [] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Create a code' }));
    expect(within(await screen.findByRole('dialog')).getByText('20 of 20 left')).toBeTruthy();
  });
});

describe('codes for students', () => {
  it('makes as many as asked at once, within what is left of the month', async () => {
    const createStudentCodes = vi
      .fn()
      .mockResolvedValue({ codes: ['STU-NEW1', 'STU-NEW2'], validUntil: '2027-03-01' });
    show(partner, { createStudentCodes });
    const many = await screen.findByLabelText<HTMLInputElement>('How many codes');
    expect(many.value).toBe('3');
    fireEvent.click(button('Fewer'));
    await waitFor(() => expect(many.value).toBe('2'));
    fireEvent.click(button('Create'));
    expect(await screen.findByText('STU-NEW1')).toBeTruthy();
    expect(createStudentCodes).toHaveBeenCalledExactlyOnceWith(2);
    await waitFor(() => expect(said('29')).toBe(true));
    // The new ones first, one after another.
    const tiles = [...document.querySelectorAll('.referral-code-tile')];
    expect(tiles.map(tile => tile.hasAttribute('data-fresh'))).toEqual([
      true,
      true,
      false,
      false,
      false
    ]);

    fireEvent.click(button(/Copy all free/));
    await waitFor(() => expect(written).toHaveBeenCalledWith('STU-NEW1\nSTU-NEW2\nSTU-FREE'));
  });

  it('gives only a free code to copy', async () => {
    show(partner);
    expect(await screen.findByRole('button', { name: 'Copy code STU-FREE' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy code STU-USED' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy code STU-LATE' })).toBeNull();
    expect(screen.getByText('expired')).toBeTruthy();
  });

  it('says the month is used up, by the page and by the server', async () => {
    const full = { ...partner, partner: { ...partner.partner, issued30: 30 } };
    show([partner, full], { createStudentCodes: refuse('STUDENT_CODES_LIMIT') });
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    expect(await screen.findByText('The 30-day limit is used up')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Create' })).toBeNull());
    expect(screen.getByText('30 of 30')).toBeTruthy();
  });
});

describe('parseMyReferrals', () => {
  it('keeps numbers sent as text, fills what an older server leaves out and drops broken rows', () => {
    const parsed = parseMyReferrals({
      code: 'K7M2PQ9X',
      percent: 15,
      months: 12,
      totals: { available: '1.52' },
      people: [{ plan: 'solo' }, { n: 1, name: 'Ann', plan: 'solo', monthly: '3.00' }]
    });
    expect(parsed?.totals).toMatchObject({ available: 1.52, debt: 0, monthly: 0 });
    expect(parsed).toMatchObject({ holdDays: 30, minPayoutUsd: 20, partner: null, payouts: [] });
    expect(parsed?.people).toEqual([{ n: 1, name: 'Ann', plan: 'solo', monthly: 3, year: null }]);
  });
});
