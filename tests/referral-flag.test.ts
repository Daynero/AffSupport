// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { billingOpen, setBillingOpenForTests } from '../apps/web/src/lib/billing-open';
import { referralUiEnabled } from '../apps/web/src/lib/referral-flag';
import { BILLING_CATALOG } from './fixtures/billing';

afterEach(() => setBillingOpenForTests(null));

it('offers «Приведи друга» only while paying is open and the programme is on', () => {
  const seen = (reply: unknown) => {
    setBillingOpenForTests(reply);
    return [billingOpen(), referralUiEnabled()];
  };
  const open = { enabled: true, catalog: BILLING_CATALOG };
  expect(seen({ enabled: false })).toEqual([false, false]);
  expect(seen({ ...open, referral: false })).toEqual([true, false]);
  expect(seen({ ...open, referral: true })).toEqual([true, true]);
  // The switch alone turns while the price list stays the same.
  expect(seen({ ...open, referral: false })).toEqual([true, false]);
  // A server from before the switch.
  expect(seen(open)).toEqual([true, true]);
  expect(seen(null)).toEqual([false, false]);
});
