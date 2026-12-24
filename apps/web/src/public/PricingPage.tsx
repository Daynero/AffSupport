import { useI18n } from '../i18n';
import { PlanCardsFull, PricingExtras } from './PlanCards';
import { PublicFaq, sharedFaq } from './PublicFaq';
import { PublicShell } from './PublicShell';

/** The open pricing page: the plan grid from `lib/tariff-plans.ts`, nothing from the team space. */
export default function PricingPage() {
  const { t } = useI18n();
  return (
    <PublicShell page="pricing">
      <section className="public-intro" aria-labelledby="public-pricing-title">
        <h1 id="public-pricing-title">{t('publicPricingTitle')}</h1>
        <p className="public-intro-text">{t('publicPlansLead')}</p>
      </section>
      <PlanCardsFull />
      <PricingExtras />
      <div className="public-small-print">
        <p>{t('publicPricingManual')}</p>
        <p>{t('publicPricingFirstMonth')}</p>
      </div>
      <PublicFaq entries={sharedFaq(t, ['plan', 'cells', 'get', 'ends', 'change', 'members'])} />
    </PublicShell>
  );
}
