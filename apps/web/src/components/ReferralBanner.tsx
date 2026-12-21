import { useState } from 'react';
import { Gift } from 'lucide-react';
import { useI18n } from '../i18n';
import { REFERRAL } from '../lib/tariff-plans';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { LazyReferralInfoDialog, preloadReferralInfo } from './LazyReferralInfoDialog';
import { Button } from './ui/index';

/**
 * «Приведи друга · 15 % з кожної його оплати»: a small, quiet button that opens the program's
 * rules in a window (a lazy chunk, started on the press). Used on the open pricing
 * page, so it imports nothing from `team/**`. Focus goes back here when the window closes.
 */
export function ReferralBanner({ className }: { className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        color="neutral"
        variant="outline"
        className={`public-referral-banner${className ? ` ${className}` : ''}`}
        onClick={() => setOpen(true)}
        onPressStart={preloadReferralInfo}
        leading={
          <Gift
            className="public-referral-banner-icon"
            size={ICON_SIZE}
            strokeWidth={ICON_STROKE}
            aria-hidden="true"
          />
        }
      >
        <span className="public-referral-banner-copy">
          <strong>{t('referralBannerTitle')}</strong>
          <span>{t('referralBannerLine', { percent: REFERRAL.percent })}</span>
          <span className="public-referral-banner-sub">{t('referralBannerSub')}</span>
        </span>
      </Button>
      {open && <LazyReferralInfoDialog onClose={() => setOpen(false)} />}
    </>
  );
}
