import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 099 «Приведи друга» with money out: the rules of the plan, held against the database. A share is
 * earned from money that stayed, leaves once, and nothing a code or a grant gives is given twice.
 */

let harness: TeamTestDb;
let seq = 0;
let admin: string;
const uuid = (n: number) => `99000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const next = () => (seq += 1);
const email = (user: string) => `ref-${Number(user.slice(-12))}@cash.test`;

async function person(): Promise<string> {
  const id = uuid(next());
  await createUser(harness, { id, email: email(id), displayName: `Person ${seq}` });
  return id;
}

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await harness.root<T>(sql, params))[0]!;
const value = async <T = number>(sql: string, params: unknown[] = []) =>
  (await one<{ v: T }>(sql, params)).v;
const call = async <T = Record<string, unknown>>(
  user: string,
  expression: string,
  params: unknown[] = []
) => (await harness.asUser<{ v: T }>(user, `select ${expression} as v`, params))[0]!.v;

const today = (shift = '0 days') =>
  value<string>(`select ((private.kyiv_today() + $1::interval)::date)::text as v`, [shift]);
const cashOpen = (open: boolean) =>
  harness.root('update public.referral_settings set cash_open = $1', [open]);

// ---------------------------------------------------------------------------------------------
// Buying through the stand-in provider

interface Created {
  ok: boolean;
  code?: string;
  invoice?: { id: string; status: string; dueCents: number };
}
interface Choice {
  team: string;
  cents: number;
  kind?: string;
  plan?: string | null;
  storage?: number | null;
  period?: string | null;
  cells?: number | null;
  referral?: string | null;
}

async function space(owner: string): Promise<string> {
  return value<string>(
    `with made as (insert into public.teams (name, owner_id, storage_backend) values ('Cash', $1, 'r2') returning id),
          member as (insert into public.team_members (team_id, user_id, base_role)
                     select id, $1, 'admin' from made)
     select id as v from made`,
    [owner]
  );
}

const create = (user: string, c: Choice) =>
  value<Created>(
    `select public.service_billing_create($1, $2, $3, $4, $5, $6, null, null, $7, $8, $9, false, 'card',
                                          null, null, $10) as v`,
    [
      user,
      uuid(500000 + next()),
      c.cents,
      c.team,
      c.kind ?? 'plan',
      c.plan ?? null,
      c.storage ?? null,
      c.period === undefined ? 'month' : c.period,
      c.cells ?? null,
      c.referral ?? null
    ]
  );

async function event(
  kind: string,
  invoice: string,
  options: { id?: string; cents?: number; ago?: number } = {}
): Promise<string> {
  const reply = await value<{ outcome: string }>(
    `select public.service_billing_apply_event('sandbox', $1, $2, $3, $4, $5, 'USD',
                                               now() - make_interval(hours => $6), null) as v`,
    [
      options.id ?? `evt-${next()}`,
      kind,
      invoice,
      `pay-${invoice}`,
      options.cents ?? null,
      options.ago ?? 0
    ]
  );
  return reply.outcome;
}

async function buy(user: string, c: Choice): Promise<string> {
  const made = await create(user, c);
  expect(made.ok, JSON.stringify(made)).toBe(true);
  expect(await event('paid', made.invoice!.id, { cents: c.cents })).toBe('paid');
  return made.invoice!.id;
}

/** A buyer with a space, who has paid nothing yet. */
async function buyer() {
  const user = await person();
  return { user, team: await space(user) };
}
/** A buyer somebody brought, without going through a code. */
async function broughtBuyer(referrer: string) {
  const who = await buyer();
  await harness.root(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'TEST')`,
    [who.user, referrer]
  );
  return who;
}
const solo = (team: string, extra: Partial<Choice> = {}): Choice => ({
  team,
  plan: 'solo',
  cents: 2000,
  ...extra
});
const soloYear = (team: string) => solo(team, { cents: 20000, period: 'year' });

// ---------------------------------------------------------------------------------------------
// Payments an administrator records

/** A person the referrer brought, with a plan the administrator can record money against. */
async function brought(referrer: string) {
  const user = await person();
  await harness.root(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'TEST')`,
    [user, referrer]
  );
  await call(
    admin,
    `public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
       'email', $1::text, 'plan', 'student', 'endsOn', (current_date + 300)::text, 'extraSeats', 0))`,
    [email(user)]
  );
  const tariff = await value<string>(
    'select id as v from public.space_tariffs where lower(owner_email::text) = $1',
    [email(user)]
  );
  return { user, tariff };
}
const record = (tariff: string, amount: number, paidOn: string, months = 1) =>
  call(admin, `public.admin_record_tariff_payment($1, $2, $3::date, null, $4)`, [
    tariff,
    amount,
    paidOn,
    months
  ]);
/** As the page does: without the number of months, which the plan's own history tells. */
const write = (tariff: string, amount: number, paidOn: string | null = null) =>
  call<{ payment: { id: string } }>(
    admin,
    'public.admin_record_tariff_payment($1, $2, coalesce($3::date, private.kyiv_today()))',
    [tariff, amount, paidOn]
  ).then(reply => reply.payment.id);
const takeBack = (payment: string) =>
  call(admin, 'public.admin_void_tariff_payment($1)', [payment]);
/** A person the referrer brought, whose plan an administrator gave until `endsOn`. */
async function given(referrer: string, endsOn: string) {
  const user = await person();
  await harness.root(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'TEST')`,
    [user, referrer]
  );
  await call(
    admin,
    `public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
       'email', $1::text, 'plan', 'solo', 'endsOn', $2::text, 'extraSeats', 0))`,
    [email(user), endsOn]
  );
  const tariff = await value<string>(
    'select id as v from public.space_tariffs where lower(owner_email::text) = $1',
    [email(user)]
  );
  return { user, tariff };
}
const extend = (tariff: string, months: number) =>
  call<{ eventId: string }>(
    admin,
    `public.admin_mutate_space_tariff($1, gen_random_uuid(),
       (select updated_at from public.space_tariffs where id = $1), 'extend',
       jsonb_build_object('months', $2::int))`,
    [tariff, months]
  ).then(reply => reply.eventId);
/** Everything this person has happened `days` earlier: that much time has gone by. */
async function later(user: string, days: number) {
  await harness.root('alter table public.space_tariff_events disable trigger user');
  for (const sql of [
    `update public.referral_accruals set confirm_after = confirm_after - $2::int, paid_from = paid_from - $2::int
      where referred_id = $1`,
    `update public.tariff_payments
        set paid_on = paid_on - $2::int, created_at = created_at - make_interval(days => $2::int)
      where payer_id = $1`,
    `update private.billing_invoices
        set period_from = period_from - $2::int, period_to = period_to - $2::int,
            created_at = created_at - make_interval(days => $2::int)
      where user_id = $1`,
    `update private.referral_shares as s
        set starts_on = starts_on - $2::int, term_from = term_from - $2::int, term_until = term_until - $2::int,
            next_from = next_from - $2::int, next_until = next_until - $2::int
       from public.tariff_payments as p where p.id = s.payment_id and p.payer_id = $1`,
    `update public.space_tariff_events as e
        set created_at = e.created_at - make_interval(days => $2::int),
            before = case when e.before ? 'endsOn' then e.before || jsonb_build_object(
                       'endsOn', ((e.before ->> 'endsOn')::date - $2::int)::text) else e.before end,
            after = case when e.after ? 'endsOn' then e.after || jsonb_build_object(
                       'endsOn', ((e.after ->> 'endsOn')::date - $2::int)::text) else e.after end
       from public.space_tariffs as t where t.id = e.tariff_id and t.owner_id = $1`,
    'update public.space_tariffs set ends_on = ends_on - $2::int where owner_id = $1'
  ])
    await harness.root(sql, [user, days]);
  await harness.root('alter table public.space_tariff_events enable trigger user');
  await harness.root('select private.referral_lay_parts($1)', [user]);
}
/** The edit window: another last day of the plan, or a dearer plan. */
const edit = (tariff: string, endsOn: string, plan = 'solo', seats = 0) =>
  call(
    admin,
    `public.admin_mutate_space_tariff($1, gen_random_uuid(),
       (select updated_at from public.space_tariffs where id = $1), 'update',
       jsonb_build_object('plan', $3::text, 'endsOn', $2::text, 'extraSeats', $4::int))`,
    [tariff, endsOn, plan, seats]
  );
const lastDay = (tariff: string) =>
  value<string>('select ends_on::text as v from public.space_tariffs where id = $1', [tariff]);
const left = (tariff: string) =>
  value<number>(
    'select ends_on - private.kyiv_today() as v from public.space_tariffs where id = $1',
    [tariff]
  );

/** What the payments of this person are promised to bring, in cents. */
const promised = async (user: string) =>
  Math.round(
    (await parts(user)).filter(row => row.live).reduce((sum, row) => sum + row.amount * 100, 0)
  );
/** A referrer whose money is past the hold: 15 % of what a person they brought paid. */
async function funded(paid = 200) {
  const referrer = await person();
  const friend = await brought(referrer);
  await record(friend.tariff, paid, await today('-40 days'));
  return { referrer, friend };
}

const parts = (referred: string) =>
  harness.root<{
    part: number;
    parts: number;
    amount: number;
    percent: number;
    hold: number;
    live: boolean;
  }>(
    `select a.part, a.parts, a.amount_usd::float8 as amount, a.percent::float8 as percent,
            a.confirm_after - (p.paid_on + make_interval(months => a.part - 1))::date as hold,
            a.voided_at is null as live
       from public.referral_accruals as a join public.tariff_payments as p on p.id = a.payment_id
      where a.referred_id = $1 order by p.paid_on, p.created_at, a.part`,
    [referred]
  );
const amounts = async (referred: string) => (await parts(referred)).map(row => row.amount);
/** The hold of the first `upTo` months is over. */
const ripen = (referred: string, upTo = 12) =>
  harness.root(
    `update public.referral_accruals set confirm_after = private.kyiv_today() - 1
      where referred_id = $1 and part <= $2`,
    [referred, upTo]
  );

interface Cabinet {
  code: string;
  totals: Record<string, number>;
  removed: { n: number; amountUsd: number; reason: string }[];
  payouts: {
    number: number;
    status: string;
    amountUsd: number;
    feeUsd: number;
    sentUsd: number | null;
    txHash: string | null;
  }[];
  people: { n: number; year: { done: number; total: number } | null }[];
  openRequests: { feeUsd: number }[];
}
const cabinet = (user: string) => call<Cabinet>(user, 'public.my_referrals()');

// ---------------------------------------------------------------------------------------------
// Payouts

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest();
/** A TRON address that carries a true check: 0x41, twenty bytes, four bytes of double SHA-256. */
function tronAddress(): string {
  const body = Buffer.concat([Buffer.from([0x41]), randomBytes(20)]);
  let number = BigInt(
    `0x${Buffer.concat([body, sha256(sha256(body)).subarray(0, 4)]).toString('hex')}`
  );
  let out = '';
  while (number > 0n) {
    out = BASE58[Number(number % 58n)] + out;
    number /= 58n;
  }
  return out;
}
const mistyped = (address: string) =>
  address.slice(0, 20) +
  BASE58[(BASE58.indexOf(address[20]!) + 1) % BASE58.length] +
  address.slice(21);
