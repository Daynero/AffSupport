import type { ReactNode } from 'react';
import type { BillingSubscription } from '@video-compressor/shared';
import type { BillingOrder } from './route';

/*
 * What the payment screens and the cards of a team that grows by itself both use. Apart from them, so
 * that the cards' chunk does not cut the screens in pieces.
 */

export function Row({
  name,
  strong = false,
  children
}: {
  name: ReactNode;
  strong?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="billing-row">
      <dt className={strong ? undefined : 'billing-quiet'}>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The same plan for one more month. */
export const renewal = (plan: BillingSubscription): Extract<BillingOrder, { kind: 'plan' }> => ({
  kind: 'plan',
  planCode: plan.planCode,
  buyers: plan.buyers,
  helpers: plan.helpers,
  storageGb: plan.storageGb,
  period: 'month'
});
