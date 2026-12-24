import {
  BILLING_REFUSALS,
  parseBillingCreated,
  parseBillingInvoice,
  parseBillingOverview,
  parseBillingQuote,
  parseTeamSeats,
  type BillingCreated,
  type BillingInvoice,
  type BillingMethod,
  type BillingOverview,
  type BillingQuote,
  type BillingRefusal,
  type SeatKind,
  type TeamSeats
} from '@video-compressor/shared';
import type { BillingOrder } from '../billing/route';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { untypedTeamRpc } from './team';

/**
 * Paying (099). The database names every price and every state; this file only asks. A payment
 * starts through the `billing` function, because it opens a page at the provider.
 */

interface OrderTerms {
  plan: string | null;
  buyers: number | null;
  helpers: number | null;
  storageGb: number | null;
  period: string | null;
  cells: number | null;
}

/** An order in the words of the server; what does not concern its kind is null. */
export function orderTerms(order: BillingOrder): OrderTerms {
  const none = {
    plan: null,
    buyers: null,
    helpers: null,
    storageGb: null,
    period: null,
    cells: null
  };
  if (order.kind === 'cells') return { ...none, cells: order.cells };
  const people = { buyers: order.buyers, helpers: order.helpers, storageGb: order.storageGb };
  return order.kind === 'adjust'
    ? { ...none, ...people }
    : { ...none, ...people, plan: order.planCode, period: order.period };
}

/** What a code gives with the first payment, or why it cannot be taken. */
export type ReferralCheck =
  | {
      ok: true;
      /** As its owner has it written. */
      code: string;
      source: 'personal' | 'partner';
      /** A friend's code: for how many days the plan's cells come twice. */
      bonusDays: number;
      /** A partner's code: how many cells come at once. */
      cells: number;
    }
  | { ok: false; code: BillingRefusal };

export function parseReferralCheck(value: unknown): ReferralCheck {
  const row = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const whole = (item: unknown) => (typeof item === 'number' && item > 0 ? Math.floor(item) : 0);
  if (
    row.ok === true &&
    typeof row.code === 'string' &&
    (row.source === 'personal' || row.source === 'partner')
  )
    return {
      ok: true,
      code: row.code,
      source: row.source,
      bonusDays: whole(row.bonusDays),
      cells: whole(row.cells)
    };
  return { ok: false, code: BILLING_REFUSALS.find(known => known === row.code) ?? 'UNKNOWN' };
}

export interface BillingClient {
  overview: () => Promise<BillingOverview>;
  quote: (space: string | null, order: BillingOrder) => Promise<BillingQuote>;
  invoice: (id: string) => Promise<BillingInvoice>;
  cancel: (id: string) => Promise<BillingInvoice>;
  create: (request: {
    requestId: string;
    space: string | null;
    order: BillingOrder;
    expectedCents: number;
    /** `seen` of the quote on the screen, and the sum on the button. */
    seen: string;
    dueCents: number;
    method: BillingMethod;
    useBonus: boolean;
    /** The code that goes with a plan's first payment. */
    referral?: string | null;
  }) => Promise<BillingCreated>;
  checkCode: (code: string) => Promise<ReferralCheck>;
}

const invoiceOf = (reply: unknown): BillingInvoice => {
  const invoice = parseBillingInvoice(reply);
  if (!invoice) throw new Error('INVALID_RESPONSE');
  return invoice;
};

export const billingApi: BillingClient = {
  overview: async () => parseBillingOverview(await untypedTeamRpc('billing_overview')),
  quote: async (space, order) => {
    const terms = orderTerms(order);
    return parseBillingQuote(
      await untypedTeamRpc('billing_quote', {
        p_team: space,
        p_kind: order.kind,
        p_plan: terms.plan,
        p_buyers: terms.buyers,
        p_helpers: terms.helpers,
        p_storage_gb: terms.storageGb,
        p_period: terms.period,
        p_cells: terms.cells
      })
    );
  },
  invoice: async id => invoiceOf(await untypedTeamRpc('billing_invoice', { p_invoice: id })),
  cancel: async id => invoiceOf(await untypedTeamRpc('billing_cancel', { p_invoice: id })),
  checkCode: async code =>
    parseReferralCheck(await untypedTeamRpc('referral_code_check', { p_code: code })),
  create: async ({
    requestId,
    space,
    order,
    expectedCents,
    seen,
    dueCents,
    method,
    useBonus,
    referral
  }) => {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().functions.invoke<unknown>('billing', {
        body: {
          requestId,
          teamId: space,
          kind: order.kind,
          ...orderTerms(order),
          expectedCents,
          seen,
          dueCents,
          method,
          useBonus,
          ...(referral ? { referral } : {})
        }
      })
    );
    // Not an answer: the same request id asked again finds out what became of the first one.
    if (error) throw error;
    return parseBillingCreated(data);
  }
};

/** The space's places by kind; null while its plan has no helpers' places. */
export const teamSeats = async (space: string): Promise<TeamSeats | null> =>
  parseTeamSeats(await untypedTeamRpc('team_seats', { p_team: space }));

export async function setTeamSeat(
  space: string,
  kind: SeatKind,
  whom: { user: string } | { invitation: string }
): Promise<TeamSeats | null> {
  return parseTeamSeats(
    await untypedTeamRpc('set_team_seat', {
      p_team: space,
      p_kind: kind,
      p_user: 'user' in whom ? whom.user : null,
      p_invitation: 'invitation' in whom ? whom.invitation : null
    })
  );
}
