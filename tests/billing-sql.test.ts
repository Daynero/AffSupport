import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  billingMonthCents,
  billingPlan,
  billingStorageCents,
  parseBillingCatalog,
  parseBillingOverview,
  parseBillingQuote,
  parseTeamSeats
} from '@video-compressor/shared';
import { restoreClock, startClockAt } from './support/clock';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 099 — the money rules in the database: one payment is one plan, a refund takes back exactly
 * what it paid for, and nobody buys for, reads or cancels another person's invoice.
 * The provider is the stand-in; its events come in the core's words, already verified.
 *
 * The clock starts on one day, whatever day it is: months of 28 to 31 days made some of these tests fail at
 * the end of a month. Other dates are in billing-credit-orders-sql.test.ts.
 */

let harness: TeamTestDb;
let seq = 0;
const uuid = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Invoice {
  id: string;
  status: string;
  amountCents: number;
  bonusCents: number;
  dueCents: number;
}
interface Created {
  ok: boolean;
  code?: string;
  replay?: boolean;
  amountCents?: number;
  invoice?: Invoice;
}

async function person(): Promise<string> {
  seq += 1;
  const id = uuid(1000 + seq);
  await createUser(harness, {
    id,
    email: `buyer-${seq}@billing.test`,
    displayName: `Buyer ${seq}`
  });
  return id;
}

async function space(owner: string, storage?: 'r2'): Promise<string> {
  return (
    await harness.root<{ id: string }>(
      `with created as (insert into public.teams (name, owner_id${storage ? ', storage_backend' : ''})
                         values ('Billing', $1${storage ? ", 'r2'" : ''}) returning id),
            member as (insert into public.team_members (team_id, user_id, base_role)
                       select id, $1, 'admin' from created)
       select id from created`,
      [owner]
    )
  )[0]!.id;
}

interface Choice {
  team: string | null;
  cents: number;
  kind?: string;
  plan?: string | null;
  buyers?: number | null;
  helpers?: number | null;
  storage?: number | null;
  period?: string | null;
  cells?: number | null;
  bonus?: boolean;
  method?: string | null;
  request?: string;
  /** What the person saw: the quote's own word, and the sum on the button. */
  seen?: string;
  due?: number;
}
async function create(user: string, c: Choice): Promise<Created> {
  seq += 1;
  return (
    await harness.root<{ r: Created }>(
      `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) as r`,
      [
        user,
        c.request ?? uuid(500000 + seq),
        c.cents,
        c.team,
        c.kind ?? 'plan',
        c.plan ?? null,
        c.buyers ?? null,
        c.helpers ?? null,
        c.storage ?? null,
        c.period === undefined ? 'month' : c.period,
        c.cells ?? null,
        c.bonus ?? false,
        c.method === undefined ? 'card' : c.method,
        c.seen ?? null,
        c.due ?? null
      ]
    )
  )[0]!.r;
}

async function event(
  kind: string,
  invoice: string,
  options: {
    provider?: string;
    /** Hours ago, by the provider's clock. */
    ago?: number;
    id?: string;
    payment?: string | null;
    cents?: number | null;
    currency?: string;
  } = {}
): Promise<string> {
  seq += 1;
  return (
    await harness.root<{ r: { outcome: string } }>(
      `select public.service_billing_apply_event($7, $1, $2, $3, $4, $5, $6,
                                                 now() - make_interval(hours => $8), null) as r`,
      [
        options.id ?? `evt-${seq}`,
        kind,
        invoice,
        options.payment === undefined ? `pay-${invoice}` : options.payment,
        options.cents ?? null,
        options.currency ?? 'USD',
        options.provider ?? 'sandbox',
        options.ago ?? 0
      ]
    )
  )[0]!.r.outcome;
}

const tariffOf = async (team: string) =>
  (
    await harness.root<{
      plan_code: string;
      days: number;
      extra_seats: number;
      extra_storage_gb: number;
      live: boolean;
    }>(
      `select plan_code, ends_on - private.kyiv_today() as days, extra_seats, extra_storage_gb,
              revoked_at is null as live
         from public.space_tariffs where team_id = $1 order by created_at desc limit 1`,
      [team]
    )
  )[0];
const monthDays = async (months = 1) =>
  (
    await harness.root<{ d: number }>(
      `select (private.kyiv_today() + make_interval(months => $1))::date - private.kyiv_today() as d`,
      [months]
    )
  )[0]!.d;
const invoiceRow = async (id: string) =>
  (
    await harness.root<{ status: string; attention: string | null }>(
      'select status, attention from private.billing_invoices where id = $1',
      [id]
    )
  )[0]!;
const count = async (sql: string, params: unknown[]) =>
  (await harness.root<{ n: number }>(`select count(*)::int as n from ${sql}`, params))[0]!.n;

const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message
  );

async function paidPlan(plan = 'solo', cents = 2000, storage?: 'r2') {
  const user = await person();
  const team = await space(user, storage);
  const made = await create(user, { team, plan, cents });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  expect(await event('paid', made.invoice!.id, { cents })).toBe('paid');
  return { user, team, invoice: made.invoice!.id };
}

beforeAll(async () => {
  startClockAt('2026-12-26T10:00:00Z');
  harness = await createTeamTestDb();
  const off = await person();
  expect(await create(off, { team: null, plan: 'solo', cents: 2000 })).toEqual({
    ok: false,
    code: 'BILLING_OFF'
  });
  await harness.root(`update private.billing_providers set enabled = true where sandbox`);
  await harness.root(`update private.billing_settings set enabled = true`);
}, 120_000);
afterAll(async () => {
  await harness?.close();
  restoreClock();
});

describe('buying a plan', () => {
  it('grants once, whatever number of times the money is told of', async () => {
    const user = await person();
    const team = await space(user);
    const made = await create(user, { team, plan: 'solo', cents: 2000 });
    const id = made.invoice!.id;
    expect(await event('paid', id, { id: 'same', cents: 2000 })).toBe('paid');
    expect(await event('paid', id, { id: 'same', cents: 2000 })).toBe('duplicate');
    expect(await event('paid', id, { cents: 2000 })).toBe('payment_known');
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo', days: await monthDays() });
    // A second real payment of the same invoice: no second month, a person is told.
    expect(await event('paid', id, { payment: 'another', cents: 2000 })).toBe('paid_twice');
    expect(await tariffOf(team)).toMatchObject({ days: await monthDays() });
    expect(await invoiceRow(id)).toEqual({ status: 'paid', attention: 'PAID_TWICE' });
    expect(await count('public.tariff_payments where payer_id = $1', [user])).toBe(1);
  });

  it('refuses a price the person did not see', async () => {
    const user = await person();
    const team = await space(user);
    expect(await create(user, { team, plan: 'solo', cents: 1 })).toMatchObject({
      ok: false,
      code: 'PRICE_CHANGED',
      amountCents: 2000
    });
  });

  it('sells no storage to a space whose files are in Google Drive', async () => {
    const user = await person();
    const team = await space(user);
    const refused = { ok: false, code: 'STORAGE_INVALID' };
    expect(await create(user, { team, plan: 'solo', storage: 50, cents: 2600 })).toEqual(refused);
    const plan = await create(user, { team, plan: 'solo', cents: 2000 });
    expect(await event('paid', plan.invoice!.id, { cents: 2000 })).toBe('paid');
    expect(
      await create(user, { team, kind: 'adjust', storage: 50, period: null, cents: 1 })
    ).toEqual(refused);
    const [seen] = await harness.asUser<{ r: unknown }>(
      user,
      'select public.billing_overview() as r'
    );
    expect(parseBillingOverview(seen!.r)).toMatchObject({ spaces: [{ id: team, storage: false }] });
    // A space that is not there yet will keep its files with Soty.
    const early = await person();
    expect(
      (await create(early, { team: null, plan: 'solo', storage: 50, cents: 2600 })).invoice
    ).toMatchObject({ storageGb: 50 });
  });

  it('answers the same press with the same invoice', async () => {
    const user = await person();
    const team = await space(user);
    const request = uuid(1);
    const first = await create(user, { team, plan: 'solo', cents: 2000, request });
    const second = await create(user, { team, plan: 'solo', cents: 2000, request });
    expect(second.replay).toBe(true);
    expect(second.invoice!.id).toBe(first.invoice!.id);
  });

  it('adds a renewal to the last day', async () => {
    const { user, team } = await paidPlan();
    const again = await create(user, { team, plan: 'solo', cents: 2000 });
    await event('paid', again.invoice!.id, { cents: 2000 });
    expect((await tariffOf(team))!.days).toBeGreaterThanOrEqual((await monthDays(2)) - 1);
  });

  it('keeps short money and grants when the rest comes', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect(await event('paid', id, { payment: `a-${id}`, cents: 1500 })).toBe('underpaid');
    expect(await tariffOf(team)).toBeUndefined();
    expect(await event('paid', id, { payment: `b-${id}`, cents: 500 })).toBe('paid');
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo' });
  });

  it('accepts money that came after the person canceled', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    await harness.asUser(user, 'select public.billing_cancel($1)', [id]);
    expect((await invoiceRow(id)).status).toBe('canceled');
    expect(await event('paid', id, { cents: 2000 })).toBe('paid');
  });

  it('does not take another currency for dollars', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect(await event('paid', id, { cents: 2000, currency: 'UAH' })).toBe('currency');
    expect(await tariffOf(team)).toBeUndefined();
  });
});

describe('refunds', () => {
  it('closes a plan that nothing else pays for', async () => {
    const { user, team, invoice } = await paidPlan();
    expect(await event('refunded', invoice)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ live: false });
    expect(
      await count('public.tariff_payments where payer_id = $1 and voided_at is null', [user])
    ).toBe(0);
    // Told again, and the old payment told again: nothing comes back.
    expect(await event('refunded', invoice)).toBe('refunded');
    expect(await event('paid', invoice, { cents: 2000 })).toBe('payment_known');
    expect(await tariffOf(team)).toMatchObject({ live: false });
  });

  it('takes back its own month and leaves the other', async () => {
    const { user, team, invoice } = await paidPlan();
    const again = await create(user, { team, plan: 'solo', cents: 2000 });
    await event('paid', again.invoice!.id, { cents: 2000 });
    await event('refunded', invoice);
    const { days, live } = (await tariffOf(team))!;
    expect(live).toBe(true);
    expect(Math.abs(days - (await monthDays()))).toBeLessThanOrEqual(3);
  });

  it('a refund that arrives first stops the payment behind it', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect(await event('refunded', id, { cents: 2000 })).toBe('refunded');
    expect(await event('paid', id, { cents: 2000 })).toBe('payment_known');
    expect(await tariffOf(team)).toBeUndefined();
  });

  it('leaves the plan and asks a person after a partial refund', async () => {
    const { team, invoice } = await paidPlan();
    expect(await event('refunded', invoice, { cents: 500 })).toBe('partly_refunded');
    expect(await tariffOf(team)).toMatchObject({ live: true });
  });
});

describe('what goes wrong with money', () => {
  it('does not read a return in another currency as dollars', async () => {
    const { team, invoice } = await paidPlan();
    expect(await event('refunded', invoice, { cents: 2000, currency: 'UAH' })).toBe('currency');
    expect(await tariffOf(team)).toMatchObject({ live: true });
    expect(await invoiceRow(invoice)).toEqual({ status: 'paid', attention: 'CURRENCY' });
  });

  it('takes a payment that grows for one payment', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect(await event('paid', id, { cents: 1200 })).toBe('underpaid');
    expect(await event('paid', id, { cents: 2000 })).toBe('paid');
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo', days: await monthDays() });
    expect(await count('private.billing_payments where invoice_id = $1', [id])).toBe(1);
  });

  it('a partial return that came first does not hide the rest of the payment', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect(await event('refunded', id, { cents: 500 })).toBe('refunded');
    expect(await event('paid', id, { cents: 2000 })).toBe('paid_after_refund');
    expect(await invoiceRow(id)).toEqual({ status: 'refunded', attention: 'PAID_AFTER_REFUND' });
  });

  it('a won dispute asks a person', async () => {
    const { team, invoice } = await paidPlan();
    expect(await event('disputed', invoice)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ live: false });
    expect(await event('restored', invoice)).toBe('paid_after_refund');
    expect((await invoiceRow(invoice)).attention).toBe('PAID_AFTER_REFUND');
  });

  it('records the money whatever stops the grant, and grants after a retry', async () => {
    const user = await person();
    const team = await space(user);
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    await harness.root(
      `create function private.test_refuse() returns trigger language plpgsql as
       $f$ begin raise exception 'REFUSED' using errcode = '42501'; end; $f$`
    );
    await harness.root(`create trigger test_refuse before insert on public.space_tariffs
                        for each row execute function private.test_refuse()`);
    try {
      expect(await event('paid', id, { cents: 2000 })).toBe('review');
    } finally {
      await harness.root('drop trigger test_refuse on public.space_tariffs');
      await harness.root('drop function private.test_refuse()');
    }
    expect(await invoiceRow(id)).toEqual({ status: 'review', attention: 'REFUSED' });
    expect(await count('private.billing_payments where invoice_id = $1', [id])).toBe(1);
    await harness.root('select private.billing_settle($1)', [id]);
    expect(await invoiceRow(id)).toEqual({ status: 'paid', attention: null });
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo', live: true });
  });
});

