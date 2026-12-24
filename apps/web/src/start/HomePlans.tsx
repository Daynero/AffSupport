import { CircleCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { formatUsd, publicTariffPlans } from '../lib/tariff-plans';
import { homeWords } from './home-words';

/** The tools cost nothing, the space has three plans; every number is `lib/tariff-plans.ts`. */
export function HomePlans({ action }: { action: ReactNode }) {
  const { t, language } = useI18n();
  const words = homeWords[language];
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
          return (
            <li key={plan.code} className="home-plan">
              <h3>{t(plan.nameKey)}</h3>
              <p className="home-price">
                {formatUsd(language, plan.priceMonthUsd)} <small>{month(plan.seatsIncluded)}</small>
              </p>
              <p>
                {t(each ? 'publicPlanStorageEach' : 'publicPlanStorage', {
                  n: plan.storageGbPerSeat
                })}
              </p>
              <p>{t(each ? 'publicPlanCellsEach' : 'publicPlanCells', { n: plan.cellsPerSeat })}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
