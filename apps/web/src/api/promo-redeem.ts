import {
  acquisitionToSend,
  cleanPromoCode,
  clearPendingPromoCode,
  clearPendingReferralCode,
  markAcquisitionSent,
  pendingPromoCode,
  rememberReferralCode
} from '../lib/acquisition';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';

/**
 * The calls a person makes with a promo code (093, W5/W6): activating it, and recording where the
 * account came from. Kept apart from `api/team.ts` so the sign-in screen and `Root` can use it
 * without pulling the workspace into the first screen. The server decides everything; the browser
 * only sends the text the person typed.
 */

export const PROMO_ERROR_CODES = [
  'PROMO_NOT_FOUND',
  'PROMO_EXPIRED',
  'PROMO_EXHAUSTED',
  'PROMO_ALREADY_USED',
  'PROMO_LOWER_PLAN',
  'PROMO_HAS_PLAN',
  'PROMO_RATE_LIMITED',
  'PROMO_SEATS_IN_USE',
  'REFERRAL_SELF',
  'REFERRAL_ALREADY_BOUND',
  'REFERRAL_MUTUAL',
  // A friend's or a partner's code: it counts with the first payment and is entered there.
  'CODE_AT_PAYMENT'
] as const;
export type PromoErrorCode = (typeof PROMO_ERROR_CODES)[number];

/** `outcome: 'referral_bound'` is a friend's code: it was remembered, no plan was switched on. */
export type PromoRedeemResult =
  | { ok: true; planCode: string; endsOn: string; outcome: string }
  | { ok: false; code: PromoErrorCode | 'FAILED' };

export const REFERRAL_BOUND = 'referral_bound';

type RpcClient = {
  rpc: (
    name: string,
    args?: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const client = requireSupabaseClient() as unknown as RpcClient;
  const { data, error } = await withFreshSession(() => client.rpc(name, args));
  if (error) throw new Error(error.message);
  return data;
}

function record(value: unknown): Record<string, unknown> | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
}

export function parsePromoRedeem(value: unknown): PromoRedeemResult {
  const row = record(value);
  if (!row) return { ok: false, code: 'FAILED' };
  if (row.ok === true && row.outcome === REFERRAL_BOUND) {
    return { ok: true, planCode: '', endsOn: '', outcome: REFERRAL_BOUND };
  }
  if (row.ok === true && typeof row.planCode === 'string') {
    return {
      ok: true,
      planCode: row.planCode,
      endsOn: typeof row.endsOn === 'string' ? row.endsOn : '',
      outcome: typeof row.outcome === 'string' ? row.outcome : ''
    };
  }
  const code = PROMO_ERROR_CODES.find(known => known === row.code);
  return { ok: false, code: code ?? 'FAILED' };
}

/** The same event name `api/team.ts` exports; the gate listens for it and asks the server again. */
const SPACE_ACCESS_RECHECK = 'soty:space-access-recheck';

export async function redeemPromoCode(code: string): Promise<PromoRedeemResult> {
  const result = parsePromoRedeem(await rpc('redeem_promo_code', { p_code: code }));
  if (result.ok) {
    // Whichever the link brought is spent now: a promo code, or a friend's code that is bound.
    // A friend's code typed before the sign-in is kept where a promo code is.
    const bound = result.outcome === REFERRAL_BOUND;
    if (bound) clearPendingReferralCode();
    if (!bound || pendingPromoCode() === cleanPromoCode(code)) clearPendingPromoCode();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SPACE_ACCESS_RECHECK));
    }
  } else if (result.code === 'CODE_AT_PAYMENT') {
    // Kept for the order, whose field starts with it.
    rememberReferralCode(code);
    if (pendingPromoCode() === cleanPromoCode(code)) clearPendingPromoCode();
  }
  return result;
}

/**
 * After the first sign-in: tell the server where this account came from, once. A failure leaves
 * the label in place for the next sign-in; the server writes only the first answer anyway.
 */
export async function recordAcquisitionAfterSignIn(): Promise<void> {
  const next = acquisitionToSend();
  if (!next) return;
  try {
    await rpc('record_acquisition_source', { p_kind: next.kind, p_value: next.value });
    markAcquisitionSent();
  } catch {
    /* tried again at the next sign-in */
  }
}
