import { untypedTeamRpc } from './team';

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

export interface MyReferrals {
  code: string;
  percent: number;
  months: number;
  totals: { pending: number; confirmed: number };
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
  return {
    code,
    percent: num(row.percent),
    months: num(row.months),
    totals: { pending: num(totals?.pending), confirmed: num(totals?.confirmed) },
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
  }
};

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

export const adminReferralsApi = {
  async list(): Promise<AdminReferrals> {
    return parseAdminReferrals(await untypedTeamRpc('admin_list_referrals'));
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
export type AdminReferralsClient = Pick<typeof adminReferralsApi, 'list' | 'voidPayment'>;