const newHash = () => randomBytes(32).toString('hex');

const payout = (user: string, fee = 3, wallet = tronAddress()) =>
  call<{ id: string; amountUsd: number; feeUsd: number }>(
    user,
    'public.request_referral_payout($1, $2)',
    [wallet, fee]
  );
const decide = (
  id: string,
  decision: 'done' | 'rejected',
  hash: string | null = null,
  sent: number | null = null
) =>
  call(admin, 'public.admin_decide_referral_request($1, $2, null, $3, $4)', [
    id,
    decision,
    hash,
    sent
  ]);

// ---------------------------------------------------------------------------------------------
// Partners and cells

let partnerSeq = 0;
async function partner(percent = 20) {
  const user = await person();
  const code = `SCHOOL${String((partnerSeq += 1)).padStart(2, '0')}`;
  await setPartner(user, true, percent, code);
  return { user, code };
}
const setPartner = (user: string, active: boolean, percent = 20, code: string | null = null) =>
  call(admin, 'public.admin_set_referral_partner($1, $2, $3, 12, $4, 30)', [
    email(user),
    active,
    percent,
    code
  ]);
const myCode = (user: string) => call<string>(user, 'public.my_referral_code()');

const balance = (user: string) => value('select private.ai_bonus_balance($1) as v', [user]);
const dailyOf = (user: string) => value('select private.ai_daily_grant($1) as v', [user]);
const setDaily = (user: string, cells: number) =>
  harness.root(
    `insert into private.ai_credit_grants (user_id, daily_grant) values ($1, $2)
     on conflict (user_id) do update set daily_grant = excluded.daily_grant`,
    [user, cells]
  );
async function debit(user: string, amount: number): Promise<string> {
  const key = `launch_assistant:spent-${String(next()).padStart(6, '0')}`;
  await harness.root(
    `select public.service_ai_credit_debit($1, $2, 'launch_assistant', $3,
            (select price_version from private.ai_settings), null, 0.001)`,
    [user, key, amount]
  );
  return key;
}
const refundDebit = (user: string, key: string) =>
  harness.root('select public.service_ai_credit_refund($1, $2)', [user, key]);
const grant = (user: string, amount: number, note: string) =>
  call(admin, 'public.admin_ai_grant_bonus($1, $2, $3)', [email(user), amount, note]);
/** What is left of each grant that burns, by its note. */
const lots = async (user: string) =>
  Object.fromEntries(
    (
      await harness.root<{ note: string; amount: number }>(
        `select b.note, l.left_amount as amount
           from private.ai_bonus_lots($1) as l join private.ai_credit_bonuses as b on b.id = l.bonus_id`,
        [user]
      )
    ).map(row => [row.note, row.amount])
  );

beforeAll(async () => {
  harness = await createTeamTestDb();
  await harness.root('update private.billing_providers set enabled = true where sandbox');
  await harness.root('update private.billing_settings set enabled = true');
  await cashOpen(true);
  admin = await person();
  await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
}, 120_000);
afterAll(() => harness.close());

