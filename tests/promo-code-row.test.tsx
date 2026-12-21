// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));
vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  getSupabaseClient: () => null,
  requireSupabaseClient: () => ({ rpc: vi.fn() })
}));

import { ToastProvider } from '../apps/web/src/components/toast';
import { PromoCodeRow } from '../apps/web/src/team/tariffs/PromoCodeRow';
import { parsePromoRedeem } from '../apps/web/src/api/promo-codes';

afterEach(() => {
  cleanup();
  localStorage.clear();
  track.mockReset();
});

function row(redeem: Parameters<typeof PromoCodeRow>[0]['redeem']) {
  render(
    <ToastProvider>
      <PromoCodeRow redeem={redeem} />
    </ToastProvider>
  );
}

function type(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'I have a code' }), { target: { value } });
}

describe('PromoCodeRow (093 W5)', () => {
  it('activates a code, says so and tracks the plan, never the code', async () => {
    const redeem = vi.fn().mockResolvedValue({
      ok: true,
      planCode: 'student',
      endsOn: '2027-03-01',
      outcome: 'granted'
    });
    row(redeem);
    type('school1');
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    expect(await screen.findByText('Plan is on')).toBeTruthy();
    expect(redeem).toHaveBeenCalledWith('school1');
    expect(track).toHaveBeenCalledWith('promo_code_redeemed', { feature_identifier: 'student' });
    expect(JSON.stringify(track.mock.calls)).not.toContain('school1');
  });

  it('says the code is not found', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'PROMO_NOT_FOUND' }));
    type('nosuch');
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    expect(await screen.findByText('Code not found')).toBeTruthy();
    expect(track).toHaveBeenCalledWith('promo_code_rejected', { action_identifier: 'not-found' });
  });

  it('says a higher plan is already held, and clears the message when typing again', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'PROMO_LOWER_PLAN' }));
    type('abcd');
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    expect(await screen.findByText('You already have a higher plan')).toBeTruthy();
    type('abcde');
    await waitFor(() => expect(screen.queryByText('You already have a higher plan')).toBeNull());
  });

  it('does nothing while the field is empty', () => {
    const redeem = vi.fn();
    row(redeem);
    expect((screen.getByRole('button', { name: 'Activate' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(redeem).not.toHaveBeenCalled();
  });
});

describe('parsePromoRedeem', () => {
  it('reads an answer and treats anything unknown as a failure', () => {
    expect(
      parsePromoRedeem({ ok: true, planCode: 'solo', endsOn: '2027-01-01', outcome: 'extended' })
    ).toEqual({
      ok: true,
      planCode: 'solo',
      endsOn: '2027-01-01',
      outcome: 'extended'
    });
    expect(parsePromoRedeem({ ok: false, code: 'PROMO_EXHAUSTED' })).toEqual({
      ok: false,
      code: 'PROMO_EXHAUSTED'
    });
    expect(parsePromoRedeem({ ok: false, code: 'SOMETHING' })).toEqual({
      ok: false,
      code: 'FAILED'
    });
    expect(parsePromoRedeem(null)).toEqual({ ok: false, code: 'FAILED' });
  });
});
