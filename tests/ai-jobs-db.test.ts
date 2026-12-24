import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Paid AI jobs of any feature, on the real migration chain (20270110100000): one charge per job
 * key, the kept result comes back free, a refunded key never runs again, a key nothing was
 * charged for can try again, a run that died is refunded by itself (20270112100000), a feature is
 * one row of the register, and the cleanup fence still covers the new table. A job of several
 * units (20270301100000) charges for the units the journal has not seen paid.
 */

const A = '06900000-0000-4000-8000-00000000b001';
const B = '06900000-0000-4000-8000-00000000b002';

let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: A, email: 'inserts-a@example.test' });
  await createUser(db, { id: B, email: 'inserts-b@example.test' });
  // These accounts are new and hold no plan: since 093 that is `no_plan_daily_grant`, and the
  // arithmetic below counts from a hundred.
  await db.root(
    `update private.ai_settings
     set base_daily_grant = 100, no_plan_daily_grant = 100, price_version = 'v1'`
  );
  await db.root(
    `insert into private.ai_budget_months (month, limit_usd)
     values (private.ai_month_of(private.kyiv_today()), 100)
     on conflict (month) do update set limit_usd = 100`
  );
}, 240_000);
afterAll(async () => db?.close());

async function claim(user: string, key: string, price: number, feature = 'video_inserts') {
  const rows = await db.root<{ value: Record<string, unknown> }>(
    `select public.service_ai_job_claim($1::uuid, $2, $3, $4) as value`,
    [user, feature, key, price]
  );
  return rows[0]!.value;
}

async function debit(user: string, key: string, price: number, feature = 'video_inserts') {
  await db.root(`select public.service_ai_credit_debit($1::uuid, $2, $3, $4, 'v1', null, 0.02)`, [
    user,
    key,
    feature,
    price
  ]);
}

async function daily(user: string): Promise<number> {
  const rows = await db.root<{ value: { daily: number } }>(
    `select private.ai_credits_snapshot($1::uuid) as value`,
    [user]
  );
  return rows[0]!.value.daily;
}