describe('the money of a share', () => {
  it('1: a year of $200 earns twelve parts of $2.50 that ripen month by month, to the cent', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    await buy(user, soloYear(team));
    const year = await parts(user);
    expect(year.map(row => [row.part, row.parts, row.amount, row.hold])).toEqual(
      Array.from({ length: 12 }, (_, i) => [i + 1, 12, 2.5, 30])
    );

    for (const [paid, share] of [
      [199.99, '30.00'],
      [199.93, '29.99']
    ] as const) {
      const friend = await brought(referrer);
      await record(friend.tariff, paid, await today(), 12);
      const uneven = await parts(friend.user);
      expect(uneven).toHaveLength(12);
      expect(
        await value<string>(
          'select sum(amount_usd)::text as v from public.referral_accruals where referred_id = $1',
          [friend.user]
        )
      ).toBe(share);
      const sizes = uneven.map(row => Math.round(row.amount * 100));
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }

    // 31 days after the payment the first month is ripe and the second is not.
    const other = await person();
    const friend = await brought(other);
    await record(friend.tariff, 200, await today('-31 days'), 12);
    expect((await cabinet(other)).totals).toMatchObject({ available: 2.5, onHold: 27.5 });
  });

  it('2: a notification told again doubles nothing', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const id = (await create(user, soloYear(team))).invoice!.id;
    expect(await event('paid', id, { id: 'cash-same', cents: 20000 })).toBe('paid');
    expect(await event('paid', id, { id: 'cash-same', cents: 20000 })).toBe('duplicate');
    expect(await event('paid', id, { cents: 20000 })).toBe('payment_known');
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
    expect((await cabinet(referrer)).totals.accrued).toBe(30);
    expect(
      await value('select count(*)::int as v from public.tariff_payments where payer_id = $1', [
        user
      ])
    ).toBe(1);
  });

  it('3: a full refund mid-year takes everything; what was paid out is a debt the next shares pay', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const id = await buy(user, soloYear(team));
    await ripen(user, 8);
    const asked = await payout(referrer);
    expect(asked.amountUsd).toBe(20);
    await decide(asked.id, 'done', newHash());

    expect(await event('refunded', id)).toBe('refunded');
    expect((await parts(user)).filter(row => row.live)).toEqual([]);
    let seen = await cabinet(referrer);
    expect(seen.totals).toMatchObject({ accrued: 0, onHold: 0, available: 0, debt: 20, paid: 20 });
    expect(seen.removed).toEqual([
      expect.objectContaining({ n: 1, amountUsd: 30, reason: 'refund' })
    ]);

    // $15 more goes to the debt whole.
    const second = await brought(referrer);
    await record(second.tariff, 100, await today('-40 days'));
    seen = await cabinet(referrer);
    expect(seen.totals).toMatchObject({ available: 0, debt: 5 });
    // And the next $15 covers the last $5 of it.
    const third = await brought(referrer);
    await record(third.tariff, 100, await today('-41 days'));
    expect((await cabinet(referrer)).totals).toMatchObject({ available: 10, debt: 0 });
  });

  it('4: a partial refund takes the last months, and a won dispute gives them back', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const id = await buy(user, soloYear(team));
    const whole = Array(12).fill(2.5);

    await event('disputed', id, { cents: 10000, ago: 2 });
    expect(await amounts(user)).toEqual([...Array(6).fill(2.5), ...Array(6).fill(0)]);
    await event('restored', id, { ago: 1 });
    expect(await amounts(user)).toEqual(whole);
    expect((await cabinet(referrer)).removed).toEqual([]);

    // $170 stayed: the share of it is $25.50.
    await event('refunded', id, { cents: 3000 });
    expect(await amounts(user)).toEqual([...Array(10).fill(2.5), 0.5, 0]);
    const seen = await cabinet(referrer);
    expect(seen.totals.accrued).toBe(25.5);
    expect(seen.removed).toEqual([expect.objectContaining({ amountUsd: 4.5, reason: 'refund' })]);
  });

  it('5: a refund after a USDT payout leaves a balance of zero, not below, and a debt', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const id = await buy(user, soloYear(team));
    await ripen(user);
    const asked = await payout(referrer);
    await decide(asked.id, 'done', newHash());

    await event('refunded', id, { cents: 10000 });
    const seen = await cabinet(referrer);
    expect(seen.totals).toMatchObject({ available: 0, debt: 15, paid: 30 });
    expect(seen.payouts).toEqual([expect.objectContaining({ status: 'done', amountUsd: 30 })]);
    expect(Number(await value('select private.referral_available($1) as v', [referrer]))).toBe(0);
    await harness.root(
      `update public.referral_requests set requested_at = requested_at - interval '31 days' where user_id = $1`,
      [referrer]
    );
    await expect(payout(referrer)).rejects.toThrow('PAYOUT_BELOW_MINIMUM');
  });

  it('6: a new rate counts for new payments only; a partner switched off is back at 15 %', async () => {
    const referrer = await person();
    const friend = await brought(referrer);
    await record(friend.tariff, 100, await today('-30 days'), 12);
    await setPartner(referrer, true, 20);
    await record(friend.tariff, 120, await today('-20 days'));
    await setPartner(referrer, false, 20);
    await record(friend.tariff, 140, await today('-10 days'));

    const rows = await parts(friend.user);
    const year = rows.filter(row => row.parts === 12);
    expect(year.every(row => row.percent === 15)).toBe(true);
    expect(Math.round(year.reduce((sum, row) => sum + row.amount * 100, 0))).toBe(1500);
    expect(rows.filter(row => row.parts === 1).map(row => [row.percent, row.amount])).toEqual([
      [20, 24],
      [15, 21]
    ]);
  });

  it('7: twelve monthly payments earn, the one on the anniversary does not; a late year is cut there', async () => {
    const referrer = await person();
    const monthly = await brought(referrer);
    const first = await today('-12 months');
    for (let month = 1; month <= 13; month += 1) {
      const paidOn = await value<string>(
        'select private.referral_part_day($1::date, $2)::text as v',
        [first, month]
      );
      await record(monthly.tariff, 20, paidOn);
    }
    expect(await amounts(monthly.user)).toEqual(Array(12).fill(3));

    const other = await person();
    const late = await brought(other);
    await record(late.tariff, 20, await today('-11 months'));
    await record(late.tariff, 200, await today(), 12);
    // Of the twelve months bought, only the one that begins before the anniversary earns.
    expect((await amounts(late.user)).slice(1)).toEqual([2.5]);
    expect((await cabinet(other)).people[0]!.year).toEqual({ done: 1, total: 1 });
  });

  it('7a: a month counts from the day it begins, however early it was paid', async () => {
    const referrer = await person();
    const { user, tariff } = await brought(referrer);
    const first = await today('-12 months');
    const pay = (paidOn: string, from: string, amount = 20) =>
      harness.root(
        `select private.record_tariff_payment($1, $2, $3::date, null, null, null, 1, $4::date)`,
        [tariff, amount, paidOn, from]
      );
    const day = (month: number, shift: number) =>
      value<string>('select (private.referral_part_day($1::date, $2) + $3::int)::text as v', [
        first,
        month,
        shift
      ]);
    await pay(first, first);
    // Paid three days before the month begins, thirteen times.
    for (let month = 2; month <= 13; month += 1)
      await pay(await day(month, -3), await day(month, 0));
    expect(await amounts(user)).toEqual(Array(12).fill(3));
    // A term that began on the 31st begins on the 28th now: the thirteenth is still the thirteenth.
    await pay(await day(13, -6), await day(13, -3), 21);
    expect(await amounts(user)).toHaveLength(12);
  });

  it('7b: a second year bought at once earns nothing, and what is added to both is shared by month', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    await buy(user, soloYear(team));
    await buy(user, soloYear(team));
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
    const seen = await cabinet(referrer);
    expect(seen.totals.accrued).toBe(30);
    expect(seen.people[0]!.year).toEqual({ done: 1, total: 12 });

    const extra: Choice = { team, kind: 'adjust', storage: 10, period: null, cents: 1 };
    const asked = await create(user, extra);
    expect(asked).toMatchObject({ ok: false, code: 'PRICE_CHANGED' });
    const cents = (asked as unknown as { amountCents: number }).amountCents;
    await buy(user, { ...extra, cents });
    const added = (await parts(user)).filter(row => row.parts > 12);
    expect(added).toHaveLength(12);
    expect(added[0]!.parts).toBe(24);
    // Half of the money is for the second year.
    const share = added.reduce((sum, row) => sum + row.amount, 0);
    expect(Math.abs(share - (cents * 0.15) / 100 / 2)).toBeLessThanOrEqual(0.01);
  });

  it('7c: a plan paid before a free one ends has its twelve months from the day it begins', async () => {
    const referrer = await person();
    const { user, tariff } = await brought(referrer);
    await harness.root(
      `select private.record_tariff_payment($1, 200, private.kyiv_today(), null, null, null, 12,
              private.kyiv_today() + 60)`,
      [tariff]
    );
    const year = await parts(user);
    expect(year).toHaveLength(12);
    // The hold of a month starts when the month does.
    expect(year[0]!.hold).toBe(90);
    expect((await cabinet(referrer)).totals.monthly).toBe(0);
  });

  it('7e: a year that is refunded gives its place, and its twelve months, to the year after it', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const first = await buy(user, soloYear(team));
    await buy(user, soloYear(team));
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
    await event('refunded', first);
    const left = (await parts(user)).filter(row => row.live);
    expect(left.map(row => row.amount)).toEqual(Array(12).fill(2.5));
    // It runs from today now, and so does the hold of its first month.
    expect(left[0]).toMatchObject({ part: 1, parts: 12, hold: 30 });
    expect((await cabinet(referrer)).totals.accrued).toBe(30);
    // Told of twice, a refund changes nothing.
    await event('refunded', first);
    expect((await parts(user)).filter(row => row.live)).toHaveLength(12);

    // A month and a year ahead: eleven months were inside, and the twelfth comes in with the refund.
    const other = await broughtBuyer(await person());
    const month = await buy(other.user, solo(other.team));
    await buy(other.user, soloYear(other.team));
    expect(await amounts(other.user)).toEqual([3, ...Array(11).fill(2.5)]);
    await event('refunded', month);
    const year = (await parts(other.user)).filter(row => row.live);
    expect(year.map(row => row.amount)).toEqual(Array(12).fill(2.5));
    expect(year[0]!.hold).toBe(30);
  });

  it('7f: a year an administrator writes down is shared by month, and the second one earns nothing', async () => {
    const referrer = await person();
    const { user, tariff } = await given(referrer, await today('1 year'));
    const first = await write(tariff, 200);
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));

    await harness.root(`select set_config('soty.tariff_mutation', 'on', false)`);
    try {
      await call(admin, 'public.admin_extend_space_tariff($1, 12)', [tariff]);
    } finally {
      await harness.root(`select set_config('soty.tariff_mutation', 'off', false)`);
    }
    await write(tariff, 210);
    expect(await amounts(user)).toHaveLength(12);

    // The first one was a mistake: the other year is the first now.
    await takeBack(first);
    const left = (await parts(user)).filter(row => row.live);
    expect(left).toHaveLength(12);
    expect(Math.round(left.reduce((sum, row) => sum + row.amount * 100, 0))).toBe(3150);
  });

  it('7g: a plan first paid in its extra days still earns twelve months, not thirteen', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const invoice = await buy(user, solo(team));
    // Paid a year ago, two days after the free plan ended.
    const began = await today('-12 months');
    await harness.root('update private.billing_invoices set period_from = $2 where id = $1', [
      invoice,
      began
    ]);
    const [paid] = await harness.root<{ tariff_id: string }>(
      'update public.tariff_payments set paid_on = $2::date + 2 where payer_id = $1 returning tariff_id',
      [user, began]
    );
    await harness.root(
      `update private.referral_shares as s set starts_on = p.paid_on
         from public.tariff_payments as p where p.id = s.payment_id and p.payer_id = $1`,
      [user]
    );
    const month = (from: string, amount: number) =>
      harness.root(
        'select private.record_tariff_payment($1, $2, $3::date, null, null, null, 1, $3::date)',
        [paid!.tariff_id, amount, from]
      );
    await month(await today('-1 month'), 20);
    expect(await amounts(user)).toEqual([3, 3]);
    // The thirteenth month: a term that moved from the 31st to the 28th begins a little earlier.
    await month(await today('-2 days'), 21);
    expect(await amounts(user)).toHaveLength(2);
  });

  it('7h: what is added to a plan shortly before the anniversary is shared up to it', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const invoice = await buy(user, soloYear(team));
    const back = 325;
    await harness.root(
      `update private.billing_invoices
          set period_from = period_from - $2::int, period_to = period_to - $2::int where id = $1`,
      [invoice, back]
    );
    await harness.root(
      'update public.tariff_payments set paid_on = paid_on - $2::int where payer_id = $1',
      [user, back]
    );
    await harness.root(
      'update public.space_tariffs set ends_on = ends_on - $2::int where team_id = $1',
      [team, back]
    );
    const extra: Choice = { team, kind: 'adjust', storage: 10, period: null, cents: 1 };
    const asked = await create(user, extra);
    const cents = (asked as unknown as { amountCents: number }).amountCents;
    await buy(user, { ...extra, cents });
    // Forty days are left: two months, and both begin before the anniversary.
    const added = (await parts(user)).filter(row => row.parts !== 12);
    expect(added.map(row => [row.part, row.parts])).toEqual([
      [1, 2],
      [2, 2]
    ]);
  });

  it('7i: a payment taken back and written down again stands where it stood', async () => {
    const referrer = await person();
    const { user, tariff } = await given(referrer, await today('1 year'));
    const first = await write(tariff, 200);
    await extend(tariff, 12);
    const second = await write(tariff, 210);
    const live = async () => (await parts(user)).filter(row => row.live).map(row => row.amount);
    expect(await live()).toEqual(Array(12).fill(2.5));

    // The first one again, with the sum put right: its year and not the second one a second time.
    await takeBack(first);
    expect(await live()).toHaveLength(12);
    const again = await write(tariff, 220);
    expect(await live()).toEqual(Array(12).fill(2.75));
    await takeBack(again);
    await write(tariff, 240);
    expect(await live()).toEqual(Array(12).fill(3));

    // The second one again: still past the anniversary.
    await takeBack(second);
    await write(tariff, 250);
    expect(await live()).toEqual(Array(12).fill(3));
    expect((await cabinet(referrer)).totals.accrued).toBe(36);

    // Put right on another day; the next year comes in two sums, and neither is for the first one.
    const late = await given(await person(), await today('1 year'));
    await harness.root(
      `update public.space_tariff_events set created_at = created_at - interval '5 days' where tariff_id = $1`,
      [late.tariff]
    );
    await takeBack(await write(late.tariff, 200, await today('-1 day')));
    await write(late.tariff, 220);
    await extend(late.tariff, 12);
    await write(late.tariff, 105);
    await write(late.tariff, 106);
    const kept = (await parts(late.user)).filter(row => row.live);
    expect(kept.map(row => row.amount)).toEqual(Array(12).fill(2.75));
  });

  it('7j: money written down before its extension is for the days of that extension', async () => {
    const referrer = await person();
    const { user, tariff } = await given(referrer, await today('1 year'));
    await write(tariff, 200);
    await write(tariff, 210);
    // Nothing says yet that the second sum is for another year.
    expect(await amounts(user)).toHaveLength(24);
    const extension = await extend(tariff, 12);
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
    // It was a promise for a moment, so the referrer sees nothing taken away.
    expect((await cabinet(referrer)).removed).toEqual([]);
    await call(admin, 'public.admin_undo_space_tariff_event($1)', [extension]);
    expect(await amounts(user)).toHaveLength(24);

    // A share whose hold is over was money: it is taken back in sight.
    await ripen(user, 1);
    await extend(tariff, 12);
    const rows = await parts(user);
    expect(rows.filter(row => row.live).map(row => row.amount)).toEqual(Array(12).fill(2.5));
    expect(rows.filter(row => !row.live)).toHaveLength(1);

    // The same for a month: the second one starts, and ripens, a month later.
    const monthly = await given(await person(), await today('1 month'));
    await write(monthly.tariff, 20);
    await write(monthly.tariff, 21);
    await extend(monthly.tariff, 1);
    const holds = (await parts(monthly.user)).map(row => row.hold);
    expect(holds[0]).toBe(30);
    expect(holds[1]).toBeGreaterThanOrEqual(58);
  });

  it('7k: a second year whose days went to a dearer plan earns inside the window, until they are back', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    await buy(user, soloYear(team));
    await buy(user, soloYear(team));
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));

    const dearer = solo(team, { plan: 'lead', period: 'year', cents: 1 });
    const { amountCents: cents } = (await create(user, dearer)) as unknown as {
      amountCents: number;
    };
    const heir = await buy(user, { ...dearer, cents });
    const total = async () =>
      Math.round(
        (await parts(user)).filter(row => row.live).reduce((sum, row) => sum + row.amount * 100, 0)
      );
    // Both years and what was added to them work from today: 15 % of all of it.
    expect(await total()).toBe(Math.round((40000 + cents) * 0.15));
    await event('refunded', heir);
    expect(await total()).toBe(3000);
    await event('refunded', heir);
    expect(await total()).toBe(3000);
  });

  it('7o: a dearer plan that costs nothing more moves the second year at once, and only as far as it lasts', async () => {
    const live = async (user: string) => (await parts(user)).filter(row => row.live);
    const sum = async (user: string) =>
      Math.round((await live(user)).reduce((all, row) => all + row.amount * 100, 0));
    const free = async (user: string, choice: Choice) => {
      const { amountCents } = (await create(user, { ...choice, cents: 1 })) as unknown as {
        amountCents: number;
      };
      expect(amountCents).toBe(0);
      const made = await create(user, { ...choice, cents: 0 });
      expect(made.invoice!.status).toBe('paid');
    };

    // Four hundred dollars last six months of the dearer plan: all of it is inside the window.
    const short = await broughtBuyer(await person());
    await buy(short.user, soloYear(short.team));
    await buy(short.user, soloYear(short.team));
    expect(await sum(short.user)).toBe(3000);
    await free(short.user, solo(short.team, { plan: 'lead' }));
    expect(await sum(short.user)).toBe(6000);

    // The same money on a little more storage lasts longer than a year: the rest is past the window.
    const long = await broughtBuyer(await person());
    await buy(long.user, soloYear(long.team));
    await buy(long.user, soloYear(long.team));
    await free(long.user, solo(long.team, { storage: 10, period: 'year' }));
    const days = await value(
      'select ends_on - private.kyiv_today() as v from public.space_tariffs where team_id = $1',
      [long.team]
    );
    expect(days).toBeGreaterThan(400);
    const due = (6000 * 365) / days;
    expect(Math.abs((await sum(long.user)) - due)).toBeLessThanOrEqual(300);
    // Nothing is left for a later event to find.
    const before = await parts(long.user);
    await harness.root('select private.referral_lay_parts($1)', [long.user]);
    expect(await parts(long.user)).toEqual(before);
  });

  it('7p: a month given on top of a year just paid leaves the year where it is', async () => {
    const { user, tariff } = await given(await person(), await today('1 year'));
    // The plan was given two days before the money came.
    await harness.root(
      `update public.space_tariff_events set created_at = created_at - interval '2 days' where tariff_id = $1`,
      [tariff]
    );
    await write(tariff, 200);
    const year = await parts(user);
    expect(year).toHaveLength(12);
    await extend(tariff, 1);
    expect(await parts(user)).toEqual(year);
    // The second year is past the window, as it would be without the gift.
    await extend(tariff, 12);
    await write(tariff, 210);
    expect(await parts(user)).toEqual(year);

    // Both sums before the extension: the first one keeps the year it was for.
    const both = await given(await person(), await today('1 year'));
    await harness.root(
      `update public.space_tariff_events set created_at = created_at - interval '2 days' where tariff_id = $1`,
      [both.tariff]
    );
    await write(both.tariff, 200);
    await write(both.tariff, 210);
    await extend(both.tariff, 12);
    expect(await parts(both.user)).toEqual(year);

    // A few free days before the money are not what it is for: the year is.
    const trial = await given(await person(), await today('10 days'));
    await harness.root(
      `update public.space_tariff_events set created_at = created_at - interval '2 days' where tariff_id = $1`,
      [trial.tariff]
    );
    await write(trial.tariff, 200);
    expect(await amounts(trial.user)).toEqual([30]);
    await extend(trial.tariff, 12);
    expect(await amounts(trial.user)).toEqual(Array(12).fill(2.5));
  });

  it('7q: the term of a payment outlives the administrator who gave it', async () => {
    const { user, tariff } = await given(await person(), await today('1 year'));
    await write(tariff, 200);
    const year = await parts(user);
    await harness.root(
      'update public.space_tariff_events set actor_id = null where tariff_id = $1',
      [tariff]
    );
    await harness.root('select private.referral_lay_parts($1)', [user]);
    expect(await parts(user)).toEqual(year);
  });

  it('7r: a payment once laid on its term stays there, whatever is written down after it', async () => {
    // Three years, each paid ten days before the last one ends, the money before the extension or after it.
    for (const moneyFirst of [true, false]) {
      const { user, tariff } = await given(await person(), await today('1 year'));
      await write(tariff, 200);
      for (const amount of [200.01, 200.02]) {
        await later(
          user,
          await value(
            'select ends_on - private.kyiv_today() - 10 as v from public.space_tariffs where id = $1',
            [tariff]
          )
        );
        if (moneyFirst) await write(tariff, amount);
        await extend(tariff, 12);
        if (!moneyFirst) await write(tariff, amount);
        expect(await promised(user)).toBe(3000);
      }
    }

    // A trial, a year, and in its second month half a year ahead: that is past the anniversary.
    const ahead = await given(await person(), await today('10 days'));
    await later(ahead.user, 3);
    await write(ahead.tariff, 200);
    await extend(ahead.tariff, 12);
    await later(ahead.user, 45);
    const year = await parts(ahead.user);
    expect(await promised(ahead.user)).toBe(3000);
    await write(ahead.tariff, 110);
    await extend(ahead.tariff, 6);
    expect(await parts(ahead.user)).toEqual(year);
  });

  it('7s: a year paid in two sums keeps both when a month is given on top', async () => {
    for (const days of [0, 2]) {
      const { user, tariff } = await given(await person(), await today('1 year'));
      await later(user, days);
      await write(tariff, 100);
      await write(tariff, 101);
      const both = await parts(user);
      expect(await promised(user)).toBe(3015);
      await extend(tariff, 1);
      expect(await parts(user)).toEqual(both);
    }
    // The money, the year it is for and a month on top, all in one day: twelve parts and not thirteen.
    const { user, tariff } = await given(await person(), await today('10 days'));
    await later(user, 3);
    await write(tariff, 200);
    await extend(tariff, 12);
    await extend(tariff, 1);
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
  });

  it('7t: the first year stays where it is when the second payment is taken back', async () => {
    const referrer = await person();
    const { user, tariff } = await given(referrer, await today('1 year'));
    await later(user, 2);
    await write(tariff, 400);
    await extend(tariff, 12);
    const second = await write(tariff, 410);
    await later(user, 95);
    await ripen(user, 3);
    const first = await parts(user);
    const { totals } = await cabinet(referrer);
    expect(totals.accrued).toBe(60);
    await takeBack(second);
    expect(await parts(user)).toEqual(first);
    expect((await cabinet(referrer)).totals).toEqual(totals);
  });

  it('7u: an administrator who is gone leaves the terms they gave', async () => {
    const main = admin;
    const other = await person();
    await harness.root('insert into public.admin_users (user_id) values ($1)', [other]);
    admin = other;
    const two = await given(await person(), await today('2 years'));
    admin = main;
    const trial = await given(await person(), await today('10 days'));
    await later(trial.user, 3);
    admin = other;
    await extend(trial.tariff, 24);
    admin = main;
    const wrong = await write(two.tariff, 400);
    await write(trial.tariff, 400);
    await harness.root('delete from public.admin_users where user_id = $1', [other]);
    for (const user of [two.user, trial.user]) {
      await harness.root('select private.referral_lay_parts($1)', [user]);
      expect(await promised(user)).toBe(3000);
    }
    // The sum put right after that is for the same two years.
    await takeBack(wrong);
    await write(two.tariff, 420);
    expect(await promised(two.user)).toBe(3150);
  });

  it('7v: a year an administrator wrote down moves to another plan in its turn, as a year paid by card', async () => {
    const moved = async (byHand: boolean) => {
      const { user, team } = await broughtBuyer(await person());
      if (byHand) {
        await call(
          admin,
          `public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
             'email', $1::text, 'plan', 'solo', 'endsOn', $2::text, 'extraSeats', 0, 'teamId', $3::text))`,
          [email(user), await today('1 year'), team]
        );
        await write(
          await value<string>('select id as v from public.space_tariffs where team_id = $1', [
            team
          ]),
          200
        );
      } else await buy(user, soloYear(team));
      await later(user, 60);
      await buy(user, soloYear(team));
      expect(await promised(user)).toBe(3000);
      const made = await create(user, solo(team, { storage: 10, period: 'year', cents: 0 }));
      expect(made.invoice!.status).toBe('paid');
      return promised(user);
    };
    const card = await moved(false);
    expect(card).toBeGreaterThan(3000);
    expect(card).toBeLessThan(3600);
    expect(Math.abs((await moved(true)) - card)).toBeLessThanOrEqual(30);
  });

  it('7w: a sum written again after its term was put right is for the right term', async () => {
    // Two years by mistake, a month by mistake: the last day is put right, and then the sum is written again.
    for (const [wrong, right, amount] of [
      ['2 years', '1 year', 200],
      ['1 month', '2 years', 400]
    ] as const) {
      const { user, tariff } = await given(await person(), await today(wrong));
      const first = await write(tariff, amount);
      await edit(tariff, await today(right));
      await takeBack(first);
      await write(tariff, amount + 0.01);
      expect(await promised(user)).toBe(3000);
      // A month on top is still a gift.
      await extend(tariff, 1);
      expect(await promised(user)).toBe(3000);
    }

    // The same for the second year, whichever is put right first: it begins where the first one ends.
    for (const sumFirst of [true, false]) {
      const { user, tariff } = await given(await person(), await today('1 year'));
      await write(tariff, 200);
      await later(user, 90);
      const wrong = await write(tariff, 200.01);
      const until = await lastDay(tariff);
      await extend(tariff, 24);
      if (sumFirst) await takeBack(wrong);
      await edit(
        tariff,
        await value<string>(`select ($1::date + interval '1 year')::date::text as v`, [until])
      );
      if (!sumFirst) await takeBack(wrong);
      await write(tariff, 200.02);
      expect(await promised(user)).toBe(3000);
    }

    // The year is right; the next two, not paid yet, are not what its sum is for.
    const ahead = await given(await person(), await today('1 year'));
    const year = await write(ahead.tariff, 200);
    await later(ahead.user, 350);
    await extend(ahead.tariff, 24);
    const day = await value<string>(
      'select paid_on::text as v from public.tariff_payments where id = $1',
      [year]
    );
    await takeBack(year);
    await write(ahead.tariff, 200.01, day);
    expect(await promised(ahead.user)).toBe(3000);
  });

  it('7x: months added one by one after the money are one extension', async () => {
    for (const [months, amount] of [
      [3, 57],
      [6, 105],
      [12, 200]
    ] as const) {
      const { user, tariff } = await given(await person(), await today('1 year'));
      await write(tariff, 200);
      await later(user, (await left(tariff)) - 10);
      const year = await parts(user);
      await write(tariff, amount + 0.01);
      for (let month = 1; month <= months; month += 1) await extend(tariff, 1);
      expect(await parts(user)).toEqual(year);
    }

    // Twenty-four months after a free trial; the last one is taken back and made again.
    const { user, tariff } = await given(await person(), await today('10 days'));
    await later(user, 3);
    await write(tariff, 400);
    let last = '';
    for (let month = 1; month <= 24; month += 1) last = await extend(tariff, 1);
    expect(await promised(user)).toBe(3000);
    await call(admin, 'public.admin_undo_space_tariff_event($1)', [last]);
    // Twelve of the twenty-three that stay are inside the window.
    expect(await promised(user)).toBe(Math.round((6000 * 12) / 23));
    await extend(tariff, 1);
    expect(await promised(user)).toBe(3000);

    // Other money ends the row: the months after it are its own.
    const two = await given(await person(), await today('1 month'));
    await write(two.tariff, 20);
    await later(two.user, (await left(two.tariff)) - 3);
    await write(two.tariff, 40);
    await extend(two.tariff, 1);
    await extend(two.tariff, 1);
    const before = await parts(two.user);
    expect(await promised(two.user)).toBe(900);
    await write(two.tariff, 20.01);
    await extend(two.tariff, 1);
    const after = await parts(two.user);
    expect(after).toHaveLength(before.length + 1);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it('7y: a payment of before the switch is known to stand for its term', async () => {
    const before = async () => {
      await cashOpen(false);
      const who = await given(await person(), await today('1 year'));
      const payment = await write(who.tariff, 200);
      await cashOpen(true);
      return { ...who, payment };
    };
    // Half a year ahead in the third month, the sum before the extension.
    const half = await before();
    await later(half.user, 60);
    await write(half.tariff, 110);
    await extend(half.tariff, 6);
    expect(await promised(half.user)).toBe(3000);

    // The next year in two sums.
    const sums = await before();
    await later(sums.user, (await left(sums.tariff)) - 10);
    await write(sums.tariff, 100);
    await write(sums.tariff, 101);
    await extend(sums.tariff, 12);
    expect(await promised(sums.user)).toBe(3000);

    // The first year is written again on its own day, while the second one stands.
    const again = await before();
    await later(again.user, 325);
    await extend(again.tariff, 12);
    await write(again.tariff, 200.01);
    const day = await value<string>(
      'select paid_on::text as v from public.tariff_payments where id = $1',
      [again.payment]
    );
    await takeBack(again.payment);
    await write(again.tariff, 200.02, day);
    expect(await promised(again.user)).toBe(3000);
    // Nothing is kept for a payment of before the switch, so its old share is not counted again.
    expect(
      await value<number>(
        'select count(*)::int as v from private.referral_shares where payment_id = $1',
        [again.payment]
      )
    ).toBe(0);
  });

  it('7z: money of months later does not move the payment before it', async () => {
    const { user, tariff } = await given(await person(), await today('2 years'));
    await later(user, (await left(tariff)) - 120);
    await write(tariff, 400);
    await extend(tariff, 24);
    expect(await promised(user)).toBe(3000);
    await later(user, 61);
    await write(tariff, 50);
    // Half of each is inside the window: the two years stay where they are.
    expect(await promised(user)).toBe(3000 + 375);
  });

  it('7z1: a sum is not laid on a change that was taken back', async () => {
    const { user, tariff } = await given(await person(), await today('1 month'));
    await write(tariff, 20);
    await later(user, (await left(tariff)) - 6);
    const wrong = await extend(tariff, 1);
    const sum = await write(tariff, 200);
    await takeBack(sum);
    await call(admin, 'public.admin_undo_space_tariff_event($1)', [wrong]);
    await write(tariff, 200.01);
    await extend(tariff, 12);
    // The month, and eleven of the twelve months after it.
    expect(await promised(user)).toBe(300 + 11 * 250);
  });

  it('7z2: half a year is half a year, 184 days or 181', async () => {
    const { user, tariff } = await given(await person(), await today('182 days'));
    await write(tariff, 105);
    await later(user, 3);
    await edit(
      tariff,
      await value<string>(`select ($1::date + 184)::text as v`, [await lastDay(tariff)])
    );
    await later(user, (await left(tariff)) - 10);
    await write(tariff, 105.01);
    await edit(
      tariff,
      await value<string>(`select ($1::date + 181)::text as v`, [await lastDay(tariff)])
    );
    // It begins a year after the first one did.
    expect(await promised(user)).toBe(1575);
  });

  it('7z3: an extension made together with a confirmed Google account is an extension', async () => {
    const { user, tariff } = await given(await person(), await today('1 year'));
    await write(tariff, 200);
    await later(user, 61);
    const second = await extend(tariff, 12);
    // What the edit window does when an account is confirmed in it.
    await harness.root('update public.space_tariff_events set before = null where id = $1', [
      second
    ]);
    await write(tariff, 200.01);
    expect(await promised(user)).toBe(3000);
  });

  it('7z4: two sums taken back and written again each find their own term', async () => {
    const { user, tariff } = await given(await person(), await today('1 year'));
    const year = await write(tariff, 200);
    await extend(tariff, 1);
    const month = await write(tariff, 20);
    expect(await promised(user)).toBe(3000);
    await takeBack(year);
    await takeBack(month);
    await write(tariff, 200.01);
    await write(tariff, 20.01);
    expect(await promised(user)).toBe(3000);
  });

  it('7z5: an extension taken back gives its money to the one made in its place', async () => {
    // The trial is of the same day, and the sum is for a year typed instead of two.
    const { user, tariff } = await given(await person(), await today('10 days'));
    const wrong = await extend(tariff, 12);
    await write(tariff, 400);
    await call(admin, 'public.admin_undo_space_tariff_event($1)', [wrong]);
    await extend(tariff, 24);
    expect(await promised(user)).toBe(3000);

    // A year ahead that becomes half a year for the same money, the sum before the extension and after.
    for (const sumFirst of [true, false]) {
      const next = await given(await person(), await today('1 year'));
      await write(next.tariff, 200);
      await later(next.user, (await left(next.tariff)) - 10);
      if (sumFirst) await write(next.tariff, 200.01);
      const extension = await extend(next.tariff, 12);
      if (!sumFirst) await write(next.tariff, 200.01);
      await call(admin, 'public.admin_undo_space_tariff_event($1)', [extension]);
      await extend(next.tariff, 6);
      expect(await promised(next.user)).toBe(3000);
    }
  });

  it('7z6: a term is known by its last day, whatever was saved in the edit window since', async () => {
    const dayOf = (payment: string) =>
      value<string>('select paid_on::text as v from public.tariff_payments where id = $1', [
        payment
      ]);
    // The year, a month as a gift, the next year; both sums are written again on their own days.
    const { user, tariff } = await given(await person(), await today('1 year'));
    const first = await write(tariff, 200);
    await extend(tariff, 1);
    await later(user, (await left(tariff)) - 11);
    const second = await write(tariff, 200.01);
    await extend(tariff, 12);
    expect(await promised(user)).toBe(3000);
    const [firstDay, secondDay] = [await dayOf(first), await dayOf(second)];
    await takeBack(first);
    await takeBack(second);
    await write(tariff, 200.02, firstDay);
    await write(tariff, 200.03, secondDay);
    expect(await promised(user)).toBe(3000);

    // The last day goes 200 days too far and comes back: the half-year is paid already, and a month is new.
    const half = await given(await person(), await today('6 months'));
    const sum = await write(half.tariff, 105);
    const until = await lastDay(half.tariff);
    await edit(half.tariff, await today('400 days'));
    await edit(half.tariff, until);
    await takeBack(sum);
    await write(half.tariff, 105.01);
    expect(await promised(half.user)).toBe(1575);
    await later(half.user, (await left(half.tariff)) - 5);
    await write(half.tariff, 20);
    await extend(half.tariff, 1);
    expect(await promised(half.user)).toBe(1575 + 300);
  });

  /** The last day of the plan, `months` later. */
  const further = async (tariff: string, months: number) =>
    value<string>(`select ($1::date + make_interval(months => $2::int))::date::text as v`, [
      await lastDay(tariff),
      months
    ]);

  it('7z7: a second year typed as two is put right from the day it begins', async () => {
    // Without a sum, and two days later the day is put right and the sum written down.
    const late = await given(await person(), await today('1 year'));
    await write(late.tariff, 200);
    await later(late.user, 90);
    await extend(late.tariff, 24);
    await later(late.user, 2);
    await edit(late.tariff, await further(late.tariff, -12));
    await write(late.tariff, 200.01);
    expect(await promised(late.user)).toBe(3000);

    // With the wrong sum, which is taken back last.
    const paid = await given(await person(), await today('1 year'));
    await write(paid.tariff, 200);
    await later(paid.user, 90);
    await extend(paid.tariff, 24);
    const wrong = await write(paid.tariff, 400);
    await edit(paid.tariff, await further(paid.tariff, -12));
    await write(paid.tariff, 200.01);
    await takeBack(wrong);
    expect(await promised(paid.user)).toBe(3000);
  });

  it('7z8: a year and the surcharge for a dearer plan end on one day and are two terms', async () => {
    const start = async () => {
      const who = await given(await person(), await today('1 year'));
      const year = await write(who.tariff, 200);
      await later(who.user, 90);
      return { ...who, year };
    };
    // The surcharge is mistyped, and it is seen after the second year is written down.
    const seen = await start();
    await edit(seen.tariff, await lastDay(seen.tariff), 'lead');
    const wrong = await write(seen.tariff, 110);
    await later(seen.user, 94);
    await edit(seen.tariff, await further(seen.tariff, 12), 'lead');
    await write(seen.tariff, 360);
    await later(seen.user, 16);
    await takeBack(wrong);
    await write(seen.tariff, 100);
    expect(await promised(seen.user)).toBe(3000 + 1500);

    // The sum of the year is written again while the surcharge stands.
    const again = await start();
    await edit(again.tariff, await lastDay(again.tariff), 'lead');
    await write(again.tariff, 100);
    await extend(again.tariff, 1);
    await takeBack(again.year);
    await write(again.tariff, 190);
    expect(await promised(again.user)).toBe(1500 + 2850);
    expect((await parts(again.user)).filter(row => row.live && row.parts === 1)).toEqual([]);

    // The next year is paid the same day: the surcharge stays with the dearer plan.
    const both = await start();
    await edit(both.tariff, await lastDay(both.tariff), 'lead');
    await write(both.tariff, 100);
    await extend(both.tariff, 12);
    await write(both.tariff, 360);
    expect(await promised(both.user)).toBe(3000 + 1500);
  });

  it('7z9: a dearer plan of the day a sum was taken back is not the term of that sum', async () => {
    const { user, tariff } = await given(await person(), await today('1 year'));
    await write(tariff, 200);
    await later(user, 90);
    await extend(tariff, 12);
    const second = await write(tariff, 200.01);
    await later(user, 94);
    await takeBack(second);
    await edit(tariff, await lastDay(tariff), 'lead');
    await write(tariff, 360);
    // Eighteen months from today, six of them inside the window.
    expect(await promised(user)).toBe(3000 + 6 * 300);
  });

  it('7z10: before the switch too a sum may come before its extension', async () => {
    await cashOpen(false);
    const { user, tariff } = await given(await person(), await today('10 days'));
    await later(user, 3);
    await write(tariff, 200);
    await extend(tariff, 12);
    await cashOpen(true);
    await later(user, 60);
    await write(tariff, 110);
    await extend(tariff, 6);
    expect(await promised(user)).toBe(3000);
  });

  it('7z11: the next year is told by the days that stay of the first, and two sums by their size', async () => {
    // Two years by mistake, only the day is put right: a half of the share, by the table of the plan.
    const { user, tariff } = await given(await person(), await today('2 years'));
    await write(tariff, 200);
    await edit(tariff, await today('1 year'));
    await later(user, (await left(tariff)) - 10);
    expect(await promised(user)).toBe(1500);
    await write(tariff, 210);
    await extend(tariff, 12);
    expect(await promised(user)).toBe(1500);

    // The month of long ago and the two years of today, both with today's date, as the page writes them.
    const two = await given(await person(), await today('1 month'));
    const month = await write(two.tariff, 20);
    await later(two.user, (await left(two.tariff)) - 3);
    await extend(two.tariff, 24);
    const years = await write(two.tariff, 400);
    await takeBack(month);
    await takeBack(years);
    await write(two.tariff, 20.01);
    await write(two.tariff, 400.01);
    expect(await promised(two.user)).toBe(300 + 3000);
  });

  it('7z12: a dearer plan or a seat between a sum and its term does not take the sum', async () => {
    // Ten days before the end: a dearer plan with the sum of the next year, the year, and a second sum.
    const next = await given(await person(), await today('1 year'));
    await write(next.tariff, 200);
    await later(next.user, (await left(next.tariff)) - 10);
    await edit(next.tariff, await lastDay(next.tariff), 'lead');
    await write(next.tariff, 300);
    await extend(next.tariff, 12);
    await write(next.tariff, 100);
    expect(await promised(next.user)).toBe(3000);

    // The second year is taken back, a seat is a gift, and the same sum is written again.
    const seat = await given(await person(), await today('1 year'));
    await edit(seat.tariff, await lastDay(seat.tariff), 'lead');
    await write(seat.tariff, 300);
    await later(seat.user, 90);
    await edit(seat.tariff, await further(seat.tariff, 12), 'lead');
    const second = await write(seat.tariff, 300.01);
    await later(seat.user, 94);
    await takeBack(second);
    await edit(seat.tariff, await lastDay(seat.tariff), 'lead', 1);
    await write(seat.tariff, 300.02);
    expect(await promised(seat.user)).toBe(4500);

    // A seat between the wrong day and the right one.
    const wrong = await given(await person(), await today('1 year'));
    await edit(wrong.tariff, await lastDay(wrong.tariff), 'lead');
    await write(wrong.tariff, 300);
    await later(wrong.user, 90);
    await edit(wrong.tariff, await further(wrong.tariff, 24), 'lead');
    const two = await write(wrong.tariff, 600);
    await later(wrong.user, 1);
    await edit(wrong.tariff, await lastDay(wrong.tariff), 'lead', 1);
    await later(wrong.user, 1);
    await edit(wrong.tariff, await further(wrong.tariff, -12), 'lead', 1);
    await write(wrong.tariff, 300.01);
    await takeBack(two);
    expect(await promised(wrong.user)).toBe(4500);
  });

  it('7z13: a free year cut to a month is a month, and a dearer plan may be paid in two sums', async () => {
    const free = await given(await person(), await today('1 year'));
    await later(free.user, 100);
    await edit(free.tariff, await today('1 month'));
    await write(free.tariff, 20);
    await later(free.user, (await left(free.tariff)) - 3);
    await write(free.tariff, 200);
    await extend(free.tariff, 12);
    // The month, and eleven of the twelve months after it.
    expect(await promised(free.user)).toBe(300 + 11 * 250);

    const halves = await given(await person(), await today('1 year'));
    await write(halves.tariff, 200);
    await later(halves.user, 90);
    await extend(halves.tariff, 12);
    const second = await write(halves.tariff, 200.01);
    await later(halves.user, 94);
    await takeBack(second);
    await edit(halves.tariff, await lastDay(halves.tariff), 'lead');
    await write(halves.tariff, 180);
    await write(halves.tariff, 180.01);
    expect(await promised(halves.user)).toBe(3000 + 2 * 6 * 150);
  });

  it('7z14: before the switch a gift after a paid year is not a part of the year', async () => {
    await cashOpen(false);
    const { user, tariff } = await given(await person(), await today('10 days'));
    await later(user, 3);
    await write(tariff, 200);
    await extend(tariff, 12);
    await extend(tariff, 1);
    await cashOpen(true);
    await later(user, 60);
    await write(tariff, 110);
    await extend(tariff, 6);
    expect(await promised(user)).toBe(3000);

    // $200 and $215 of one day, both taken back and written again in their order.
    const two = await given(await person(), await today('1 year'));
    const first = await write(two.tariff, 200);
    await later(two.user, 90);
    await extend(two.tariff, 12);
    const second = await write(two.tariff, 215);
    await takeBack(first);
    await takeBack(second);
    await write(two.tariff, 200.01);
    await write(two.tariff, 215.01);
    const live = (await parts(two.user)).filter(row => row.live);
    // Nine months are left of the year $200 is for; $215 is for the twelve after it.
    expect(
      live.filter(row => row.parts === 9).reduce((sum, row) => sum + row.amount, 0)
    ).toBeCloseTo(30);
    expect(live.filter(row => row.parts === 12).every(row => row.amount < 2.8)).toBe(true);
  });

  it('7l: with the switch off, a refund still moves what was promised while it was on', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    const first = await buy(user, soloYear(team));
    const second = await buy(user, soloYear(team));
    // The free plan before them lasts another 150 days.
    await harness.root(
      `update private.billing_invoices set period_from = period_from + 150, period_to = period_to + 150
        where id = any($1::uuid[])`,
      [[first, second]]
    );
    await harness.root(
      'update public.space_tariffs set ends_on = ends_on + 150 where team_id = $1',
      [team]
    );
    await cashOpen(false);
    try {
      await event('refunded', first);
      expect((await parts(user)).filter(row => row.live).map(row => row.amount)).toEqual(
        Array(12).fill(2.5)
      );
    } finally {
      await cashOpen(true);
    }
  });

  it('7m: days given on top of a year are not a thirteenth month', async () => {
    const { user, tariff } = await given(await person(), await today('1 year 10 days'));
    await write(tariff, 200);
    expect(await amounts(user)).toEqual(Array(12).fill(2.5));
  });

  it('7n: a month paid in the extra days opens the window on the day its term began', async () => {
    const { user, tariff } = await given(await person(), await today('1 month'));
    await harness.root('delete from public.space_tariff_events where tariff_id = $1', [tariff]);
    /** A month added `ago` days back to a plan that ended on `from`, and its payment a minute later. */
    const month = async (from: string, paidOn: string, amount: number) => {
      await harness.root(
        `insert into public.space_tariff_events (tariff_id, actor_id, kind, before, after, created_at)
         select t.id, $2, 'extended',
                private.space_tariff_snapshot(t) || jsonb_build_object('endsOn', $3::date::text),
                private.space_tariff_snapshot(t)
                  || jsonb_build_object('endsOn', ($3::date + interval '1 month')::date::text),
                $4::date + interval '12 hours'
           from public.space_tariffs as t where t.id = $1`,
        [tariff, admin, from, paidOn]
      );
      const payment = await write(tariff, amount, paidOn);
      await harness.root(
        `update public.tariff_payments set created_at = $2::date + interval '12 hours 1 minute' where id = $1`,
        [payment, paidOn]
      );
      await harness.root('select private.referral_lay_parts($1)', [user]);
    };
    const began = await today('-12 months');
    await month(began, await value<string>('select ($1::date + 3)::text as v', [began]), 20);
    expect(await amounts(user)).toEqual([3]);
    // The thirteenth: terms that moved from the 31st to the 28th begin a little earlier.
    const thirteenth = await today('-1 day');
    await month(thirteenth, thirteenth, 21);
    expect(await amounts(user)).toEqual([3]);
  });

  it('7d: until the switch is on, a year is one share that ripens in 30 days', async () => {
    const referrer = await person();
    const { user, team } = await broughtBuyer(referrer);
    await cashOpen(false);
    try {
      await buy(user, soloYear(team));
      expect(await parts(user)).toEqual([
        { part: 1, parts: 1, amount: 30, percent: 15, hold: 30, live: true }
      ]);
      await buy(user, soloYear(team));
      expect(await amounts(user)).toEqual([30, 30]);
    } finally {
      await cashOpen(true);
    }
  });
});

