import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { waitFor } from './support/wait.js';
import {
  createSupabaseBackendAdapter,
  lastJsonLine
} from '../scripts/lib/release/adapters/supabase-backend.mjs';
import { rehearseBackendBeta } from '../scripts/lib/release/adapters/backend-beta.mjs';

/**
 * The adapter drives a command-line tool, so every test here supplies that tool
 * as a function. Nothing reaches a network, and the shapes it is fed are the
 * ones the real CLI produced when this was written.
 */
async function project(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'supabase-backend-'));
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

const MIGRATIONS = JSON.stringify({
  migrations: [
    { local: '20260907140000', remote: '20260907140000' },
    { local: '20260912150000', remote: '' }
  ]
});

const FUNCTIONS = JSON.stringify([
  { slug: 'catalog-sync', status: 'ACTIVE', version: 17 },
  { slug: 'preview-warm', status: 'REMOVED', version: 3 }
]);

describe('the Supabase backend adapter', () => {
  it('keeps heartbeat timers responsive while awaiting the CLI', async () => {
    let heartbeats = 0;
    const timer = setInterval(() => {
      heartbeats += 1;
    }, 1);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const adapter = createSupabaseBackendAdapter({
      projectRef: 'ref',
      targetId: 'production',
      accessToken: 'token',
      run: async () => {
        await waiting;
        return MIGRATIONS;
      }
    });
    try {
      const pending = adapter.pendingMigrations();
      await waitFor(() => heartbeats > 0, { describe: 'heartbeat while CLI is pending' });
      release();
      expect(await pending).toEqual(['20260912150000']);
      expect(heartbeats).toBeGreaterThan(0);
    } finally {
      release();
      clearInterval(timer);
    }
  });

  it('reads local history once per rehearsal and reads it again before a retry', async () => {
    const calls: string[][] = [];
    let applied = true;
    const adapter = createSupabaseBackendAdapter({
      projectRef: 'ref',
      targetId: 'production',
      accessToken: 'token',
      run: args => {
        calls.push([...args]);
        return JSON.stringify({
          migrations: ['001', '002', '003'].map(id => ({ local: id, remote: applied ? id : '' }))
        });
      }
    });
    const options = {
      binding: { kind: 'sandbox', bindingId: 'beta-local' },
      releaseTargetId: 'production',
      lease: { leaseId: 'test' },
      adapter,
      plan: {
        changes: ['001', '002', '003'].map(id => ({
          kind: 'migration',
          id,
          targetId: 'production'
        }))
      }
    };
    expect(await rehearseBackendBeta(options)).toEqual({ ok: true, changes: 3 });
    expect(calls).toEqual([['migration', 'list', '--local']]);
    applied = false;
    expect(await rehearseBackendBeta(options)).toMatchObject({ ok: false, changeId: '001' });
    expect(calls).toHaveLength(2);
    await expect(rehearseBackendBeta({ ...options, releaseTargetId: 'wrong' })).rejects.toThrow(
      'TARGET_MISMATCH'
    );
    expect(calls).toHaveLength(2);
  });
  it('finds the JSON the CLI prints after its progress lines', () => {
    // The real output opens with "Initialising login role..." and a notice about
    // skipping ROLLBACK.md, then one line of JSON.
    const output = `Initialising login role...\nSkipping migration ROLLBACK.md...\n${MIGRATIONS}\n`;
    expect(lastJsonLine(output).migrations).toHaveLength(2);
    expect(() => lastJsonLine('nothing parsable here')).toThrow('no JSON in CLI output');
  });

  it('reports exactly the migrations the remote is missing', async () => {
    const root = await project({ 'supabase/migrations/20260912150000_x.sql': 'select 1;' });
    try {
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        root,
        accessToken: 'token',
        run: () => MIGRATIONS
      });
      expect(await adapter.pendingMigrations()).toEqual(['20260912150000']);
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it("includes the shared modules in a function's digest", async () => {
    // A function whose own files did not change still changed if `_shared` did.
    // Hashing only its directory would call it unchanged on exactly the day its
    // behaviour was rewritten under it.
    const files = {
      'supabase/functions/catalog-sync/index.ts': 'export const a = 1;',
      'supabase/functions/_shared/cors.ts': 'export const cors = 1;'
    };
    const before = await project(files);
    const after = await project({
      ...files,
      'supabase/functions/_shared/cors.ts': 'export const cors = 2;'
    });
    try {
      const digest = (root: string) =>
        createSupabaseBackendAdapter({
          projectRef: 'ref',
          targetId: 'production',
          root,
          accessToken: 'token',
          run: () => ''
        }).digestOf({ kind: 'function', id: 'catalog-sync' });
      expect(await digest(before)).not.toBe(await digest(after));
    } finally {
      await removeTemporaryDirectory(before);
      await removeTemporaryDirectory(after);
    }
  });

  it('answers the compatibility question from the migration it will actually run', async () => {
    const root = await project({
      'supabase/migrations/20260912150000_safe.sql': 'alter table public.p add column note text;',
      'supabase/migrations/20260912160000_unsafe.sql': 'alter table public.p drop column note;'
    });
    try {
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        root,
        accessToken: 'token',
        run: () => ''
      });
      expect(await adapter.backwardsCompatible({ kind: 'migration', id: '20260912150000' })).toBe(
        true
      );
      expect(await adapter.backwardsCompatible({ kind: 'migration', id: '20260912160000' })).toBe(
        false
      );
      // A function replaces its own implementation and carries no schema the
      // released client depends on.
      expect(await adapter.backwardsCompatible({ kind: 'function', id: 'catalog-sync' })).toBe(
        true
      );
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('pushes migrations without touching vault secrets, and deploys functions by name', async () => {
    const root = await project({ 'supabase/migrations/20260912150000_x.sql': 'select 1;' });
    const calls: string[][] = [];
    try {
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        root,
        accessToken: 'token',
        run: args => {
          calls.push([...args]);
          if (args[0] === 'migration')
            return JSON.stringify({
              migrations: [{ local: '20260912150000', remote: '20260912150000' }]
            });
          return '';
        }
      });
      await adapter.apply({ kind: 'migration', id: '20260912150000' });
      await adapter.apply({ kind: 'function', id: 'catalog-sync' });
      expect(calls[0]).toEqual([
        'db',
        'push',
        '--linked',
        '--skip-vault',
        '--include-all',
        '--yes'
      ]);
      expect(calls[1]).toEqual(['migration', 'list', '--linked']);
      expect(calls[2]).toEqual([
        'functions',
        'deploy',
        'catalog-sync',
        '--project-ref',
        'ref',
        '--use-api'
      ]);
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('pushes a reviewed batch once, proves every member, and refreshes history on retry', async () => {
    const calls: string[][] = [];
    let applied = false;
    const adapter = createSupabaseBackendAdapter({
      projectRef: 'ref',
      targetId: 'production',
      accessToken: 'token',
      run: args => {
        calls.push([...args]);
        if (args[0] === 'db') {
          applied = true;
          return '';
        }
        return JSON.stringify({
          migrations: ['001', '002'].map(id => ({ local: id, remote: applied ? id : '' }))
        });
      }
    });
    expect(await adapter.pendingMigrations()).toEqual(['001', '002']);
    for (const id of ['001', '002']) {
      await adapter.apply({ kind: 'migration', id });
      expect(await adapter.observe({ kind: 'migration', id })).toMatchObject({
        historyPresent: true
      });
    }
    expect(calls.filter(args => args[0] === 'db')).toHaveLength(1);
    expect(calls.filter(args => args[0] === 'migration')).toHaveLength(2);
    await expect(adapter.apply({ kind: 'migration', id: 'missing' })).rejects.toThrow(
      'absent from post-push'
    );
    applied = false;
    expect(await adapter.pendingMigrations()).toEqual(['001', '002']);
    expect(await adapter.observe({ kind: 'migration', id: '001' })).toMatchObject({
      historyPresent: false
    });
    await adapter.apply({ kind: 'migration', id: '001' });
    expect(calls.filter(args => args[0] === 'db')).toHaveLength(2);
  });

  describe('a push that a busy table stops', () => {
    const LOCK =
      'ERROR: canceling statement due to lock timeout (SQLSTATE 55P03)\nAt statement: 1\nalter table x';
    /** `stops[n]` is what the n-th push fails with, and the migration it stands at. */
    function busy(stops: { error: string; at?: string; plain?: boolean }[], limits = {}) {
      let pushes = 0;
      let at = '001';
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        accessToken: 'token',
        lockStops: { total: 60, same: 15, pauseMs: 0, ...limits },
        run: args => {
          const done = pushes > 0 && pushes > stops.length;
          if (args[0] !== 'db')
            return JSON.stringify({
              migrations: ['001', '002', '003'].map(id => ({
                local: id,
                remote: done || id < at ? id : ''
              }))
            });
          const stop = stops[pushes];
          pushes += 1;
          if (!stop) return '';
          at = stop.at ?? '001';
          throw stop.plain
            ? new Error(`Command failed: npx supabase db push\n${stop.error}`)
            : Object.assign(new Error('Command failed'), {
                stdout: JSON.stringify({ error: { code: 'DbPushError', message: stop.error } })
              });
        }
      });
      return {
        apply: () => adapter.apply({ kind: 'migration', id: '001' }),
        pushes: () => pushes
      };
    }

    it('is repeated until it lands, whichever way the CLI says it', async () => {
      const push = busy([
        { error: LOCK },
        { error: LOCK, plain: true },
        { error: 'ERROR: deadlock detected (SQLSTATE 40P01)' }
      ]);
      expect(await push.apply()).toMatchObject({ ok: true });
      expect(push.pushes()).toBe(4);
    });

    it('is not repeated for another error, even one that prints the words of a lock stop', async () => {
      for (const error of [
        'ERROR: column "a" does not exist (SQLSTATE 42703)',
        'ERROR: relation "x" does not exist (SQLSTATE 42P01)\nAt statement: 1\n' +
          "raise lock_not_available using message = 'canceling statement due to lock timeout'",
        'failed to connect'
      ]) {
        const push = busy([{ error }]);
        await expect(push.apply()).rejects.toThrow(error.split('\n')[0]);
        expect(push.pushes()).toBe(1);
      }
    });

    it('gives up at the limit for one migration and at the limit for all', async () => {
      const stop = (at: string) => ({ error: LOCK, at });
      const same = busy(Array(9).fill(stop('002')), { same: 3 });
      await expect(same.apply()).rejects.toMatchObject({
        code: 'GATE_FAILED',
        message: expect.stringContaining('the last 3 at 002')
      });
      expect(same.pushes()).toBe(3);

      // A step forward starts the count for one again, not the count for all.
      const moving = ['001', '001', '002', '002', '003', '003'].map(stop);
      const all = busy(moving, { same: 3, total: 5 });
      await expect(all.apply()).rejects.toMatchObject({ code: 'GATE_FAILED' });
      expect(all.pushes()).toBe(5);
    });
  });

  it('reports the structured CLI failure without dumping its surrounding output', async () => {
    const adapter = createSupabaseBackendAdapter({
      projectRef: 'ref',
      targetId: 'production',
      accessToken: 'token',
      run: () => {
        throw Object.assign(new Error('Command failed'), {
          stdout:
            'private surrounding output\n' +
            JSON.stringify({
              _tag: 'Error',
              error: {
                code: 'LegacyDbPushMissingRemoteError',
                message: 'Missing earlier migrations',
                suggestion: 'private suggestion'
              }
            })
        });
      }
    });
    await expect(adapter.apply({ kind: 'migration', id: '001' })).rejects.toMatchObject({
      code: 'GATE_FAILED',
      message: 'Supabase LegacyDbPushMissingRemoteError: Missing earlier migrations'
    });
  });

  it('observes a migration as present only once the remote history has it', async () => {
    const root = await project({ 'supabase/migrations/20260912150000_x.sql': 'select 1;' });
    try {
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        root,
        accessToken: 'token',
        run: () => MIGRATIONS
      });
      expect(await adapter.observe({ kind: 'migration', id: '20260907140000' })).toMatchObject({
        historyPresent: true,
        postconditionsPass: true,
        targetId: 'production'
      });
      // Present locally, absent remotely: the apply did not take.
      expect(await adapter.observe({ kind: 'migration', id: '20260912150000' })).toMatchObject({
        historyPresent: false,
        postconditionsPass: false
      });
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('tells a deployed function from one that is deployed and not serving', async () => {
    const root = await project({
      'supabase/functions/catalog-sync/index.ts': 'export const a = 1;'
    });
    try {
      const adapter = createSupabaseBackendAdapter({
        projectRef: 'ref',
        targetId: 'production',
        root,
        accessToken: 'token',
        run: () => FUNCTIONS
      });
      expect(await adapter.observe({ kind: 'function', id: 'catalog-sync' })).toMatchObject({
        historyPresent: true,
        postconditionsPass: true
      });
      expect(await adapter.observe({ kind: 'function', id: 'preview-warm' })).toMatchObject({
        historyPresent: true,
        postconditionsPass: false
      });
      expect(await adapter.observe({ kind: 'function', id: 'never-deployed' })).toMatchObject({
        historyPresent: false,
        provenAbsent: true
      });
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('refuses to exist without a destination or a way to reach it', () => {
    expect(() =>
      createSupabaseBackendAdapter({ projectRef: '', targetId: 'production', accessToken: 'token' })
    ).toThrow('no project ref');
    expect(() =>
      createSupabaseBackendAdapter({ projectRef: 'ref', targetId: 'production', accessToken: '' })
    ).toThrow('no Supabase access token');
  });
});
