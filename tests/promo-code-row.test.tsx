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

// The referral surfaces follow the payment switch on the server; each case picks its state.
const referral = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/referral-flag', () => ({
  referralUiEnabled: () => referral.on,
  useReferralUi: () => referral.on
}));

import { ToastProvider } from '../apps/web/src/components/toast';
import { PromoCodeRow } from '../apps/web/src/team/tariffs/PromoCodeRow';
import { parsePromoRedeem } from '../apps/web/src/api/promo-codes';
import { en } from '../apps/web/src/locales/en';

afterEach(() => {
  cleanup();
  referral.on = true;
  localStorage.clear();
  track.mockReset();
});

function row(redeem: Parameters<typeof PromoCodeRow>[0]['redeem']) {
  render(
    <ToastProvider>
      <PromoCodeRow redeem={redeem} defaultOpen />
    </ToastProvider>
  );
}

function type(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Friend’s code or promo code' }), {
    target: { value }
  });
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
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Plan is on')).toBeTruthy();
    expect(redeem).toHaveBeenCalledWith('school1');
    expect(track).toHaveBeenCalledWith('promo_code_redeemed', { feature_identifier: 'student' });
    expect(JSON.stringify(track.mock.calls)).not.toContain('school1');
  });

  it('says the code is not found', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'PROMO_NOT_FOUND' }));
    type('nosuch');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Code not found')).toBeTruthy();
    expect(track).toHaveBeenCalledWith('promo_code_rejected', { action_identifier: 'not-found' });
  });

  it('says a higher plan is already held, and clears the message when typing again', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'PROMO_LOWER_PLAN' }));
    type('abcd');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('You already have a higher plan')).toBeTruthy();
    type('abcde');
    await waitFor(() => expect(screen.queryByText('You already have a higher plan')).toBeNull());
  });

  it('does nothing while the field is empty', () => {
    const redeem = vi.fn();
    row(redeem);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(redeem).not.toHaveBeenCalled();
  });
});

describe('PromoCodeRow with a friend’s code (093 W6)', () => {
  it('says the code is accepted, tracks without the code and without a plan', async () => {
    const redeem = vi.fn().mockResolvedValue({
      ok: true,
      planCode: '',
      endsOn: '',
      outcome: 'referral_bound'
    });
    row(redeem);
    type('K7M2PQ9X');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      await screen.findByText('Code accepted. The bonus starts when your plan is paid.')
    ).toBeTruthy();
    expect(track).toHaveBeenCalledWith('referral_code_bound', {});
    expect(JSON.stringify(track.mock.calls)).not.toContain('K7M2PQ9X');
  });

  it('says why a friend’s code was refused', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'REFERRAL_SELF' }));
    type('K7M2PQ9X');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('This is your own code')).toBeTruthy();
    expect(track).toHaveBeenCalledWith('promo_code_rejected', {
      action_identifier: 'referral-self'
    });
  });

  it('sends a code that counts at the payment there', async () => {
    row(vi.fn().mockResolvedValue({ ok: false, code: 'CODE_AT_PAYMENT' }));
    type('K7M2PQ9X');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(en.promoCodeAtPayment)).toBeTruthy();
    expect(track).toHaveBeenCalledWith('promo_code_rejected', { action_identifier: 'at-payment' });
  });

  it('fills the field from ?ref= without activating anything', () => {
    localStorage.setItem('soty.acquisition.ref', 'K7M2PQ9X');
    const redeem = vi.fn();
    row(redeem);
    expect(
      (screen.getByRole('textbox', { name: 'Friend’s code or promo code' }) as HTMLInputElement)
        .value
    ).toBe('K7M2PQ9X');
    expect(redeem).not.toHaveBeenCalled();
  });
});

describe('PromoCodeRow with the referral program switched off', () => {
  it('asks for a promo code only and leaves a ?ref= code out of the field', () => {
    referral.on = false;
    localStorage.setItem('soty.acquisition.ref', 'K7M2PQ9X');
    row(vi.fn());
    const field = screen.getByRole('textbox', { name: 'Promo code' }) as HTMLInputElement;
    expect(field.value).toBe('');
  });

  it.each([
    [{ ok: true, planCode: '', endsOn: '', outcome: 'referral_bound' }, 'Code accepted'],
    [{ ok: false, code: 'REFERRAL_SELF' }, 'This code does not apply here']
  ])('answers a friend’s code without naming the program', async (answer, text) => {
    referral.on = false;
    row(vi.fn().mockResolvedValue(answer));
    fireEvent.change(screen.getByRole('textbox', { name: 'Promo code' }), {
      target: { value: 'K7M2PQ9X' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe('PromoCodeRow folded', () => {
  it('is one quiet link until pressed, then opens the field with focus; Escape folds it', () => {
    render(
      <ToastProvider>
        <PromoCodeRow redeem={vi.fn()} />
      </ToastProvider>
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'I have a code' }));
    const field = screen.getByRole('textbox', { name: 'Friend’s code or promo code' });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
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
    expect(parsePromoRedeem({ ok: true, outcome: 'referral_bound' })).toEqual({
      ok: true,
      planCode: '',
      endsOn: '',
      outcome: 'referral_bound'
    });
    expect(parsePromoRedeem({ ok: false, code: 'REFERRAL_ALREADY_BOUND' })).toEqual({
      ok: false,
      code: 'REFERRAL_ALREADY_BOUND'
    });
  });
});
