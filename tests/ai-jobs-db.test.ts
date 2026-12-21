import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Paid AI jobs of any feature, on the real migration chain (20270110100000): one charge per job
 * key, the kept result comes back free, a refunded key never runs again, a key nothing was
 * charged for can try again, a run that died is refunded by itself (20270112100000), a feature is
 * one row of the register, and the cleanup fence still covers the new table.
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
    const rows = await db.root<{ anon: boolean; authenticated: boolean; service: boolean }>(
      `select has_function_privilege('anon', $1, 'execute') anon,
              has_function_privilege('authenticated', $1, 'execute') authenticated,
              has_function_privilege('service_role', $1, 'execute') service`,
      ['public.service_ai_job_claim(uuid,text,text,integer)']
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true });
    expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
      { ok: true }
    ]);
  });
});