describe('payouts', () => {
  it('8: a request fixes the fee, checks the wallet, and there is one in 30 days', async () => {
    const poor = await funded(100);
    await expect(payout(poor.referrer)).rejects.toThrow('PAYOUT_BELOW_MINIMUM');

    const { referrer, friend } = await funded();
    await cashOpen(false);
    try {
      await expect(payout(referrer)).rejects.toThrow('PAYOUT_DISABLED');
    } finally {
      await cashOpen(true);
    }
    const wallet = tronAddress();
    expect(wallet).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
    await expect(payout(referrer, 3, mistyped(wallet))).rejects.toThrow('PAYOUT_WALLET_INVALID');

    await call(admin, 'public.admin_set_referral_payout_fee(4)');
    try {
      await expect(payout(referrer, 3, wallet)).rejects.toThrow('PAYOUT_FEE_CHANGED');
      const first = await payout(referrer, 4, wallet);
      expect(first).toMatchObject({ amountUsd: 30, feeUsd: 4 });
      await call(admin, 'public.admin_set_referral_payout_fee(2)');
      expect((await cabinet(referrer)).openRequests).toEqual([
        expect.objectContaining({ feeUsd: 4 })
      ]);
      await expect(payout(referrer, 2)).rejects.toThrow('REFERRAL_REQUEST_OPEN');

      // A request that was turned down does not count.
      await decide(first.id, 'rejected');
      const second = await payout(referrer, 2);
      await decide(second.id, 'done', newHash());
    } finally {
      await call(admin, 'public.admin_set_referral_payout_fee(3)');
    }

    await record(friend.tariff, 200, await today('-39 days'));
    await expect(payout(referrer)).rejects.toThrow('PAYOUT_TOO_SOON');
    const age = (days: number) =>
      harness.root(
        `update public.referral_requests set requested_at = now() - make_interval(days => $2)
          where user_id = $1 and status = 'done'`,
        [referrer, days]
      );
    await age(29);
    await expect(payout(referrer)).rejects.toThrow('PAYOUT_TOO_SOON');
    await age(30);
    expect(await payout(referrer)).toMatchObject({ amountUsd: 30 });
  });

  it('9: a payout closes with its own hash, and the cabinet shows the hash but no wallet or address', async () => {
    const a = await funded();
    const b = await funded();
    const wallet = tronAddress();
    const first = await payout(a.referrer, 3, wallet);
    const second = await payout(b.referrer);
    const hash = newHash();

    await expect(decide(first.id, 'done')).rejects.toThrow('REFERRAL_HASH_REQUIRED');
    await expect(decide(first.id, 'done', hash, 30.01)).rejects.toThrow('REFERRAL_AMOUNT_INVALID');
    await decide(first.id, 'done', hash, 27);
    await expect(decide(second.id, 'done', hash)).rejects.toThrow('REFERRAL_HASH_USED');
    await expect(decide(second.id, 'done', hash.toUpperCase())).rejects.toThrow(
      'REFERRAL_HASH_USED'
    );

    const seen = await cabinet(a.referrer);
    expect(seen.payouts).toEqual([
      expect.objectContaining({
        status: 'done',
        amountUsd: 30,
        feeUsd: 3,
        sentUsd: 27,
        txHash: hash
      })
    ]);
    const text = JSON.stringify(seen);
    expect(text).not.toContain(wallet);
    expect(text).not.toContain('@');
  });
});

