import { useI18n } from '../i18n';
import { REFERRAL } from '../lib/tariff-plans';

/**
 * The referral program's rules as a short list: one component for the banner's window and the
 * cabinet, so the wording lives once. Numbers come from the server's answer where the page has
 * one, from `REFERRAL` where it does not (the open pricing page).
 */
export function ReferralRules({
  percent = REFERRAL.percent,
  months = REFERRAL.months,
  holdDays = REFERRAL.holdDays,
  minPayoutUsd = REFERRAL.minPayoutUsd,
  className,
  cells = true
}: {
  percent?: number;
  months?: number;
  holdDays?: number;
  minPayoutUsd?: number;
  className?: string;
  /** False in the app for a person who is not shown чарунки; the open page describes the goods. */
  cells?: boolean;
}) {
  const { t } = useI18n();
  const min = `$${minPayoutUsd}`;
  return (
    <ul className={`referral-rules${className ? ` ${className}` : ''}`}>
      <li>{t('referralRule1', { percent, months })}</li>
      <li>{t('referralRule2', { holdDays })}</li>
      <li>{t(cells ? 'referralRule3' : 'referralRule3Plain')}</li>
      <li>{t('referralRule4', { min })}</li>
      {cells && <li>{t('referralRule5', { days: REFERRAL.bonusDays })}</li>}
      <li>{t('referralRule6')}</li>
    </ul>
  );
}
