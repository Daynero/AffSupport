import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  changes,
  snapshotDatabase,
  WORKING_STUBS,
  type Snapshot
} from './support/database-snapshot';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * 099 «Приведи друга» with money out: supabase/rollback/20270326_referral_cash.sql takes the four
 * migrations back. One database for the file: the line without them, forward, and back.
 */

const FILES = [
  '20270326100000_cells_expire.sql',
  '20270326110000_referral_cash_money.sql',
  '20270326120000_referral_cash_codes.sql',
  '20270326130000_referral_notices.sql'
];
const ROLLBACK = readFileSync('supabase/rollback/20270326_referral_cash.sql', 'utf8');
const REFERRER = '99100000-0000-4000-8000-000000000001';
const PAYER = '99100000-0000-4000-8000-000000000002';

let harness: TeamTestDb;
let line: Snapshot;
const snapshot = () => snapshotDatabase(harness);

async function forward(): Promise<void> {
  const applied = await applyMigrationsAfter(harness, '20270326099999', '20270326130001');
  expect(applied.map(step => step.file)).toEqual(FILES);
  for (const file of FILES)
    await harness.root('insert into supabase_migrations.schema_migrations values ($1, $2)', [
      file.slice(0, 14),
      file.slice(15, -4)
    ]);
}

/** Runs the file as psql with ON_ERROR_STOP does: a failure ends the transaction. */
async function back(): Promise<string | null> {
  try {
    await harness.db.exec(ROLLBACK);
    return null;
  } catch (error) {
    await harness.db.exec('rollback');
    return error instanceof Error ? error.message : String(error);
  }
}
const count = async (sql: string) => (await harness.root<{ v: number }>(sql))[0]!.v;

