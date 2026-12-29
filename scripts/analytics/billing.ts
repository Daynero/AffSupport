import { query } from './db.js';
import type { ResolvedPeriod } from './types.js';

/**
 * 099: payments. `billing` sums the invoices created in the period and lists the ones a person has
 * to look at; `billing <invoice-id>` tells one invoice's story from the journal.
 *
 * What a head «pays» on the trial (101) is told apart and never added to the money.
 *
 * Both views are written by the database in the transaction that moves the money's state, so what
 * they say is proven. What they cannot say is in `blind_spots`.
 */
export interface BillingInvoiceRow {
  id: string;
  kind: string;
  plan_code: string | null;
  months: number | null;
  provider: string;
  status: string;
  attention: string | null;
  amount_cents: number;
  bonus_cents: number;
  received_cents: number;
  refunded_cents: number;
  page_opened: boolean;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
  /** The money went back and what it bought is still there. */
  take_back_pending: boolean;
  /** 101: paid with a press on the trial. No money moved, and it is nobody's sale. */
  trial: boolean;
}
export interface BillingJournalRow {
  at: string;
  occurred_at: string | null;
  kind: string;
  outcome: string;
  provider: string | null;
  from_provider: boolean;
  amount_cents: number | null;
  currency: string | null;
}
export interface BillingData {
  supported: boolean;
  /** Invoices of the trial (101) are apart, in `trial`, and in none of these numbers. */
  summary: {
    invoices: number;
    by_status: Record<string, number>;
    by_kind: Record<string, number>;
    /** Money that came in and stayed, in cents; the bonus account is apart. */
    net_cents: number;
    bonus_cents: number;
    /** Open past its time with no page: the provider did not answer the person. */
    without_page: number;
    pay_minutes_p50: number | null;
  } | null;
  /** 101: the plans tried without money, in the period; null when the mark is not in this database. */
  trial: { invoices: number; by_status: Record<string, number>; pretended_cents: number } | null;
  /** Every invoice that waits for a person, whatever the period. */
  attention: BillingInvoiceRow[];
  /** Provider events that fit no invoice or payment of ours, in the period. */
  unknown_events: number | null;
  invoice: BillingInvoiceRow | null;
  journal: BillingJournalRow[];
  /** 099 «Приведи друга» with money out; null when its projections are absent. */
  referral: BillingReferral | null;
  blind_spots: string[];
}
export interface BillingReferral {
  /** Off: codes and cells work as they did before, and nobody can ask for money. */
  cash_open: boolean;
  totals: Record<string, number>;
  /** Payout requests made in the period, by status. */
  requests: Record<string, number>;
  /** Requests that wait for a person, whatever the period, the oldest first. */
  waiting: BillingPayoutRow[];
}
export interface BillingPayoutRow {
  id: string;
  amount_usd: number;
  fee_usd: number | null;
  requested_at: string;
  /** pending | sent | skipped | failed; null before the minute's job made the row. */
  telegram: string | null;
  letter: string | null;
}

const num = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('billing: malformed number in projection');
  return parsed;
};
const text = (value: unknown): string | null => (value == null ? null : String(value));
const iso = (value: unknown): string | null =>
  value == null ? null : new Date(value as string | Date).toISOString();
const tally = (rows: BillingInvoiceRow[], key: 'status' | 'kind') => {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row[key]] = (counts[row[key]] ?? 0) + 1;
  return counts;
};
const invoiceRow = (row: Record<string, unknown>): BillingInvoiceRow => ({
  id: String(row.id),
  kind: String(row.kind),
  plan_code: text(row.plan_code),
  months: row.months == null ? null : num(row.months),
  provider: String(row.provider),
  status: String(row.status),
  attention: text(row.attention),
  amount_cents: num(row.amount_cents),
  bonus_cents: num(row.bonus_cents),
  received_cents: num(row.received_cents),
  refunded_cents: num(row.refunded_cents),
  page_opened: row.page_opened === true,
  created_at: iso(row.created_at)!,
  paid_at: iso(row.paid_at),
  refunded_at: iso(row.refunded_at),
  take_back_pending: row.take_back_pending === true,
  trial: row.trial === true
});
const kept = (rows: BillingInvoiceRow[]) =>
  rows.reduce((sum, row) => sum + row.received_cents - row.refunded_cents, 0);

