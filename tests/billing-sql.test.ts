import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 099 — the money rules in the database: one payment is one plan, a refund takes back exactly
 * what it paid for, and nobody buys for, reads or cancels another person's invoice.
 * The provider is the stand-in; its events come in the core's words, already verified.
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
  people?: number | null;
  storage?: number | null;
  period?: string | null;
  cells?: number | null;
  bonus?: boolean;
  method?: string | null;
  request?: string;
}
async function create(user: string, c: Choice): Promise<Created> {
  seq += 1;
  return (
    await harness.root<{ r: Created }>(
      `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) as r`,
      [
        user,
        c.request ?? uuid(500000 + seq),
        c.cents,
        c.team,
        c.kind ?? 'plan',
        c.plan ?? null,
        c.people ?? null,
        c.storage ?? null,
        c.period === undefined ? 'month' : c.period,
        c.cells ?? null,
        c.bonus ?? false,
        c.method === undefined ? 'card' : c.method
      ]
    )
  )[0]!.r;
}

async function event(
  kind: string,
  invoice: string,
  options: {
    provider?: string;
    id?: string;
    payment?: string | null;
    cents?: number | null;
    currency?: string;
  } = {}
): Promise<string> {
  seq += 1;
  return (
    await harness.root<{ r: { outcome: string } }>(
      `select public.service_billing_apply_event($7, $1, $2, $3, $4, $5, $6, now(), null) as r`,
      [
        options.id ?? `evt-${seq}`,
        kind,
        invoice,
        options.payment === undefined ? `pay-${invoice}` : options.payment,
        options.cents ?? null,
        options.currency ?? 'USD',
        options.provider ?? 'sandbox'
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
  harness = await createTeamTestDb();
  const off = await person();
  expect(await create(off, { team: null, plan: 'solo', cents: 2000 })).toEqual({
    ok: false,
    code: 'BILLING_OFF'
  });
  await harness.root(`update private.billing_providers set enabled = true where sandbox`);
  await harness.root(`update private.billing_settings set enabled = true`);
}, 120_000);
afterAll(() => harness.close());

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

  it('counts the days left over when the plan changes', async () => {
    const { user, team } = await paidPlan('solo', 2000);
    const up = await create(user, { team, plan: 'lead', cents: 3000 });
    await event('paid', up.invoice!.id, { cents: 3000 });
    const month = await monthDays();
    const { days, plan_code } = (await tariffOf(team))!;
    expect(plan_code).toBe('lead');
    expect(Math.abs(days - month - Math.floor((month * 2000) / 3000))).toBeLessThanOrEqual(3);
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
    const { user, team } = await paidPlan('lead', 3000);
    const choice = { team, kind: 'adjust', people: 4, storage: 50, period: null };
    const { amountCents } = await create(user, { ...choice, cents: 1 });
    const id = (await create(user, { ...choice, cents: amountCents! })).invoice!.id;
    expect(await event('paid', id, { cents: amountCents! })).toBe('paid');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 2, extra_storage_gb: 50 });
    expect(await event('refunded', id)).toBe('refunded');
    expect(await tariffOf(team)).toMatchObject({ extra_seats: 0, extra_storage_gb: 0, live: true });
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
    const part = await create(user, { team, plan: 'lead', cents: 3000, bonus: true });
    expect(part.invoice).toMatchObject({ bonusCents: 2500, dueCents: 500 });
    expect(await left()).toBe(0);
    await harness.asUser(user, 'select public.billing_cancel($1)', [part.invoice!.id]);
    expect(await left()).toBe(25);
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
