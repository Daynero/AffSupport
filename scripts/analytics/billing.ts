import { query } from './db.js';
import type { ResolvedPeriod } from './types.js';

/**
 * 099: payments. `billing` sums the invoices created in the period and lists the ones a person has
 * to look at; `billing <invoice-id>` tells one invoice's story from the journal.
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
/** One step of auto-expansion: a need held, refused, paid for or used, a setting, a grown plan. */
export interface BillingExpansionStep {
  at: string;
  need_id: string | null;
  invoice_id: string | null;
  kind: string;
  outcome: string;
  resource: string | null;
  before_cents: number | null;
  after_cents: number | null;
  flow_id: string | null;
  operation_id: string | null;
  attempt_id: string | null;
}
export interface BillingData {
  supported: boolean;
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
  /** Every invoice that waits for a person, whatever the period. */
  attention: BillingInvoiceRow[];
  /** Provider events that fit no invoice or payment of ours, in the period. */
  unknown_events: number | null;
  invoice: BillingInvoiceRow | null;
  journal: BillingJournalRow[];
  /** 099, team auto-expansion; null while its projections are absent. */
  expansion: {
    /** Steps of the period as `resource kind:outcome`. */
    steps: Record<string, number>;
    /** What waits now, whatever the period. */
    waiting: {
      resource: string;
      state: string;
      reason: string | null;
      due: boolean;
      needs: number;
      /** Past its time and not closed: the five-minute job did not come. */
      overdue: number;
      oldest_at: string;
    }[];
    /** The steps of the invoice, or of the need, whose id was given. */
    story: BillingExpansionStep[];
  } | null;
  blind_spots: string[];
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
  take_back_pending: row.take_back_pending === true
});

const LIMIT = 20_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function getExpansion(
  period: ResolvedPeriod,
  id: string | null
): Promise<BillingData['expansion']> {
  const [probe] = await query<{ present: boolean }>(
    `select count(*) = 2 as present from information_schema.tables
      where table_schema = 'public'
        and table_name in ('analytics_billing_expansion', 'analytics_billing_expansion_now')`,
    []
  );
  if (!probe?.present) return null;
  if (id !== null) {
    const story = await query<Record<string, unknown>>(
      `select * from public.analytics_billing_expansion
        where invoice_id = $1 or need_id = $1 or operation_id = $1 or flow_id = $1
        order by id limit 500`,
      [id]
    );
    return {
      steps: {},
      waiting: [],
      story: story.map(row => ({
        at: iso(row.created_at)!,
        need_id: text(row.need_id),
        invoice_id: text(row.invoice_id),
        kind: String(row.kind),
        outcome: String(row.outcome),
        resource: text(row.resource),
        before_cents: row.before_cents == null ? null : num(row.before_cents),
        after_cents: row.after_cents == null ? null : num(row.after_cents),
        flow_id: text(row.flow_id),
        operation_id: text(row.operation_id),
        attempt_id: text(row.attempt_id)
      }))
    };
  }
  const steps = await query<{ step: string; n: unknown }>(
    `select concat_ws(' ', resource, kind || ':' || outcome) as step, count(*) as n
       from public.analytics_billing_expansion
      where ($1::timestamptz is null or created_at >= $1::timestamptz)
        and created_at <= $2::timestamptz
      group by 1 order by 2 desc, 1`,
    [period.start, period.end]
  );
  const waiting = await query<Record<string, unknown>>(
    'select * from public.analytics_billing_expansion_now order by resource, state, reason, due',
    []
  );
  return {
    steps: Object.fromEntries(steps.map(row => [row.step, num(row.n)])),
    waiting: waiting.map(row => ({
      resource: String(row.resource),
      state: String(row.state),
      reason: text(row.reason),
      due: row.due === true,
      needs: num(row.needs),
      overdue: num(row.overdue),
      oldest_at: iso(row.oldest_at)!
    })),
    story: []
  };
}

