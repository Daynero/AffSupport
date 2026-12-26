import { lazy, Suspense } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ReferralBanner } from '../components/ReferralBanner';
import { RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { useBillingCatalog } from '../lib/billing-open';
import { useReferralUi } from '../lib/referral-flag';
import { PlanCardsFull, PricingExtras } from './PlanCards';
import { PublicFaq, useSharedFaq } from './PublicFaq';
import { PricingCode } from './PricingCode';
import { PublicShell } from './PublicShell';

/** What a person pays from, while paying is open (099). */
const PublicPlans = lazy(() => import('../billing/PublicPlans'));

/** Here a friend's code changes nothing on the cards. */
const noCards = () => undefined;

/**
 * The open pricing page: the plan grid from `lib/tariff-plans.ts`, nothing from the team space.
 * While paying is open the plans, their counters and prices are the ones they are paid by.
 */
export default function PricingPage() {
  const { t } = useI18n();
  const { session } = useAuth();
  const catalog = useBillingCatalog();
  const referralUi = useReferralUi();
  const faq = useSharedFaq(
    catalog
      ? ['plan', 'cells', 'getPaid', 'ends', 'changePaid', 'members']
      : ['plan', 'cells', 'get', 'ends', 'change', 'members']
  );
  return (
    <PublicShell page="pricing">
      <section className="public-intro" aria-labelledby="public-pricing-title">
        <h1 id="public-pricing-title">{t('publicPricingTitle')}</h1>
        <p className="public-intro-text">{t('publicPlansLead')}</p>
      </section>
      {catalog ? (
        <>
          <Suspense fallback={<RouteSkeleton variant="tiles" />}>
            <PublicPlans catalog={catalog} signedIn={Boolean(session)} />
          </Suspense>
          <div className="public-code-stack">
            <PricingCode onFriendCode={noCards} />
            {referralUi && <ReferralBanner />}
          </div>
        </>
      ) : (
        <>
          <PlanCardsFull />
          <PricingExtras />
          <div className="public-small-print">
            <p>{t('publicPricingManual')}</p>
            <p>{t('publicPricingFirstMonth')}</p>
          </div>
        </>
      )}
      <PublicFaq entries={faq} />
    </PublicShell>
  );
}
