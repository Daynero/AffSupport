import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';
import { resolvePeriod } from '../scripts/analytics/periods';
import { formatBilling, getBilling } from '../scripts/analytics/billing';

/** 099: `billing` reads the two payment projections, and says «unknown», never zero, without them. */
const PAID = '09900000-0000-4000-8000-000000000001';
const REVIEW = '09900000-0000-4000-8000-000000000002';
const VIEWS = `
  create table public.analytics_billing_invoices(id uuid, kind text, plan_code text, months int,
    provider text, status text, attention text, amount_cents int, bonus_cents int, received_cents bigint,
    refunded_cents bigint, page_opened boolean, created_at timestamptz, expires_at timestamptz,
    paid_at timestamptz, refunded_at timestamptz, updated_at timestamptz, take_back_pending boolean);
  create table public.analytics_billing_journal(id bigint, invoice_id uuid, provider text, kind text,
    outcome text, amount_cents int, currency text, from_provider boolean, occurred_at timestamptz,
    created_at timestamptz);
  insert into public.analytics_billing_invoices values
   ('${PAID}','plan','solo',1,'sandbox','paid',null,2000,500,1500,0,true,'2026-12-20T10:00:00Z','2026-12-20T11:00:00Z','2026-12-20T10:04:00Z',null,'2026-12-20T10:04:00Z',false),
   ('${REVIEW}','cells',null,null,'sandbox','review','UNDERPAID',500,0,300,0,true,'2026-12-20T12:00:00Z','2026-12-20T13:00:00Z',null,null,'2026-12-20T12:05:00Z',false);
  insert into public.analytics_billing_journal values
   (1,'${PAID}',null,'created','plan',2000,null,false,null,'2026-12-20T10:00:00Z'),
   (3,'${PAID}','sandbox','paid','paid',1500,'USD',true,'2026-12-20T10:03:50Z','2026-12-20T10:04:00Z'),
   (4,'09900000-0000-4000-8000-000000000009','sandbox','paid','unknown_invoice',900,'USD',true,null,'2026-12-20T10:05:00Z');`;

const NEED = '09900000-0000-4000-8000-00000000000a';
const EXPANSION = `
  create table public.analytics_billing_expansion(id bigint, need_id uuid, invoice_id uuid, kind text,
    outcome text, resource text, seat_kind text, amount bigint, before_cents int, after_cents int,
    flow_id uuid, operation_id uuid, attempt_id uuid, created_at timestamptz);
  create table public.analytics_billing_expansion_now(resource text, state text, reason text, due boolean,
    needs bigint, overdue bigint, oldest_at timestamptz);
  insert into public.analytics_billing_expansion values
   (1,'${NEED}',null,'reserved','budget','storage',null,20,6000,6150,null,null,null,'2026-12-20T09:00:00Z'),
   (2,null,'${PAID}','plan','grown',null,null,null,6000,6150,null,null,null,'2026-12-20T10:04:00Z'),
   (3,'${NEED}',null,'granted','paid','storage',null,20,null,null,null,null,null,'2026-12-20T10:04:00Z');
  insert into public.analytics_billing_expansion_now values
   ('storage','ready',null,true,1,1,'2026-12-20T09:00:00Z');`;

let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

describe('billing', () => {
  it('is unsupported with a blind spot when the projections are absent', async () => {
    const data = await getBilling(resolvePeriod('all', undefined));
    expect(data.supported).toBe(false);
    expect(data.summary).toBeNull();
    expect(data.blind_spots.join(' ')).toMatch(/unknown, not zero/u);
  });

  it('sums the money, and names what waits for a person', async () => {
    await db.exec(VIEWS);
    const data = await getBilling(resolvePeriod('all', undefined));
    expect(data.summary).toEqual({
      invoices: 2,
      by_status: { paid: 1, review: 1 },
      by_kind: { plan: 1, cells: 1 },
      net_cents: 1800,
      bonus_cents: 500,
      without_page: 0,
      pay_minutes_p50: 4
    });
    expect(data.attention.map(row => [row.id, row.attention])).toEqual([[REVIEW, 'UNDERPAID']]);
    expect(data.unknown_events).toBe(1);
    expect(formatBilling(data)).toContain('UNDERPAID');
  });

  it('says what auto-expansion decided, by the period and for one need', async () => {
    await db.exec(VIEWS);
    const without = await getBilling(resolvePeriod('all', undefined));
    expect(without.expansion).toBeNull();
    expect(without.blind_spots.join(' ')).toMatch(/auto-expansion.*unknown, not zero/iu);

    await db.exec(EXPANSION);
    const all = await getBilling(resolvePeriod('all', undefined));
    expect(all.expansion).toEqual({
      steps: { 'plan:grown': 1, 'storage granted:paid': 1, 'storage reserved:budget': 1 },
      waiting: [
        {
          resource: 'storage',
          state: 'ready',
          reason: null,
          due: true,
          needs: 1,
          overdue: 1,
          oldest_at: '2026-12-20T09:00:00.000Z'
        }
      ],
      story: []
    });
    expect(formatBilling(all)).toContain('1 past their time');
    const need = await getBilling(resolvePeriod('all', undefined), NEED);
    expect(need.expansion!.story.map(row => row.outcome)).toEqual(['budget', 'paid']);
    const invoice = await getBilling(resolvePeriod('all', undefined), PAID);
    expect(invoice.expansion!.story.map(row => row.outcome)).toEqual(['grown']);
  });

  it('tells the story of one invoice in order', async () => {
    await db.exec(VIEWS);
    const data = await getBilling(resolvePeriod('all', undefined), PAID);
    expect(data.invoice?.status).toBe('paid');
    expect(data.journal.map(row => row.outcome)).toEqual(['plan', 'paid']);
    await expect(getBilling(resolvePeriod('all', undefined), "x' or 1=1")).rejects.toThrow('UUID');
  });
});
