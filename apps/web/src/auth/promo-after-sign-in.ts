import {
  claimAutoRedeem,
  leavePromoFlash,
  pendingPromoCode,
  type PromoFlash
} from '../lib/acquisition';
import { recordAcquisitionAfterSignIn, redeemPromoCode, REFERRAL_BOUND } from '../api/promo-redeem';
import { navigateTo } from '../lib/navigation';

/**
 * After sign-in (093, W5/W6): activate the code the person brought — once for each stored code —
 * and then tell the server where the account came from (the code's own redemption writes the
 * `code` source first, so this order keeps it). Success sends the person to where a space is
 * made; a refusal sends them to the showcase with the field filled and the reason shown. The
 * sign-in itself is untouched.
 */
export async function afterSignIn(): Promise<void> {
  const code = pendingPromoCode();
  if (code && claimAutoRedeem(code)) {
    let flash: PromoFlash;
    try {
      const result = await redeemPromoCode(code);
      flash = !result.ok
        ? { failed: result.code }
        : result.outcome === REFERRAL_BOUND
          ? 'bound'
          : 'ok';
    } catch {
      flash = { failed: 'FAILED' };
    }
    leavePromoFlash(flash);
    navigateTo(flash === 'ok' ? '/team?new=1' : '/team');
  }
  await recordAcquisitionAfterSignIn();
}
