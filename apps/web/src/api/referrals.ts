import { REFERRAL } from '../lib/tariff-plans';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import type { useI18n } from '../i18n';
import { untypedTeamRpc } from './team';

/**
 * The refusals of the requests that a screen can word. `untypedTeamRpc` turns every code it does
 * not know into INVALID_RESPONSE, so these calls read the message themselves.
 */
export const REFERRAL_REQUEST_ERRORS = [
  'REFERRAL_REQUEST_OPEN',
  'REFERRAL_BALANCE_LOW',
  'PAYOUT_BELOW_MINIMUM',
  'PAYOUT_DISABLED',
  'PAYOUT_WALLET_INVALID',
  'PAYOUT_TOO_SOON',
  'PAYOUT_FEE_CHANGED',
  'STUDENT_CODES_LIMIT',
  'PUBLIC_CODE_TAKEN',
  'PUBLIC_CODE_RESERVED',
  'PUBLIC_CODES_LIMIT',
  'PUBLIC_CODE_OFF',
  'INVALID_INPUT'
] as const;
export type ReferralRequestErrorCode = (typeof REFERRAL_REQUEST_ERRORS)[number];

export class ReferralRequestError extends Error {
  constructor(readonly code: ReferralRequestErrorCode) {
    super(code);
    this.name = 'ReferralRequestError';
  }
}

type RpcAnswer = { data: unknown; error: { message: string } | null };
async function ask(name: string, args: Record<string, unknown>): Promise<RpcAnswer> {
  const client = requireSupabaseClient() as unknown as {
    rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<RpcAnswer>;
  };
  return withFreshSession(() => client.rpc(name, args));
}

/** A call whose refusal, if it is one of those above, arrives as a `ReferralRequestError`. */
async function referralRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await ask(name, args);
  if (!error) return data;
  const code = REFERRAL_REQUEST_ERRORS.find(known => error.message.includes(known));
  throw code ? new ReferralRequestError(code) : new Error('REFERRAL_REQUEST_FAILED');
}

/**
 * The referral program (093, W6): the cabinet of the person who brought others, and the
 * administrator's list. Accounting only — nothing here pays out. The server decides every number;
 * these parsers keep only the fields the screens draw, and a cabinet reply never carries an
 * address or a wallet because the server does not send one.
 */

export interface ReferralPerson {
  /** Null when the person has no name: the screen says «Учасник {n}». */
  name: string | null;
  n: number;
  plan: string | null;
  /** What this person brings a month by the plan they hold now. */
  monthly: number;
  /** Months of a plan paid for a year that have been counted so far. */
  year: { done: number; total: number } | null;
}

export interface ReferralOpenRequest {
  kind: 'usdt' | 'soty';
  number: number;
  amountUsd: number;
  feeUsd: number;
}

/** A request an administrator has answered: sent, or refused and the sum is back on the account. */
export interface ReferralPayout {
  number: number;
  status: 'done' | 'rejected';
  amountUsd: number;
  sentUsd: number;
  txHash: string | null;
  on: string;
}

/** An accrual taken back: the payment it came from was refunded or voided. */
export interface ReferralRemoval {
  n: number;
  name: string | null;
  amountUsd: number;
  on: string;
}

export interface ReferralPublicCode {
  code: string;
  current: boolean;
  /** False once an administrator has switched it off. */
  active: boolean;
  people: number;
}

export interface ReferralStudentCode {
  code: string;
  validUntil: string;
  usedOn: string | null;
  state: 'free' | 'used' | 'expired';
}

export interface ReferralPublicCodes {
  publicCode: string | null;
  publicCodes: ReferralPublicCode[];
  publicLimit: number;
}

export interface ReferralPartner extends ReferralPublicCodes {
  /** Чарунки the person who brings the public code gets. */
  cells: number;
  /** Student codes a partner may make in 30 days, and how many of them are made. */
  studentLimit: number;
  issued30: number;
  issued: number;
  activated: number;
  paying: number;
  codes: ReferralStudentCode[];
}