const LIMIT = 20_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function getBilling(
  period: ResolvedPeriod,
  invoiceId: string | null = null
): Promise<BillingData> {
  if (invoiceId !== null && !UUID.test(invoiceId))
    throw new Error('billing: the invoice id must be a UUID');
  const empty: BillingData = {
    supported: false,
    summary: null,
    trial: null,
    attention: [],
    unknown_events: null,
    invoice: null,
    journal: [],
    referral: null,
    blind_spots: []
  };
  const [probe] = await query<{ present: boolean }>(
    `select count(*) = 2 as present from information_schema.tables
      where table_schema = 'public'
        and table_name in ('analytics_billing_invoices', 'analytics_billing_journal')`,
    []
  );
  if (!probe?.present) {
    empty.blind_spots.push(
      'The payment projections are absent (migration 20270225300000) or the SELECT-only role lacks its grant; payments are unknown, not zero.'
    );
    return empty;
  }
  const blind_spots = [
    'The provider’s page is outside Soty: whether the person opened it, and why a card or a wallet refused, is known only as far as the provider’s events say.',
    'A webhook with a wrong signature, and an event the database could not record, are in the edge function’s log only (BILLING_WEBHOOK_REFUSED, BILLING_EVENT_NOT_RECORDED).'
  ];

  if (invoiceId !== null) {
    const [found] = await query<Record<string, unknown>>(
      'select * from public.analytics_billing_invoices where id = $1',
      [invoiceId]
    );
    const journal = await query<Record<string, unknown>>(
      'select * from public.analytics_billing_journal where invoice_id = $1 order by id limit 500',
      [invoiceId]
    );
    return {
      ...empty,
      supported: true,
      invoice: found ? invoiceRow(found) : null,
      journal: journal.map(row => ({
        at: iso(row.created_at)!,
        occurred_at: iso(row.occurred_at),
        kind: String(row.kind),
        outcome: String(row.outcome),
        provider: text(row.provider),
        from_provider: row.from_provider === true,
        amount_cents: row.amount_cents == null ? null : num(row.amount_cents),
        currency: text(row.currency)
      })),
      blind_spots
    };
  }

  const [mark] = await query<{ present: boolean }>(
    `select count(*) = 1 as present from information_schema.columns
      where table_schema = 'public' and table_name = 'analytics_billing_invoices' and column_name = 'trial'`,
    []
  );
  if (!mark?.present)
    blind_spots.push(
      'The mark of the trial is not in this database (migration 20270423130000): invoices paid without money, if there are any, are counted as sales.'
    );
  const every = (
    await query<Record<string, unknown>>(
      `select * from public.analytics_billing_invoices
        where ($1::timestamptz is null or created_at >= $1::timestamptz)
          and created_at <= $2::timestamptz
        order by created_at desc limit ${LIMIT + 1}`,
      [period.start, period.end]
    )
  ).map(invoiceRow);
  if (every.length > LIMIT) {
    every.length = LIMIT;
    blind_spots.push(`Only the newest ${LIMIT} invoices of the period are counted.`);
  }
  const rows = every.filter(row => !row.trial);
  const tried = every.filter(row => row.trial);
  const waiting = await query<Record<string, unknown>>(
    `select * from public.analytics_billing_invoices
      where attention is not null order by updated_at desc limit 200`,
    []
  );
  const [unknown] = await query<{ n: unknown }>(
    `select count(*) as n from public.analytics_billing_journal
      where outcome in ('unknown_invoice', 'unknown_payment', 'payment_of_another_invoice')
        and from_provider
        and ($1::timestamptz is null or created_at >= $1::timestamptz)
        and created_at <= $2::timestamptz`,
    [period.start, period.end]
  );
  const minutes = rows
    .filter(row => row.paid_at)
    .map(row => (Date.parse(row.paid_at!) - Date.parse(row.created_at)) / 60_000)
    .sort((a, b) => a - b);
  const referral = await getReferral(period);
  blind_spots.push(
    referral
      ? 'A payout is a transfer a person makes by hand: that it reached the wallet is known only from the hash an administrator enters. A code typed on the payment screen and not taken leaves no row here.'
      : 'The referral projections are absent (migration 20270326130000) or the SELECT-only role lacks its grant; payouts and codes are unknown, not zero.'
  );
  blind_spots.push('Statuses are the current ones; --as-of does not reconstruct them.');
  return {
    ...empty,
    supported: true,
    summary: {
      invoices: rows.length,
      by_status: tally(rows, 'status'),
      by_kind: tally(rows, 'kind'),
      net_cents: kept(rows),
      bonus_cents: rows
        .filter(row => row.status === 'paid')
        .reduce((sum, row) => sum + row.bonus_cents, 0),
      without_page: rows.filter(
        row => !row.page_opened && (row.status === 'open' || row.status === 'expired')
      ).length,
      pay_minutes_p50: minutes.length
        ? Math.round(minutes[Math.ceil(minutes.length / 2) - 1]! * 10) / 10
        : null
    },
    trial: mark?.present
      ? {
          invoices: tried.length,
          by_status: tally(tried, 'status'),
          pretended_cents: kept(tried)
        }
      : null,
    // Half a sum on the trial waits for its head's next press, not for a person.
    attention: waiting.map(invoiceRow).filter(row => !row.trial),
    unknown_events: num(unknown?.n ?? 0),
    referral,
    blind_spots
  };
}