describe('codes', () => {
  it('10: a code is taken with the first payment for a plan, and binds when the money comes', async () => {
    const referrer = await buyer();
    const code = await myCode(referrer.user);
    const { user, team } = await buyer();
    const bound = () =>
      harness.root<{ referrer_id: string; source: string }>(
        'select referrer_id, source from public.referral_attributions where referred_id = $1',
        [user]
      );

    expect(await call(user, 'public.redeem_promo_code($1)', [code])).toMatchObject({
      ok: false,
      code: 'CODE_AT_PAYMENT'
    });
    const made = await create(user, solo(team, { referral: code }));
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(await bound()).toEqual([]);
    await event('paid', made.invoice!.id, { cents: 2000 });
    expect(await bound()).toEqual([{ referrer_id: referrer.user, source: 'personal' }]);
    expect(await amounts(user)).toEqual([3]);

    const early = await buyer();
    await buy(early.user, solo(early.team));
    expect(await create(early.user, solo(early.team, { referral: code }))).toMatchObject({
      ok: false,
      code: 'REFERRAL_NOT_FIRST'
    });
    for (const later of [
      { team, kind: 'adjust', storage: 10, period: null, cents: 1, referral: code },
      { team, kind: 'cells', cells: 500, period: null, cents: 500, referral: code }
    ])
      expect(await create(user, later)).toMatchObject({ ok: false, code: 'REFERRAL_NOT_FIRST' });

    expect(await create(referrer.user, solo(referrer.team, { referral: code }))).toMatchObject({
      ok: false,
      code: 'REFERRAL_SELF'
    });
    expect(
      await create(referrer.user, solo(referrer.team, { referral: await myCode(user) }))
    ).toMatchObject({ ok: false, code: 'REFERRAL_MUTUAL' });
    const third = await person();
    expect(await create(user, solo(team, { referral: await myCode(third) }))).toMatchObject({
      ok: false,
      code: 'REFERRAL_ALREADY_BOUND'
    });

    // Switched off, a code binds as it did before, and the invoice takes none.
    await cashOpen(false);
    try {
      const old = await buyer();
      expect(await create(old.user, solo(old.team, { referral: code }))).toMatchObject({
        ok: false,
        code: 'REFERRAL_OFF'
      });
      expect(await call(old.user, 'public.redeem_promo_code($1)', [code])).toEqual({
        ok: true,
        outcome: 'referral_bound'
      });
    } finally {
      await cashOpen(true);
    }
  });

  it('10a: cells bought before are not the first payment for a plan, and do not keep its welcome', async () => {
    const school = await partner();
    const { user, team } = await buyer();
    await call(
      admin,
      `public.admin_grant_space_tariff_once(gen_random_uuid(), jsonb_build_object(
         'email', $1::text, 'plan', 'solo', 'endsOn', (current_date + 5)::text, 'extraSeats', 0))`,
      [email(user)]
    );
    await harness.root(
      'update public.space_tariffs set owner_id = $1, team_id = $2 where owner_email = $3',
      [user, team, email(user)]
    );
    const pack = { team, kind: 'cells', cells: 500, period: null, cents: 500 };
    await buy(user, pack);
    const paid = await buy(user, solo(team, { referral: school.code }));
    expect(await amounts(user)).toEqual([4]);
    expect(await balance(user)).toBe(1500);
    await buy(user, pack);
    await event('refunded', paid);
    // The welcome is gone, the bought cells stay.
    expect(await balance(user)).toBe(1000);
  });

  it('10b: a code that was taken binds even if the program is switched off before the money comes', async () => {
    const friend = await person();
    const { user, team } = await buyer();
    const made = await create(user, solo(team, { referral: await myCode(friend) }));
    await cashOpen(false);
    try {
      await event('paid', made.invoice!.id, { cents: 2000 });
    } finally {
      await cashOpen(true);
    }
    expect((await cabinet(friend)).people).toHaveLength(1);
    expect(await amounts(user)).toEqual([3]);
  });

  it('10e: a partner’s welcome that came after the switch went off leaves no debt when it is taken back', async () => {
    const school = await partner();
    const { user, team } = await buyer();
    const made = await create(user, solo(team, { referral: school.code }));
    await cashOpen(false);
    try {
      await event('paid', made.invoice!.id, { cents: 2000 });
      expect(await balance(user)).toBe(1000);
      await debit(user, (await dailyOf(user)) + 100);
      await event('refunded', made.invoice!.id);
      expect(await balance(user)).toBe(0);
      await grant(user, 100, 'a gift of later');
      expect(await balance(user)).toBe(100);
    } finally {
      await cashOpen(true);
    }
  });

  it('10c: the source of an account never holds a person’s code', async () => {
    const school = await partner();
    const [byLink, byPayment, byPromo] = [await person(), await buyer(), await person()];
    const source = (user: string) =>
      harness.root('select kind, value from public.acquisition_sources where user_id = $1', [user]);
    await call(byLink, `public.record_acquisition_source('ref', $1)`, [await myCode(school.user)]);
    expect(await source(byLink)).toEqual([{ kind: 'ref', value: 'personal' }]);
    await buy(byPayment.user, solo(byPayment.team, { referral: school.code }));
    expect(await source(byPayment.user)).toEqual([{ kind: 'ref', value: 'partner' }]);
    await call(byPromo, `public.record_acquisition_source('code', 'summer26')`);
    expect(await source(byPromo)).toEqual([{ kind: 'code', value: 'SUMMER26' }]);
    const lesson = await call<{ codes: string[] }>(
      school.user,
      'public.create_referral_student_codes()'
    );
    const student = await person();
    await call(student, `public.record_acquisition_source('code', $1)`, [lesson.codes[0]]);
    expect(await source(student)).toEqual([{ kind: 'code', value: 'student' }]);
    // A value no source may have is refused the same whether there is such a code or not.
    for (const guess of [`${school.code.slice(0, 2)} ${school.code.slice(2)}`, 'NO SUCH'])
      await expect(
        call(student, `public.record_acquisition_source('ref', $1)`, [guess])
      ).rejects.toThrow('INVALID_INPUT');
  });

  it('10d: a code with a plan in it is told apart at the payment, and is not a wrong try', async () => {
    const school = await partner();
    const student = (
      await call<{ codes: string[] }>(school.user, 'public.create_referral_student_codes()')
    ).codes[0]!;
    await harness.root(
      `insert into public.promo_codes (code, plan_code, days, max_redemptions)
       values ('PLANGIFT', 'solo', 14, 5)`
    );
    const { user, team } = await buyer();
    const tries = () =>
      value('select count(*)::int as v from public.promo_attempts where user_id = $1', [user]);
    const isPlan = { ok: false, code: 'CODE_IS_PLAN' };
    for (const code of ['PLANGIFT', 'plan gift', student])
      expect(await call(user, 'public.referral_code_check($1)', [code])).toEqual(isPlan);
    expect(await create(user, solo(team, { referral: 'PLANGIFT' }))).toMatchObject(isPlan);
    expect(await tries()).toBe(0);
    expect(await call(user, 'public.referral_code_check($1)', ['NOSUCH99'])).toMatchObject({
      code: 'PROMO_NOT_FOUND'
    });
    expect(await tries()).toBe(1);
    expect(await call(user, 'public.redeem_promo_code($1)', ['PLANGIFT'])).toMatchObject({
      ok: true,
      planCode: 'solo'
    });
  });

  it('11: a personal code doubles the day for 60 days; a partner’s gives 1 000 cells once', async () => {
    const boosts = (user: string) =>
      harness.root<{ days: number }>(
        'select ends_on - starts_on as days from private.ai_credit_boosts where user_id = $1',
        [user]
      );
    const grants = (user: string) =>
      harness.root<{ amount: number; expires: string | null }>(
        `select amount, expires_on::text as expires from private.ai_credit_bonuses
          where user_id = $1 and source = 'partner'`,
        [user]
      );

    const friend = await person();
    const personal = await buyer();
    await buy(personal.user, solo(personal.team, { referral: await myCode(friend) }));
    expect(await boosts(personal.user)).toEqual([{ days: 60 }]);
    expect(await grants(personal.user)).toEqual([]);
    expect(await balance(personal.user)).toBe(0);

    const school = await partner();
    const idle = await buyer();
    const idleInvoice = await buy(idle.user, solo(idle.team, { referral: school.code }));
    expect(await boosts(idle.user)).toEqual([]);
    expect(await grants(idle.user)).toEqual([{ amount: 1000, expires: await today('3 months') }]);
    expect(await balance(idle.user)).toBe(1000);
    await event('refunded', idleInvoice);
    expect(await grants(idle.user)).toEqual([]);
    expect(await balance(idle.user)).toBe(0);

    const spender = await buyer();
    const spent = await buy(spender.user, solo(spender.team, { referral: school.code }));
    await debit(spender.user, (await dailyOf(spender.user)) + 100);
    expect(await balance(spender.user)).toBe(900);
    await event('refunded', spent);
    expect(await balance(spender.user)).toBe(0);
    await buy(spender.user, solo(spender.team));
    expect((await grants(spender.user)).map(row => row.amount)).toEqual([100]);
    expect(await balance(spender.user)).toBe(0);
  });

  it('12: a school’s codes: 30 in 30 days, «Старт» for two months, one per account', async () => {
    const school = await partner();
    const newCodes = (count: number | null = null, user = school.user) =>
      call<{ codes: string[]; validUntil: string }>(
        user,
        count === null
          ? 'public.create_referral_student_codes()'
          : 'public.create_referral_student_codes($1)',
        count === null ? [] : [count]
      );
    const made = () =>
      value('select count(*)::int as v from public.promo_codes where referrer_id = $1', [
        school.user
      ]);
    await expect(newCodes(1, await person())).rejects.toThrow('PERMISSION_DENIED');
    for (const wrong of [0, -1, 101])
      await expect(newCodes(wrong)).rejects.toThrow('INVALID_INPUT');

    // More than what is left of the limit makes none at all.
    await expect(newCodes(31)).rejects.toThrow('STUDENT_CODES_LIMIT');
    expect(await made()).toBe(0);
    const batch = await newCodes(30);
    const codes = batch.codes;
    expect(new Set(codes).size).toBe(30);
    for (const code of codes) expect(code).toMatch(/^[A-Z0-9]{10}$/);
    expect(batch.validUntil).toBe(await today('1 month'));
    await expect(newCodes()).rejects.toThrow('STUDENT_CODES_LIMIT');
    await harness.root(
      `update public.promo_codes set created_at = now() - interval '31 days' where code = $1`,
      [codes[0]]
    );
    // One place is free again: two do not fit, and none of them is made.
    await expect(newCodes(2)).rejects.toThrow('STUDENT_CODES_LIMIT');
    expect(await made()).toBe(30);
    expect((await newCodes()).codes).toHaveLength(1);
    await expect(newCodes()).rejects.toThrow('STUDENT_CODES_LIMIT');

    const redeem = (user: string, code: string) =>
      call<Record<string, unknown>>(user, 'public.redeem_promo_code($1)', [code]);
    const source = (user: string) =>
      harness.root<{ referrer_id: string; source: string }>(
        'select referrer_id, source from public.referral_attributions where referred_id = $1',
        [user]
      );
    const student = await person();
    expect(await redeem(student, codes[1]!)).toMatchObject({
      ok: true,
      planCode: 'start',
      endsOn: await today('2 months')
    });
    expect(await source(student)).toEqual([{ referrer_id: school.user, source: 'student' }]);
    expect(await redeem(await person(), codes[1]!)).toMatchObject({ ok: false });
    expect(await redeem(student, codes[2]!)).toMatchObject({
      ok: false,
      code: 'PROMO_ALREADY_USED'
    });
    // A second school changes nothing: one school's code for an account.
    const rival = await partner();
    const rivalCode = (
      await call<{ codes: string[] }>(rival.user, 'public.create_referral_student_codes()')
    ).codes[0]!;
    expect(await redeem(student, rivalCode)).toMatchObject({
      ok: false,
      code: 'PROMO_ALREADY_USED'
    });

    await harness.root(
      `update public.promo_codes set expires_at = now() - interval '1 second' where code = $1`,
      [codes[3]]
    );
    expect(await redeem(await person(), codes[3]!)).toMatchObject({
      ok: false,
      code: 'PROMO_EXPIRED'
    });

    const friend = await person();
    const { user } = await broughtBuyer(friend);
    // Typed as it was read aloud: in small letters and with a space.
    const spoken = `${codes[4]!.slice(0, 5)} ${codes[4]!.slice(5)}`.toLowerCase();
    expect(await redeem(user, spoken)).toMatchObject({ ok: true, planCode: 'start' });
    expect(await source(user)).toEqual([{ referrer_id: friend, source: 'personal' }]);

    // The school deletes its account: its codes hand out no plans.
    await harness.root('update public.promo_codes set referrer_id = null where code = $1', [
      rivalCode
    ]);
    expect(await redeem(await person(), rivalCode)).toMatchObject({
      ok: false,
      code: 'PROMO_EXPIRED'
    });
  });
});

