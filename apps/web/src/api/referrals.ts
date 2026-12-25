import { REFERRAL } from '../lib/tariff-plans';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { untypedTeamRpc } from './team';

/**
 * The refusals of the requests that a screen can word. `untypedTeamRpc` turns every code it does
 * not know into INVALID_RESPONSE, so these calls read the message themselves.
 */
export const REFERRAL_REQUEST_ERRORS = [
  'REFERRAL_REQUEST_OPEN',
  'REFERRAL_BALANCE_LOW',
  'PAYOUT_BELOW_MINIMUM',
  'PAYOUT_DISABLED'
] as const;
export type ReferralRequestErrorCode = (typeof REFERRAL_REQUEST_ERRORS)[number];

export class ReferralRequestError extends Error {
  constructor(readonly code: ReferralRequestErrorCode) {
    super(code);
    this.name = 'ReferralRequestError';
  }
}

/** A call whose refusal, if it is one of the four above, arrives as a `ReferralRequestError`. */
async function referralRpc(name: string, args: Record<string, unknown>): Promise<void> {
  type Answer = { error: { message: string } | null };
  const client = requireSupabaseClient() as unknown as {
    rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<Answer>;
  };
  const { error } = await withFreshSession(() => client.rpc(name, args));
  if (!error) return;
  const code = REFERRAL_REQUEST_ERRORS.find(known => error.message.includes(known));
  throw code ? new ReferralRequestError(code) : new Error('REFERRAL_REQUEST_FAILED');
}

/**
 * The referral program (093, W6): the cabinet of the person who brought others, and the
 * administrator's list. Accounting only — nothing here pays out. The server decides every number;
 * these parsers keep only the fields the screens draw, and a cabinet reply never carries an
 * address because the server does not send one.
 */

export interface ReferralPerson {
  /** Null when the person has no name: the screen says «Учасник {n}». */
  name: string | null;
  n: number;
  plan: string | null;
  since: string;
  pending: number;
  confirmed: number;
}

export type ReferralPurpose = 'plan' | 'cells' | 'storage';

export interface ReferralOpenRequest {
  kind: 'usdt' | 'soty';
  amountUsd: number;
  purpose: ReferralPurpose | null;
  requestedAt: string;
}

export interface MyReferrals {
  code: string;
  percent: number;
  months: number;
  /** Days an accrual is held; from the server, so the copy never hard-codes it. */
  holdDays: number;
  minPayoutUsd: number;
  payoutsEnabled: boolean;
  totals: {
    pending: number;
    confirmed: number;
    /** Everything earned that was not refunded. */
    accrued: number;
    onHold: number;
    /** The bonus account: past the hold, minus open and done requests (never below 0). */
    available: number;
    requested: number;
    /** USDT sent. */
    paid: number;
    /** Spent inside Soty. */
    spent: number;
  };
  openRequests: ReferralOpenRequest[];
  lastDecided: { kind: 'usdt' | 'soty'; status: 'done' | 'rejected'; amountUsd: number } | null;
  people: ReferralPerson[];
}

function record(value: unknown): Record<string, unknown> | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
}
function num(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}
function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function parseMyReferrals(value: unknown): MyReferrals | null {
  const row = record(value);
  const code = str(row?.code);
  if (!row || !code) return null;
  const totals = record(row.totals);
  const last = record(row.lastDecided);
  const kind = (value: unknown): 'usdt' | 'soty' => (value === 'soty' ? 'soty' : 'usdt');
  return {
    code,
    percent: num(row.percent),
    months: num(row.months),
    holdDays: num(row.holdDays) || REFERRAL.holdDays,
    minPayoutUsd: row.minPayoutUsd === undefined ? REFERRAL.minPayoutUsd : num(row.minPayoutUsd),
    payoutsEnabled: row.payoutsEnabled !== false,
    totals: {
      pending: num(totals?.pending),
      confirmed: num(totals?.confirmed),
      accrued: num(totals?.accrued),
      onHold: num(totals?.onHold),
      available: num(totals?.available),
      requested: num(totals?.requested),
      paid: num(totals?.paid),
      spent: num(totals?.spent)
    },
    openRequests: (Array.isArray(row.openRequests) ? row.openRequests : []).flatMap(item => {
      const open = record(item);
      if (!open) return [];
      const purpose = str(open.purpose);
      return [
        {
          kind: kind(open.kind),
          amountUsd: num(open.amountUsd),
          purpose:
            purpose === 'plan' || purpose === 'cells' || purpose === 'storage' ? purpose : null,
          requestedAt: str(open.requestedAt) ?? ''
        }
      ];
    }),
    lastDecided:
      last && (last.status === 'done' || last.status === 'rejected')
        ? { kind: kind(last.kind), status: last.status, amountUsd: num(last.amountUsd) }
        : null,
    people: (Array.isArray(row.people) ? row.people : []).flatMap(item => {
      const person = record(item);
      if (!person || typeof person.n !== 'number') return [];
      return [
        {
          name: str(person.name),
          n: person.n,
          plan: str(person.plan),
          since: str(person.since) ?? '',
          pending: num(person.pending),
          confirmed: num(person.confirmed)
        }
      ];
    })
  };
}

export const referralsApi = {
  async mine(): Promise<MyReferrals | null> {
    return parseMyReferrals(await untypedTeamRpc('my_referrals'));
  },

  /** Withdraws everything available in USDT (TRC-20), from the minimum. A person asks; an administrator sends. */
  async requestPayout(wallet: string): Promise<void> {
    await referralRpc('request_referral_payout', { p_wallet: wallet });
  },

  /** Spends an amount from the bonus account inside Soty. An administrator switches it on by hand. */
  async requestSpend(input: {
    amountUsd: number;
    purpose: ReferralPurpose;
    note?: string | null;
  }): Promise<void> {
    await referralRpc('request_referral_spend', {
      p_amount: input.amountUsd,
      p_purpose: input.purpose,
      p_note: input.note ?? null
    });
  }
};