export interface MyReferrals {
  code: string;
  percent: number;
  months: number;
  /** Days an accrual is held; from the server, so the copy never hard-codes it. */
  holdDays: number;
  minPayoutUsd: number;
  payoutsEnabled: boolean;
  /** What the network takes from a transfer, as it is now. */
  payoutFeeUsd: number;
  /** The day the next request may be sent; null while nothing has to be waited for. */
  nextPayoutOn: string | null;
  totals: {
    /** Everything earned that was not refunded. */
    accrued: number;
    onHold: number;
    /** The bonus account: past the hold, minus open and done requests (never below 0). */
    available: number;
    /** Paid out before a refund took it back; the next accruals cover it. */
    debt: number;
    /** What the people brought in a month by the plans they hold now. */
    monthly: number;
    /** USDT sent. */
    paid: number;
    /** Spent inside Soty. */
    spent: number;
  };
  openRequests: ReferralOpenRequest[];
  payouts: ReferralPayout[];
  removed: ReferralRemoval[];
  people: ReferralPerson[];
  partner: ReferralPartner | null;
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
/** The rows of a list that `read` understands. */
function rows<T>(value: unknown, read: (row: Record<string, unknown>) => T | null): T[] {
  return (Array.isArray(value) ? value : []).flatMap(item => {
    const row = record(item);
    const kept = row && read(row);
    return kept ? [kept] : [];
  });
}

function parsePublicCodes(row: Record<string, unknown>): ReferralPublicCodes {
  return {
    publicCode: str(row.publicCode),
    publicLimit: num(row.publicLimit),
    publicCodes: rows(row.publicCodes, item => {
      const code = str(item.code);
      return code
        ? {
            code,
            current: item.current === true,
            active: item.active !== false,
            people: num(item.people)
          }
        : null;
    })
  };
}

function parsePartner(value: unknown): ReferralPartner | null {
  const row = record(value);
  if (!row) return null;
  return {
    ...parsePublicCodes(row),
    cells: num(row.cells),
    studentLimit: num(row.studentLimit),
    issued30: num(row.issued30),
    issued: num(row.issued),
    activated: num(row.activated),
    paying: num(row.paying),
    codes: rows(row.codes, item => {
      const code = str(item.code);
      return code
        ? {
            code,
            validUntil: str(item.validUntil) ?? '',
            usedOn: str(item.usedOn),
            state: item.state === 'used' || item.state === 'expired' ? item.state : 'free'
          }
        : null;
    })
  };
}

export function parseMyReferrals(value: unknown): MyReferrals | null {
  const row = record(value);
  const code = str(row?.code);
  if (!row || !code) return null;
  const totals = record(row.totals);
  return {
    code,
    percent: num(row.percent),
    months: num(row.months),
    holdDays: num(row.holdDays) || REFERRAL.holdDays,
    minPayoutUsd: row.minPayoutUsd === undefined ? REFERRAL.minPayoutUsd : num(row.minPayoutUsd),
    payoutsEnabled: row.payoutsEnabled !== false,
    payoutFeeUsd: num(row.payoutFeeUsd),
    nextPayoutOn: str(row.nextPayoutOn),
    totals: {
      accrued: num(totals?.accrued),
      onHold: num(totals?.onHold),
      available: num(totals?.available),
      debt: num(totals?.debt),
      monthly: num(totals?.monthly),
      paid: num(totals?.paid),
      spent: num(totals?.spent)
    },
    openRequests: rows(row.openRequests, open => ({
      kind: open.kind === 'soty' ? ('soty' as const) : ('usdt' as const),
      number: num(open.number),
      amountUsd: num(open.amountUsd),
      feeUsd: num(open.feeUsd)
    })),
    // The open one is in `openRequests`.
    payouts: rows(row.payouts, payout =>
      payout.status === 'done' || payout.status === 'rejected'
        ? {
            number: num(payout.number),
            status: payout.status,
            amountUsd: num(payout.amountUsd),
            sentUsd: num(payout.sentUsd),
            txHash: str(payout.txHash),
            on: str(payout.decidedAt) ?? str(payout.requestedAt) ?? ''
          }
        : null
    ),
    removed: rows(row.removed, item => ({
      n: num(item.n),
      name: str(item.name),
      amountUsd: num(item.amountUsd),
      on: str(item.on) ?? ''
    })),
    people: rows(row.people, person => {
      const year = record(person.year);
      return typeof person.n === 'number'
        ? {
            name: str(person.name),
            n: person.n,
            plan: str(person.plan),
            monthly: num(person.monthly),
            year: year ? { done: num(year.done), total: num(year.total) } : null
          }
        : null;
    }),
    partner: parsePartner(row.partner)
  };
}

export const referralsApi = {
  async mine(): Promise<MyReferrals | null> {
    return parseMyReferrals(await untypedTeamRpc('my_referrals'));
  },

  /**
   * Withdraws everything available in USDT (TRC-20), from the minimum. A person asks; an
   * administrator sends. The fee they saw goes along: if it has changed since, the server refuses.
   */
  async requestPayout(
    wallet: string,
    expectedFeeUsd: number
  ): Promise<{ number: number; amountUsd: number; feeUsd: number }> {
    const row = record(
      await referralRpc('request_referral_payout', {
        p_wallet: wallet,
        p_expected_fee: expectedFeeUsd
      })
    );
    return { number: num(row?.number), amountUsd: num(row?.amountUsd), feeUsd: num(row?.feeUsd) };
  },

  /** A partner's codes for students, all at once. */
  async createStudentCodes(count: number): Promise<{ codes: string[]; validUntil: string }> {
    const row = record(await referralRpc('create_referral_student_codes', { p_count: count }));
    return {
      codes: (Array.isArray(row?.codes) ? row.codes : []).flatMap(code => str(code) ?? []),
      validUntil: str(row?.validUntil) ?? ''
    };
  },

  /** The code a partner shows from now on: a new one, or one they had before. */
  async setPublicCode(code: string): Promise<ReferralPublicCodes> {
    return parsePublicCodes(
      record(await referralRpc('set_referral_public_code', { p_code: code })) ?? {}
    );
  }
};

/** The TRC-20 address shape. The server checks the sum inside it as well. */
export const TRC20_WALLET = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

/* ---------------------------------------------------------------------------------------------
 * Administrator.
 * ------------------------------------------------------------------------------------------- */

/** What an administrator's screen can word when the server refuses. */
export const ADMIN_REFERRAL_ERRORS = [
  'PUBLIC_CODE_TAKEN',
  'PUBLIC_CODE_RESERVED',
  'PUBLIC_CODES_LIMIT',
  'PUBLIC_CODE_OFF',
  'REFERRAL_HASH_REQUIRED',
  'REFERRAL_HASH_USED',
  'REFERRAL_AMOUNT_INVALID',
  'REFERRAL_REQUEST_CLOSED',
  'REFERRAL_BALANCE_LOW',
  'PAYMENT_IN_PURCHASE',
  'NOT_FOUND',
  'INVALID_INPUT'
] as const;
export type AdminReferralErrorCode = (typeof ADMIN_REFERRAL_ERRORS)[number];

export class AdminReferralError extends Error {
  constructor(readonly code: AdminReferralErrorCode) {
    super(code);
    this.name = 'AdminReferralError';
  }
}

async function adminReferralRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await ask(name, args);
  if (!error) return data;
  const code = ADMIN_REFERRAL_ERRORS.find(known => error.message.includes(known));
  throw code ? new AdminReferralError(code) : new Error('ADMIN_REFERRAL_FAILED');
}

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

