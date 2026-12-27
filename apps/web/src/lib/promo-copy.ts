import type { PromoErrorCode } from '../api/promo-redeem';
import type { TranslationKey } from '../i18n';
import { referralUiEnabled } from './referral-flag';

/**
 * What a refused code is called, for the person and for analytics. One table for both places a
 * code is typed — the showcase in a space and the open pricing page — so neither imports the
 * other (a public page takes nothing from `team/**`).
 */
export const PROMO_FAILURE_COPY: Record<PromoErrorCode | 'FAILED', TranslationKey> = {
  PROMO_NOT_FOUND: 'promoCodeNotFound',
  PROMO_EXPIRED: 'promoCodeExpired',
  PROMO_EXHAUSTED: 'promoCodeUsed',
  PROMO_ALREADY_USED: 'promoCodeUsed',
  PROMO_LOWER_PLAN: 'promoCodeLowerPlan',
  PROMO_HAS_PLAN: 'promoCodeHasPlan',
  PROMO_RATE_LIMITED: 'promoCodeRateLimited',
  PROMO_SEATS_IN_USE: 'promoCodeSeatsInUse',
  get REFERRAL_SELF(): TranslationKey {
    return referralUiEnabled() ? 'referralSelf' : 'codeNotApplicable';
  },
  get REFERRAL_ALREADY_BOUND(): TranslationKey {
    return referralUiEnabled() ? 'referralAlreadyBound' : 'codeNotApplicable';
  },
  get REFERRAL_MUTUAL(): TranslationKey {
    return referralUiEnabled() ? 'referralMutual' : 'codeNotApplicable';
  },
  CODE_AT_PAYMENT: 'promoCodeAtPayment',
  FAILED: 'promoCodeFailed'
};

/** The closed word an analytics event carries for a refusal (tokens never hold `_`). */
export const PROMO_FAILURE_REASON: Record<PromoErrorCode | 'FAILED', string> = {
  PROMO_NOT_FOUND: 'not-found',
  PROMO_EXPIRED: 'expired',
  PROMO_EXHAUSTED: 'exhausted',
  PROMO_ALREADY_USED: 'already-used',
  PROMO_LOWER_PLAN: 'lower-plan',
  PROMO_HAS_PLAN: 'has-plan',
  PROMO_RATE_LIMITED: 'rate-limited',
  PROMO_SEATS_IN_USE: 'seats-in-use',
  REFERRAL_SELF: 'referral-self',
  REFERRAL_ALREADY_BOUND: 'referral-bound',
  REFERRAL_MUTUAL: 'referral-mutual',
  CODE_AT_PAYMENT: 'at-payment',
  FAILED: 'failed'
};
