import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Auto-inserts paid in чарунки, on the real migration chain: one charge per job key, the kept
 * plan comes back free, a refunded key never runs again, a key nothing was charged for can try
 * again, and the cleanup fence still covers the new table.
 */

const A = '06900000-0000-4000-8000-00000000b001';
const B = '06900000-0000-4000-8000-00000000b002';

let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: A, email: 'inserts-a@example.test' });
  await createUser(db, { id: B, email: 'inserts-b@example.test' });
  await db.root(`update private.ai_settings set base_daily_grant = 100, price_version = 'v1'`);
  await db.root(
    `insert into private.ai_budget_months (month, limit_usd)
     values (private.ai_month_of(private.kyiv_today()), 100)
     on conflict (month) do update set limit_usd = 100`
  );
}, 240_000);
afterAll(async () => db?.close());

async function claim(user: string, key: string, price: number) {
  const rows = await db.root<{ value: Record<string, unknown> }>(
    `select public.service_video_inserts_plan_claim($1::uuid, $2, $3) as value`,
    [user, key, price]
  );
  return rows[0]!.value;
}

async function debit(user: string, key: string, price: number) {
  await db.root(
    `select public.service_ai_credit_debit($1::uuid, $2, 'video_inserts', $3, 'v1', null, 0.02)`,
    [user, key, price]
  );
}

async function daily(user: string): Promise<number> {
  const rows = await db.root<{ value: { daily: number } }>(
    `select private.ai_credits_snapshot($1::uuid) as value`,
    [user]
  );
  return rows[0]!.value.daily;
}

describe('auto-inserts credits', () => {
  it('charges a job once and returns its kept plan for free', async () => {
    const key = 'video_inserts:job-00000001';
    expect(await claim(A, key, 4)).toEqual({ state: 'claimed' });
    expect(await claim(A, key, 4)).toEqual({ state: 'running' });
    await debit(A, key, 4);
    await db.root(`select public.service_video_inserts_plan_finish($1, '{"slots": []}'::jsonb)`, [
      key
    ]);
    expect(await claim(A, key, 4)).toEqual({ state: 'done', plan: { slots: [] } });
    expect(await daily(A)).toBe(96);
    await expect(claim(B, key, 4)).rejects.toThrow(/KEY_REUSED/u);
  });

  it('gives the money back on a failure and never runs that key again', async () => {
    const key = 'video_inserts:job-00000002';
    await claim(A, key, 2);
    await debit(A, key, 2);
    expect(await daily(A)).toBe(94);
    await db.root(`select public.service_video_inserts_plan_fail($1::uuid, $2)`, [A, key]);
    expect(await daily(A)).toBe(96);
    expect(await claim(A, key, 2)).toEqual({ state: 'spent' });
  });

  it('frees a key nothing was charged for, and refunds a run that died', async () => {
    const key = 'video_inserts:job-00000003';
    await claim(A, key, 2);
    await db.root(`select public.service_video_inserts_plan_release($1::uuid, $2)`, [A, key]);
    expect(await claim(A, key, 2)).toEqual({ state: 'claimed' });
    await debit(A, key, 2);
    await db.root(
      `update private.video_inserts_plans set updated_at = now() - interval '6 minutes'
       where op_key = $1`,
      [key]
    );
    expect(await claim(A, key, 2)).toEqual({ state: 'spent' });
    expect(await daily(A)).toBe(96);
  });

  it('keeps the service functions away from client roles and the cleanup fence whole', async () => {
    const rows = await db.root<{ anon: boolean; authenticated: boolean; service: boolean }>(
      `select has_function_privilege('anon', $1, 'execute') anon,
              has_function_privilege('authenticated', $1, 'execute') authenticated,
              has_function_privilege('service_role', $1, 'execute') service`,
      ['public.service_video_inserts_plan_claim(uuid,text,integer)']
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true });
    expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
      { ok: true }
    ]);
  });
});
