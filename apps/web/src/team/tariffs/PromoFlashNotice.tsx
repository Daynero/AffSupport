import { useEffect } from 'react';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { takePromoFlash } from '../../lib/acquisition';

/** The toast for a code the sign-in activated by itself (093, W6): shown once, on the page it led to. */
export function PromoFlashNotice() {
  const { t } = useI18n();
  const { push } = useToasts();
  useEffect(() => {
    const done = takePromoFlash('done');
    if (done) {
      push({ tone: 'success', text: t(done === 'ok' ? 'promoCodeSuccess' : 'referralBoundApp') });
    }
  }, [push, t]);
  return null;
}