export async function getBilling(
  period: ResolvedPeriod,
  invoiceId: string | null = null
): Promise<BillingData> {
  if (invoiceId !== null && !UUID.test(invoiceId))
    throw new Error('billing: the id must be a UUID');
  const empty: BillingData = {
    supported: false,
    summary: null,
    attention: [],
    unknown_events: null,
    invoice: null,
    journal: [],
    expansion: null,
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

  const expansion = await getExpansion(period, invoiceId);
  if (!expansion)
    blind_spots.push(
      'Team auto-expansion: its projections are absent (migration 20270324300000) or not granted; unknown, not zero.'
    );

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
      expansion,
      blind_spots
    };
  }

  const rows = (
    await query<Record<string, unknown>>(
      `select * from public.analytics_billing_invoices
        where ($1::timestamptz is null or created_at >= $1::timestamptz)
          and created_at <= $2::timestamptz
        order by created_at desc limit ${LIMIT + 1}`,
      [period.start, period.end]
    )
  ).map(invoiceRow);
  if (rows.length > LIMIT) {
    rows.length = LIMIT;
    blind_spots.push(`Only the newest ${LIMIT} invoices of the period are counted.`);
  }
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
  blind_spots.push('Statuses are the current ones; --as-of does not reconstruct them.');
  return {
    ...empty,
    supported: true,
    summary: {
      invoices: rows.length,
      by_status: tally(rows, 'status'),
      by_kind: tally(rows, 'kind'),
      net_cents: rows.reduce((sum, row) => sum + row.received_cents - row.refunded_cents, 0),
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
    attention: waiting.map(invoiceRow),
    unknown_events: num(unknown?.n ?? 0),
    expansion,
    blind_spots
  };
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export function formatBilling(data: BillingData): string {
  const lines: string[] = [];
  const line = (row: BillingInvoiceRow) =>
    `${row.id}  ${row.kind}${row.plan_code ? ` ${row.plan_code}` : ''}  ${usd(row.amount_cents)}  ${row.status}${row.attention ? `  ${row.attention}` : ''}${row.take_back_pending ? '  plan not taken back yet' : ''}`;
  if (data.summary) {
    const s = data.summary;
    lines.push(
      `Invoices: ${s.invoices}; kept ${usd(s.net_cents)}; from bonus accounts ${usd(s.bonus_cents)}; without a page ${s.without_page}`,
      ...Object.entries(s.by_status).map(([status, count]) => `  ${status}: ${count}`),
      `Waiting for a person: ${data.attention.length}; events without an invoice: ${data.unknown_events}`,
      ...data.attention.map(row => `  ${line(row)}`)
    );
  }
  if (data.invoice) lines.push(line(data.invoice));
  for (const row of data.journal)
    lines.push(
      `  ${row.at}  ${row.kind} → ${row.outcome}${row.amount_cents == null ? '' : `  ${usd(row.amount_cents)}`}`
    );
  if (data.expansion) {
    const { steps, waiting, story } = data.expansion;
    const parts = Object.entries(steps).map(([step, count]) => `${step} ${count}`);
    if (parts.length) lines.push(`Auto-expansion: ${parts.join('; ')}`);
    for (const row of waiting)
      lines.push(
        `  now ${row.resource} ${row.state}${row.reason ? ` ${row.reason}` : ''}${row.due ? '' : ', not due yet'}: ${row.needs} since ${row.oldest_at}${row.overdue ? `; ${row.overdue} past their time` : ''}`
      );
    for (const row of story)
      lines.push(
        `  ${row.at}  expansion ${row.resource ?? ''} ${row.kind} → ${row.outcome}${row.after_cents == null ? '' : `  ${usd(row.before_cents ?? 0)} → ${usd(row.after_cents)} a month`}`
      );
  }
  lines.push(...data.blind_spots.map(spot => `! ${spot}`));
  return lines.join('\n');
}
