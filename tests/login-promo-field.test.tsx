// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// The referral surfaces follow the payment switch on the server; each case picks its state.
const referral = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/referral-flag', () => ({
  referralUiEnabled: () => referral.on,
  useReferralUi: () => referral.on
}));

import { LoginPromoField } from '../apps/web/src/auth/LoginPromoField';
import { pendingPromoCode } from '../apps/web/src/lib/acquisition';

beforeEach(() => {
  localStorage.clear();
  referral.on = true;
});
afterEach(cleanup);

describe('LoginPromoField (093 W6)', () => {
  it('is a link until it is opened, then a field', () => {
    render(<LoginPromoField />);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a promo code' }));
    expect(screen.getByRole('textbox', { name: 'Promo code' })).toBeTruthy();
  });

  it('keeps what is typed the way a code from a link is kept', () => {
    render(<LoginPromoField />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a promo code' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Promo code' }), {
      target: { value: ' school1 ' }
    });
    expect(pendingPromoCode()).toBe('SCHOOL1');
  });

  it('forgets the code when the field is emptied or holds a wrong shape', () => {
    localStorage.setItem('soty.acquisition.code', 'SCHOOL1');
    render(<LoginPromoField />);
    const field = screen.getByRole('textbox', { name: 'Promo code' }) as HTMLInputElement;
    expect(field.value).toBe('SCHOOL1');
    fireEvent.change(field, { target: { value: 'no!' } });
    expect(pendingPromoCode()).toBeNull();
  });

  it('is open and filled when a link brought a code or a friend’s code', () => {
    localStorage.setItem('soty.acquisition.ref', 'K7M2PQ9X');
    render(<LoginPromoField />);
    expect((screen.getByRole('textbox', { name: 'Promo code' }) as HTMLInputElement).value).toBe(
      'K7M2PQ9X'
    );
    // A friend's code only fills the field; it is not a stored promo code to activate.
    expect(pendingPromoCode()).toBeNull();
  });

  it('stays a closed link for a friend’s code while the referral program is switched off', () => {
    referral.on = false;
    localStorage.setItem('soty.acquisition.ref', 'K7M2PQ9X');
    render(<LoginPromoField />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