beforeAll(async () => {
  harness = await createTeamTestDb({ throughMigration: '20270326099999' });
  await harness.db.exec(WORKING_STUBS);
  await createUser(harness, { id: REFERRER, email: 'referrer@rollback.test' });
  await createUser(harness, { id: PAYER, email: 'payer@rollback.test' });
  await harness.root(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'BACK')`,
    [PAYER, REFERRER]
  );
  await harness.root(
    `insert into private.ai_credit_bonuses (user_id, amount, note) values ($1, 70, 'of the line')`,
    [PAYER]
  );
  line = await snapshot();
}, 600_000);

afterAll(async () => {
  await harness?.close();
});

describe('rolling the referral program with money out back', () => {
  it('returns the database to the line', async () => {
    await forward();
    const brought = changes(line, await snapshot()).map(change => change.split('\n')[0]!);
    // The comparison sees what came, or an empty list below would say nothing.
    expect(brought).toEqual(
      expect.arrayContaining([
        '+ relations: private.referral_partners',
        '~ functions: my_referrals()',
        '+ history: 20270326130000'
      ])
    );
    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  }, 600_000);

  it('goes after the credit that counts the days of a payment', async () => {
    await forward();
    const ahead = await snapshot();
    const file = '20270329100000_credit_by_the_days_paid_for.sql';
    const applied = await applyMigrationsAfter(harness, '20270329099999', '20270329100001');
    expect(applied.map(step => step.file)).toEqual([file]);
    await harness.root('insert into supabase_migrations.schema_migrations values ($1, $2)', [
      file.slice(0, 14),
      file.slice(15, -4)
    ]);
    expect(changes(ahead, await snapshot()).map(change => change.split('\n')[0])).toEqual([
      '~ functions: private.billing_unused(uuid)',
      '+ functions: private.tariff_days_worth(date,numeric)',
      '+ functions: private.tariff_payment_left(uuid)',
      '+ history: 20270329100000'
    ]);
    // One sum for the months of a deal stands on it, and goes before it.
    const byDays = await snapshot();
    const deal = '20270404100000_one_sum_for_the_months_of_a_deal.sql';
    const onTop = await applyMigrationsAfter(harness, '20270404099999', '20270404100001');
    expect(onTop.map(step => step.file)).toEqual([deal]);
    await harness.root('insert into supabase_migrations.schema_migrations values ($1, $2)', [
      deal.slice(0, 14),
      deal.slice(15, -4)
    ]);
    expect(changes(byDays, await snapshot()).map(change => change.split('\n')[0])).toEqual([
      '~ functions: private.billing_recorded_terms(uuid)',
      '~ functions: private.tariff_payment_left(uuid)',
      '+ history: 20270404100000'
    ]);
    await harness.db.exec(
      readFileSync('supabase/rollback/20270404_one_sum_for_the_months_of_a_deal.sql', 'utf8')
    );
    expect(changes(byDays, await snapshot())).toEqual([]);
    expect(await back()).toMatch(/REFERRAL_CASH_ROLLBACK_REFUSED/);
    await harness.db.exec(
      readFileSync('supabase/rollback/20270329_credit_by_the_days_paid_for.sql', 'utf8')
    );
    expect(changes(ahead, await snapshot())).toEqual([]);
    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  }, 600_000);

  it('makes the parts of a year one accrual again and gives burnt cells to nobody', async () => {
    await forward();
    await harness.root('update public.referral_settings set cash_open = true');
    await harness.root(
      `with tariff as (insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on)
                       values ('payer@rollback.test', $1, 'solo', current_date + 365) returning id)
       select private.record_tariff_payment(id, 200, private.kyiv_today(), null, null, null, 12) from tariff`,
      [PAYER]
    );
    expect(await count('select count(*)::integer as v from public.referral_accruals')).toBe(12);
    await harness.root(
      `insert into private.ai_credit_bonuses (user_id, amount, note, expires_on)
       values ($1, 40, 'burnt', private.kyiv_today() - 1)`,
      [PAYER]
    );
    // The same sum of the same day, taken back and written down again: the older rule knows one.
    await harness.root(
      `insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on, voided_at)
       select tariff_id, payer_id, amount_usd, paid_on, now() from public.tariff_payments`
    );
    expect(await back()).toBeNull();
    const again = await harness.root<{ duplicate: boolean }>(
      `select (private.record_tariff_payment(tariff_id, 200, paid_on, null, null, null)
                 ->> 'duplicate')::boolean as duplicate
         from public.tariff_payments where voided_at is null`
    );
    expect(again).toEqual([{ duplicate: true }]);
    expect(await count('select count(*)::integer as v from public.tariff_payments')).toBe(2);
    expect(
      await harness.root(
        'select count(*)::integer as parts, sum(amount_usd)::float8 as usd from public.referral_accruals'
      )
    ).toEqual([{ parts: 1, usd: 30 }]);
    expect(
      await count(`select private.ai_bonus_balance('${PAYER}') as v`),
      'the 70 of the line, without the 40 that burnt'
    ).toBe(70);
  }, 600_000);

  it('refuses while a partner, a code of theirs or a payout stands, and changes nothing', async () => {
    await forward();
    const ahead = await snapshot();
    const refused = async (sql: string, undo: string) => {
      await harness.root(sql, [REFERRER]);
      expect(await back()).toMatch(/REFERRAL_CASH_ROLLBACK_REFUSED/);
      await harness.root(undo, [REFERRER]);
      expect(changes(ahead, await snapshot())).toEqual([]);
    };
    await refused(
      'insert into private.referral_partners (user_id) values ($1)',
      'delete from private.referral_partners where user_id = $1'
    );
    await refused(
      `insert into public.referral_requests (user_id, kind, amount_usd, wallet, network, fee_usd)
       values ($1, 'usdt', 30, 'TVq7xKd3mNfRw9JpLs4YhB2cGtE8uZa6Qn', 'TRC20', 3)`,
      'delete from public.referral_requests where user_id = $1'
    );
    await refused(
      `insert into private.billing_invoices
         (user_id, request_id, kind, cells, amount_cents, price_cents, provider, expires_at, referral_code)
       select $1, gen_random_uuid(), 'cells', 100, 150, 150, p.code, now() + interval '1 hour', 'FRIEND22'
         from private.billing_providers as p order by p.code limit 1`,
      'delete from private.billing_invoices where user_id = $1'
    );
  }, 600_000);
});
