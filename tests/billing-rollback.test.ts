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
 * 099 — supabase/rollback/20270225_billing.sql takes the four payment migrations back. One
 * database for the file: the line without them, with rows of its own, then forward and back.
 */

const BEFORE_BILLING = '20270225000000';
const AFTER_BILLING = '20270225300001';
const REFERRAL_CASH = '20270326100000';
const BILLING = [
  '20270225050000_helper_not_admin_error_code.sql',
  '20270225100000_billing_tables.sql',
  '20270225200000_billing_functions.sql',
  '20270225300000_billing_analytics.sql'
];
const ROLLBACK = readFileSync('supabase/rollback/20270225_billing.sql', 'utf8');

const OWNER = '99000000-0000-4000-8000-000000000001';
const TARIFF = '99000000-0000-4000-8000-000000000002';

let harness: TeamTestDb;
const snapshot = () => snapshotDatabase(harness);

async function forward(): Promise<void> {
  const applied = await applyMigrationsAfter(harness, BEFORE_BILLING, AFTER_BILLING);
  expect(applied.map(step => step.file)).toEqual(BILLING);
  for (const file of BILLING)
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

let line: Snapshot;
let paid: Snapshot;

beforeAll(async () => {
  harness = await createTeamTestDb({ throughMigration: BEFORE_BILLING });
  await harness.db.exec(WORKING_STUBS);
  await createUser(harness, { id: OWNER, email: 'owner@rollback.test' });
  // Rows of the line that 099 widens: a space with its member, a tariff, a payment, an event.
  await harness.root(
    `with space as (insert into public.teams (name, owner_id) values ('Line', $1) returning id),
          member as (insert into public.team_members (team_id, user_id, base_role)
                     select id, $1, 'admin' from space),
          tariff as (insert into public.space_tariffs (id, owner_email, owner_id, team_id, plan_code, ends_on)
                     select $2, 'owner@rollback.test', $1, id, 'solo', current_date + 30 from space returning id, team_id),
          payment as (insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on)
                      select id, $1, 20, current_date from tariff)
     insert into public.space_tariff_events (tariff_id, team_id, kind) select id, team_id, 'granted' from tariff`,
    [OWNER, TARIFF]
  );
  line = await snapshot();
}, 600_000);

afterAll(async () => {
  await harness?.close();
});

describe('rolling 099 back', () => {
  it('returns the database to the line', async () => {
    await forward();
    paid = await snapshot();
    // The comparison sees each kind of thing 099 brings, or an empty list below would say nothing.
    const brought = changes(line, paid).map(change => change.split('\n')[0]!);
    expect(brought).toEqual(
      expect.arrayContaining([
        '~ functions: transfer_ownership(uuid,uuid,text)',
        '~ functions: private.ai_daily_grant(uuid)',
        '+ functions: private.has_guest_limit(uuid)',
        '+ relations: private.billing_invoices',
        '+ columns: team_members.seat_kind',
        '~ constraints: space_tariffs.space_tariffs_source_check',
        '~ indexes: tariff_payments_once_idx',
        '~ indexes: space_tariffs_unbound_email_idx',
        '+ triggers: teams.teams_bind_paid_pilot_space',
        '+ views: analytics_billing_journal',
        '+ jobs: soty-billing-finish',
        '+ history: 20270225300000',
        '+ codes: HELPER_NOT_ADMIN',
        '~ plans: student'
      ])
    );

    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  });

  it('lets 099 be applied again, to the same database as the first time', async () => {
    await forward();
    expect(changes(paid, await snapshot())).toEqual([]);
  });

  it('refuses while there is an invoice, and changes nothing', async () => {
    await harness.root(
      `insert into private.billing_invoices (user_id, request_id, kind, cells, price_cents, amount_cents, provider, expires_at)
       values ($1, gen_random_uuid(), 'cells', 100, 150, 150, 'sandbox', now() + interval '1 hour')`,
      [OWNER]
    );
    expect(await back()).toMatch(/BILLING_ROLLBACK_REFUSED: 1 invoices, 0 payments, 0 journal/);
    expect(changes(paid, await snapshot())).toEqual([]);
    expect(await harness.root('select status from private.billing_invoices')).toEqual([
      { status: 'open' }
    ]);
    await harness.root('delete from private.billing_invoices');
  });

  it('refuses while two plans of one email wait for a space', async () => {
    // 099 lets a plan that had a space wait beside another one; the old index does not.
    await harness.root(
      `insert into public.space_tariffs (owner_email, plan_code, ends_on, bound_at)
       values ('two@rollback.test', 'solo', current_date + 30, now()),
              ('Two@rollback.test', 'solo', current_date + 30, null)`
    );
    expect(await back()).toMatch(/BILLING_ROLLBACK_REFUSED: 1 emails have more than one plan/);
    await harness.root(
      `delete from public.space_tariffs where lower(owner_email::text) = 'two@rollback.test'`
    );
    expect(changes(paid, await snapshot())).toEqual([]);
  });

  it('refuses while a function that stays still calls one that goes', async () => {
    await harness.db.exec(
      `create function private.later_than_099() returns boolean language sql as $$ select private.has_guest_limit(null) $$`
    );
    expect(await back()).toMatch(/still in use by private\.later_than_099\(\)/);
    await harness.db.exec('drop function private.later_than_099()');
    expect(changes(paid, await snapshot())).toEqual([]);
    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  });

  it('leaves what a later migration of the line holds as its own', async () => {
    // Beta and production are ahead of 099: it is applied last there, over 20270309100000, which
    // has the same index of waiting plans and the same body of space_tariff_reference_lost.
    // The referral program with money out stands on 099 and is taken back before it.
    await applyMigrationsAfter(harness, AFTER_BILLING, REFERRAL_CASH);
    const ahead = await snapshot();
    expect(ahead.get('indexes: space_tariffs_unbound_email_idx')).toContain('bound_at IS NULL');

    await forward();
    const both = changes(ahead, await snapshot()).map(change => change.split('\n')[0]!);
    expect(both).toContain('+ relations: private.billing_invoices');
    expect(both).not.toContain('~ indexes: space_tariffs_unbound_email_idx');
    expect(both).not.toContain('~ functions: private.space_tariff_reference_lost()');

    // Two plans of one email may wait under that rule, with 099 or without it.
    await harness.root(
      `insert into public.space_tariffs (owner_email, plan_code, ends_on, bound_at)
       values ('two@rollback.test', 'solo', current_date + 30, now()),
              ('Two@rollback.test', 'solo', current_date + 30, null)`
    );
    expect(await back()).toBeNull();
    await harness.root(
      `delete from public.space_tariffs where lower(owner_email::text) = 'two@rollback.test'`
    );
    expect(changes(ahead, await snapshot())).toEqual([]);
  }, 600_000);
});
