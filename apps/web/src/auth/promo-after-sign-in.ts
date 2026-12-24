import {
  claimAutoRedeem,
  leavePromoFlash,
  pendingPromoCode,
  PROMO_SETTLED,
  type PromoFlash
} from '../lib/acquisition';
import { recordAcquisitionAfterSignIn, redeemPromoCode, REFERRAL_BOUND } from '../api/promo-redeem';
import { navigateTo } from '../lib/navigation';

/**
 * After sign-in (093, W5/W6): activate the code the person brought — once for each stored code —
 * and then tell the server where the account came from (the code's own redemption writes the
 * `code` source first, so this order keeps it). Success sends the person to where a space is
 * made; a refusal sends them to the showcase with the field filled and the reason shown. A person
 * who came back to pay stays with their order: that page says the outcome itself. The sign-in is
 * untouched.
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
    if (location.pathname === '/billing') window.dispatchEvent(new Event(PROMO_SETTLED));
    else navigateTo(flash === 'ok' ? '/team?new=1' : '/team');
  }
  await recordAcquisitionAfterSignIn();
}