describe('a partner’s public codes', () => {
  const set = (user: string, code: string) =>
    call<{
      publicCode: string;
      publicLimit: number;
      publicCodes: { code: string; current: boolean; active: boolean; people: number }[];
    }>(user, 'public.set_referral_public_code($1)', [code]);
  const check = (user: string, code: string) =>
    call<{ ok: boolean; code: string }>(user, 'public.referral_code_check($1)', [code]);

  it('16: the partner changes the code; the old one brings people and comes back without a new place', async () => {
    const school = await partner();
    const changed = await set(school.user, 'арбітраж 100');
    expect(changed.publicCode).toBe('АРБІТРАЖ100');
    expect(changed.publicCodes.map(c => [c.code, c.current])).toEqual([
      ['АРБІТРАЖ100', true],
      [school.code, false]
    ]);
    const visitor = await person();
    expect(await check(visitor, school.code.toLowerCase())).toMatchObject({
      ok: true,
      code: school.code
    });
    expect(await check(visitor, 'Арбітраж100')).toMatchObject({ ok: true, code: 'АРБІТРАЖ100' });
    const again = await set(school.user, school.code);
    expect(again.publicCode).toBe(school.code);
    expect(again.publicCodes).toHaveLength(2);

    // Paid with the code that is not shown now: the same share, the same cells, counted on that code.
    const { user, team } = await buyer();
    await buy(user, solo(team, { referral: 'арбітраж 100' }));
    expect(
      await harness.root(
        'select referrer_id, source, code from public.referral_attributions where referred_id = $1',
        [user]
      )
    ).toEqual([{ referrer_id: school.user, source: 'partner', code: 'АРБІТРАЖ100' }]);
    expect(await amounts(user)).toEqual([4]);
    expect(await balance(user)).toBe(1000);
    const counted = await set(school.user, school.code);
    expect(counted.publicCodes.map(c => [c.code, c.people])).toEqual([
      [school.code, 0],
      ['АРБІТРАЖ100', 1]
    ]);
  });

  it('17: twenty codes and no more; one of the old ones still can be shown', async () => {
    const school = await partner();
    for (let n = 2; n <= 20; n += 1) await set(school.user, `LIMIT${next()}Q${n}`);
    await expect(set(school.user, 'ONEMORE21')).rejects.toThrow('PUBLIC_CODES_LIMIT');
    expect((await set(school.user, school.code)).publicCodes).toHaveLength(20);
  });

  it('18: a code that looks the same is taken, whoever has it; a word of SOTY’s is refused', async () => {
    const [first, second] = [await partner(), await partner()];
    await set(first.user, 'MAXCAT');
    // «М», «А», «Х», «С», «Т» are Cyrillic here.
    await expect(set(second.user, 'МАХСАТ')).rejects.toThrow('PUBLIC_CODE_TAKEN');
    await expect(set(second.user, await myCode(first.user))).rejects.toThrow('PUBLIC_CODE_TAKEN');
    for (const word of [
      'SOTY2027',
      'S0TY',
      'MYADMIN',
      'СОТИ1',
      'SUPP0RT',
      'АДМИН7',
      'ПОДДЕРЖКА',
      'ОФИЦИАЛЬНО'
    ])
      await expect(set(second.user, word)).rejects.toThrow('PUBLIC_CODE_RESERVED');
    expect((await set(second.user, 'висоти')).publicCode).toBe('ВИСОТИ');
    for (const wrong of ['ABC', 'A'.repeat(25), 'ЁЖИК1', 'A_B_C'])
      await expect(set(second.user, wrong)).rejects.toThrow('INVALID_INPUT');
    await expect(set(await person(), 'STRANGER1')).rejects.toThrow('PERMISSION_DENIED');
  });

  it('19: a code switched off brings nobody; the newest working one takes its place', async () => {
    const school = await partner();
    await set(school.user, `OFF${next()}Z`);
    const { publicCode } = await set(school.user, `OFF${next()}Y`);
    const off = await call<{ publicCodes: { code: string; current: boolean; active: boolean }[] }>(
      admin,
      'public.admin_set_referral_public_code_active($1, false)',
      [publicCode]
    );
    expect(off.publicCodes.filter(c => c.current)).toHaveLength(1);
    expect(off.publicCodes.find(c => c.code === publicCode)).toMatchObject({
      active: false,
      current: false
    });
    expect(await check(await person(), publicCode)).toEqual({ ok: false, code: 'PROMO_NOT_FOUND' });
    await expect(set(school.user, publicCode)).rejects.toThrow('PUBLIC_CODE_OFF');
  });
});

