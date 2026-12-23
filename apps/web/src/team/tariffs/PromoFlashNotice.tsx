import { useEffect } from 'react';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { takePromoFlash } from '../../lib/acquisition';
import { REFERRAL_UI_ENABLED } from '../../lib/referral-flag';

/** The toast for a code the sign-in activated by itself (093, W6): shown once, on the page it led to. */
export function PromoFlashNotice() {
  const { t } = useI18n();
  const { push } = useToasts();
  useEffect(() => {
    const done = takePromoFlash('done');
    if (done) {
      const bound = REFERRAL_UI_ENABLED ? 'referralBoundApp' : 'codeAccepted';
      push({ tone: 'success', text: t(done === 'ok' ? 'promoCodeSuccess' : bound) });
    }
  }, [push, t]);
  return null;
}