describe('packs', () => {
  it('adds seats and storage until the last day, and takes them back', async () => {
    const { user, team } = await paidPlan('lead', 6900, 'r2');
    const choice = { team, kind: 'adjust', buyers: 4, storage: 50, period: null };
    const { amountCents } = await create(user, { ...choice, cents: 1 });
    const id = (await create(user, { ...choice, cents: amountCents! })).invoice!.id;
    expect(await event('paid', id, { cents: amountCents! })).toBe('paid');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 2, extra_storage_gb: 50 });
    expect(await event('refunded', id)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 0, extra_storage_gb: 0, live: true });
  });

  it('asks a person when the return of the plan takes the paid days of a pack', async () => {
    const { user, team, invoice } = await paidPlan('lead', 6900, 'r2');
    const choice = { team, kind: 'adjust', buyers: 4, storage: 50, period: null };
    const { amountCents } = await create(user, { ...choice, cents: 1 });
    const pack = (await create(user, { ...choice, cents: amountCents! })).invoice!.id;
    expect(await event('paid', pack, { cents: amountCents! })).toBe('paid');
    expect(await event('refunded', invoice)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ live: false });
    expect(await invoiceRow(pack)).toEqual({ status: 'paid', attention: 'PACK_CUT' });
    expect(
      await harness.root(
        `select outcome, amount_cents from private.billing_journal where invoice_id = $1 and kind = 'pack_cut'`,
        [pack]
      )
    ).toEqual([{ outcome: `${await monthDays()} days`, amount_cents: amountCents }]);
    // Looking again does not answer for the person; the return of its money does.
    await harness.root('select private.billing_settle($1)', [pack]);
    expect((await invoiceRow(pack)).attention).toBe('PACK_CUT');
    expect(await event('refunded', pack)).toBe('refunded');
    expect(await invoiceRow(pack)).toEqual({ status: 'refunded', attention: null });
  });

  it('a pack under a renewed plan loses the returned month only', async () => {
    const { user, team, invoice } = await paidPlan('lead', 6900, 'r2');
    const again = await create(user, { team, plan: 'lead', cents: 6900 });
    expect(await event('paid', again.invoice!.id, { cents: 6900 })).toBe('paid');
    const days = (await tariffOf(team))!.days;
    const choice = { team, kind: 'adjust', storage: 50, period: null };
    const { amountCents } = await create(user, { ...choice, cents: 1 });
    const pack = (await create(user, { ...choice, cents: amountCents! })).invoice!.id;
    expect(await event('paid', pack, { cents: amountCents! })).toBe('paid');
    expect(await event('refunded', invoice)).toBe('refunded');
    const left = (await tariffOf(team))!;
    expect(left).toMatchObject({
      live: true,
      extra_storage_gb: 50,
      days: days - (await monthDays())
    });
    expect((await invoiceRow(pack)).attention).toBe('PACK_CUT');
    expect(
      await harness.root(
        `select amount_cents from private.billing_journal where invoice_id = $1 and kind = 'pack_cut'`,
        [pack]
      )
    ).toEqual([{ amount_cents: Math.floor((amountCents! * (days - left.days)) / days) }]);
  });

  it('gives cells once and takes them back', async () => {
    const { user, team } = await paidPlan();
    const pack = { team, kind: 'cells', cells: 500, period: null, cents: 500 };
    const id = (await create(user, pack)).invoice!.id;
    await event('paid', id, { cents: 500 });
    await event('paid', id, { cents: 500 });
    const cells = async () =>
      (
        await harness.root<{ n: number }>(
          'select coalesce(sum(amount), 0)::int as n from private.ai_credit_bonuses where user_id = $1',
          [user]
        )
      )[0]!.n;
    expect(await cells()).toBe(500);
    await event('refunded', id);
    expect(await cells()).toBe(0);
  });
});

describe('whose it is', () => {
  it('does not sell for, show or cancel what belongs to another', async () => {
    const { user, team, invoice } = await paidPlan();
    const stranger = await person();
    expect(await create(stranger, { team, plan: 'solo', cents: 2000 })).toEqual({
      ok: false,
      code: 'SPACE_NOT_YOURS'
    });
    expect(
      await failure(harness.asUser(stranger, 'select public.billing_invoice($1)', [invoice]))
    ).toContain('NOT_FOUND');
    expect(
      await failure(harness.asUser(stranger, 'select public.billing_cancel($1)', [invoice]))
    ).toContain('NOT_FOUND');
    expect(
      await failure(harness.asUser(user, 'select public.admin_list_billing_invoices()'))
    ).not.toBe('no error');
    const open = await harness.root<{ f: string }>(
      `select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (p.proname like 'service\\_billing%' or (n.nspname = 'private' and p.proname like 'billing\\_%'))
          and (has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('anon', p.oid, 'execute'))`
    );
    expect(open).toEqual([]);
  });

  it('keeps the journal as it was written', async () => {
    await paidPlan();
    expect(
      await failure(harness.root(`update private.billing_journal set outcome = 'x'`))
    ).toContain('BILLING_JOURNAL_APPEND_ONLY');
    expect(await failure(harness.root('delete from private.billing_journal'))).toContain(
      'BILLING_JOURNAL_APPEND_ONLY'
    );
  });
});

describe('the bonus account', () => {
  it('holds its part, gives it back when unpaid, and pays a whole invoice at once', async () => {
    const user = await person();
    const team = await space(user);
    const friend = await paidPlan();
    await harness.root(
      `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
       select id, $1, payer_id, 15, 25, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2`,
      [user, friend.user]
    );
    const left = async () =>
      Number(
        (
          await harness.root<{ n: string }>('select private.referral_available($1) as n', [user])
        )[0]!.n
      );
    const part = await create(user, { team, plan: 'lead', cents: 6900, bonus: true });
    expect(part.invoice).toMatchObject({ bonusCents: 2500, dueCents: 4400 });
    expect(await left()).toBe(0);
    await harness.asUser(user, 'select public.billing_cancel($1)', [part.invoice!.id]);
    expect(await left()).toBe(25);
    // The button named a sum the bonus account does not give any more.
    expect(
      await create(user, { team, plan: 'solo', cents: 2000, bonus: true, due: 1000 })
    ).toMatchObject({ ok: false, code: 'PRICE_CHANGED' });
    // A refused press leaves the invoice that is open alone.
    const open = await create(user, { team, plan: 'solo', cents: 2000 });
    await harness.root(
      `update private.billing_providers set min_cents = 1950 where code = 'sandbox'`
    );
    const poor = await person();
    const poorSpace = await space(poor);
    const kept = await create(poor, { team: poorSpace, plan: 'solo', cents: 2000 });
    expect(await create(poor, { team: poorSpace, plan: 'solo', cents: 2000, bonus: true })).toEqual(
      { ok: false, code: 'BONUS_TOO_SMALL' }
    );
    expect((await invoiceRow(kept.invoice!.id)).status).toBe('open');
    await harness.root(
      `update private.billing_providers set min_cents = 100 where code = 'sandbox'`
    );
    const whole = await create(user, { team, plan: 'solo', cents: 2000, bonus: true });
    expect(whole.invoice).toMatchObject({ status: 'paid', dueCents: 0 });
    expect((await invoiceRow(open.invoice!.id)).status).toBe('canceled');
    expect(await left()).toBe(5);
    expect(await count('public.tariff_payments where payer_id = $1', [user])).toBe(0);
  });
});

describe('the share of whoever brought the buyer', () => {
  const shares = (buyer: string) =>
    harness.root<{ amount: number; hold: number; live: boolean }>(
      `select a.amount_usd::float8 as amount, a.confirm_after - private.kyiv_today() as hold,
              a.voided_at is null as live
         from public.referral_accruals as a join public.tariff_payments as p on p.id = a.payment_id
        where p.payer_id = $1 order by a.created_at`,
      [buyer]
    );
  async function broughtBuyer() {
    const friend = await person();
    const user = await person();
    await harness.root(
      `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'TEST')`,
      [user, friend]
    );
    return { friend, user, team: await space(user) };
  }

  it('is 15% of the money, waits the hold, and shrinks or goes with the refund', async () => {
    const { user, team } = await broughtBuyer();
    const id = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    await event('paid', id, { cents: 2000 });
    await event('paid', id, { cents: 2000 });
    expect(await shares(user)).toEqual([{ amount: 3, hold: 30, live: true }]);
    await event('refunded', id, { cents: 500 });
    expect(await shares(user)).toEqual([{ amount: 2.25, hold: 30, live: true }]);
    await event('refunded', id, { cents: 2000 });
    expect((await shares(user))[0]).toMatchObject({ live: false });
  });

  it('comes from every payment of the first year, and never from the bonus account', async () => {
    const { user, team, friend } = await broughtBuyer();
    const first = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    await event('paid', first, { cents: 2000 });
    // The buyer has $5 of their own: $15 of the next $20 is money.
    const other = await paidPlan();
    await harness.root(
      `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
       select id, $1, payer_id, 15, 5, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2`,
      [user, other.user]
    );
    const second = (await create(user, { team, plan: 'solo', cents: 2000, bonus: true })).invoice!;
    await event('paid', second.id, { cents: 1500 });
    expect((await shares(user)).map(row => row.amount)).toEqual([3, 2.25]);
    // Past the twelve months nothing is earned.
    await harness.root(
      `update public.tariff_payments set paid_on = paid_on - 400 where payer_id = $1`,
      [user]
    );
    const late = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    await event('paid', late, { cents: 2000 });
    expect(await shares(user)).toHaveLength(2);
    expect(await count('public.referral_accruals where referrer_id = $1', [friend])).toBe(2);
  });

  it('does not call an abandoned invoice a rejected request', async () => {
    const user = await person();
    const team = await space(user);
    const other = await paidPlan();
    await harness.root(
      `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
       select id, $1, payer_id, 15, 5, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2`,
      [user, other.user]
    );
    const made = await create(user, { team, plan: 'solo', cents: 2000, bonus: true });
    await harness.asUser(user, 'select public.billing_cancel($1)', [made.invoice!.id]);
    expect(await count('public.referral_requests where user_id = $1', [user])).toBe(0);
  });
});