describe('cells', () => {
  it('13: the day’s cells go first, then those that burn soonest; only given cells burn', async () => {
    const pack = (team: string) => ({ team, kind: 'cells', cells: 500, period: null, cents: 500 });
    const expiry = (user: string) =>
      harness.root<{ note: string; expires: string | null }>(
        `select note, expires_on::text as expires from private.ai_credit_bonuses
          where user_id = $1 and amount > 0 order by id`,
        [user]
      );

    const { user, team } = await buyer();
    await buy(user, solo(team));
    await cashOpen(false);
    try {
      await grant(user, 40, 'before');
    } finally {
      await cashOpen(true);
    }
    await buy(user, pack(team));
    await grant(user, 100, 'late');
    await grant(user, 50, 'soon');
    await harness.root(
      `update private.ai_credit_bonuses set expires_on = private.kyiv_today() + 5
        where user_id = $1 and note = 'soon'`,
      [user]
    );
    // Bought cells and those given before the switch have no last day.
    expect((await expiry(user)).map(row => row.expires !== null)).toEqual([
      false,
      false,
      true,
      true
    ]);
    expect((await expiry(user))[2]!.expires).toBe(await today('3 months'));
    await setDaily(user, 10);

    await debit(user, 40);
    expect(await lots(user)).toEqual({ soon: 20, late: 100 });
    const second = await debit(user, 50);
    expect(await lots(user)).toEqual({ late: 70 });
    expect(await balance(user)).toBe(610);
    await refundDebit(user, second);
    expect(await lots(user)).toEqual({ soon: 20, late: 100 });
    expect(await balance(user)).toBe(660);

    const lastDay = (shift: number) =>
      harness.root(
        `update private.ai_credit_bonuses set expires_on = private.kyiv_today() + $2::int
          where user_id = $1 and note = 'soon'`,
        [user, shift]
      );
    await lastDay(0);
    expect(await balance(user)).toBe(660);
    await lastDay(-1);
    expect(await balance(user)).toBe(640);
    // The administrator takes back what burns first.
    await grant(user, -110, 'back');
    expect(await lots(user)).toEqual({});
    expect(await balance(user)).toBe(530);
    await expect(grant(user, -531, 'too much')).rejects.toThrow('INVALID_INPUT');

    // A pack returned after its cells were spent is a debt.
    const owing = await buyer();
    await buy(owing.user, solo(owing.team));
    await setDaily(owing.user, 0);
    const bought = await buy(owing.user, pack(owing.team));
    await debit(owing.user, 400);
    await event('refunded', bought);
    expect(await balance(owing.user)).toBe(0);
    await grant(owing.user, 1000, 'next');
    expect(await balance(owing.user)).toBe(600);
    // The debt is paid for good: it does not come back when the rest of the grant burns.
    const burn = (user: string) =>
      harness.root(
        `update private.ai_credit_bonuses set expires_on = private.kyiv_today() - 1
          where user_id = $1 and expires_on is not null`,
        [user]
      );
    await burn(owing.user);
    expect(await balance(owing.user)).toBe(0);
    await buy(owing.user, pack(owing.team));
    expect(await balance(owing.user)).toBe(500);

    // The same when the grant was there before the debt.
    const later = await buyer();
    await buy(later.user, solo(later.team));
    await setDaily(later.user, 0);
    const lent = await buy(later.user, pack(later.team));
    await debit(later.user, 500);
    await grant(later.user, 300, 'first');
    await event('refunded', lent);
    expect(await balance(later.user)).toBe(0);
    await burn(later.user);
    await buy(later.user, pack(later.team));
    expect(await balance(later.user)).toBe(300);
  });
});