describe('paid AI jobs', () => {
  it('charges a job once and returns its kept result for free', async () => {
    const key = 'video_inserts:job-00000001';
    expect(await claim(A, key, 4)).toEqual({ state: 'claimed' });
    expect(await claim(A, key, 4)).toEqual({ state: 'running' });
    await debit(A, key, 4);
    await db.root(`select public.service_ai_job_finish($1, '{"slots": []}'::jsonb)`, [key]);
    expect(await claim(A, key, 4)).toEqual({ state: 'done', result: { slots: [] } });
    expect(await daily(A)).toBe(96);
    await expect(claim(B, key, 4)).rejects.toThrow(/KEY_REUSED/u);
  });

  it('gives the money back on a failure and never runs that key again', async () => {
    const key = 'video_inserts:job-00000002';
    await claim(A, key, 2);
    await debit(A, key, 2);
    expect(await daily(A)).toBe(94);
    await db.root(`select public.service_ai_job_fail($1::uuid, $2)`, [A, key]);
    expect(await daily(A)).toBe(96);
    expect(await claim(A, key, 2)).toEqual({ state: 'spent' });
  });

  it('frees a key nothing was charged for, and refunds a run that died', async () => {
    const key = 'video_inserts:job-00000003';
    await claim(A, key, 2);
    await db.root(`select public.service_ai_job_release($1::uuid, $2)`, [A, key]);
    expect(await claim(A, key, 2)).toEqual({ state: 'claimed' });
    await debit(A, key, 2);
    await db.root(
      `update private.ai_jobs set updated_at = now() - interval '6 minutes'
       where op_key = $1`,
      [key]
    );
    expect(await claim(A, key, 2)).toEqual({ state: 'spent' });
    expect(await daily(A)).toBe(96);
  });

  it('gives the money back for a run that died, though nobody asks with its key again', async () => {
    const [dead, alive, done] = ['04', '05', '06'].map(n => `video_inserts:job-000000${n}`);
    const before = await daily(B);
    for (const key of [dead!, alive!, done!]) {
      await claim(B, key, 3);
      await debit(B, key, 3);
    }
    await db.root(`select public.service_ai_job_finish($1, '{"slots": []}'::jsonb)`, [done]);
    await db.root(
      `update private.ai_jobs set updated_at = now() - interval '11 minutes'
       where op_key = any($1::text[])`,
      [[dead, done]]
    );
    const sweep = () => db.root('select private.refund_stale_ai_jobs() as refunded');
    expect(await sweep()).toEqual([{ refunded: 1 }]);
    expect(await daily(B)).toBe(before - 6);
    expect(await sweep()).toEqual([{ refunded: 0 }]);
    // The key is spent, so the next press takes a new one; the others are as they were.
    expect(await claim(B, dead!, 3)).toEqual({ state: 'spent' });
    expect(await claim(B, alive!, 3)).toEqual({ state: 'running' });
    expect(await claim(B, done!, 3)).toMatchObject({ state: 'done' });
  });

  it('takes a new feature as one row of the register, and refuses a name it does not have', async () => {
    const key = 'scene_search:job-00000001';
    await expect(claim(A, key, 1, 'scene_search')).rejects.toThrow(/INVALID_INPUT/u);
    await expect(debit(A, key, 1, 'scene_search')).rejects.toThrow(/INVALID_INPUT/u);
    await db.root(`insert into private.ai_features (id) values ('scene_search')`);
    expect(await claim(A, key, 1, 'scene_search')).toEqual({ state: 'claimed' });
    await debit(A, key, 1, 'scene_search');
    expect(await daily(A)).toBe(95);
    // A key names its feature: one feature cannot run under another's price.
    await expect(claim(A, 'video_inserts:job-00000009', 1, 'scene_search')).rejects.toThrow(
      /INVALID_INPUT/u
    );
  });

  it('keeps the service functions away from client roles and the cleanup fence whole', async () => {
    for (const name of [
      'public.service_ai_job_claim(uuid,text,text,integer)',
      'public.service_ai_job_claim_units(uuid,text,text,text,integer,integer,integer,integer)'
    ]) {
      const rows = await db.root<{ anon: boolean; authenticated: boolean; service: boolean }>(
        `select has_function_privilege('anon', $1, 'execute') anon,
                has_function_privilege('authenticated', $1, 'execute') authenticated,
                has_function_privilege('service_role', $1, 'execute') service`,
        [name]
      );
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true });
    }
    expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
      { ok: true }
    ]);
  });
});

const TALK = 'a'.repeat(64);

/** A job of `units` things, the whole costing `full` and one more thing costing 1. */
async function claimUnits(
  user: string,
  key: string,
  units: number,
  full: number,
  expected = full,
  subject = TALK
) {
  const rows = await db.root<{ value: Record<string, unknown> }>(
    `select public.service_ai_job_claim_units($1::uuid, 'video_inserts', $2, $3, $4, $5, 1, $6) as value`,
    [user, `video_inserts:${key}`, subject, units, full, expected]
  );
  return rows[0]!.value;
}
const finish = (key: string) =>
  db.root(`select public.service_ai_job_finish($1, '{"parts": []}'::jsonb)`, [
    `video_inserts:${key}`
  ]);
const PLAN = { parts: [] };

