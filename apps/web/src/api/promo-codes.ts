import { untypedTeamRpc } from './team';
import {
  parsePromoRedeem,
  PROMO_ERROR_CODES,
  recordAcquisitionAfterSignIn,
  redeemPromoCode
} from './promo-redeem';

export type { PromoErrorCode, PromoRedeemResult } from './promo-redeem';
export { parsePromoRedeem, PROMO_ERROR_CODES, recordAcquisitionAfterSignIn, redeemPromoCode };

/** The administrator's side of promo codes (093, W5). The person's side is in `promo-redeem`. */

function record(value: unknown): Record<string, unknown> | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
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