describe('whose it is', () => {
  it('14: a cabinet shows its own money only, and the service functions are not for people', async () => {
    const { referrer } = await funded();
    const stranger = await person();
    const mine = await cabinet(referrer);
    const theirs = await cabinet(stranger);
    expect(mine.people).toHaveLength(1);
    expect(theirs.people).toEqual([]);
    expect(theirs.payouts).toEqual([]);
    expect(theirs.totals).toMatchObject({ accrued: 0, available: 0, debt: 0 });
    expect(theirs.code).not.toBe(mine.code);

    for (const forbidden of [
      `public.admin_list_referrals()`,
      `public.admin_list_referral_requests()`,
      `public.admin_list_referral_partners()`,
      `public.admin_set_referral_payout_fee(1)`,
      `public.admin_set_referral_partner('a@cash.test', true)`,
      `public.admin_decide_referral_request(gen_random_uuid(), 'rejected')`,
      `public.admin_record_tariff_payment(gen_random_uuid(), 1, current_date)`,
      `public.admin_ai_grant_bonus('a@cash.test', 1, null)`
    ])
      await expect(call(stranger, forbidden)).rejects.toThrow('PERMISSION_DENIED');

    const open = await harness.root<{ name: string }>(
      `select p.proname as name from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'service\\_billing\\_%'
          or p.proname like 'service\\_ai\\_credit\\_%' or p.proname like 'service\\_%referral%')
          and (has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('anon', p.oid, 'execute'))`
    );
    expect(open).toEqual([]);
    await harness.root('set role authenticated');
    try {
      await expect(harness.root('select public.service_claim_referral_notices(1)')).rejects.toThrow(
        'permission denied'
      );
    } finally {
      await harness.root('reset role');
    }
  });
});

describe('who hears about it', () => {
  it('15: a notice is queued once, held while it is being sent, and skipped for spent cells', async () => {
    const queue = () => value('select private.queue_referral_notices() as v');
    const claim = () =>
      value<{ kind: string }[]>('select public.service_claim_referral_notices(100) as v');
    // What the cases before left behind is not this one's.
    await queue();
    await harness.root(`update private.referral_notices set state = 'skipped'`);

    const { referrer } = await funded();
    const asked = await payout(referrer);
    const holder = await person();
    await setDaily(holder, 0);
    await grant(holder, 50, 'notice');
    const bonus = await value(
      'select id::int as v from private.ai_credit_bonuses where user_id = $1',
      [holder]
    );
    const spender = await person();
    await setDaily(spender, 0);
    await grant(spender, 30, 'spent');

    expect(await queue()).toBe(4);
    expect(await queue()).toBe(0);
    const rows = () =>
      harness.root<{ kind: string; state: string }>(
        `select kind, state from private.referral_notices
          where request_id = $1 or bonus_id = $2 order by kind`,
        [asked.id, bonus]
      );
    expect((await rows()).map(row => row.kind)).toEqual([
      'cells_given',
      'request_letter',
      'request_support'
    ]);

    await debit(spender, 30);
    expect((await claim()).map(row => row.kind).sort()).toEqual([
      'cells_given',
      'request_letter',
      'request_support'
    ]);
    expect(await claim()).toEqual([]);
    expect(
      await value<string>(
        `select n.state as v from private.referral_notices as n
           join private.ai_credit_bonuses as b on b.id = n.bonus_id where b.user_id = $1`,
        [spender]
      )
    ).toBe('skipped');

    // The function fell on the fifth try and never answered.
    await harness.root(
      `update private.referral_notices set attempts = 5, lease_until = now() - interval '1 minute'
        where request_id = $1`,
      [asked.id]
    );
    await queue();
    expect((await rows()).filter(row => row.kind !== 'cells_given').map(row => row.state)).toEqual([
      'failed',
      'failed'
    ]);
  });
});
