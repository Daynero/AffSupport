import { describe, expect, it } from 'vitest';
import {
  parseBillingInvoice,
  parseBillingOverview
} from '../packages/shared/src/team/billing-replies';

const invoice = {
  id: 'one',
  kind: 'plan',
  status: 'open',
  method: 'card',
  amountCents: 7000,
  dueCents: 7000,
  createdAt: '2026-12-29T10:00:00Z',
  expiresAt: '2026-12-29T11:00:00Z'
};

describe('the mark of the trial', () => {
  it('is on the invoice only when the server says exactly so', () => {
    expect(parseBillingInvoice({ ...invoice, trial: true })?.trial).toBe(true);
    for (const said of [undefined, false, null, 1, 'true'])
      expect(parseBillingInvoice({ ...invoice, trial: said })).not.toHaveProperty('trial');
  });

  it('does not open paying by itself', () => {
    expect(parseBillingOverview({ enabled: false, trial: true })).toEqual({ enabled: false });
  });
});
