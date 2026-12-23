import { lazy, Suspense } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ReferralBanner } from '../components/ReferralBanner';
import { RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { useBillingCatalog } from '../lib/billing-open';
import { PlanCardsFull, PricingExtras } from './PlanCards';
import { PRICING_FAQ, PRICING_FAQ_PAID, PublicFaq } from './PublicFaq';
import { PublicShell } from './PublicShell';

/** What a person pays from, while paying is open (099). */
const PublicPlans = lazy(() => import('../billing/PublicPlans'));

/**
 * The open pricing page: the plan grid from `lib/tariff-plans.ts`, nothing from the team space.
 * While paying is open the plans, their counters and prices are the ones they are paid by.
 */
export default function PricingPage() {
  const { t } = useI18n();
  const { session } = useAuth();
  const catalog = useBillingCatalog();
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
          <ReferralBanner />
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
      <PublicFaq entries={catalog ? PRICING_FAQ_PAID : PRICING_FAQ} />
    </PublicShell>
  );
}
