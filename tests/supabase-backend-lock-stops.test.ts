import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyBackendPlan } from '../scripts/lib/release/adapters/backend.mjs';
import { createSupabaseBackendAdapter } from '../scripts/lib/release/adapters/supabase-backend.mjs';

const IDS = ['20270101000000', '20270102000000', '20270103000000'] as const;
const LOCK = 'ERROR: canceling statement due to lock timeout (SQLSTATE 55P03)';
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

/** A database that remembers what is applied, and a CLI that says the errors as the real one does. */
function database(stop: (id: string, attempt: number) => string | null, plain = false) {
  const root = mkdtempSync(join(tmpdir(), 'lock-stops-'));
  roots.push(root);
  mkdirSync(join(root, 'supabase/migrations'), { recursive: true });
  for (const id of IDS)
    writeFileSync(join(root, `supabase/migrations/${id}_x.sql`), `select ${id};\n`);
  const applied = new Set<string>();
  const attempts = new Map<string, number>();
  const seen = { pushes: 0 };
  const run = async (args: readonly string[]) => {
    if (args[0] === 'migration')
      return JSON.stringify({
        migrations: IDS.map(id => ({ local: id, remote: applied.has(id) ? id : '' }))
      });
    seen.pushes += 1;
    for (const id of IDS.filter(one => !applied.has(one))) {
      attempts.set(id, (attempts.get(id) ?? 0) + 1);
      const message = stop(id, attempts.get(id)!);
      if (message && plain) throw new Error(`Command failed: npx supabase db push\n${message}`);
      if (message)
        throw Object.assign(new Error('Command failed'), {
          stdout: JSON.stringify({ error: { code: 'DB', message } })
        });
      applied.add(id);
    }
    return '{}';
  };
  const adapter = (lockStops = { total: 6, same: 3, pauseMs: 0 }) =>
    createSupabaseBackendAdapter({
      projectRef: 'ref',
      targetId: 'prod',
      root,
      accessToken: 't',
      run,
      lockStops
    });
  const plan = async () => ({
    changes: await Promise.all(
      IDS.map(async id => {
        const change = { kind: 'migration', id, targetId: 'prod' };
        return { ...change, digest: await adapter().digestOf(change) };
      })
    )
  });
  return { adapter, applied, plan, seen };
}

function release(previousReceipts: object[] = []) {
  const receipts: any[] = [...previousReceipts];
  const journal = { flush: async (receipt: object) => void receipts.push(receipt) };
  return { receipts, base: { binding: { bindingId: 'prod' }, sourceSha: 'a'.repeat(40), journal } };
}

describe('a push that meets a busy table', () => {
  it('goes on from the migration that stopped, and each is applied once', async () => {
    const db = database((id, attempt) => (id === IDS[1] && attempt <= 2 ? LOCK : null));
    const { base } = release();
    const result = await applyBackendPlan({
      ...base,
      plan: await db.plan(),
      adapter: db.adapter()
    } as any);
    expect(result.applied).toHaveLength(3);
    expect(db.seen.pushes).toBe(3);
  });

  it('never repeats a real error', async () => {
    const db = database(id => (id === IDS[1] ? 'ERROR: division by zero (SQLSTATE 22012)' : null));
    const { base } = release();
    await expect(
      applyBackendPlan({ ...base, plan: await db.plan(), adapter: db.adapter() } as any)
    ).rejects.toThrow(/22012/u);
    expect(db.seen.pushes).toBe(1);
  });

  it('knows a lock stop by the code of the error, not by words in the statement it prints', async () => {
    // 20270331100000 raises the lock stop itself, so its text has these words.
    const db = database(id =>
      id === IDS[1]
        ? 'ERROR: relation "x" does not exist (SQLSTATE 42P01)\nAt statement: 1\n' +
          "raise lock_not_available using message = 'canceling statement due to lock timeout'"
        : null
    );
    await expect(db.adapter().apply({ kind: 'migration', id: IDS[2] })).rejects.toThrow(/42P01/u);
    expect(db.seen.pushes).toBe(1);
  });

  it('repeats after a deadlock, and when the CLI answers in plain text', async () => {
    const db = database((id, attempt) =>
      id === IDS[1] && attempt === 1 ? 'ERROR: deadlock detected (SQLSTATE 40P01)' : null
    );
    await db.adapter().apply({ kind: 'migration', id: IDS[2] });
    expect(db.seen.pushes).toBe(2);
    const plain = database((id, attempt) => (id === IDS[1] && attempt === 1 ? LOCK : null), true);
    await plain.adapter().apply({ kind: 'migration', id: IDS[2] });
    expect(plain.seen.pushes).toBe(2);
  });

  it('stops at the limit for one migration, and the same release goes on later', async () => {
    let busy = true;
    const db = database(id => (busy && id === IDS[1] ? LOCK : null));
    const plan = await db.plan();
    const first = release();
    await expect(
      applyBackendPlan({ ...first.base, plan, adapter: db.adapter() } as any)
    ).rejects.toMatchObject({ code: 'GATE_FAILED', message: expect.stringContaining(IDS[1]) });
    expect(db.seen.pushes).toBe(3);
    expect([...db.applied]).toEqual([IDS[0]]);

    busy = false;
    const second = release(first.receipts);
    const result = await applyBackendPlan({
      ...second.base,
      plan,
      adapter: db.adapter(),
      previousReceipts: first.receipts
    } as any);
    expect(result.applied.map((one: any) => one.state)).toEqual([
      'already-applied',
      'observed',
      'observed'
    ]);
    expect(db.seen.pushes).toBe(4);
  });

  it('stops at the limit for all of them together', async () => {
    const db = database((_id, attempt) => (attempt <= 2 ? LOCK : null));
    await expect(
      db.adapter({ total: 4, same: 3, pauseMs: 0 }).apply({ kind: 'migration', id: IDS[2] })
    ).rejects.toMatchObject({ code: 'GATE_FAILED' });
    expect(db.seen.pushes).toBe(4);
  });
});