/** How a message about a request went: `skipped` had nothing to be sent with. */
export type ReferralNoticeState = 'pending' | 'sent' | 'skipped' | 'failed';
const NOTICE_STATES: readonly ReferralNoticeState[] = ['pending', 'sent', 'skipped', 'failed'];

export interface AdminReferralRequest {
  id: string;
  name: string;
  email: string | null;
  kind: 'usdt' | 'soty';
  number: number;
  amountUsd: number;
  /** The network's fee the person was told when they asked. */
  feeUsd: number;
  /** What was really sent; null until it is. */
  sentUsd: number | null;
  wallet: string | null;
  txHash: string | null;
  telegram: ReferralNoticeState | null;
  /** False: a refund since then took the money away. */
  covered: boolean | null;
  userNote: string | null;
  status: 'requested' | 'done' | 'rejected';
  requestedAt: string;
  decidedAt: string | null;
}

export function parseAdminReferralRequests(value: unknown): AdminReferralRequest[] {
  return rows(value, r => {
    const id = str(r.id);
    if (!id) return null;
    return {
      id,
      name: str(r.name) ?? str(r.email) ?? '—',
      email: str(r.email),
      kind: r.kind === 'soty' ? 'soty' : 'usdt',
      number: num(r.number),
      amountUsd: num(r.amountUsd),
      feeUsd: num(r.feeUsd),
      sentUsd: r.sentUsd == null ? null : num(r.sentUsd),
      wallet: str(r.wallet),
      txHash: str(r.txHash),
      telegram: NOTICE_STATES.find(state => state === r.telegram) ?? null,
      covered: typeof r.covered === 'boolean' ? r.covered : null,
      userNote: str(r.userNote),
      status: r.status === 'done' || r.status === 'rejected' ? r.status : 'requested',
      requestedAt: str(r.requestedAt) ?? '',
      decidedAt: str(r.decidedAt)
    };
  });
}

