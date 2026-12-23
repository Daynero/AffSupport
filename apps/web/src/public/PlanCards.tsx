import { useId, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Badge, InputNumber, SegmentedControl, uiClasses } from '../components/ui/index';
import { useI18n, type Language, type TranslationKey } from '../i18n';
import { internalLink } from '../lib/navigation';
import { loginUrl } from '../lib/redirects';
import {
  REFERRAL,
  TARIFF_ADDONS,
  TARIFF_PLANS,
  YEAR_MONTHS_CHARGED,
  cellsExample,
  publicTariffPlans,
  tariffTotals,
  yearlyUsd,
  type TariffPlanSpec
} from '../lib/tariff-plans';
import { ReferralBanner } from '../components/ReferralBanner';
import { PricingCode } from './PricingCode';
import { billingPlan } from '@video-compressor/shared';
import { planFromUsd, useBillingCatalog } from '../lib/billing-open';
import { useReferralUi } from '../lib/referral-flag';

/** Where a person who already has a session goes to ask for a plan: the lobby of their spaces. */
const SPACES_LOBBY = '/team?all=1';
/** The most people the counter offers; a larger team writes to us. */
const MOST_PEOPLE = 50;

const PLAN_FOR: Partial<Record<TariffPlanSpec['code'], TranslationKey>> = {
  start: 'publicPlanStartFor',
  solo: 'publicPlanSoloFor',
  lead: 'publicPlanLeadFor'
};

type Billing = 'month' | 'year';

/** «$1,5» in Ukrainian, «$1.5» in English: the number is written by the platform, per language. */
function formatUsd(language: Language, amount: number): string {
  return `$${new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-US', { maximumFractionDigits: 2 }).format(amount)}`;
}

const perSeat = (plan: TariffPlanSpec) => plan.seatsIncluded > 1;

