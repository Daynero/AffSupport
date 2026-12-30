import type { BillingInvoice, BillingTerms } from '@video-compressor/shared';

/**
 * What a space had when its plan ended: the last plan paid for it, with what was added to that plan
 * afterwards. The server names no plan of a space that is closed, and its invoices are still there.
 */
export function lastOrder(invoices: readonly BillingInvoice[], space: string): BillingTerms | null {
  const paid = invoices
    .filter(invoice => invoice.teamId === space && invoice.status === 'paid')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const at = paid.findIndex(invoice => invoice.kind === 'plan' && invoice.planCode);
  const plan = paid[at];
  if (!plan?.planCode) return null;
  const terms = {
    planCode: plan.planCode,
    buyers: plan.buyers,
    helpers: plan.helpers,
    storageGb: plan.storageGb
  };
  for (const added of paid.slice(0, at)) {
    if (added.kind !== 'adjust') continue;
    terms.buyers += added.buyers;
    terms.helpers += added.helpers;
    terms.storageGb += added.storageGb;
  }
  return terms;
}
