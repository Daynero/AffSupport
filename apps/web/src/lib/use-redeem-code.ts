import { analytics } from '../analytics/service';
import { REFERRAL_BOUND, redeemPromoCode, type PromoErrorCode } from '../api/promo-redeem';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import { PROMO_FAILURE_REASON } from './promo-copy';
import { useReferralUi } from './referral-flag';

/** What became of a code: a friend's one is bound, one with a plan in it has turned the plan on. */
export type RedeemOutcome = 'bound' | 'plan' | { refused: PromoErrorCode | 'FAILED' };

/** Sends a code to be activated. A success is said here; a refusal is for the field it came from. */
export function useRedeemCode(redeem: typeof redeemPromoCode = redeemPromoCode) {
  const { t } = useI18n();
  const { push } = useToasts();
  const referralUi = useReferralUi();
  return async (code: string): Promise<RedeemOutcome> => {
    const result = await redeem(code).catch(() => null);
    if (!result) return { refused: 'FAILED' };
    if (!result.ok) {
      analytics.track('promo_code_rejected', {
        action_identifier: PROMO_FAILURE_REASON[result.code]
      });
      return { refused: result.code };
    }
    if (result.outcome === REFERRAL_BOUND) {
      analytics.track('referral_code_bound', {});
      push({ tone: 'success', text: t(referralUi ? 'referralBoundApp' : 'codeAccepted') });
      return 'bound';
    }
    analytics.track('promo_code_redeemed', { feature_identifier: result.planCode });
    push({ tone: 'success', text: t('promoCodeSuccess') });
    return 'plan';
  };
}