/** Three short cards for the home page: name, price, storage, cells. */
export function PlanCardsCompact() {
  const { t, language } = useI18n();
  const catalog = useBillingCatalog();
  const usd = (amount: number) => formatUsd(language, amount);
  return (
    <ul className="public-plans">
      {publicTariffPlans().map(plan => {
        const sold = catalog && billingPlan(catalog, plan.code);
        const storageGb = sold?.storageGb ?? plan.storageGbPerSeat;
        const cells = sold?.cells ?? plan.cellsPerSeat;
        return (
          <li
            key={plan.code}
            className={`public-plan-compact${plan.code === 'solo' ? ' is-featured' : ''}`}
          >
            <div className="public-plan-head">
              <h3>{t(plan.nameKey)}</h3>
              {plan.recommended && (
                <Badge color="primary" variant="soft">
                  {t('publicPlanRecommended')}
                </Badge>
              )}
            </div>
            <p className="public-plan-price">
              {catalog && perSeat(plan) && <small>{t('tariffShowcaseFrom')} </small>}
              {usd(planFromUsd(catalog, plan.code) ?? plan.priceMonthUsd)}{' '}
              <small>{t('publicPricePerMonth')}</small>
            </p>
            <p>
              {t(perSeat(plan) ? 'publicPlanStorageEach' : 'publicPlanStorage', {
                n: storageGb
              })}
            </p>
            <p>
              {t(perSeat(plan) ? 'publicPlanCellsEach' : 'publicPlanCells', {
                n: cells
              })}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** The pricing page's three plans, with a counter of people on the team plan. */
export function PlanCardsFull() {
  const { t } = useI18n();
  const { session } = useAuth();
  const referralUi = useReferralUi();
  const [billing, setBilling] = useState<Billing>('month');
  // A friend's code is applied: the cards say what it gives beside the cells.
  const [friendCode, setFriendCode] = useState(false);
  const plans = publicTariffPlans();
  return (
    <>
      <div className="public-pricing-bar">
        <div className="public-billing">
          <SegmentedControl<Billing>
            label={t('publicBillingLabel')}
            value={billing}
            onChange={setBilling}
            options={[
              { value: 'month', label: t('publicBillingMonth') },
              { value: 'year', label: t('publicBillingYear') }
            ]}
          />
          <p className="public-billing-note">
            {t('publicBillingYearNote', { months: YEAR_MONTHS_CHARGED })}
          </p>
        </div>
        <div className="public-code-stack">
          <PricingCode onFriendCode={setFriendCode} />
          {referralUi && <ReferralBanner />}
        </div>
      </div>
      <ul className="public-plans public-plans--aligned">
        {plans.map(plan => (
          <PlanCard
            key={plan.code}
            plan={plan}
            billing={billing}
            signedIn={Boolean(session)}
            friendCode={friendCode}
            t={t}
          />
        ))}
      </ul>
    </>
  );
}

/** The add-on packs and the friend's-code line, under the plan grid. */
export function PricingExtras() {
  const { t, language } = useI18n();
  const usd = (amount: number) => formatUsd(language, amount);
  const number = (amount: number) =>
    new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-US').format(amount);
  return (
    <section className="public-more-plans" aria-labelledby="public-more-title">
      <h2 id="public-more-title">{t('publicMoreTitle')}</h2>
      <p className="public-more-scope">{t('publicMoreScope')}</p>
      <div className="public-addons">
        <div className="public-addon-group">
          <h3>{t('publicMoreStorage')}</h3>
          <ul>
            {TARIFF_ADDONS.storage.map(pack => (
              <li key={pack.amount}>
                {t('publicMoreStorageItem', { n: number(pack.amount), price: usd(pack.priceUsd) })}
              </li>
            ))}
          </ul>
        </div>
        <div className="public-addon-group">
          <h3>
            {t('publicMoreCells')} <small>{t('publicMoreCellsKeep')}</small>
          </h3>
          <ul>
            {TARIFF_ADDONS.cells.map(pack => (
              <li key={pack.amount}>
                {t('publicMoreCellsItem', { n: number(pack.amount), price: usd(pack.priceUsd) })}
              </li>
            ))}
          </ul>
        </div>
        <div className="public-addon-group">
          <h3>
            {t('publicMoreSeat')} <small>{t('publicMoreSeatOnly')}</small>
          </h3>
          <ul>
            <li>{t('publicMoreSeatItem', { price: usd(TARIFF_PLANS.lead.extraSeatUsd) })}</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

function PlanCard({
  plan,
  billing,
  signedIn,
  friendCode,
  t
}: {
  plan: TariffPlanSpec;
  billing: Billing;
  signedIn: boolean;
  friendCode: boolean;
  t: ReturnType<typeof useI18n>['t'];
}) {
  const { language } = useI18n();
  const year = billing === 'year';
  const scale = (monthly: number) => (year ? yearlyUsd(monthly) : monthly);
  const usd = (amount: number) => formatUsd(language, amount);
  const countId = useId();
  const referralUi = useReferralUi();
  const [people, setPeople] = useState(plan.seatsIncluded);
  const team = perSeat(plan);
  const totals = tariffTotals(plan, people);
  const target = signedIn ? SPACES_LOBBY : loginUrl('/pricing');
  const forKey = PLAN_FOR[plan.code];
  // Every card has the same nine rows, and the grid lines them up across the three cards
  // (styles/public-landing.css, `.public-plans--aligned`): a row a plan has nothing for stays
  // as an empty element, so the next one does not move up.
  return (
    <li className={`public-plan${plan.code === 'solo' ? ' is-featured' : ''}`}>
      <div className="public-plan-head">
        <h3>{t(plan.nameKey)}</h3>
        {plan.recommended && (
          <Badge color="primary" variant="soft">
            {t('publicPlanRecommended')}
          </Badge>
        )}
      </div>
      <p className="public-plan-for">{forKey ? t(forKey) : ''}</p>
      <p className="public-plan-price">
        {usd(scale(plan.priceMonthUsd))}{' '}
        <small>{t(year ? 'publicPricePerYear' : 'publicPricePerMonth')}</small>
      </p>
      <ul className="public-plan-list">
        <li>
          {t(team ? 'publicPlanStorageEach' : 'publicPlanStorage', { n: plan.storageGbPerSeat })}
        </li>
        <li>
          {t(team ? 'publicPlanCellsEach' : 'publicPlanCells', { n: plan.cellsPerSeat })}{' '}
          {referralUi && friendCode && (
            <Badge color="primary" variant="soft" size="xs">
              {t('publicPlanCellsBonus', {
                times: REFERRAL.cellsMultiplier,
                days: REFERRAL.bonusDays
              })}
            </Badge>
          )}
          <small className="public-plan-example">
            {t('publicPlanCellsExample', cellsExample(plan.cellsPerSeat))}
          </small>
        </li>
        <li>
          {team
            ? t('publicPlanSeatsFrom', {
                n: plan.seatsIncluded,
                extra: usd(scale(plan.extraSeatUsd))
              })
            : t('publicPlanSeat')}
        </li>
      </ul>
      {team ? (
        <div className="public-team-size">
          <div className="public-team-count">
            <label id={countId}>{t('publicTeamSizeLabel')}</label>
            <InputNumber
              steppers
              min={plan.seatsIncluded}
              max={MOST_PEOPLE}
              value={people}
              onChange={value => {
                if (Number.isFinite(value)) setPeople(value);
              }}
              stepUpLabel={t('publicTeamSizeMore')}
              stepDownLabel={t('publicTeamSizeLess')}
              aria-labelledby={countId}
            />
          </div>
          <p className="public-team-summary" aria-live="polite">
            {t(year ? 'publicTeamSummaryYear' : 'publicTeamSummary', {
              price: usd(scale(totals.priceMonthUsd)),
              each: usd(scale(totals.priceMonthUsd) / totals.seats)
            })}
          </p>
        </div>
      ) : (
        <div />
      )}
      <p className="public-plan-note">
        {plan.addonsAllowed
          ? t(plan.extraSeatUsd > 0 ? 'publicPlanAddonsHintSeats' : 'publicPlanAddonsHint')
          : ''}
      </p>
      <div className="public-plan-action">
        <a
          className={uiClasses('button', {
            color: plan.code === 'solo' ? 'primary' : 'neutral',
            variant: plan.code === 'solo' ? 'solid' : 'outline',
            size: 'lg'
          })}
          href={target}
          onClick={event => internalLink(event, target)}
        >
          {t(signedIn ? 'publicPlanActionMember' : 'publicPlanActionGuest')}
        </a>
      </div>
    </li>
  );
}