describe('a job charged by what is new in it', () => {
  it('charges a variation more by itself, whatever the caller says was paid', async () => {
    const before = await daily(A);
    // The caller cannot say it has paid: with nothing in the journal the whole price is asked.
    expect(await claimUnits(A, 'units-00000001', 3, 13, 1)).toEqual({ state: 'price', price: 13 });
    expect(await claimUnits(A, 'units-00000001', 3, 13)).toEqual({
      state: 'claimed',
      price: 13,
      result: null
    });
    await debit(A, 'video_inserts:units-00000001', 13);
    await finish('units-00000001');

    // One more costs one, with the answer that was paid for; a button that said 14 is not held to it.
    expect(await claimUnits(A, 'units-00000002', 4, 14)).toEqual({
      state: 'claimed',
      price: 1,
      result: PLAN
    });
    await debit(A, 'video_inserts:units-00000002', 1);
    await finish('units-00000002');
    expect(await daily(A)).toBe(before - 14);

    // The same request again, and a new key for as many or fewer: nothing to pay.
    expect(await claimUnits(A, 'units-00000002', 4, 14, 1)).toEqual({
      state: 'done',
      result: PLAN
    });
    expect(await claimUnits(A, 'units-00000003', 4, 14)).toEqual({ state: 'done', result: PLAN });
    expect(await claimUnits(A, 'units-00000004', 2, 12)).toEqual({ state: 'done', result: PLAN });
    expect(
      await db.root(
        `select count(*)::int n from private.ai_jobs where op_key like 'video_inserts:units-%'`
      )
    ).toEqual([{ n: 2 }]);
  });

  it('asks the whole price for other work, and of another person', async () => {
    const other = 'b'.repeat(64);
    expect(await claimUnits(A, 'units-00000005', 4, 14, 1, other)).toEqual({
      state: 'price',
      price: 14
    });
    expect(await claimUnits(B, 'units-00000006', 4, 14, 1)).toEqual({ state: 'price', price: 14 });
    await expect(claimUnits(B, 'units-00000002', 4, 14)).rejects.toThrow(/KEY_REUSED/u);
    // One key is one request: it does not answer for another number, or for other work.
    await expect(claimUnits(A, 'units-00000002', 5, 15)).rejects.toThrow(/KEY_REUSED/u);
    await expect(claimUnits(A, 'units-00000002', 4, 14, 14, other)).rejects.toThrow(/KEY_REUSED/u);
  });

  it('makes two requests of one work wait for each other, so none pays twice', async () => {
    const talk = 'c'.repeat(64);
    expect(await claimUnits(B, 'units-00000007', 3, 5, 5, talk)).toMatchObject({ price: 5 });
    expect(await claimUnits(B, 'units-00000008', 4, 6, 6, talk)).toEqual({ state: 'running' });
    await debit(B, 'video_inserts:units-00000007', 5);
    await finish('units-00000007');
    expect(await claimUnits(B, 'units-00000008', 4, 6, 6, talk)).toMatchObject({ price: 1 });
  });

  it('gives an added variation back when its run failed or died, and counts it for nothing', async () => {
    const talk = 'd'.repeat(64);
    await claimUnits(B, 'units-00000009', 1, 2, 2, talk);
    await debit(B, 'video_inserts:units-00000009', 2);
    // A job whose money came back was not paid for: the next one costs the whole price.
    await db.root(`select public.service_ai_job_fail($1::uuid, 'video_inserts:units-00000009')`, [
      B
    ]);
    expect(await claimUnits(B, 'units-00000009', 1, 2, 2, talk)).toEqual({ state: 'spent' });
    expect(await claimUnits(B, 'units-00000010', 2, 3, 1, talk)).toEqual({
      state: 'price',
      price: 3
    });
    await claimUnits(B, 'units-00000010', 1, 2, 2, talk);
    await debit(B, 'video_inserts:units-00000010', 2);
    await finish('units-00000010');

    const before = await daily(B);
    expect(await claimUnits(B, 'units-00000011', 2, 3, 1, talk)).toMatchObject({ price: 1 });
    await debit(B, 'video_inserts:units-00000011', 1);
    expect(await daily(B)).toBe(before - 1);
    await db.root(
      `update private.ai_jobs set updated_at = now() - interval '11 minutes'
       where op_key = 'video_inserts:units-00000011'`
    );
    expect(await db.root('select private.refund_stale_ai_jobs() as refunded')).toEqual([
      { refunded: 1 }
    ]);
    expect(await daily(B)).toBe(before);
    expect(await claimUnits(B, 'units-00000012', 2, 3, 1, talk)).toMatchObject({ price: 1 });
  });

  it('answers a key that was paid for before units were counted', async () => {
    const key = 'video_inserts:units-00000013';
    await claim(A, key, 2);
    await debit(A, key, 2);
    await db.root(`select public.service_ai_job_finish($1, '{"parts": []}'::jsonb)`, [key]);
    expect(await claimUnits(A, 'units-00000013', 1, 2, 2, 'e'.repeat(64))).toEqual({
      state: 'done',
      result: PLAN
    });
  });
});
