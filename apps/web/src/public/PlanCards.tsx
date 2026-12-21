import { useId, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { InputNumber, uiClasses } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { internalLink } from '../lib/navigation';
import { loginUrl } from '../lib/redirects';
import { publicTariffPlans, tariffTotals, type TariffPlanSpec } from '../lib/tariff-plans';

/** Where a person who already has a session goes to ask for a plan: the lobby of their spaces. */
const SPACES_LOBBY = '/team?all=1';
/** The most people the counter offers; a larger team writes to us. */
const MOST_PEOPLE = 50;

const PLAN_FOR: Partial<Record<TariffPlanSpec['code'], TranslationKey>> = {
  start: 'publicPlanStartFor',
  solo: 'publicPlanSoloFor',
  lead: 'publicPlanLeadFor'
};

const usd = (amount: number) => `$${amount}`;
const perSeat = (plan: TariffPlanSpec) => plan.extraSeatUsd > 0;

/** Three short cards for the home page: name, price, storage, cells. */
export function PlanCardsCompact() {
  const { t } = useI18n();
  return (
    <ul className="public-plans">
      {publicTariffPlans().map(plan => (
        <li
          key={plan.code}
          className={`public-plan-compact${plan.code === 'solo' ? ' is-featured' : ''}`}
        >
          <h3>{t(plan.nameKey)}</h3>
          <p className="public-plan-price">
            {usd(plan.priceMonthUsd)} <small>{t('publicPricePerMonth')}</small>
          </p>
          <p>
            {t(perSeat(plan) ? 'publicPlanStorageEach' : 'publicPlanStorage', {
              n: plan.storageGbPerSeat
            })}
          </p>
          <p>
            {t(perSeat(plan) ? 'publicPlanCellsEach' : 'publicPlanCells', {
              n: plan.cellsPerSeat
            })}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The pricing page's three plans, with a counter of people on the team plan. */
export function PlanCardsFull() {
  const { t } = useI18n();
  const { session } = useAuth();
  const plans = publicTariffPlans();
  return (
    <ul className="public-plans">
      {plans.map(plan => (
        <PlanCard key={plan.code} plan={plan} signedIn={Boolean(session)} t={t} />
      ))}
    </ul>
  );
}

function PlanCard({
  plan,
  signedIn,
  t
}: {
  plan: TariffPlanSpec;
  signedIn: boolean;
  t: ReturnType<typeof useI18n>['t'];
}) {
  const countId = useId();
  const [people, setPeople] = useState(plan.seatsIncluded);
  const team = perSeat(plan);
  const totals = tariffTotals(plan, people);
  const target = signedIn ? SPACES_LOBBY : loginUrl('/pricing');
  const forKey = PLAN_FOR[plan.code];
  return (
    <li className={`public-plan${plan.code === 'solo' ? ' is-featured' : ''}`}>
      <h3>{t(plan.nameKey)}</h3>
      <p className="public-plan-for">{forKey ? t(forKey) : ''}</p>
      <p className="public-plan-price">
        {usd(plan.priceMonthUsd)} <small>{t('publicPricePerMonth')}</small>
      </p>
      <div>
        {team && (
          <p className="public-plan-note">
            {t('publicPriceLeadNote', {
              price: usd(plan.priceMonthUsd),
              extra: usd(plan.extraSeatUsd)
            })}
          </p>
        )}
        <ul className="public-plan-list">
          <li>
            {t(team ? 'publicPlanStorageEach' : 'publicPlanStorage', { n: plan.storageGbPerSeat })}
          </li>
          <li>{t(team ? 'publicPlanCellsEach' : 'publicPlanCells', { n: plan.cellsPerSeat })}</li>
          <li>
            {team ? t('publicPlanSeatsFrom', { n: plan.seatsIncluded }) : t('publicPlanSeat')}
          </li>
        </ul>
        {team && (
          <div className="public-team-size">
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
            <p className="public-team-summary" aria-live="polite">
              {t('publicTeamSummary', {
                price: usd(totals.priceMonthUsd),
                gb: totals.storageGb,
                cells: totals.cells
              })}
            </p>
          </div>
        )}
      </div>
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
