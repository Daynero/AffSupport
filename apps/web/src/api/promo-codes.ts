import { acquisitionToSend, clearPendingPromoCode, markAcquisitionSent } from '../lib/acquisition';
import { requestSpaceAccessRecheck, untypedTeamRpc } from './team';

/**
 * Promo codes and the source of a person (093, W5). The server decides everything: the plan, the
 * days and the bonus come from the code's row; the browser only sends the text the person typed.
 */

export const PROMO_ERROR_CODES = [
  'PROMO_NOT_FOUND',
  'PROMO_EXPIRED',
  'PROMO_EXHAUSTED',
  'PROMO_ALREADY_USED',
  'PROMO_LOWER_PLAN',
  'PROMO_HAS_PLAN',
  'PROMO_RATE_LIMITED',
  'PROMO_SEATS_IN_USE'
] as const;
export type PromoErrorCode = (typeof PROMO_ERROR_CODES)[number];

export type PromoRedeemResult =
  | { ok: true; planCode: string; endsOn: string; outcome: string }
  | { ok: false; code: PromoErrorCode | 'FAILED' };

function record(value: unknown): Record<string, unknown> | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
}

export function parsePromoRedeem(value: unknown): PromoRedeemResult {
  const row = record(value);
  if (!row) return { ok: false, code: 'FAILED' };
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

export async function redeemPromoCode(code: string): Promise<PromoRedeemResult> {
  const result = parsePromoRedeem(await untypedTeamRpc('redeem_promo_code', { p_code: code }));
  if (result.ok) {
    clearPendingPromoCode();
    // The space may now be open: the gate asks the server again.
    requestSpaceAccessRecheck();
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
    await untypedTeamRpc('record_acquisition_source', { p_kind: next.kind, p_value: next.value });
    markAcquisitionSent();
  } catch {
    /* tried again at the next sign-in */
  }
}

/* ---------------------------------------------------------------------------------------------
 * Administrator.
 * ------------------------------------------------------------------------------------------- */

export interface AdminPromoCode {
  id: string;
  code: string;
  planCode: string;
  days: number;
  bonusCredits: number | null;
  maxRedemptions: number;
  expiresAt: string | null;
  ownerLabel: string | null;
  active: boolean;
  createdAt: string;
  redemptions: number;
  activeNow: number;
}

export interface AdminPromoRedemption {
  email: string | null;
  at: string;
  outcome: string;
  planCode: string;
}

export interface CreatePromoCodeInput {
  code: string;
  plan: string;
  days: number;
  maxRedemptions: number;
  expiresAt: string | null;
  ownerLabel: string | null;
  bonusCredits: number | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
function whole(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function parseAdminPromoCode(value: unknown): AdminPromoCode | null {
  const row = record(value);
  const id = text(row?.id);
  const code = text(row?.code);
  const planCode = text(row?.planCode);
  if (!row || !id || !code || !planCode) return null;
  return {
    id,
    code,
    planCode,
    days: whole(row.days),
    bonusCredits: typeof row.bonusCredits === 'number' ? row.bonusCredits : null,
    maxRedemptions: whole(row.maxRedemptions),
    expiresAt: text(row.expiresAt),
    ownerLabel: text(row.ownerLabel),
    active: row.active === true,
    createdAt: text(row.createdAt) ?? '',
    redemptions: whole(row.redemptions),
    activeNow: whole(row.activeNow)
  };
}

function list<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.flatMap(item => parse(item) ?? []) : [];
}

export const promoCodesApi = {
  async list(): Promise<AdminPromoCode[]> {
    return list(await untypedTeamRpc('admin_list_promo_codes'), parseAdminPromoCode);
  },

  async create(input: CreatePromoCodeInput): Promise<AdminPromoCode | null> {
    return parseAdminPromoCode(
      await untypedTeamRpc('admin_create_promo_code', {
        p_code: input.code,
        p_plan: input.plan,
        p_days: input.days,
        p_max_redemptions: input.maxRedemptions,
        p_expires_at: input.expiresAt,
        p_owner_label: input.ownerLabel,
        p_bonus_credits: input.bonusCredits
      })
    );
  },

  async setActive(id: string, active: boolean): Promise<AdminPromoCode | null> {
    return parseAdminPromoCode(
      await untypedTeamRpc('admin_set_promo_code_active', { p_id: id, p_active: active })
    );
  },

  async redemptions(id: string): Promise<AdminPromoRedemption[]> {
    return list(
      await untypedTeamRpc('admin_list_promo_redemptions', { p_code: id }),
      (item): AdminPromoRedemption | null => {
        const row = record(item);
        if (!row) return null;
        return {
          email: text(row.email),
          at: text(row.at) ?? '',
          outcome: text(row.outcome) ?? '',
          planCode: text(row.planCode) ?? ''
        };
      }
    );
  },

  /** Owner id → how the person arrived, for the «Джерело» column of the tariffs. */
  async sources(): Promise<Map<string, string>> {
    const rows = list(await untypedTeamRpc('admin_list_acquisition_sources'), item => {
      const row = record(item);
      const owner = text(row?.ownerId);
      const kind = text(row?.kind);
      if (!row || !owner || !kind) return null;
      return [owner, kind === 'direct' ? 'direct' : `${kind}:${text(row.value) ?? ''}`] as const;
    });
    return new Map(rows);
  }
};