/** The TRC-20 address shape the server also checks. */
export const TRC20_WALLET = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

/* ---------------------------------------------------------------------------------------------
 * Administrator.
 * ------------------------------------------------------------------------------------------- */

export interface AdminReferrer {
  referrerId: string;
  name: string;
  email: string | null;
  code: string | null;
  people: number;
  pending: number;
  confirmed: number;
}

export interface AdminReferralPayment {
  id: string;
  amountUsd: number;
  paidOn: string;
  voided: boolean;
  accrualUsd: number | null;
  accrualState: string | null;
}

export interface AdminReferredPerson {
  referredId: string;
  email: string | null;
  name: string | null;
  referrerName: string;
  code: string;
  since: string;
  payments: AdminReferralPayment[];
}

export interface AdminReferrals {
  referrers: AdminReferrer[];
  people: AdminReferredPerson[];
  /** Owner id → who brought them, for the «Привів» column. */
  byOwner: Map<string, string>;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function parseAdminReferrals(value: unknown): AdminReferrals {
  const row = record(value);
  return {
    referrers: list(row?.referrers).flatMap(item => {
      const r = record(item);
      const id = str(r?.referrerId);
      if (!r || !id) return [];
      return [
        {
          referrerId: id,
          name: str(r.name) ?? '—',
          email: str(r.email),
          code: str(r.code),
          people: num(r.people),
          pending: num(r.pending),
          confirmed: num(r.confirmed)
        }
      ];
    }),
    people: list(row?.people).flatMap(item => {
      const p = record(item);
      const id = str(p?.referredId);
      if (!p || !id) return [];
      return [
        {
          referredId: id,
          email: str(p.referredEmail),
          name: str(p.referredName),
          referrerName: str(p.referrerName) ?? '—',
          code: str(p.code) ?? '',
          since: str(p.since) ?? '',
          payments: list(p.payments).flatMap(entry => {
            const pay = record(entry);
            const payId = str(pay?.id);
            if (!pay || !payId) return [];
            const accrual = record(pay.accrual);
            return [
              {
                id: payId,
                amountUsd: num(pay.amountUsd),
                paidOn: str(pay.paidOn) ?? '',
                voided: pay.voidedAt != null,
                accrualUsd: accrual ? num(accrual.amountUsd) : null,
                accrualState: accrual ? str(accrual.state) : null
              }
            ];
          })
        }
      ];
    }),
    byOwner: new Map(
      list(row?.byOwner).flatMap(item => {
        const o = record(item);
        const owner = str(o?.ownerId);
        const name = str(o?.referrerName);
        return owner && name ? ([[owner, name]] as const) : [];
      })
    )
  };
}

export interface AdminReferralRequest {
  id: string;
  name: string;
  kind: 'usdt' | 'soty';
  amountUsd: number;
  wallet: string | null;
  purpose: ReferralPurpose | null;
  userNote: string | null;
  status: 'requested' | 'done' | 'rejected';
  requestedAt: string;
  adminNote: string | null;
}

export function parseAdminReferralRequests(value: unknown): AdminReferralRequest[] {
  return list(value).flatMap(item => {
    const r = record(item);
    const id = str(r?.id);
    if (!r || !id) return [];
    const purpose = str(r.purpose);
    const status = str(r.status);
    return [
      {
        id,
        name: str(r.name) ?? str(r.email) ?? '—',
        kind: r.kind === 'soty' ? 'soty' : 'usdt',
        amountUsd: num(r.amountUsd),
        wallet: str(r.wallet),
        purpose:
          purpose === 'plan' || purpose === 'cells' || purpose === 'storage' ? purpose : null,
        userNote: str(r.userNote),
        status: status === 'done' || status === 'rejected' ? status : 'requested',
        requestedAt: str(r.requestedAt) ?? '',
        adminNote: str(r.adminNote)
      }
    ];
  });
}

export const adminReferralsApi = {
  async list(): Promise<AdminReferrals> {
    return parseAdminReferrals(await untypedTeamRpc('admin_list_referrals'));
  },

  async listRequests(): Promise<AdminReferralRequest[]> {
    return parseAdminReferralRequests(await untypedTeamRpc('admin_list_referral_requests'));
  },

  /** `done` after the administrator sent the USDT or switched the plan on; `rejected` gives the sum back. */
  async decideRequest(
    id: string,
    decision: 'done' | 'rejected',
    note: string | null
  ): Promise<void> {
    await referralRpc('admin_decide_referral_request', {
      p_id: id,
      p_decision: decision,
      p_note: note
    });
  },

  /** Records a payment against a tariff; the server accrues the share if the payer was brought. */
  async recordPayment(input: {
    tariffId: string;
    amountUsd: number;
    paidOn: string;
    note?: string | null;
  }): Promise<void> {
    await untypedTeamRpc('admin_record_tariff_payment', {
      p_tariff: input.tariffId,
      p_amount: input.amountUsd,
      p_paid_on: input.paidOn,
      p_note: input.note ?? null
    });
  },

  async voidPayment(paymentId: string): Promise<void> {
    await untypedTeamRpc('admin_void_tariff_payment', { p_payment: paymentId });
  }
};
export type AdminReferralsClient = Pick<
  typeof adminReferralsApi,
  'list' | 'voidPayment' | 'listRequests' | 'decideRequest'
>;
