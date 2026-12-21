// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../apps/web/src/api/team', () => ({ untypedTeamRpc: vi.fn() }));

import { ToastProvider } from '../apps/web/src/components/toast';
import ReferralSection from '../apps/web/src/team/referrals/ReferralSection';
import { parseMyReferrals } from '../apps/web/src/api/referrals';

afterEach(cleanup);

const base = {
  code: 'K7M2PQ9X',
  percent: 15,
  months: 12,
  totals: { pending: 2.27, confirmed: 1.52 },
  people: [] as unknown[]
};

function show(answer: unknown, origin = 'https://soty.test') {
  const mine = vi.fn().mockResolvedValue(parseMyReferrals(answer));
  render(
    <ToastProvider>
      <ReferralSection client={{ mine }} origin={origin} />
    </ToastProvider>
  );
  return mine;
}

describe('ReferralSection (093 W6)', () => {
  it('shows one line when nobody has entered the code yet', async () => {
    show(base);
    expect(await screen.findByText('K7M2PQ9X')).toBeTruthy();
    expect(screen.getByText('People who enter your code appear here.')).toBeTruthy();
    expect(screen.getByText(/15% of every payment/)).toBeTruthy();
  });

  it('lists two people with their sums and no address', async () => {
    show({
      ...base,
      people: [
        { n: 1, name: 'Petro', plan: 'student', since: '2027-02-01', pending: 0, confirmed: 1.52 },
        { n: 2, name: null, plan: null, since: '2027-02-02', pending: 0.75, confirmed: 0 }
      ]
    });
    expect(await screen.findByText('Petro')).toBeTruthy();
    expect(screen.getByText('Member 2')).toBeTruthy();
    expect(screen.getByText('$1.52')).toBeTruthy();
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
    expect(parsed?.totals).toEqual({ pending: 2.27, confirmed: 1.52 });
    expect(parsed?.people).toHaveLength(1);
    expect(parsed?.people[0].confirmed).toBe(3);
  });
});