export interface AdminReferralPartner {
  userId: string;
  name: string;
  email: string;
  active: boolean;
  percent: number;
  months: number;
  publicCode: string | null;
  publicCodes: ReferralPublicCode[];
  /** Codes for students a partner may make in 30 days, and how many of them are made. */
  studentLimit: number;
  issued30: number;
  activated: number;
  /** Everyone who came by any of the partner's codes, and those of them who pay. */
  people: number;
  paying: number;
  accruedUsd: number;
}

export interface AdminReferralPartners {
  payoutFeeUsd: number;
  partners: AdminReferralPartner[];
}

export function parseAdminReferralPartners(value: unknown): AdminReferralPartners {
  const row = record(value);
  return {
    payoutFeeUsd: num(row?.payoutFeeUsd),
    partners: rows(row?.partners, p => {
      const userId = str(p.userId);
      const email = str(p.email);
      if (!userId || !email) return null;
      const { publicCode, publicCodes } = parsePublicCodes(p);
      return {
        userId,
        email,
        name: str(p.name) ?? email,
        active: p.active === true,
        percent: num(p.percent),
        months: num(p.months),
        publicCode,
        publicCodes,
        studentLimit: num(p.studentLimit),
        issued30: num(p.issued30),
        activated: num(p.activated),
        people: num(p.people),
        paying: num(p.paying),
        accruedUsd: num(p.accruedUsd)
      };
    })
  };
}

/** A payment of a plan, as the window that changes the plan shows it. */
export interface AdminTariffPayment {
  id: string;
  amountUsd: number;
  paidOn: string;
  from: string | null;
  until: string | null;
  /** Paid by card: the refund of that purchase takes it back, not a hand. */
  online: boolean;
  voided: boolean;
  /** The purchase that took it over: when, for how much, and how many of its days are still ahead. */
  purchase: { on: string; creditUsd: number; days: number } | null;
  /** What whoever brought the buyer has from it, and how much of that was paid out or asked for. */
  share: { name: string; amountUsd: number; paidOutUsd: number } | null;
  /** The buyer's welcome cells go with it. */
  welcome: boolean;
}

export function parseTariffPayments(value: unknown): AdminTariffPayment[] {
  if (!Array.isArray(value)) throw new Error('ADMIN_REFERRAL_FAILED');
  return rows(value, row => {
    const id = str(row.id);
    const paidOn = str(row.paidOn);
    if (!id || !paidOn) return null;
    const purchase = record(row.purchase);
    const share = record(row.share);
    return {
      id,
      amountUsd: num(row.amountUsd),
      paidOn,
      from: str(row.from),
      until: str(row.until),
      online: row.online === true,
      voided: row.voided === true,
      purchase: purchase && {
        on: str(purchase.on) ?? paidOn,
        creditUsd: num(purchase.creditUsd),
        days: num(purchase.days)
      },
      share: share && {
        name: str(share.name) ?? '—',
        amountUsd: num(share.amountUsd),
        paidOutUsd: num(share.paidOutUsd)
      },
      welcome: row.welcome === true
    };
  });
}

export interface AdminPaidDays {
  amountUsd: number;
  from: string;
  until: string;
}
export interface AdminPaymentDays {
  days: { from: string; until: string } | null;
  paid: AdminPaidDays[];
}

export function parsePaymentDays(value: unknown): AdminPaymentDays {
  const row = record(value) ?? {};
  const span = (item: unknown) => {
    const it = record(item);
    const from = str(it?.from);
    const until = str(it?.until);
    return from && until ? { from, until } : null;
  };
  return {
    days: span(row.days),
    paid: (Array.isArray(row.paid) ? row.paid : []).flatMap(item => {
      const days = span(item);
      return days ? [{ ...days, amountUsd: num(record(item)?.amountUsd) }] : [];
    })
  };
}