async function getReferral(period: ResolvedPeriod): Promise<BillingReferral | null> {
  const [probe] = await query<{ present: boolean }>(
    `select count(*) = 2 as present from information_schema.tables
      where table_schema = 'public'
        and table_name in ('analytics_referral_requests', 'analytics_referral_totals')`,
    []
  );
  if (!probe?.present) return null;
  const [found] = await query<Record<string, unknown>>(
    'select * from public.analytics_referral_totals',
    []
  );
  const { cash_open: open, ...counts } = found ?? {};
  const byStatus = await query<{ status: string; n: unknown }>(
    `select status, count(*) as n from public.analytics_referral_requests
      where kind = 'usdt' and ($1::timestamptz is null or requested_at >= $1::timestamptz)
        and requested_at <= $2::timestamptz
      group by status order by status`,
    [period.start, period.end]
  );
  const waiting = await query<Record<string, unknown>>(
    `select * from public.analytics_referral_requests
      where kind = 'usdt' and status = 'requested' order by requested_at limit 200`,
    []
  );
  return {
    cash_open: open === true,
    totals: Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, num(count)])),
    requests: Object.fromEntries(byStatus.map(row => [row.status, num(row.n)])),
    waiting: waiting.map(row => ({
      id: String(row.id),
      amount_usd: num(row.amount_usd),
      fee_usd: row.fee_usd == null ? null : num(row.fee_usd),
      requested_at: iso(row.requested_at)!,
      telegram: text(row.telegram),
      letter: text(row.letter)
    }))
  };
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export function formatBilling(data: BillingData): string {
  const lines: string[] = [];
  const line = (row: BillingInvoiceRow) =>
    `${row.id}  ${row.kind}${row.plan_code ? ` ${row.plan_code}` : ''}  ${usd(row.amount_cents)}  ${row.status}${row.attention ? `  ${row.attention}` : ''}${row.take_back_pending ? '  plan not taken back yet' : ''}${row.trial ? '  trial, no money' : ''}`;
  if (data.summary) {
    const s = data.summary;
    lines.push(
      `Invoices: ${s.invoices}; kept ${usd(s.net_cents)}; from bonus accounts ${usd(s.bonus_cents)}; without a page ${s.without_page}`,
      ...Object.entries(s.by_status).map(([status, count]) => `  ${status}: ${count}`),
      `Waiting for a person: ${data.attention.length}; events without an invoice: ${data.unknown_events}`,
      ...data.attention.map(row => `  ${line(row)}`)
    );
  }
  if (data.trial?.invoices)
    lines.push(
      `Trial without money: ${data.trial.invoices} invoices, ${usd(data.trial.pretended_cents)} pretended`,
      ...Object.entries(data.trial.by_status).map(([status, count]) => `  ${status}: ${count}`)
    );
  if (data.referral) {
    const { cash_open: open, totals, requests, waiting } = data.referral;
    lines.push(
      `Referral money: ${open ? 'on' : 'off'}`,
      ...Object.entries(totals).map(([key, count]) => `  ${key}: ${count}`),
      ...Object.entries(requests).map(([status, count]) => `  payouts ${status}: ${count}`),
      ...waiting.map(
        row =>
          `  ${row.id}  $${row.amount_usd.toFixed(2)}  since ${row.requested_at}  Telegram ${row.telegram ?? 'not queued'}, letter ${row.letter ?? 'not queued'}`
      )
    );
  }
  if (data.invoice) lines.push(line(data.invoice));
  for (const row of data.journal)
    lines.push(
      `  ${row.at}  ${row.kind} → ${row.outcome}${row.amount_cents == null ? '' : `  ${usd(row.amount_cents)}`}`
    );
  lines.push(...data.blind_spots.map(spot => `! ${spot}`));
  return lines.join('\n');
}
