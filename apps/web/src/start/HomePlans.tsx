import { CircleCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { billingPlan } from '@video-compressor/shared';
import { useI18n } from '../i18n';
import { planFromUsd, useBillingCatalog } from '../lib/billing-open';
import { formatUsd, publicTariffPlans } from '../lib/tariff-plans';
import { homeWords } from './home-words';

/**
 * The tools cost nothing, the space has three plans. Every number is `lib/tariff-plans.ts`, or the
 * list a person pays by while paying is open (099).
 */
export function HomePlans({ action }: { action: ReactNode }) {
  const { t, language } = useI18n();
  const words = homeWords[language];
  const catalog = useBillingCatalog();
  const month = (seats: number) =>
    seats === 1
      ? words.perMonth
      : seats === 2
        ? words.perMonthTwo
        : words.perMonthMany.replace('{n}', String(seats));
  return (
    <div className="home-plans">
      <div className="home-zero">
        <CircleCheck aria-hidden="true" />
        <div>
          <b>{words.toolsFree}</b>
          <span>{words.toolsFreeText}</span>
        </div>
        {action}
      </div>
      <ul>
        {publicTariffPlans().map(plan => {
          const each = plan.seatsIncluded > 1;
          const sold = catalog && billingPlan(catalog, plan.code);
          return (
            <li key={plan.code} className="home-plan">
              <h3>{t(plan.nameKey)}</h3>
              <p className="home-price">
                {formatUsd(language, planFromUsd(catalog, plan.code) ?? plan.priceMonthUsd)}{' '}
                <small>{month(sold?.buyersMin ?? plan.seatsIncluded)}</small>
              </p>
              <p>
                {t(each ? 'publicPlanStorageEach' : 'publicPlanStorage', {
                  n: sold?.storageGb ?? plan.storageGbPerSeat
                })}
              </p>
              <p>
                {t(each ? 'publicPlanCellsEach' : 'publicPlanCells', {
                  n: sold?.cells ?? plan.cellsPerSeat
                })}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
