// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../apps/web/src/api/team', () => ({ untypedTeamRpc: vi.fn() }));

import { ToastProvider } from '../apps/web/src/components/toast';
import ReferralSection from '../apps/web/src/team/referrals/ReferralSection';
import { parseMyReferrals } from '../apps/web/src/api/referrals';
import { primeCellsVisible } from '../apps/web/src/credits/access';

afterEach(cleanup);

const base = {
  code: 'K7M2PQ9X',
  percent: 15,
  months: 12,
  holdDays: 30,
  minPayoutUsd: 20,
  totals: {
    pending: 2.27,
    confirmed: 1.52,
    accrued: 3.79,
    onHold: 2.27,
    available: 1.52,
    requested: 0,
    paid: 0,
    spent: 0
  },
  openRequests: [] as unknown[],
  people: [] as unknown[]
};

function show(answer: unknown, origin = 'https://soty.test', extra = {}) {
  const mine = vi.fn().mockResolvedValue(parseMyReferrals(answer));
  render(
    <ToastProvider>
      <ReferralSection client={{ mine, ...extra }} origin={origin} />
    </ToastProvider>
  );
  return mine;
}

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('ReferralSection (093 W6)', () => {
  it('shows one line when nobody has entered the code yet', async () => {
    show(base);
    expect(await screen.findByText('K7M2PQ9X')).toBeTruthy();
    expect(screen.getByText('People who enter your code appear here.')).toBeTruthy();
    // The terms line says it, and so does the first rule under «Rules».
    expect(screen.getAllByText(/15% of every payment/).length).toBeGreaterThan(0);
  });

  it('lists two people with their sums and no address', async () => {
    show({
      ...base,
      people: [
        { n: 1, name: 'Petro', plan: 'student', since: '2027-02-01', pending: 0, confirmed: 1.02 },
        { n: 2, name: null, plan: null, since: '2027-02-02', pending: 0.75, confirmed: 0 }
      ]
    });
    expect(await screen.findByText('Petro')).toBeTruthy();
    expect(screen.getByText('Member 2')).toBeTruthy();
    expect(screen.getByText('$1.02')).toBeTruthy();
    expect(screen.getByText('$0.75')).toBeTruthy();
    expect(document.body.textContent).not.toContain('@');
  });

  it('copies the link with the code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(base);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://soty.test/?ref=K7M2PQ9X'));
    expect(await screen.findByText('Link copied')).toBeTruthy();
  });

  it('says how much is left to the minimum and keeps the buttons apart', async () => {
    show({ ...base, totals: { ...base.totals, available: 15 } });
    expect(
      await screen.findByText(/On the bonus account: \$15\.00 · \$5\.00 more to withdraw/)
    ).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Pay from the bonus account' }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
    expect((screen.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('spends any amount from $1 and sends the request', async () => {
    const requestSpend = vi.fn().mockResolvedValue(undefined);
    show({ ...base, totals: { ...base.totals, available: 3 } }, 'https://soty.test', {
      requestSpend
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Pay from the bonus account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(requestSpend).toHaveBeenCalledWith({ amountUsd: 3, purpose: 'plan', note: null })
    );
  });

  it('withdraws from the minimum and checks the wallet first', async () => {
    const requestPayout = vi.fn().mockResolvedValue(undefined);
    show({ ...base, totals: { ...base.totals, available: 20 } }, 'https://soty.test', {
      requestPayout
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByText('The network fee is taken from the payout.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('USDT wallet (TRC-20)'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Check the wallet address')).toBeTruthy();
    expect(requestPayout).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('USDT wallet (TRC-20)'), {
      target: { value: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(requestPayout).toHaveBeenCalledWith('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE')
    );
  });

  it('draws nothing when the server has no answer', async () => {
    show(null);
    await waitFor(() => expect(screen.queryByText('Referral program')).toBeNull());
  });
});

describe('parseMyReferrals', () => {
  it('keeps numbers sent as text and drops people without a name', () => {
    const parsed = parseMyReferrals({
      ...base,
      totals: { pending: '2.27', confirmed: '1.52' },
      people: [
        { plan: 'solo' },
        { n: 1, name: 'Ann', plan: 'solo', since: '2027-01-01', pending: 0, confirmed: '3.00' }
      ]
    });
    expect(parsed?.totals).toMatchObject({ pending: 2.27, confirmed: 1.52, available: 0 });
    expect(parsed?.holdDays).toBe(30);
    expect(parsed?.minPayoutUsd).toBe(20);
    expect(parsed?.people).toHaveLength(1);
    expect(parsed?.people[0].confirmed).toBe(3);
  });
});
