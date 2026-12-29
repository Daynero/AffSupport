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

  it('keeps the trial out of the money, and says when it cannot tell it', async () => {
    await db.exec(VIEWS);
    const all = resolvePeriod('all', undefined);
    const blind = await getBilling(all);
    expect(blind.trial).toBeNull();
    expect(blind.blind_spots.join(' ')).toContain('counted as sales');

    await db.exec(`alter table public.analytics_billing_invoices add column trial boolean not null default false;
      insert into public.analytics_billing_invoices
        select ('09900000-0000-4000-8000-00000000000' || n)::uuid, kind, 'lead', 1, provider, status, attention, 9000, 0,
               9000, 0, false, created_at, expires_at, paid_at, null, updated_at, false, true
          from public.analytics_billing_invoices cross join generate_series(3, 4) as n
         where (id = '${PAID}') = (n = 3);`);
    const data = await getBilling(all);
    expect(data.summary).toEqual(blind.summary);
    expect(data.trial).toEqual({
      invoices: 2,
      by_status: { paid: 1, review: 1 },
      pretended_cents: 18_000
    });
    expect(data.attention.map(row => row.id)).toEqual([REVIEW]);
    expect(data.blind_spots.join(' ')).not.toContain('counted as sales');
    expect(formatBilling(data)).toContain('Trial without money: 2 invoices, $180.00 pretended');
  });

  it('says where the referral money stands, and that it is unknown without its projections', async () => {
    await db.exec(VIEWS);
    const without = await getBilling(resolvePeriod('all', undefined));
    expect(without.referral).toBeNull();
    expect(without.blind_spots.join(' ')).toMatch(/payouts and codes are unknown, not zero/u);

    await db.exec(`
      create table public.analytics_referral_requests(id uuid, kind text, status text, amount_usd numeric,
        fee_usd numeric, sent_usd numeric, requested_at timestamptz, decided_at timestamptz, telegram text, letter text);
      create table public.analytics_referral_totals(cash_open boolean, partners bigint, accrued_usd numeric,
        notices_failed bigint);
      insert into public.analytics_referral_totals values (true, 2, 41.5, 1);
      insert into public.analytics_referral_requests values
        ('${PAID}','usdt','requested',30,3,null,'2026-12-20T10:00:00Z',null,'skipped','sent'),
        ('${REVIEW}','usdt','done',25,3,22,'2026-12-19T10:00:00Z','2026-12-20T10:00:00Z','sent','sent');`);
    const data = await getBilling(resolvePeriod('all', undefined));
    expect(data.referral).toEqual({
      cash_open: true,
      totals: { partners: 2, accrued_usd: 41.5, notices_failed: 1 },
      requests: { done: 1, requested: 1 },
      waiting: [
        {
          id: PAID,
          amount_usd: 30,
          fee_usd: 3,
          requested_at: '2026-12-20T10:00:00.000Z',
          telegram: 'skipped',
          letter: 'sent'
        }
      ]
    });
    expect(formatBilling(data)).toContain('Telegram skipped');
  });

  it('tells the story of one invoice in order', async () => {
    await db.exec(VIEWS);
    const data = await getBilling(resolvePeriod('all', undefined), PAID);
    expect(data.invoice?.status).toBe('paid');
    expect(data.journal.map(row => row.outcome)).toEqual(['plan', 'paid']);
    await expect(getBilling(resolvePeriod('all', undefined), "x' or 1=1")).rejects.toThrow('UUID');
  });
});