export const adminReferralsApi = {
  async list(): Promise<AdminReferrals> {
    return parseAdminReferrals(await untypedTeamRpc('admin_list_referrals'));
  },

  async listRequests(): Promise<AdminReferralRequest[]> {
    return parseAdminReferralRequests(await untypedTeamRpc('admin_list_referral_requests'));
  },

  /**
   * `done` after the administrator sent the USDT — then with the transfer's hash and the sum that
   * really left — or switched the plan on; `rejected` gives the sum back.
   */
  async decideRequest(
    id: string,
    decision: 'done' | 'rejected',
    transfer: { txHash: string; sentUsd: number } | null = null
  ): Promise<void> {
    await adminReferralRpc('admin_decide_referral_request', {
      p_id: id,
      p_decision: decision,
      p_note: null,
      p_tx_hash: transfer?.txHash ?? null,
      p_sent_usd: transfer?.sentUsd ?? null
    });
  },

  async listPartners(): Promise<AdminReferralPartners> {
    return parseAdminReferralPartners(await adminReferralRpc('admin_list_referral_partners', {}));
  },

  /** Makes a person a partner or changes what a partner has. Without a code the codes stay as they are. */
  async setPartner(input: {
    email: string;
    active: boolean;
    percent: number;
    months: number;
    publicCode: string | null;
    studentLimit: number;
  }): Promise<string | null> {
    const row = record(
      await adminReferralRpc('admin_set_referral_partner', {
        p_email: input.email,
        p_active: input.active,
        p_percent: input.percent,
        p_months: input.months,
        p_public_code: input.publicCode,
        p_student_limit: input.studentLimit
      })
    );
    return str(row?.userId);
  },

  /** One public code off or on again; the answer is all the codes of its owner. */
  async setPublicCodeActive(code: string, active: boolean): Promise<ReferralPublicCode[]> {
    const row = await adminReferralRpc('admin_set_referral_public_code_active', {
      p_code: code,
      p_active: active
    });
    return parsePublicCodes(record(row) ?? {}).publicCodes;
  },

  async setPayoutFee(feeUsd: number): Promise<number> {
    const row = record(await adminReferralRpc('admin_set_referral_payout_fee', { p_fee: feeUsd }));
    return num(row?.payoutFeeUsd);
  },

  /**
   * The days a payment would be for, when `endsOn` and a new plan or seats are saved with it, and the
   * payments for the days that go if the plan ends on `endsOn` instead of later.
   */
  async paymentDays(input: {
    tariffId: string | null;
    endsOn: string;
    changed: boolean;
  }): Promise<AdminPaymentDays> {
    return parsePaymentDays(
      await adminReferralRpc('admin_tariff_payment_days', {
        p_tariff: input.tariffId,
        p_ends_on: input.endsOn,
        p_changed: input.changed
      })
    );
  },

  /** Records a payment against a tariff, for the days from `from` to `until`; the server accrues the share if the payer was brought. False: this payment is already there, and nothing was added. */
  async recordPayment(input: {
    tariffId: string;
    amountUsd: number;
    paidOn: string;
    from: string;
    until: string;
  }): Promise<boolean> {
    const reply = await untypedTeamRpc('admin_record_tariff_payment', {
      p_tariff: input.tariffId,
      p_amount: input.amountUsd,
      p_paid_on: input.paidOn,
      p_note: null,
      p_from: input.from,
      p_until: input.until
    });
    return record(reply)?.duplicate !== true;
  },

  async voidPayment(paymentId: string): Promise<void> {
    await adminReferralRpc('admin_void_tariff_payment', { p_payment: paymentId });
  },

  /** The payments of one plan, the newest first. */
  async tariffPayments(tariffId: string): Promise<AdminTariffPayment[]> {
    return parseTariffPayments(
      await adminReferralRpc('admin_tariff_payments', { p_tariff: tariffId })
    );
  }
};
export type AdminTariffPaymentsClient = Pick<
  typeof adminReferralsApi,
  'tariffPayments' | 'voidPayment'
>;

/** Why a payment was not taken back, in words. */
export function voidFailureText(cause: unknown, t: ReturnType<typeof useI18n>['t']): string {
  return t(
    cause instanceof AdminReferralError && cause.code === 'PAYMENT_IN_PURCHASE'
      ? 'adminPaymentVoidInPurchase'
      : 'adminReferralFailed'
  );
}
export type AdminReferralsClient = Pick<
  typeof adminReferralsApi,
  | 'list'
  | 'voidPayment'
  | 'listRequests'
  | 'decideRequest'
  | 'listPartners'
  | 'setPartner'
  | 'setPublicCodeActive'
  | 'setPayoutFee'
>;
