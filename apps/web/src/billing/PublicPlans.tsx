import '../styles/billing.lazy.css';
import type { BillingCatalog } from '@video-compressor/shared';
import { billingApi } from '../api/billing';
import { navigateTo } from '../lib/navigation';
import { loginUrl } from '../lib/redirects';
import { PlanChooser } from './PlanChooser';
import { billingRoute } from './route';

/**
 * The open pricing page while paying is open (099): the chooser a person pays from, with the same
 * price list. What was chosen is in the address, so it waits behind the sign-in.
 */
export default function PublicPlans({
  catalog,
  signedIn
}: {
  catalog: BillingCatalog;
  signedIn: boolean;
}) {
  return (
    <PlanChooser
      heading={false}
      catalog={catalog}
      current={null}
      space={null}
      client={billingApi}
      onNext={order => {
        const target = billingRoute({ screen: 'order', space: undefined, order, pick: true });
        navigateTo(signedIn ? target : loginUrl(target));
      }}
    />
  );
}