describe('one subscription is one space', () => {
  const make = (user: string, name: string) =>
    failure(
      harness.root(`select public.service_create_r2_space_v2($1, $2, $3)`, [
        user,
        name,
        `space-key-${user}-${name}`
      ])
    );
  const plans = (user: string) =>
    harness.root<{ plan_code: string; team: boolean; spaces: number }>(
      `select plan_code, team_id is not null as team, count(*) over (partition by team_id)::int as spaces
         from public.space_tariffs where owner_id = $1 and revoked_at is null order by created_at`,
      [user]
    );

  it('a second space is bought apart, opens once, and there is no third', async () => {
    const { user, team } = await paidPlan('solo', 2000, 'r2');
    const before = await tariffOf(team);
    const next = await create(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', next.invoice!.id, { cents: 2000 });
    // The first space's plan is not longer for it: the money waits for its own space.
    expect(await tariffOf(team)).toEqual(before);
    expect((await plans(user)).map(row => row.team)).toEqual([true, false]);
    expect(await make(user, 'Second')).toBe('no error');
    expect((await plans(user)).map(row => [row.team, row.spaces])).toEqual([
      [true, 1],
      [true, 1]
    ]);
    expect(await make(user, 'Third')).toContain('SPACE_LIMIT_REACHED');
    expect(await create(user, { team: null, plan: 'solo', cents: 2000 })).toMatchObject({
      code: 'SPACE_LIMIT'
    });
  });

  it('asks which space when one of them has no plan', async () => {
    const user = await person();
    await space(user);
    expect(await create(user, { team: null, plan: 'solo', cents: 2000 })).toMatchObject({
      code: 'CHOOSE_SPACE'
    });
  });

  it('a pilot who paid gets the paid space bound too', async () => {
    const { user } = await paidPlan('solo', 2000, 'r2');
    await harness.root(
      `insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 1000000000, 1)`,
      [user]
    );
    const next = await create(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', next.invoice!.id, { cents: 2000 });
    expect(await make(user, 'Pilot-second')).toBe('no error');
    expect((await plans(user)).map(row => row.team)).toEqual([true, true]);
    expect(await make(user, 'Pilot-third')).toContain('SPACE_LIMIT_REACHED');
    // The payment is in the history of the space it was for.
    const [bound] = await harness.root<{ id: string }>(
      `select id from public.teams where owner_id = $1 and name = 'Pilot-second'`,
      [user]
    );
    const [shown] = await harness.asUser<{ r: { teamId: string } }>(
      user,
      'select public.billing_invoice($1) as r',
      [next.invoice!.id]
    );
    expect(shown!.r.teamId).toBe(bound!.id);
  });
});

describe('card and crypto side by side', () => {
  it('each invoice belongs to the way it was started with', async () => {
    const user = await person();
    const team = await space(user);
    const overview = (
      await harness.asUser<{ r: { methods: unknown } }>(
        user,
        'select public.billing_overview() as r'
      )
    )[0]!.r;
    expect(overview.methods).toEqual([
      { kind: 'card', minCents: 100 },
      { kind: 'crypto', minCents: 100 }
    ]);
    const made = await create(user, { team, plan: 'solo', cents: 2000, method: 'crypto' });
    expect(made.invoice).toMatchObject({ method: 'crypto', status: 'open' });
    const id = made.invoice!.id;
    // The other provider's word about it is nobody's word.
    expect(await event('paid', id, { cents: 2000 })).toBe('unknown_invoice');
    expect(await event('paid', id, { cents: 2000, provider: 'sandbox_crypto' })).toBe('paid');
  });

  it('money sent the first way still counts after the person changed their mind', async () => {
    const user = await person();
    const team = await space(user);
    const crypto = await create(user, { team, plan: 'solo', cents: 2000, method: 'crypto' });
    const card = await create(user, { team, plan: 'solo', cents: 2000 });
    expect((await invoiceRow(crypto.invoice!.id)).status).toBe('canceled');
    await event('paid', card.invoice!.id, { cents: 2000 });
    await event('paid', crypto.invoice!.id, { cents: 2000, provider: 'sandbox_crypto' });
    expect((await tariffOf(team))!.days).toBeGreaterThanOrEqual((await monthDays(2)) - 1);
  });

  it('refuses a way that is closed, and a second provider of one way', async () => {
    const user = await person();
    const team = await space(user);
    for (const method of [null, 'sandbox', 'cash'])
      expect(await create(user, { team, plan: 'solo', cents: 2000, method })).toMatchObject({
        code: 'METHOD_UNAVAILABLE'
      });
    expect(
      await failure(
        harness.root(
          `insert into private.billing_providers (code, kind, enabled) values ('another', 'card', true)`
        )
      )
    ).toContain('billing_providers_kind_open_idx');
  });
});

/** Findings of the security review of 2026-12-23, one test each. */
describe('what the review found', () => {
  const settle = (id: string) => harness.root('select private.billing_settle($1)', [id]);
  const buy = async (user: string, choice: Choice) => {
    const cents =
      choice.cents || (await create(user, { ...choice, cents: 1 })).amountCents || choice.cents;
    const id = (await create(user, { ...choice, cents })).invoice!.id;
    return { id, cents };
  };
  const paidPack = async (user: string, team: string, buyers: number, storage: number) => {
    const pack = await buy(user, { team, kind: 'adjust', buyers, storage, period: null, cents: 0 });
    expect(await event('paid', pack.id, { cents: pack.cents })).toBe('paid');
    return pack;
  };
  const members = async (team: string, n: number) => {
    const added: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const id = await person();
      added.push(id);
      await harness.root(
        `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer')`,
        [team, id]
      );
    }
    return () =>
      harness.root(`delete from public.team_members where team_id = $1 and user_id = any($2)`, [
        team,
        added
      ]);
  };
  const giveBonus = async (user: string, dollars: number) => {
    const friend = await paidPlan();
    await harness.root(
      `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
       select id, $1, payer_id, 15, $3, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2`,
      [user, friend.user, dollars]
    );
  };
  const balance = async (user: string) =>
    (await harness.root<{ n: number }>('select private.billing_bonus_balance($1) as n', [user]))[0]!
      .n;
  let admin = '';
  const asAdmin = async <T>(sql: string, params: unknown[] = []) => {
    if (!admin) {
      admin = await person();
      await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
    }
    return (await harness.asUser<{ r: T }>(admin, `select ${sql} as r`, params))[0]!.r;
  };
  const markRefunded = (id: string, payment: string | null = null) =>
    asAdmin<{ outcome: string }>('public.admin_mark_billing_refunded($1, $2)', [id, payment]);

  it('1: a pack that could not be taken back is taken later, whatever came between', async () => {
    const { user, team } = await paidPlan('lead', 6900, 'r2');
    const pack = await paidPack(user, team, 5, 100);
    const leave = await members(team, 4);
    expect(await event('refunded', pack.id)).toBe('refunded');
    expect((await invoiceRow(pack.id)).attention).toBe('REFUND_SEATS_IN_USE');
    // Another payment and another currency write over the reason.
    await event('paid', pack.id, { payment: `more-${pack.id}`, cents: 700 });
    await event('refunded', pack.id, { cents: 5, currency: 'EUR' });
    expect((await invoiceRow(pack.id)).attention).toBe('CURRENCY');
    await leave();
    expect(await event('refunded', pack.id, { payment: `more-${pack.id}` })).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 0, extra_storage_gb: 0, live: true });
    expect(await invoiceRow(pack.id)).toEqual({ status: 'refunded', attention: null });
  });

  it('2: a refusal of the space does not lose the refund, and the plan goes on the next try', async () => {
    const { team, invoice } = await paidPlan();
    await harness.root(
      `create function private.test_pending() returns trigger language plpgsql as
       $f$ begin raise exception 'CATALOG_PUBLICATION_PENDING' using errcode = '55000'; end; $f$`
    );
    await harness.root(`create trigger test_pending before update on public.space_tariffs
                        for each row execute function private.test_pending()`);
    try {
      expect(await event('refunded', invoice)).toBe('refunded');
    } finally {
      await harness.root('drop trigger test_pending on public.space_tariffs');
      await harness.root('drop function private.test_pending()');
    }
    expect(await invoiceRow(invoice)).toEqual({
      status: 'refunded',
      attention: 'REFUND_CATALOG_PUBLICATION_PENDING'
    });
    expect(await tariffOf(team)).toMatchObject({ live: true });
    await harness.root(
      `update private.billing_invoices set updated_at = now() - interval '1 hour' where id = $1`,
      [invoice]
    );
    await harness.root('select private.billing_finish()');
    expect(await tariffOf(team)).toMatchObject({ live: false });
    expect((await invoiceRow(invoice)).attention).toBeNull();
  });

  it('3: money for an invoice left behind does not change the plan chosen after it', async () => {
    const user = await person();
    const team = await space(user, 'r2');
    const left = await buy(user, { team, plan: 'solo', cents: 2000 });
    const chosen = await buy(user, { team, plan: 'lead', storage: 200, period: 'year', cents: 0 });
    await event('paid', chosen.id, { cents: chosen.cents });
    const before = await tariffOf(team);
    expect(before).toMatchObject({ plan_code: 'lead', extra_storage_gb: 200 });
    expect(await event('paid', left.id, { cents: 2000 })).toBe('review');
    expect(await tariffOf(team)).toEqual(before);
    expect((await invoiceRow(left.id)).attention).toBe('TERMS_CHANGED');
    expect(await markRefunded(left.id)).toEqual({ outcome: 'refunded' });
    expect(await tariffOf(team)).toEqual(before);
  });

  it('4: a pilot’s second space is open only while it is paid for', async () => {
    const { user } = await paidPlan('solo', 2000, 'r2');
    await harness.root(
      `insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 300000000, 1)`,
      [user]
    );
    const next = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', next.id, { cents: 2000 });
    await harness.root(`select public.service_create_r2_space_v2($1, 'Paid', $2)`, [
      user,
      `space-key-${user}`
    ]);
    const state = async () =>
      (
        await harness.root<{ pilot: boolean; open: boolean; bytes: string }>(
          `select storage_pilot as pilot, private.team_workspace_allowed(id) as open,
                  private.space_capacity_bytes(id)::text as bytes
             from public.teams where owner_id = $1 and name = 'Paid'`,
          [user]
        )
      )[0]!;
    const paid = await state();
    expect(paid).toMatchObject({ pilot: false, open: true });
    // The person's own 300 MB do not take away the storage of the plan.
    expect(Number(paid.bytes)).toBeGreaterThan(300000000);
    await event('refunded', next.id);
    expect(await state()).toEqual({ pilot: false, open: false, bytes: '300000000' });
  });

  it('5: a bonus that was annulled while held is not spent again', async () => {
    const user = await person();
    const team = await space(user);
    await giveBonus(user, 25);
    await buy(user, { team, plan: 'lead', cents: 6900, bonus: true });
    await harness.root(
      `update public.referral_accruals set voided_at = now() where referrer_id = $1`,
      [user]
    );
    expect(await balance(user)).toBe(-2500);
    expect(await create(user, { team, plan: 'solo', cents: 2000, bonus: true })).toEqual({
      ok: false,
      code: 'BONUS_TOO_SMALL'
    });
  });

  it('6: a pack renewed with the plan is not taken away by the refund of the pack', async () => {
    const { user, team, invoice } = await paidPlan('lead', 6900);
    const pack = await paidPack(user, team, 5, 0);
    const again = await buy(user, { team, plan: 'lead', buyers: 5, cents: 0 });
    expect(await event('paid', again.id, { cents: again.cents })).toBe('paid');
    await event('refunded', invoice);
    // The day the pack ended on, once more.
    await harness.root(
      `update public.space_tariffs as t set ends_on = i.period_to
         from private.billing_invoices as i where i.id = $1 and t.id = i.tariff_id`,
      [pack.id]
    );
    await event('refunded', pack.id);
    expect((await tariffOf(team))!.extra_seats).toBe(3);
    expect((await invoiceRow(pack.id)).attention).toBe('REFUND_TERMS_CHANGED');
    // A person settles it by hand, and it is not tried again.
    await asAdmin('public.admin_close_billing_attention($1)', [pack.id]);
    await settle(pack.id);
    expect(await invoiceRow(pack.id)).toEqual({ status: 'refunded', attention: null });
    expect((await tariffOf(team))!.extra_seats).toBe(3);
  });

  it('7: a silent payment and one in another currency can be closed, the bonus goes back', async () => {
    const user = await person();
    const team = await space(user);
    await giveBonus(user, 15);
    const silent = async () => {
      const { id } = await buy(user, { team, plan: 'solo', cents: 2000, bonus: true });
      await event('pending', id);
      await harness.root(
        `update private.billing_invoices set expires_at = now() - interval '1 minute' where id = $1`,
        [id]
      );
      await harness.root('select private.billing_expire()');
      expect((await invoiceRow(id)).attention).toBe('STUCK');
      expect(await balance(user)).toBe(0);
      return id;
    };
    const first = await silent();
    expect(await event('failed', first)).toBe('failed');
    expect(await balance(user)).toBe(1500);
    expect(await markRefunded(await silent())).toEqual({ outcome: 'refunded' });
    expect(await balance(user)).toBe(1500);

    const { id } = await buy(user, { team, plan: 'solo', cents: 2000, bonus: true });
    expect(await event('paid', id, { cents: 50000, currency: 'uah' })).toBe('currency');
    expect(await count('private.billing_payments where invoice_id = $1', [id])).toBe(1);
    expect(await tariffOf(team)).toBeUndefined();
    expect(await event('refunded', id, { cents: 50000, currency: 'UAH' })).toBe('refunded');
    expect(await invoiceRow(id)).toEqual({ status: 'refunded', attention: null });
    expect(await balance(user)).toBe(1500);
  });

  it('8: a second try on the same page still counts the bonus', async () => {
    const user = await person();
    const team = await space(user);
    await giveBonus(user, 10);
    const { id } = await buy(user, { team, plan: 'solo', cents: 2000, bonus: true });
    expect(await event('failed', id, { payment: null })).toBe('failed');
    expect(await balance(user)).toBe(1000);
    expect(await event('paid', id, { cents: 1000 })).toBe('paid');
    expect(await balance(user)).toBe(0);
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo' });
  });

  it('9: a dispute told of after it was won is old news, and a refund survives it', async () => {
    const { team, invoice } = await paidPlan();
    expect(await event('restored', invoice, { ago: 1 })).toBe('paid');
    expect(await event('disputed', invoice, { ago: 2 })).toBe('stale');
    expect(await tariffOf(team)).toMatchObject({ live: true });
    const other = await paidPlan();
    await event('refunded', other.invoice, { cents: 1500 });
    await event('disputed', other.invoice, { cents: 500, ago: 2 });
    await event('restored', other.invoice, { ago: 1 });
    expect(
      await harness.root(
        'select refunded_cents, kept_cents from private.billing_payments where invoice_id = $1',
        [other.invoice]
      )
    ).toEqual([{ refunded_cents: 1500, kept_cents: 500 }]);
  });

  it('10: money without an invoice is shown until a person has looked', async () => {
    const { invoice } = await paidPlan();
    const lost = uuid(990001);
    expect(await event('paid', lost, { cents: 900 })).toBe('unknown_invoice');
    const other = await paidPlan();
    expect(await event('paid', other.invoice, { payment: `pay-${invoice}`, cents: 2000 })).toBe(
      'payment_of_another_invoice'
    );
    const list = () =>
      asAdmin<Array<{ id: number; reason: string; externalId: string }>>(
        'public.admin_list_billing_orphans()'
      );
    const mine = (await list()).filter(row =>
      [`pay-${lost}`, `pay-${invoice}`].includes(row.externalId)
    );
    expect(mine.map(row => row.reason)).toEqual(['payment_of_another_invoice', 'unknown_invoice']);
    await asAdmin('public.admin_close_billing_orphan($1)', [mine[0]!.id]);
    expect((await list()).map(row => row.id)).not.toContain(mine[0]!.id);
  });

  it('11: «undo» gives the bought storage back', async () => {
    const { team } = await paidPlan('lead', 6900);
    await harness.root(
      `update public.space_tariffs set extra_storage_gb = 200 where team_id = $1`,
      [team]
    );
    const [row] = await harness.root<{ id: string }>(
      'select id from public.space_tariffs where team_id = $1',
      [team]
    );
    await asAdmin(`(select set_config('soty.tariff_mutation', 'on', false))`);
    try {
      await asAdmin('public.admin_end_space_tariff($1, true)', [row!.id]);
    } finally {
      await harness.root(`select set_config('soty.tariff_mutation', 'off', false)`);
    }
    const [ended] = await harness.root<{ id: string }>(
      `select id from public.space_tariff_events where tariff_id = $1 and kind = 'ended_now'`,
      [row!.id]
    );
    await asAdmin('public.admin_undo_space_tariff_event($1)', [ended!.id]);
    expect(await tariffOf(team)).toMatchObject({ live: true, extra_storage_gb: 200 });
  });

  it('12: a refund after the term was cut takes only its own days', async () => {
    const { user, team } = await paidPlan();
    const month = await monthDays();
    const again = await buy(user, { team, plan: 'solo', cents: 2000 });
    await event('paid', again.id, { cents: 2000 });
    await harness.root(
      `update public.space_tariffs set ends_on = ends_on - 20 where team_id = $1`,
      [team]
    );
    await event('refunded', again.id);
    expect((await tariffOf(team))!.days).toBe(month);
  });

  it('12: days of a code come back with the refund, and an old payment does not pay for them', async () => {
    const user = await person();
    const team = await space(user);
    await harness.root(
      `with t as (insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
                  select email, id, $2, 'solo', private.kyiv_today() + 200, 'trial', now(), now() from auth.users where id = $1
                  returning id)
       insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on)
       select id, $1, 1, private.kyiv_today() - 300 from t`,
      [user, team]
    );
    const up = await buy(user, { team, plan: 'lead', cents: 6900 });
    await event('paid', up.id, { cents: up.cents });
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'lead', days: await monthDays() });
    await event('refunded', up.id);
    expect(await tariffOf(team)).toMatchObject({ plan_code: 'solo', days: 200, live: true });
  });

  it('12: one of two payments is returned and the plan stays', async () => {
    const { team, invoice } = await paidPlan();
    await event('paid', invoice, { payment: `twice-${invoice}`, cents: 2000 });
    const [extra] = await harness.root<{ id: string }>(
      'select id from private.billing_payments where external_id = $1',
      [`twice-${invoice}`]
    );
    expect(await markRefunded(invoice, extra!.id)).toEqual({ outcome: 'paid' });
    expect(await invoiceRow(invoice)).toEqual({ status: 'paid', attention: null });
    expect(await tariffOf(team)).toMatchObject({ live: true });
  });

  it('12: a third space is not sold by an invoice left behind', async () => {
    const { user } = await paidPlan('solo', 2000, 'r2');
    const left = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    const next = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', next.id, { cents: 2000 });
    await harness.root(`select public.service_create_r2_space_v2($1, 'Two', $2)`, [
      user,
      `space-key-${user}`
    ]);
    expect(await event('paid', left.id, { cents: 2000 })).toBe('review');
    expect((await invoiceRow(left.id)).attention).toBe('SPACE_LIMIT');
  });

  it('12: cells bought before the space exists are given after it does', async () => {
    const user = await person();
    const plan = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', plan.id, { cents: 2000 });
    const cells = await buy(user, {
      team: null,
      kind: 'cells',
      cells: 500,
      period: null,
      cents: 500
    });
    await harness.root(`select public.service_create_r2_space_v2($1, 'First', $2)`, [
      user,
      `space-key-${user}`
    ]);
    expect(await event('paid', cells.id, { cents: 500 })).toBe('paid');
    expect(
      await count('private.ai_credit_bonuses where user_id = $1 and amount = 500', [user])
    ).toBe(1);
  });

  it('12: a pack on a plan without a price is refused', async () => {
    const { user, team } = await paidPlan('lead', 6900, 'r2');
    await harness.root(`update public.tariff_plans set price_month_usd = null where code = 'lead'`);
    try {
      expect(
        await create(user, {
          team,
          kind: 'adjust',
          buyers: 500,
          storage: 2000,
          period: null,
          cents: 100
        })
      ).toEqual({ ok: false, code: 'PLAN_UNAVAILABLE' });
    } finally {
      await harness.root(`update public.tariff_plans set price_month_usd = 30 where code = 'lead'`);
    }
  });

  // The second reading, 2026-12-23.
  const codePlan = async (user: string, team: string | null, days: number) =>
    harness.root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
       select email, id, $2, 'solo', private.kyiv_today() + $3::integer, 'trial', now(), now() from auth.users where id = $1`,
      [user, team, days]
    );

  it('a refund stops the plan when the earlier code cannot hold its people', async () => {
    const user = await person();
    const team = await space(user);
    await codePlan(user, team, 200);
    const up = await buy(user, { team, plan: 'lead', cents: 6900 });
    await event('paid', up.id, { cents: up.cents });
    await members(team, 2);
    await event('refunded', up.id);
    expect(await tariffOf(team)).toMatchObject({ live: false });
    expect(await invoiceRow(up.id)).toEqual({ status: 'refunded', attention: null });
  });

  it('a waiting plan is extended even when its space came before the money', async () => {
    const user = await person();
    const first = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', first.id, { cents: 2000 });
    const again = await buy(user, { team: null, plan: 'solo', cents: 2000 });
    await harness.root(`select public.service_create_r2_space_v2($1, 'Late', $2)`, [
      user,
      `space-key-${user}`
    ]);
    expect(await event('paid', again.id, { cents: 2000 })).toBe('paid');
    expect(await count('public.space_tariffs where owner_id = $1', [user])).toBe(1);
    const [row] = await harness.root<{ ok: boolean }>(
      `select team_id is not null and ends_on > private.kyiv_today() + 55 as ok
         from public.space_tariffs where owner_id = $1`,
      [user]
    );
    expect(row).toEqual({ ok: true });
  });

  it('a plan does not burn with its space while another waits, and each takes its own', async () => {
    const { user, team, invoice } = await paidPlan('solo', 2000, 'r2');
    const next = await buy(user, { team: null, plan: 'start', cents: 0 });
    await event('paid', next.id, { cents: next.cents });
    await harness.root(
      'update public.space_tariffs set ends_on = ends_on + 5 where owner_id = $1 and team_id is null',
      [user]
    );
    await harness.asUser(user, 'select * from public.delete_space($1)', [team]);
    const mine = () =>
      harness.root<{ plan: string; waits: boolean; live: boolean }>(
        `select plan_code as plan, team_id is null as waits, revoked_at is null as live
           from public.space_tariffs where owner_id = $1 order by ends_on`,
        [user]
      );
    expect(await mine()).toEqual([
      { plan: 'solo', waits: true, live: true },
      { plan: 'start', waits: true, live: true }
    ]);
    expect(await invoiceRow(invoice)).toEqual({ status: 'paid', attention: null });
    const make = (name: string) =>
      harness.root(`select public.service_create_r2_space_v2($1, $2, $3)`, [
        user,
        name,
        `space-key-${user}-${name}`
      ]);
    await make('Next');
    // The one that ends sooner goes first.
    expect((await mine()).map(row => row.waits)).toEqual([false, true]);
    await make('After');
    expect((await mine()).map(row => row.waits)).toEqual([false, false]);
    expect(await event('refunded', invoice)).toBe('refunded');
    expect((await mine()).map(row => row.live)).toEqual([false, true]);
  });

  it('two plans that never had a space do not wait together', async () => {
    const user = await person();
    const wait = () =>
      failure(
        harness.root(
          `insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on, source, claimed_at)
           select email, id, 'solo', private.kyiv_today() + 30, 'manual', now() from auth.users where id = $1`,
          [user]
        )
      );
    expect(await wait()).toBe('no error');
    expect(await wait()).toContain('space_tariffs_unbound_email_idx');
  });

  describe('a guest with a plan from an administrator or a code', () => {
    const guest = async () => {
      const user = await person();
      await harness.root('update private.guest_space_settings set enabled = true');
      const [made] = await harness.root<{ team: string }>(
        'select private.create_guest_space($1) as team',
        [user]
      );
      await harness.root('update private.guest_space_settings set enabled = false');
      return { user, team: made!.team };
    };
    const give = (user: string, team: string | null, source: string) =>
      harness.root(
        `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
         select email, id, $2, 'solo', private.kyiv_today() + 30, $3, now(), case when $2::uuid is not null then now() end
           from auth.users where id = $1`,
        [user, team, source]
      );
    const bytes = async (team: string) =>
      Number(
        (
          await harness.root<{ n: string }>('select private.space_capacity_bytes($1)::text as n', [
            team
          ])
        )[0]!.n
      );
    const solo = async () =>
      (
        await harness.root<{ n: number }>(
          `select storage_gb_per_seat * base_seats as n from public.tariff_plans where code = 'solo'`
        )
      )[0]!.n * 1e9;

    it.each(['manual', 'trial'])(
      'has the storage of the plan, then 300 MB again (%s)',
      async source => {
        const { user, team } = await guest();
        expect(await bytes(team)).toBe(300e6);
        await give(user, team, source);
        expect(await bytes(team)).toBe(await solo());
        await harness.root(
          'update public.space_tariffs set ends_on = private.kyiv_today() - 10 where team_id = $1',
          [team]
        );
        expect(await bytes(team)).toBe(300e6);
      }
    );

    it('a new space takes the plan of the deleted one', async () => {
      const { user, team } = await guest();
      await give(user, team, 'manual');
      await harness.asUser(user, 'select * from public.delete_space($1)', [team]);
      await harness.root(`select public.service_create_r2_space_v2($1, 'Again', $2)`, [
        user,
        `space-key-${user}`
      ]);
      const [again] = await harness.root<{ id: string; plan: string | null }>(
        `select tm.id, t.plan_code as plan from public.teams tm
           left join public.space_tariffs t on t.team_id = tm.id
          where tm.owner_id = $1 and tm.status = 'active'`,
        [user]
      );
      expect(again!.plan).toBe('solo');
      expect(await bytes(again!.id)).toBe(await solo());
    });

    it('a plan that waits opens its own space, and only while it is held', async () => {
      const { user } = await guest();
      await give(user, null, 'manual');
      await harness.root(`select public.service_create_r2_space_v2($1, 'Own', $2)`, [
        user,
        `space-key-${user}`
      ]);
      const own = async () =>
        (
          await harness.root<{ id: string; open: boolean }>(
            `select id, private.team_workspace_allowed(id) as open from public.teams
              where owner_id = $1 and name = 'Own'`,
            [user]
          )
        )[0]!;
      const { id, open } = await own();
      expect(open).toBe(true);
      expect(await bytes(id)).toBe(await solo());
      await harness.root('update public.space_tariffs set revoked_at = now() where team_id = $1', [
        id
      ]);
      expect((await own()).open).toBe(false);
    });

    it('a limit an administrator set still comes first', async () => {
      const { user, team } = await guest();
      await give(user, team, 'manual');
      await asAdmin('public.admin_set_storage_r2_pilot($1, 5000000000, 1)', [user]);
      expect(await bytes(team)).toBe(5e9);
    });
  });

  it('money after the plan ended starts the paused work of the space again', async () => {
    const { user, team } = await paidPlan('solo', 2000, 'r2');
    await harness.root(
      'update public.space_tariffs set ends_on = private.kyiv_today() - 10 where team_id = $1',
      [team]
    );
    await harness.root('select private.capture_workspace_pause($1)', [team]);
    const recoveries = () => count('private.workspace_recoveries where team_id = $1', [team]);
    expect(await recoveries()).toBe(0);
    const again = await buy(user, { team, plan: 'solo', cents: 2000 });
    expect(await event('paid', again.id, { cents: 2000 })).toBe('paid');
    expect(await recoveries()).toBe(1);
  });

  it('the days of a code are a code’s again after the refund', async () => {
    const user = await person();
    const team = await space(user);
    await codePlan(user, team, 100);
    const more = await buy(user, { team, plan: 'solo', cents: 2000 });
    const third = await buy(user, { team, plan: 'solo', cents: 2000 });
    await event('paid', more.id, { cents: 2000 });
    await event('paid', third.id, { cents: 2000 });
    const source = async () =>
      (
        await harness.root<{ source: string }>(
          'select source from public.space_tariffs where team_id = $1',
          [team]
        )
      )[0]!.source;
    await event('refunded', more.id);
    expect(await source()).toBe('paid');
    await event('refunded', third.id);
    expect(await source()).toBe('trial');
    expect(await tariffOf(team)).toMatchObject({ days: 100, live: true });
  });

  it('a pack kept through a won dispute still goes with a later refund', async () => {
    const { user, team } = await paidPlan('lead', 6900);
    const pack = await paidPack(user, team, 5, 0);
    const leave = await members(team, 4);
    await event('disputed', pack.id, { ago: 3 });
    expect((await invoiceRow(pack.id)).attention).toBe('REFUND_SEATS_IN_USE');
    expect(await event('restored', pack.id, { ago: 2 })).toBe('paid_after_refund');
    await asAdmin('public.admin_close_billing_attention($1)', [pack.id]);
    await leave();
    expect(await event('refunded', pack.id)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 0, live: true });
  });

  it('a space handed over does not take the place of a paid one', async () => {
    const user = await person();
    await space(user, 'r2');
    const limits = async () =>
      (
        await harness.root<{ made: number; handed: number }>(
          `select private.r2_space_limit($1) as made, private.r2_space_ordinary_limit($1) as handed`,
          [user]
        )
      )[0];
    await harness.root(
      `insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on, source, claimed_at)
       select email, id, 'solo', private.kyiv_today() + 30, 'paid', now() from auth.users where id = $1`,
      [user]
    );
    expect(await limits()).toEqual({ made: 2, handed: 1 });
    const [body] = await harness.root<{ d: string }>(
      `select pg_get_functiondef('public.transfer_ownership(uuid,uuid,text)'::regprocedure) as d`
    );
    expect(body!.d).toContain('r2_space_ordinary_limit(p_to_user)');
  });

  it('the friend’s share comes back with a won dispute', async () => {
    const user = await person();
    const friend = await person();
    await harness.root(
      `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'friend')`,
      [friend, user]
    );
    await harness.root('update public.referral_settings set accruals_enabled = true');
    const team = await space(friend);
    const { id } = await buy(friend, { team, plan: 'solo', cents: 2000 });
    await event('paid', id, { cents: 2000 });
    const share = async () =>
      (
        await harness.root<{ n: number }>(
          'select amount_usd::float8 as n from public.referral_accruals where referrer_id = $1',
          [user]
        )
      )[0]!.n;
    const whole = await share();
    await event('disputed', id, { cents: 1000, ago: 2 });
    expect(await share()).toBeCloseTo(whole / 2, 2);
    await event('restored', id, { ago: 1 });
    expect(await share()).toBe(whole);
  });
});

describe('the terms change', () => {
  const quote = async (user: string, team: string | null, plan: string, more: object = {}) => {
    const c = { buyers: null, helpers: null, storage: null, period: 'month', ...more };
    return parseBillingQuote(
      (
        await harness.asUser<{ r: unknown }>(
          user,
          `select public.billing_quote($1, 'plan', $2, $3, $4, $5, $6) as r`,
          [team, plan, c.buyers, c.helpers, c.storage, c.period]
        )
      )[0]!.r
    );
  };
  it('takes no money for a purchase that is not the one on the screen any more', async () => {
    const user = await person();
    const team = await space(user);
    await pay(user, { team, plan: 'solo' });
    // One tab shows a renewal; the other one buys a dearer plan meanwhile.
    const renewal = await quote(user, team, 'solo');
    if (!renewal.ok) throw new Error(renewal.code);
    await pay(user, { team, plan: 'lead' });
    const now = await quote(user, team, 'solo');
    if (!now.ok) throw new Error(now.code);
    expect(now.seen).not.toBe(renewal.seen);
    // The sum may be the same one: it is another purchase all the same.
    const press = { team, plan: 'solo', cents: now.amountCents };
    expect(await create(user, { ...press, seen: renewal.seen })).toMatchObject({
      ok: false,
      code: 'PRICE_CHANGED'
    });
    expect(await create(user, { ...press, seen: now.seen, due: now.amountCents })).toMatchObject({
      ok: true
    });
  });
  const pay = async (user: string, choice: Omit<Choice, 'cents'>) => {
    const { amountCents } = await create(user, { ...choice, cents: -1 });
    const made = await create(user, { ...choice, cents: amountCents! });
    expect(made.ok, JSON.stringify(made)).toBe(true);
    if (amountCents! > 0)
      expect(await event('paid', made.invoice!.id, { cents: amountCents! })).toBe('paid');
    return { id: made.invoice!.id, cents: amountCents! };
  };
  /** The same plan `days` later: every day written down moves back. */
  const pass = (team: string, days: number) =>
    harness.root(
      `with t as (update public.space_tariffs set ends_on = ends_on - $2::integer where team_id = $1 returning id),
            c as (update private.billing_credits as c
                     set period_from = c.period_from - $2::integer, period_to = c.period_to - $2::integer
                    from private.billing_invoices as i, t where c.to_invoice = i.id and i.tariff_id = t.id),
            s as (update private.billing_scheduled as s set current_ends_on = s.current_ends_on - $2::integer
                    from t where s.tariff_id = t.id)
       update private.billing_invoices as i
          set period_from = i.period_from - $2::integer, period_to = i.period_to - $2::integer,
              created_at = i.created_at - make_interval(days => $2::integer),
              basis = case when i.basis like '%|%' then regexp_replace(i.basis, '[^|]*$', '')
                || (split_part(i.basis, '|', 5)::date - $2::integer)::text else i.basis end,
              next_before = regexp_replace(i.next_before, '[^|]*$', '')
                || (split_part(i.next_before, '|', 5)::date - $2::integer)::text
         from t where i.tariff_id = t.id`,
      [team, days]
    );
  const plan = async (team: string) =>
    (
      await harness.root(
        `select t.plan_code as plan, t.extra_seats as extra, t.helper_seats as helpers,
                t.extra_storage_gb as gb, t.ends_on - private.kyiv_today() as days, t.revoked_at is null as live,
                (select s.plan_code || ' in ' || (s.current_ends_on - private.kyiv_today())
                   from private.billing_scheduled as s where s.tariff_id = t.id) as next
           from public.space_tariffs as t where t.team_id = $1`,
        [team]
      )
    )[0];
  const base = { extra: 0, helpers: 0, gb: 0, live: true, next: null };
  const switchNow = async () =>
    (await harness.root<{ n: number }>('select private.billing_switch() as n'))[0]!.n;

  it('a dearer plan starts today and costs less by the days that are left', async () => {
    const { user, team } = await paidPlan();
    const month = await monthDays();
    await pass(team, 10);
    const credit = Math.floor((2000 * (month - 10)) / month);
    expect(await quote(user, team, 'lead')).toMatchObject({
      ok: true,
      starts: 'now',
      priceCents: 6900,
      creditCents: credit,
      creditDays: month - 10,
      amountCents: 6900 - credit,
      lostDays: 0
    });
    expect((await pay(user, { team, plan: 'lead' })).cents).toBe(6900 - credit);
    expect(await plan(team)).toEqual({ ...base, plan: 'lead', days: month });
  });

  it('more left than the price: nothing to pay, and the rest is more days', async () => {
    const user = await person();
    const team = await space(user);
    await pay(user, { team, plan: 'solo', period: 'year' });
    const month = await monthDays();
    const { cents, id } = await pay(user, { team, plan: 'lead' });
    expect(cents).toBe(0);
    expect(await invoiceRow(id)).toEqual({ status: 'paid', attention: null });
    expect(await plan(team)).toEqual({
      ...base,
      plan: 'lead',
      days: Math.floor((month * 20000) / 6900)
    });
    // No money came for it, so nobody earns a share of it twice.
    expect(await count('public.tariff_payments where payer_id = $1', [user])).toBe(1);
  });

  it('a cheaper plan waits for the last day, then takes its place once', async () => {
    const { user, team } = await paidPlan('lead', 6900);
    const month = await monthDays();
    expect(await quote(user, team, 'solo')).toMatchObject({
      starts: 'later',
      creditCents: 0,
      amountCents: 2000
    });
    await pay(user, { team, plan: 'solo' });
    const total = ((await plan(team)) as { days: number }).days;
    expect(await plan(team)).toEqual({
      ...base,
      plan: 'lead',
      days: total,
      next: `solo in ${month}`
    });
    const seats = () =>
      harness.root<{ n: number }>('select private.team_seat_limit($1) as n', [team]);
    expect(await seats()).toEqual([{ n: 1 }]);
    const [{ r: seen }] = (await harness.asUser<{ r: unknown }>(
      user,
      'select public.billing_overview() as r'
    )) as [{ r: unknown }];
    const overview = parseBillingOverview(seen);
    expect(overview.enabled && overview.spaces[0]!.subscription).toMatchObject({
      planCode: 'lead',
      daysLeft: month,
      next: { planCode: 'solo', buyers: 1 }
    });
    // Nothing is added to terms that end soon, and there is one change at a time.
    expect(await create(user, { team, kind: 'adjust', storage: 10, cents: 1 })).toMatchObject({
      code: 'CHANGE_SCHEDULED'
    });
    expect(await create(user, { team, plan: 'start', cents: 1 })).toMatchObject({
      code: 'CHANGE_SCHEDULED'
    });
    expect(await switchNow()).toBe(0);
    await pass(team, month);
    expect(await switchNow()).toBe(0);
    await pass(team, 1);
    expect(await switchNow()).toBe(1);
    expect(await switchNow()).toBe(0);
    expect(await plan(team)).toEqual({ ...base, plan: 'solo', days: total - month - 1 });
  });

  it('a cheaper plan is not sold while its seats are taken', async () => {
    const { user, team } = await paidPlan('lead', 6900);
    await harness.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer')`,
      [team, await person()]
    );
    expect(await create(user, { team, plan: 'solo', cents: 2000 })).toMatchObject({
      code: 'SEATS_IN_USE'
    });
  });

  it('a dearer plan takes over both, and its refund brings both back', async () => {
    const { user, team } = await paidPlan('lead', 6900);
    await pay(user, { team, plan: 'solo' });
    const before = await plan(team);
    const up = await pay(user, { team, plan: 'lead', buyers: 10 });
    expect(up.cents).toBe(21800 - 6900 - 2000);
    expect(await plan(team)).toEqual({ ...base, plan: 'lead', extra: 8, days: await monthDays() });
    expect(await event('refunded', up.id)).toBe('refunded');
    expect(await plan(team)).toEqual(before);
  });

  it('the refund of the dearer plan returns the earlier one with its days', async () => {
    const { user, team, invoice } = await paidPlan();
    const month = await monthDays();
    await pass(team, 10);
    const up = await pay(user, { team, plan: 'lead' });
    expect(await event('refunded', up.id)).toBe('refunded');
    expect(await plan(team)).toEqual({ ...base, plan: 'solo', days: month - 10 });
    // And the money behind those days can still go back too.
    expect(await event('refunded', invoice)).toBe('refunded');
    expect(await plan(team)).toMatchObject({ live: false });
  });

  it('the refund of the earlier plan takes its days out of the dearer one', async () => {
    const { user, team, invoice } = await paidPlan();
    const month = await monthDays();
    await pass(team, 10);
    const credit = Math.floor((2000 * (month - 10)) / month);
    const up = await pay(user, { team, plan: 'lead' });
    expect(await event('refunded', invoice)).toBe('refunded');
    const left = Math.floor((month * (6900 - credit)) / 6900);
    expect(await plan(team)).toEqual({ ...base, plan: 'lead', days: left });
    expect(await event('refunded', up.id)).toBe('refunded');
    expect(await plan(team)).toMatchObject({ live: false });
  });

  it('the refund of a plan bought ahead leaves the one that runs', async () => {
    const { user, team } = await paidPlan('lead', 6900);
    const next = await pay(user, { team, plan: 'solo' });
    expect(await event('refunded', next.id)).toBe('refunded');
    expect(await plan(team)).toEqual({ ...base, plan: 'lead', days: await monthDays() });
  });

  it('the refund of the plan that runs moves the one bought ahead to today', async () => {
    const { user, team, invoice } = await paidPlan('lead', 6900);
    await pay(user, { team, plan: 'solo' });
    const total = ((await plan(team)) as { days: number }).days;
    expect(await event('refunded', invoice)).toBe('refunded');
    const after = (await plan(team)) as { plan: string; days: number };
    expect(after.days).toBe(total - (await monthDays()));
    await pass(team, 1);
    await switchNow();
    expect(await plan(team)).toMatchObject({ plan: 'solo', live: true, next: null });
  });

  it('days of a code are not money, and the quote says how many go', async () => {
    const user = await person();
    const team = await space(user);
    await harness.root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
       select email, id, $2, 'solo', private.kyiv_today() + 40, 'trial', now(), now() from auth.users where id = $1`,
      [user, team]
    );
    expect(await quote(user, team, 'lead')).toMatchObject({
      creditCents: 0,
      amountCents: 6900,
      lostDays: 40
    });
  });

  describe('a plan an administrator gave for money', () => {
    let admin = '';
    const asAdmin = async <T>(sql: string, params: unknown[]) => {
      if (!admin) {
        admin = await person();
        await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
      }
      return (
        await harness.asUser<{ r: T }>(
          admin,
          `select set_config('soty.tariff_mutation', 'on', true), ${sql} as r`,
          params
        )
      )[0]!.r;
    };
    const record = (tariff: string, dollars: number) =>
      asAdmin('public.admin_record_tariff_payment($1, $2, private.kyiv_today())', [
        tariff,
        dollars
      ]);
    /** The window of a grant: the days first, the money right after. */
    const given = async (code: string, months: number, dollars: number) => {
      const made = await granted(code, months);
      await record(made.id, dollars);
      return made;
    };
    const granted = async (code: string, months: number) => {
      const user = await person();
      const team = await space(user);
      const { id } = await asAdmin<{ id: string }>(
        `public.admin_grant_space_tariff((select email from auth.users where id = $1), $3,
           (private.kyiv_today() + make_interval(months => $4))::date, 0, $2)`,
        [user, team, code, months]
      );
      return { user, team, id, days: await monthDays(months) };
    };
    /** The same hour `$2` days before, by the clock of Kyiv: also when the clocks changed meanwhile. */
    const earlier = (at: string) =>
      `(${at} at time zone 'Europe/Kyiv' - make_interval(days => $2::integer)) at time zone 'Europe/Kyiv'`;
    /** `pass`, for the days the journal keeps too. */
    const passGiven = async (team: string, days: number) => {
      await pass(team, days);
      await harness.root(
        `update public.space_tariff_events
            set created_at = ${earlier('created_at')},
                before = case when before is not null then jsonb_set(before, '{endsOn}',
                  to_jsonb(((before ->> 'endsOn')::date - $2::integer)::text)) end,
                after = jsonb_set(after, '{endsOn}', to_jsonb(((after ->> 'endsOn')::date - $2::integer)::text))
          where team_id = $1`,
        [team, days]
      );
      await harness.root(
        `update public.tariff_payments as p
            set paid_on = p.paid_on - $2::integer, created_at = ${earlier('p.created_at')},
                covers_from = p.covers_from - $2::integer, covers_until = p.covers_until - $2::integer
           from public.space_tariffs as t where t.id = p.tariff_id and t.team_id = $1`,
        [team, days]
      );
    };
    const lastDay = async (team: string, days = 0) =>
      (
        await harness.root<{ d: string }>(
          'select (ends_on + $2::integer)::text as d from public.space_tariffs where team_id = $1',
          [team, days]
        )
      )[0]!.d;
    /** `months` from that day, as the two dates of the window. */
    const recordFor = (tariff: string, dollars: number, from: string, months: number) =>
      asAdmin(
        `public.admin_record_tariff_payment($1, $2, private.kyiv_today(), null, $3::date,
           ($3::date + make_interval(months => $4))::date)`,
        [tariff, dollars, from, months]
      );
    /** The window of an edit: the terms first, the money right after. */
    const edit = (tariff: string, code: string, days: number) =>
      asAdmin(
        `public.admin_update_space_tariff($1, $2, private.kyiv_today() + $3::integer, 0, null, null)`,
        [tariff, code, days]
      );
    const extend = (tariff: string, months: number) =>
      asAdmin<{ eventId: string }>('public.admin_extend_space_tariff($1, $2)', [tariff, months]);

    it.each([
      ['three months', 3, 60],
      ['three months with a discount', 3, 45],
      ['a year for ten months', 12, 200],
      ['a year with a discount', 12, 90],
      ['a month and a month as a gift', 2, 20]
    ])('%s: up, no paid day is lost', async (_name, months, dollars) => {
      const { user, team, days } = await given('solo', months, dollars);
      const credit = Math.min(dollars * 100, 6900);
      expect(await quote(user, team, 'lead')).toMatchObject({
        starts: 'now',
        creditCents: credit,
        creditDays: days,
        amountCents: 6900 - credit,
        lostDays: 0
      });
    });

    it('up in the middle of the term counts the days that are left, and the refund brings them back', async () => {
      const { user, team, days } = await given('solo', 3, 45);
      await passGiven(team, 31);
      const credit = Math.floor((4500 * (days - 31)) / days);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: credit,
        creditDays: days - 31,
        lostDays: 0
      });
      const up = await pay(user, { team, plan: 'lead' });
      expect(up.cents).toBe(6900 - credit);
      expect(await plan(team)).toEqual({ ...base, plan: 'lead', days: await monthDays() });
      expect(await event('refunded', up.id)).toBe('refunded');
      expect(await plan(team)).toEqual({ ...base, plan: 'solo', days: days - 31 });
    });

    it('down: every paid day of the dearer plan runs first', async () => {
      const { user, team, days } = await given('lead', 3, 150);
      expect(await quote(user, team, 'solo')).toMatchObject({
        starts: 'later',
        creditCents: 0,
        amountCents: 2000,
        lostDays: 0
      });
      await pay(user, { team, plan: 'solo' });
      expect(await plan(team)).toMatchObject({ plan: 'lead', live: true, next: `solo in ${days}` });
    });

    it('an extension has its own term, days of a code between them are not paid for', async () => {
      const { user, team, id, days } = await given('solo', 1, 20);
      await harness.root(`update public.space_tariffs set ends_on = ends_on + 10 where id = $1`, [
        id
      ]);
      await asAdmin('public.admin_extend_space_tariff($1, 3)', [id]);
      await record(id, 45);
      const total = ((await plan(team)) as { days: number }).days;
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 6500,
        creditDays: total - 10,
        lostDays: 10
      });
      expect(total).toBeGreaterThan(days + 10);
    });

    it('a free year cut to the month that was paid for: the money is for that month', async () => {
      const { user, team, id } = await granted('start', 12);
      await edit(id, 'solo', 30);
      await record(id, 20);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 2000,
        creditDays: 30,
        lostDays: 0
      });
      await passGiven(team, 15);
      expect(await quote(user, team, 'lead')).toMatchObject({ creditCents: 1000, creditDays: 15 });
    });

    it('a last day typed wrong and put right does not spread a month over a year', async () => {
      const { user, team, id } = await granted('solo', 12);
      await record(id, 20);
      await edit(id, 'solo', 31);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 2000,
        creditDays: 31,
        lostDays: 0
      });
    });

    it('a year that was cut to a month is not worth a year', async () => {
      const { user, team, id } = await given('solo', 12, 200);
      await edit(id, 'solo', 31);
      const now = await quote(user, team, 'lead');
      if (!now.ok) throw new Error(now.code);
      expect(now.creditCents).toBeGreaterThan(1500);
      expect(now.creditCents).toBeLessThan(1800);
    });

    it('the sum first, «+1 month» right after: the money is for the month that was added', async () => {
      const { user, team, id, days } = await given('solo', 1, 20);
      await passGiven(team, days - 2);
      await edit(id, 'solo', 2);
      await record(id, 20);
      await extend(id, 1);
      const total = ((await plan(team)) as { days: number }).days;
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 2000 + Math.floor((2000 * 2) / days),
        creditDays: total,
        lostDays: 0
      });
    });

    it('an extension undone and made again keeps the payment that was recorded for it', async () => {
      const { user, team, id, days } = await given('solo', 1, 20);
      const { eventId } = await extend(id, 3);
      await record(id, 45);
      await asAdmin('public.admin_undo_space_tariff_event($1)', [eventId]);
      expect(await quote(user, team, 'lead')).toMatchObject({ creditDays: days, lostDays: 0 });
      await extend(id, 3);
      const total = ((await plan(team)) as { days: number }).days;
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 6500,
        creditDays: total,
        lostDays: 0
      });
    });

    it('the sum, then «+1 month», after a month given free: the money is not spent on the free days', async () => {
      const { user, team, id, days } = await granted('solo', 1);
      await passGiven(team, days - 2);
      await record(id, 20);
      await extend(id, 1);
      expect(await quote(user, team, 'lead')).toMatchObject({ creditCents: 2000, lostDays: 2 });
      await passGiven(team, 2);
      expect(await quote(user, team, 'lead')).toMatchObject({ creditCents: 2000, lostDays: 0 });
    });

    it.each([
      ['the sum and then «+1 month» twice', true],
      ['«+1 month» twice and then the sum', false]
    ])('%s: one sum stands for both months', async (_name, before) => {
      const { user, team, id, days } = await given('solo', 1, 20);
      await passGiven(team, days - 3);
      if (before) await record(id, 40);
      await extend(id, 1);
      await extend(id, 1);
      if (!before) await record(id, 40);
      expect(await quote(user, team, 'lead')).toMatchObject({ lostDays: 0 });
      const total = ((await plan(team)) as { days: number }).days;
      await passGiven(team, 35);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: Math.floor((4000 * (total - 35)) / (total - 3)),
        lostDays: 0
      });
    });

    it('money that came later for days given free is whole on the day it came', async () => {
      const { user, team, id, days } = await granted('solo', 3);
      await passGiven(team, 40);
      await record(id, 45);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 4500,
        creditDays: days - 40,
        lostDays: 0
      });
    });

    it('money for a dearer plan on the same last day stands beside the money before it', async () => {
      const { user, team, id, days } = await given('solo', 1, 20);
      await passGiven(team, 10);
      await edit(id, 'lead', days - 10);
      await record(id, 40);
      expect(await quote(user, team, 'lead', { buyers: 9 })).toMatchObject({
        creditCents: 4000 + Math.floor((2000 * (days - 10)) / days),
        creditDays: days - 10,
        lostDays: 0
      });
    });

    it('a second payment for the same term adds its money and no days', async () => {
      const { user, team, id, days } = await given('solo', 3, 45);
      await record(id, 15);
      expect(await quote(user, team, 'lead')).toMatchObject({
        creditCents: 6000,
        creditDays: days,
        lostDays: 0
      });
    });

    // Every buyer here has a price above the credit: a year of the dearer plan.
    describe('and the days of the payment were told', () => {
      const year = { period: 'year' };
      const shareLeft = (cents: number, days: number, gone: number) =>
        Math.floor((cents * (days - gone)) / days);
      const code = (tariff: string, days: number) =>
        harness.root(
          `with t as (update public.space_tariffs set ends_on = ends_on + $2::integer where id = $1 returning *)
           insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
           select id, team_id, owner_id, 'extended', jsonb_build_object('endsOn', (ends_on - $2::integer)::text),
                  jsonb_build_object('endsOn', ends_on::text, 'promo', 'WEEK') from t`,
          [tariff, days]
        );

      it('a second year paid twenty days before the plan is extended is whole', async () => {
        const { user, team, id, days } = await given('solo', 12, 200);
        await passGiven(team, 60);
        await recordFor(id, 200.01, await lastDay(team), 12);
        await passGiven(team, 20);
        await extend(id, 12);
        const total = ((await plan(team)) as { days: number }).days;
        const credit = shareLeft(20000, days, 80) + 20001;
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          starts: 'now',
          creditCents: credit,
          creditDays: total,
          lostDays: 0
        });
        // What is taken over is what was shown, and a refund puts it back.
        const up = await pay(user, { team, plan: 'lead', period: 'year' });
        expect(up.cents).toBe(69000 - credit);
        expect(await event('refunded', up.id)).toBe('refunded');
        expect(await quote(user, team, 'lead', year)).toMatchObject({ creditCents: credit });
      });

      it('money for days nobody has given yet does not go by', async () => {
        const { user, team, id, days } = await given('solo', 3, 45);
        await recordFor(id, 20, await lastDay(team), 1);
        for (const gone of [0, 40, 41]) {
          if (gone) await passGiven(team, gone === 40 ? 40 : 1);
          expect(await quote(user, team, 'lead', year)).toMatchObject({
            creditCents: shareLeft(4500, days, gone) + 2000,
            creditDays: days - gone,
            lostDays: 0
          });
        }
      });

      it('days of a code after the money leave it whole', async () => {
        const { user, team, id, days } = await given('solo', 1, 20);
        await recordFor(id, 20.5, await lastDay(team), 1);
        await passGiven(team, 5);
        await code(id, 7);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(2000, days, 5) + 2050,
          lostDays: 7
        });
      });

      it('days an administrator gave and took away are gone, as before', async () => {
        const { user, team, id, days } = await given('solo', 12, 200);
        const had = await lastDay(team);
        await extend(id, 12);
        await recordFor(id, 200.01, had, 12);
        await passGiven(team, 10);
        await edit(id, 'solo', 100);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(20000, days, days - 100),
          creditDays: 100
        });
      });

      it('days taken away come back with the edit that puts them back, not with an extension', async () => {
        const { user, team, id, days } = await given('solo', 3, 60);
        await edit(id, 'solo', 10);
        await edit(id, 'solo', days);
        const whole = { creditCents: 6000, creditDays: days };
        expect(await quote(user, team, 'lead', year)).toMatchObject(whole);

        const byDays = async () =>
          (
            await harness.root<{ cents: number }>(
              'select cents from private.tariff_payment_left($1)',
              [id]
            )
          )[0]!.cents;
        expect(await byDays()).toBe(6000);
        await edit(id, 'solo', 10);
        await extend(id, 3);
        expect(await byDays()).toBe(shareLeft(6000, days, days - 10));
      });

      it('an advance is used up by the days that follow it, also after a cut left a gap', async () => {
        const { user, team, id } = await given('solo', 12, 200);
        await edit(id, 'solo', 30);
        await passGiven(team, 28);
        // The window offers the month after the year that was cut.
        await record(id, 20);
        await extend(id, 1);
        const left = ((await plan(team)) as { days: number }).days;
        await passGiven(team, left - 1);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeLessThan(200);
      });

      it('an extension by an edit that approves a Google account uses the advance up too', async () => {
        const { user, team, id, days } = await given('solo', 1, 20);
        await recordFor(id, 200.01, await lastDay(team), 12);
        await edit(id, 'solo', days + 365);
        await harness.root('alter table public.space_tariff_events disable trigger user');
        await harness.root(
          `update public.space_tariff_events set before = null where tariff_id = $1 and kind = 'updated'`,
          [id]
        );
        await harness.root('alter table public.space_tariff_events enable trigger user');
        await passGiven(team, days + 265);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThan(5400);
        expect(now.creditCents).toBeLessThan(5500);
      });

      it('days of a code between the money and the extension are not the ones paid for', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await recordFor(id, 20.5, await lastDay(team), 1);
        await code(id, 30);
        await extend(id, 1);
        const left = ((await plan(team)) as { days: number }).days;
        const month = left - (await monthDays(1)) - 30;
        await passGiven(team, left - month);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: 2050,
          creditDays: month,
          lostDays: 0
        });
      });

      it('a year in two sums, each for its half, is one year', async () => {
        const { user, team, id, days } = await granted('solo', 12);
        const half = await monthDays(6);
        await recordFor(id, 100, await lastDay(team, -days), 6);
        await recordFor(id, 100.01, await lastDay(team, half - days), 6);
        await passGiven(team, half);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThanOrEqual(10001);
        expect(now.creditCents).toBeLessThan(10200);
      });

      it('a year paid ahead is whole although the window offers one month', async () => {
        const { user, team, id, days } = await given('solo', 12, 200);
        await passGiven(team, days - 20);
        await record(id, 200.01);
        const credit = shareLeft(20000, days, days - 20) + 20001;
        expect(await quote(user, team, 'lead', year)).toMatchObject({ creditCents: credit });
        await extend(id, 12);
        const total = ((await plan(team)) as { days: number }).days;
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: credit,
          creditDays: total,
          lostDays: 0
        });
        // It goes by a day at a time, over the whole year.
        await passGiven(team, 120);
        const second = total - 20;
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(20001, second, 100),
          creditDays: second - 100
        });
      });

      it.each([
        ['a third', 29.99],
        ['a half', 30],
        ['twice', 40],
        ['more than twice', 45]
      ])('a month ahead for more than its price, %s, is whole', async (_name, dollars) => {
        const { user, team, id, days } = await given('solo', 1, 20);
        await passGiven(team, 5);
        await recordFor(id, dollars, await lastDay(team), 1);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(2000, days, 5) + Math.round(dollars * 100)
        });
      });

      it('two sums ahead, one for a year: the year waits after the month of the other', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await record(id, 200.01);
        await record(id, 20.02);
        const months = [];
        for (let i = 0; i < 13; i += 1) {
          await extend(id, 1);
          months.push(((await plan(team)) as { days: number }).days);
        }
        // The last month but one: two of the year's own days are left for each month given.
        await passGiven(team, months.at(-2)!);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThan(1500);
        expect(now.creditCents).toBeLessThan(1800);
      });

      it('a sum for more days than the last press pays the ones before it first', async () => {
        // Extended twice, paid once: the window offers the second month.
        const twice = await given('solo', 1, 20);
        await extend(twice.id, 1);
        await extend(twice.id, 1);
        await record(twice.id, 40);
        const left = ((await plan(twice.team)) as { days: number }).days;
        await passGiven(twice.team, left - 20);
        const month = await quote(twice.user, twice.team, 'lead', year);
        if (!month.ok) throw new Error(month.code);
        expect(month.creditCents).toBeLessThan(2000);

        // A year in two halves: the window offers the second one as a month ahead.
        const halves = await given('solo', 12, 100);
        await record(halves.id, 100.01);
        await passGiven(halves.team, halves.days - 183);
        const half = await quote(halves.user, halves.team, 'lead', year);
        if (!half.ok) throw new Error(half.code);
        expect(half.creditCents).toBeLessThan(10200);
      });

      it('days given back to nobody and money paid before do not make a sum ahead smaller', async () => {
        const { user, team, id } = await given('solo', 12, 200);
        await edit(id, 'solo', 30);
        await record(id, 200.01);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThanOrEqual(20001);
      });

      it('a year paid ahead goes by its own days when the plan is extended by one month', async () => {
        const { user, team, id, days } = await given('solo', 1, 20);
        await record(id, 200.01);
        await extend(id, 1);
        await passGiven(team, days + 10);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        // Ten days of twelve months.
        expect(now.creditCents).toBeGreaterThanOrEqual(shareLeft(20001, 365, 11));
        expect(now.creditCents).toBeLessThanOrEqual(shareLeft(20001, 366, 9));
      });

      it('money for more than the days just given: those days first, the rest waits', async () => {
        const { user, team, id } = await granted('solo', 1);
        await record(id, 200.01);
        await passGiven(team, 10);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThanOrEqual(shareLeft(20001, 365, 11));
        expect(now.creditCents).toBeLessThanOrEqual(shareLeft(20001, 366, 9));
      });

      it('a plan that was cut is no debt for the money that comes after', async () => {
        const { user, team, id } = await granted('solo', 12);
        await edit(id, 'solo', 30);
        await record(id, 200.01);
        await passGiven(team, 10);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeGreaterThanOrEqual(shareLeft(20001, 365, 11));
        expect(now.creditCents).toBeLessThanOrEqual(shareLeft(20001, 366, 9));
      });

      it('the days of a big sum that nobody named wait behind the days another sum named', async () => {
        const { user, team, id, days } = await given('solo', 1, 20);
        const from = await lastDay(team);
        await recordFor(id, 200.01, from, 1);
        const next = (
          await harness.root<{ d: string }>(
            "select ($1::date + interval '1 month')::date::text as d",
            [from]
          )
        )[0]!.d;
        await recordFor(id, 20.02, next, 1);
        await extend(id, 1);
        await extend(id, 1);
        const given3 = ((await plan(team)) as { days: number }).days;
        await passGiven(team, given3 - 1);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        // Of the year, only the first of the two months is gone.
        expect(given3).toBeGreaterThan(days);
        expect(now.creditCents).toBeGreaterThanOrEqual(shareLeft(20001, 365, 31));
      });

      it('a price above the list keeps nothing back when its days are over', async () => {
        const monthly = await given('solo', 1, 60);
        for (let i = 0; i < 3; i += 1) {
          await extend(monthly.id, 1);
          await record(monthly.id, 60 + (i + 1) / 100);
        }
        await passGiven(monthly.team, ((await plan(monthly.team)) as { days: number }).days);
        expect(await quote(monthly.user, monthly.team, 'lead', year)).toMatchObject({
          creditCents: 0
        });

        // The same money written down before the plan is extended.
        const ahead = await given('solo', 1, 60);
        for (let i = 0; i < 3; i += 1) {
          await record(ahead.id, 60 + (i + 1) / 100);
          expect(await quote(ahead.user, ahead.team, 'lead', year)).toMatchObject({
            creditCents: 6000 * (i + 2) + ((i + 1) * (i + 2)) / 2
          });
          await extend(ahead.id, 1);
        }
        await passGiven(ahead.team, ((await plan(ahead.team)) as { days: number }).days);
        expect(await quote(ahead.user, ahead.team, 'lead', year)).toMatchObject({
          creditCents: 0
        });

        const dear = await given('solo', 12, 400);
        await passGiven(dear.team, dear.days - 10);
        expect(await quote(dear.user, dear.team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(40000, dear.days, dear.days - 10)
        });
      });

      it('months ahead told by hand take the whole sum, whatever was given before', async () => {
        const { user, team, id, days } = await granted('solo', 12);
        await passGiven(team, days - 15);
        await recordFor(id, 400, await lastDay(team), 12);
        await passGiven(team, 14);
        await extend(id, 12);
        await passGiven(team, 1);
        const left = ((await plan(team)) as { days: number }).days;
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: 40000,
          creditDays: left
        });
      });

      it('money of days that were taken away does not pay for what is given later', async () => {
        const cut = await given('solo', 12, 200);
        await edit(cut.id, 'solo', 30);
        for (let i = 0; i < 6; i += 1) await extend(cut.id, 1);
        await record(cut.id, 200.01);
        await passGiven(cut.team, ((await plan(cut.team)) as { days: number }).days);
        const now = await quote(cut.user, cut.team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        // Six months of the year are used, four are left at the price of a month.
        expect(now.creditCents).toBeLessThanOrEqual(8001);
      });

      it('a last day cut by mistake and put back is no debt', async () => {
        const { user, team, id, days } = await given('solo', 12, 200);
        await edit(id, 'solo', 30);
        await edit(id, 'solo', days);
        await passGiven(team, days - 15);
        await record(id, 200.01);
        await passGiven(team, 14);
        await extend(id, 12);
        await passGiven(team, 1);
        expect(await quote(user, team, 'lead', year)).toMatchObject({ creditCents: 20001 });
      });

      it.each([
        ['to thirty days', () => 30],
        ['by one month', (days: number) => days - 31]
      ])(
        'a last day cut %s and put later than it was: only the days after it are owed',
        async (_name, cut) => {
          const { user, team, id, days } = await given('solo', 12, 200);
          await edit(id, 'solo', cut(days));
          await edit(id, 'solo', days + 61);
          await passGiven(team, days + 61 - 15);
          await record(id, 200.01);
          await passGiven(team, 14);
          await extend(id, 12);
          await passGiven(team, 1);
          const now = await quote(user, team, 'lead', year);
          if (!now.ok) throw new Error(now.code);
          // The two months nobody paid for come out of the sum.
          expect(now.creditCents).toBeGreaterThan(15000);
          expect(now.creditCents).toBeLessThanOrEqual(16001);
        }
      );

      const unusedOf = async (tariff: string) =>
        (
          await harness.root<{ cents: number }>(
            'select coalesce(sum(cents), 0)::integer as cents from private.billing_unused($1)',
            [tariff]
          )
        )[0]!.cents;
      /** The plan runs out, whatever was given. */
      const runOut = async (team: string) =>
        passGiven(team, ((await plan(team)) as { days: number }).days);

      // What a big sum pays before anything of it waits tells how much the plan is thought to owe.
      it.each<[string, boolean, number, (id: string, days: number) => Promise<unknown>, number]>([
        [
          'cut, and put back as a dearer plan',
          true,
          1000,
          async (id, days) => {
            await edit(id, 'solo', 30);
            await edit(id, 'lead', days);
          },
          17117
        ],
        [
          'cut, ended, and put back',
          true,
          440,
          async (id, days) => {
            await edit(id, 'solo', 30);
            await asAdmin('public.admin_end_space_tariff($1, false)', [id]);
            await edit(id, 'solo', days);
          },
          22253
        ],
        [
          'cut twice, and put back',
          true,
          440,
          async (id, days) => {
            await edit(id, 'solo', 200);
            await edit(id, 'solo', 30);
            await edit(id, 'solo', days);
          },
          42277
        ],
        [
          'cut, extended, and put back',
          true,
          440,
          async (id, days) => {
            await edit(id, 'solo', 30);
            await extend(id, 1);
            await edit(id, 'solo', days);
          },
          20273
        ],
        [
          'not paid for, cut, and put back in two steps',
          false,
          440,
          async (id, days) => {
            await edit(id, 'solo', 30);
            await edit(id, 'solo', 200);
            await edit(id, 'solo', days);
          },
          22253
        ]
      ])('a year %s: what is owed for it', async (_name, paid, dollars, change, cents) => {
        const { team, id, days } = await granted('solo', 12);
        if (paid) await record(id, 200);
        await change(id, days);
        await extend(id, 1);
        await record(id, dollars);
        await runOut(team);
        expect(Math.abs((await unusedOf(id)) - cents)).toBeLessThan(700);
      });

      it('days cut before a purchase by card are not credited to the plan it bought', async () => {
        const { user, team, id } = await given('solo', 12, 200);
        await edit(id, 'solo', 30);
        const offer = await quote(user, team, 'lead', year);
        if (!offer.ok) throw new Error(offer.code);
        const made = await create(user, {
          team,
          plan: 'lead',
          period: 'year',
          cents: offer.amountCents
        });
        await event('paid', made.invoice!.id, { cents: offer.amountCents });
        await edit(id, 'lead', ((await plan(team)) as { days: number }).days + 365);
        await extend(id, 1);
        await record(id, 759.01);
        await runOut(team);
        expect(await unusedOf(id)).toBeLessThan(100);
      });

      it.each<
        [string, string, number, number, (id: string, days: number) => Promise<unknown>, number]
      >([
        ['with a discount', 'solo', 200, 190, async () => {}, 15500],
        [
          'and a seat added later',
          'lead',
          690,
          690.01,
          (id, days) =>
            asAdmin(
              `public.admin_update_space_tariff($1, 'lead', private.kyiv_today() + $2::integer, 1, null, null)`,
              [id, days]
            ),
          54000
        ],
        [
          'and a dearer plan later',
          'solo',
          200,
          200.01,
          (id, days) => edit(id, 'lead', days),
          10000
        ]
      ])(
        'a year paid ahead %s does not go by in a month',
        async (_name, code, first, second, change, least) => {
          const { team, id, days } = await given(code, 12, first);
          await passGiven(team, days - 15);
          await record(id, second);
          await passGiven(team, 14);
          await extend(id, 12);
          await passGiven(team, 1);
          await change(id, ((await plan(team)) as { days: number }).days);
          await passGiven(team, 40);
          const left = await unusedOf(id);
          expect(left).toBeGreaterThan(least);
          expect(left).toBeLessThan(second * 100);
        }
      );

      it('a year paid in the month just given still waits when the plan gets dearer', async () => {
        const { team, id, days } = await granted('solo', 1);
        await record(id, 200.01);
        await edit(id, 'lead', days);
        await runOut(team);
        const left = await unusedOf(id);
        expect(left).toBeGreaterThan(10000);
        expect(left).toBeLessThan(18400);
      });

      it.each<[string, (id: string, days: number) => Promise<unknown>]>([
        [
          'a dearer plan by mistake, put right at once',
          async (id, days) => {
            await asAdmin(
              `public.admin_update_space_tariff($1, 'lead', private.kyiv_today() + $2::integer, 2, null, null)`,
              [id, days]
            );
            await edit(id, 'solo', days);
          }
        ],
        ['nothing', async () => {}]
      ])('a year paid in the month just given, then %s: it still waits', async (_name, change) => {
        const { team, id, days } = await granted('solo', 1);
        await record(id, 200.01);
        await change(id, days);
        await runOut(team);
        expect(await unusedOf(id)).toBeGreaterThan(17500);
        expect(await unusedOf(id)).toBeLessThan(18800);
      });

      it('a purchase that was refunded gives the whole credit back', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await record(id, 110);
        const offer = await quote(user, team, 'lead', year);
        if (!offer.ok) throw new Error(offer.code);
        expect(offer.creditCents).toBeGreaterThan(11000);
        const made = await create(user, {
          team,
          plan: 'lead',
          period: 'year',
          cents: offer.amountCents
        });
        await event('paid', made.invoice!.id, { cents: offer.amountCents });
        await event('refunded', made.invoice!.id, { cents: offer.amountCents });
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: offer.creditCents
        });
      });

      it('less than five months of money, paid for a month, does not wait', async () => {
        const { team, id } = await given('solo', 1, 20);
        await record(id, 99);
        await extend(id, 1);
        await runOut(team);
        expect(await unusedOf(id)).toBe(0);
      });

      it('a year given by an edit after a cut is a new one, not the days that were cut', async () => {
        const { user, team, id } = await given('solo', 12, 200);
        await edit(id, 'solo', 30);
        await passGiven(team, 320);
        await edit(id, 'solo', 365);
        await record(id, 20);
        await record(id, 180);
        await passGiven(team, 365);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeLessThanOrEqual(6000);
      });

      it('days cut for a dearer plan are paid for by that plan and do not come back', async () => {
        const { team, id } = await given('solo', 12, 200);
        await edit(id, 'lead', 60);
        await passGiven(team, 55);
        await edit(id, 'lead', 365);
        await record(id, 69);
        await record(id, 621);
        await passGiven(team, 365);
        const left = await harness.root<{ cents: number }>(
          'select coalesce(sum(cents), 0)::integer as cents from private.billing_unused($1)',
          [id]
        );
        expect(left[0]!.cents).toBeLessThanOrEqual(2 * 6900);
      });

      it('money ahead of a plan that was ended does not pay for what is given later', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await record(id, 200.01);
        await asAdmin('public.admin_end_space_tariff($1, false)', [id]);
        for (let i = 0; i < 12; i += 1) await extend(id, 1);
        await recordFor(id, 200.02, await lastDay(team, -31), 1);
        await passGiven(team, ((await plan(team)) as { days: number }).days);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeLessThan(100);
      });

      it('money that a purchase took does not pay for what is given later', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await record(id, 200.01);
        const offer = await quote(user, team, 'lead', year);
        if (!offer.ok) throw new Error(offer.code);
        const made = await create(user, {
          team,
          plan: 'lead',
          period: 'year',
          cents: offer.amountCents
        });
        expect(made).toMatchObject({ ok: true });
        await event('paid', made.invoice!.id, { cents: offer.amountCents });
        await extend(id, 1);
        await extend(id, 1);
        // On another day: the two are no deal with the sum.
        await passGiven(team, 2);
        await record(id, 690);
        const [left] = await harness.root<{ cents: number }>(
          'select cents from private.tariff_payment_left($1)',
          [id]
        );
        // One of the two months given is paid by the sum, the other by nobody: it is not counted.
        expect(left!.cents).toBe(69000 - 6900);
      });

      it('a last day typed as the year 9999 and put right breaks nothing', async () => {
        const { user, team, id, days } = await given('lead', 1, 69);
        await asAdmin(
          `public.admin_update_space_tariff($1, 'lead', '9999-12-31'::date, 90, null, null)`,
          [id]
        );
        // The second time as days after a cut.
        await edit(id, 'lead', 10);
        await asAdmin(
          `public.admin_update_space_tariff($1, 'lead', private.kyiv_today() + 200, 90, null, null)`,
          [id]
        );
        for (const last of ['private.kyiv_today() + 60', "'9999-12-31'::date"])
          await asAdmin(`public.admin_update_space_tariff($1, 'lead', ${last}, 90, null, null)`, [
            id
          ]);
        await edit(id, 'lead', days);
        expect(await quote(user, team, 'lead', year)).toMatchObject({ ok: true });
        // A longer term of the same plan needs no credit, so what is left is asked for by itself.
        expect(
          await harness.root('select cents from private.tariff_payment_left($1)', [id])
        ).toEqual([{ cents: 6900 }]);
      });

      it('a year typed wrong is read as if no days were told, and quickly', async () => {
        const { user, team, id, days } = await given('solo', 3, 60);
        await asAdmin(
          `public.admin_record_tariff_payment($1, $2, private.kyiv_today(), null, $3::date, ($3::date + 36000))`,
          [id, 20.01, await lastDay(team)]
        );
        await extend(id, 1);
        await passGiven(team, days + 10);
        const typed = await quote(user, team, 'lead', year);
        await harness.root(
          'update public.tariff_payments set covers_from = null, covers_until = null where tariff_id = $1 and amount_usd = 20.01',
          [id]
        );
        expect(await quote(user, team, 'lead', year)).toEqual(typed);
        expect(
          await harness.root('select 1 from private.tariff_payment_left($1)', [id])
        ).toHaveLength(1);
      });

      it('two sums for the same days ahead are used up together', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        const from = await lastDay(team);
        await recordFor(id, 10, from, 1);
        await recordFor(id, 10.01, from, 1);
        await extend(id, 1);
        const left = ((await plan(team)) as { days: number }).days;
        await passGiven(team, left - 1);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        expect(now.creditCents).toBeLessThan(100);
      });

      it('an advance waits through an extension undone and a month by card', async () => {
        const { user, team, id, days } = await given('solo', 1, 20);
        await recordFor(id, 200.01, await lastDay(team), 12);
        const { eventId } = await extend(id, 12);
        await asAdmin('public.admin_undo_space_tariff_event($1)', [eventId]);
        await passGiven(team, 10);
        const credit = shareLeft(2000, days, 10) + 20001;
        expect(await quote(user, team, 'lead', year)).toMatchObject({ creditCents: credit });
        await pay(user, { team, plan: 'solo' });
        await passGiven(team, 1);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: shareLeft(2000, days, 11) + 20001 + 2000
        });
      });

      it('a plan an administrator ended keeps no money waiting', async () => {
        const { user, team, id } = await given('solo', 1, 20);
        await recordFor(id, 200.01, await lastDay(team), 12);
        await passGiven(team, 5);
        await asAdmin('public.admin_end_space_tariff($1, false)', [id]);
        const now = await quote(user, team, 'lead', year);
        expect(now).toMatchObject({ creditCents: 0 });
      });

      it('no day before the money came is paid for by it', async () => {
        const { user, team, id, days } = await granted('solo', 3);
        await passGiven(team, 60);
        // A year from the first day, of which 60 days are over: the money is for the rest.
        await recordFor(id, 200, await lastDay(team, -days), 12);
        const rest = (await monthDays(12)) - 60;
        await passGiven(team, 10);
        const now = await quote(user, team, 'lead', year);
        if (!now.ok) throw new Error(now.code);
        // The year began 70 days ago: it may hold one day more or less than the one from today.
        expect(Math.abs(now.creditCents - shareLeft(20000, rest, 10))).toBeLessThan(5);
      });

      it('they never give less than the history of the plan did', async () => {
        const { user, team, id, days } = await granted('solo', 3);
        await passGiven(team, 40);
        // Told to be for the month that is over: the plan was read as if it were for what is left.
        await recordFor(id, 20, await lastDay(team, -days), 1);
        expect(await quote(user, team, 'lead', year)).toMatchObject({
          creditCents: 2000,
          creditDays: days - 40
        });
      });
    });
  });

  it('a recorded payment without a term reaches as many months as it is worth and the plan runs', async () => {
    const recorded = async (dollars: number, days: number) => {
      const user = await person();
      const team = await space(user);
      await harness.root(
        `with t as (
           insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
           select email, id, $2, 'solo', private.kyiv_today() + $4::integer, 'manual', now(), now()
             from auth.users where id = $1 returning id)
         insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on)
         select id, $1, $3, private.kyiv_today() from t`,
        [user, team, dollars, days]
      );
      return quote(user, team, 'lead');
    };
    // $20 a month. Three months at once, a year for ten months' money, half a year without a discount.
    expect(await recorded(60, 92)).toMatchObject({ creditDays: 92, lostDays: 0 });
    expect(await recorded(200, 365)).toMatchObject({ creditDays: 365, lostDays: 0 });
    expect(await recorded(120, 184)).toMatchObject({
      creditCents: 6900,
      creditDays: 184,
      lostDays: 0
    });
    // More money than days, as after a price went down: all of it is for this month.
    expect(await recorded(60, 31)).toMatchObject({ creditCents: 6000, creditDays: 31 });
    // One month's money on a longer term: the rest was a gift.
    expect(await recorded(20, 62)).toMatchObject({
      creditCents: 2000,
      creditDays: 31,
      lostDays: 31
    });
  });

  it('two tabs: one plan is given, the other invoice is not paid twice for', async () => {
    const user = await person();
    const team = await space(user);
    const first = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    const second = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!.id;
    expect((await invoiceRow(first)).status).toBe('canceled');
    expect(await event('paid', second, { cents: 2000 })).toBe('paid');
    // The page of the first tab was still open and took money: a renewal, never lost.
    expect(await event('paid', first, { cents: 2000 })).toBe('paid');
    const { days } = (await plan(team)) as { days: number };
    expect(days).toBeGreaterThanOrEqual((await monthDays(2)) - 1);
  });
});

describe('helpers', () => {
  const seats = async (user: string, team: string) =>
    parseTeamSeats(
      (await harness.asUser<{ r: unknown }>(user, 'select public.team_seats($1) as r', [team]))[0]!
        .r
    );
  const helped = async () => {
    const user = await person();
    const team = await space(user, 'r2');
    const { amountCents } = await create(user, { team, plan: 'solo', helpers: 3, cents: 1 });
    expect(amountCents).toBe(3400);
    const made = await create(user, { team, plan: 'solo', helpers: 3, cents: 3400 });
    expect(await event('paid', made.invoice!.id, { cents: 3400 })).toBe('paid');
    return { user, team, invoice: made.invoice!.id };
  };
  const join = async (team: string, role = 'viewer') => {
    const id = await person();
    await harness.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, $3)`,
      [team, id, role]
    );
    return id;
  };
  const grant = async (user: string) =>
    (await harness.root<{ n: number }>('select private.ai_daily_grant($1) as n', [user]))[0]!.n;

  it('sit beside one buyer, with their own share of cells and storage', async () => {
    const { user, team } = await helped();
    const helper = await join(team);
    expect(await seats(user, team)).toEqual({
      buyers: { total: 1, used: 1 },
      helpers: { total: 3, used: 1 },
      members: { [user]: 'buyer', [helper]: 'helper' },
      invitations: {}
    });
    expect(await grant(helper)).toBe(15);
    expect(await grant(user)).toBe(60);
    const [bytes] = await harness.root<{ n: string }>(
      'select private.space_capacity_bytes($1)::text as n',
      [team]
    );
    expect(bytes!.n).toBe(String(36 * 1_000_000_000));
  });

  it('do not run the space, and a buyer’s seat is not taken for free', async () => {
    const { user, team } = await helped();
    await expect(join(team, 'admin')).rejects.toThrow('HELPER_NOT_ADMIN');
    const helper = await join(team);
    await expect(
      harness.asUser(user, `select public.set_team_seat($1, 'buyer', $2)`, [team, helper])
    ).rejects.toThrow('SEATS_FULL');
    await expect(
      harness.asUser(helper, `select public.set_team_seat($1, 'buyer', $2)`, [team, helper])
    ).rejects.toThrow('PERMISSION_DENIED');
  });

  it('a helper made an administrator takes a free buyer’s seat, and only a free one', async () => {
    const user = await person();
    const team = await space(user, 'r2');
    const order = { team, plan: 'lead', buyers: 2, helpers: 2 };
    const { amountCents } = await create(user, { ...order, cents: 1 });
    const made = await create(user, { ...order, cents: amountCents! });
    expect(await event('paid', made.invoice!.id, { cents: amountCents! })).toBe('paid');
    const [first, second] = [await join(team), await join(team)];
    expect((await seats(user, team))!.members).toMatchObject({
      [first]: 'buyer',
      [second]: 'helper'
    });
    const promote = (id: string) =>
      harness.root(
        `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
        [team, id]
      );
    await expect(promote(second)).rejects.toThrow('HELPER_NOT_ADMIN');
    await harness.asUser(user, `select public.set_team_seat($1, 'helper', $2)`, [team, first]);
    await promote(second);
    expect(await seats(user, team)).toMatchObject({
      buyers: { total: 2, used: 2 },
      helpers: { total: 2, used: 1 },
      members: { [first]: 'helper', [second]: 'buyer' }
    });
  });

  it('are added until the last day and taken back with the refund', async () => {
    const { user, team } = await helped();
    const pack = { team, kind: 'adjust', helpers: 5, period: null };
    const { amountCents } = await create(user, { ...pack, cents: 1 });
    const id = (await create(user, { ...pack, cents: amountCents! })).invoice!.id;
    expect(await event('paid', id, { cents: amountCents! })).toBe('paid');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 5 });
    expect(await event('refunded', id)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 3 });
  });

  it('an administrator can move the last day of such a plan', async () => {
    const { team } = await helped();
    const admin = await person();
    await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
    // The journaled mutation opens this for its own transaction; nothing else may call the edit.
    await harness.root(`select set_config('soty.tariff_mutation', 'on', false)`);
    try {
      await harness.asUser(
        admin,
        `select public.admin_update_space_tariff(id, null, private.kyiv_today() + 60, null, null, null)
           from public.space_tariffs where team_id = $1`,
        [team]
      );
    } finally {
      await harness.root(`select set_config('soty.tariff_mutation', 'off', false)`);
    }
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 3, days: 60 });
    await harness.root('delete from public.admin_users where user_id = $1', [admin]);
  });

  it('a second subscription adds its cells', async () => {
    const { user } = await paidPlan('solo', 2000, 'r2');
    expect(await grant(user)).toBe(60);
    const next = await create(user, { team: null, plan: 'solo', cents: 2000 });
    await event('paid', next.invoice!.id, { cents: 2000 });
    expect(await grant(user)).toBe(120);
  });
});

describe('one price list', () => {
  const catalog = async () =>
    parseBillingCatalog(
      (await harness.root<{ c: unknown }>('select private.billing_catalog() as c'))[0]!.c
    )!;

  it('the screen and the server name the same sum at every point', async () => {
    const list = await catalog();
    const max = list.storage.at(-1)![0];
    const storage = await harness.root<{ gb: number; cents: number }>(
      `select gb, private.billing_storage_cents(gb) as cents from generate_series(0, $1::integer, 10) as gb`,
      [max]
    );
    expect(storage.filter(row => billingStorageCents(list, row.gb) !== row.cents)).toEqual([]);
    const people = await harness.root<{
      plan: string;
      buyers: number;
      helpers: number;
      gb: number;
      cents: number;
    }>(
      `select p.code as plan, b as buyers, h as helpers, gb,
              private.billing_month_cents(p.code, b - p.base_seats + h, h, gb) as cents
         from public.tariff_plans as p
         cross join lateral generate_series(p.base_seats, case when p.extra_seats_allowed then 60 else p.base_seats end) as b
         cross join lateral generate_series(0, case p.code when 'start' then 0 when 'solo' then 20 else 25 end) as h
         cross join unnest(array[0, 40, 1010]) as gb
        where p.code in ('start', 'solo', 'lead') and (p.code <> 'start' or gb = 0)`
    );
    expect(people.length).toBeGreaterThan(4000);
    expect(
      people.filter(
        row =>
          billingMonthCents(list, {
            planCode: row.plan,
            buyers: row.buyers,
            helpers: row.helpers,
            storageGb: row.gb
          }) !== row.cents
      )
    ).toEqual([]);
  });

  it('is the grid the owner approved', async () => {
    const list = await catalog();
    const team = (buyers: number) =>
      billingMonthCents(list, { planCode: 'lead', buyers, helpers: 0, storageGb: 0 });
    expect([2, 10, 25, 50].map(team)).toEqual([6900, 21800, 45500, 76200]);
    expect(billingPlan(list, 'start')!.cents).toBe(500);
    expect(billingPlan(list, 'solo')!.cents).toBe(2000);
    expect([10, 100, 1000, 6000].map(gb => billingStorageCents(list, gb))).toEqual([
      150, 1100, 8000, 34000
    ]);
    expect(list.cellPacks).toEqual([
      [100, 150],
      [500, 500],
      [2000, 1500]
    ]);
  });

  it('more storage is never dearer per gigabyte, and a list that breaks it is refused', async () => {
    const list = await catalog();
    let rate = Infinity;
    for (const [gb, cents] of list.storage) {
      expect(cents / gb).toBeLessThanOrEqual(rate);
      rate = cents / gb;
    }
    await expect(
      harness.root('update private.billing_storage_points set cents = 9000 where gb = 1000')
    ).rejects.toThrow('STORAGE_PRICE_GROWS');
  });
});
