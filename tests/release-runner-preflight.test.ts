import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkDisk,
  checkPrivateInputs,
  checkReleaseMode,
  foreignBetaServices,
  mergePreflightChecks,
  portInUse,
  REQUIRED_ENV_FILES,
  REQUIRED_KEYS,
  writePreflightReport
} from '../scripts/lib/release/preflight-env.mjs';
import {
  cacheKey,
  DEFERRED_FAST_GATES,
  eslintTargets,
  failedGateOf,
  preflightGateIds,
  prettierTargets,
  runFastGates,
  unformattedFiles
} from '../scripts/lib/release/fast-gates.mjs';
import { gateIdsFor } from '../scripts/verify-all.mjs';
import { environmentPreflightApplies } from '../scripts/release-runner.mjs';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const GIB = 1024 ** 3;

describe('release preflight: the machine', () => {
  it('names the missing key, env file or Intel input, and where to put it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'preflight-inputs-'));
    try {
      const missing = await checkPrivateInputs({ cwd: root });
      expect(missing).toMatchObject({ ok: false, severity: 'error', id: 'private-inputs' });
      expect(missing.message).toContain('config/keys/release-manifest.private.pem');
      expect(missing.message).toContain('release/inputs/x64/approved-inputs.json');
      expect(missing.fix).toContain(root);

      await mkdir(join(root, 'config/keys'), { recursive: true });
      await mkdir(join(root, 'release/inputs/x64'), { recursive: true });
      for (const name of REQUIRED_KEYS) await writeFile(join(root, 'config/keys', name), 'k');
      for (const name of REQUIRED_ENV_FILES) await writeFile(join(root, name), 'A=1\n');
      await writeFile(join(root, 'release/inputs/x64/approved-inputs.json'), '{}');
      expect(await checkPrivateInputs({ cwd: root })).toMatchObject({ ok: true });
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('refuses a build volume short of space with the numbers, and passes one with room', () => {
    const short = checkDisk({
      workDirectory: '/work',
      read: target => (target === '/' ? 50 * GIB : 7 * GIB)
    });
    expect(short).toMatchObject({ ok: false, id: 'disk' });
    expect(short.message).toContain('7.0 ГБ');
    expect(short.message).toContain('20.0 ГБ');
    expect(checkDisk({ workDirectory: '/work', read: () => 30 * GIB })).toMatchObject({ ok: true });
    expect(
      checkDisk({ workDirectory: '/work', read: target => (target === '/' ? 1 * GIB : 30 * GIB) })
    ).toMatchObject({ ok: false, message: expect.stringContaining('системному') });
  });

  it('sees a port somebody listens on', async () => {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };
    try {
      expect(await portInUse(port)).toBe(true);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    expect(await portInUse(port)).toBe(false);
  });

  it("counts another run's live beta stack as foreign and its own or a dead one as not", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'preflight-beta-'));
    try {
      const record = (ownerRunId: string, ownerPid: number) =>
        JSON.stringify({ schemaVersion: 1, stackStarted: true, runId: ownerRunId, ownerPid });
      await writeFile(join(directory, 'beta-service.json'), record('other-run', process.pid));
      expect(foreignBetaServices([directory], 'this-run')).toHaveLength(1);
      expect(foreignBetaServices([directory], 'other-run')).toHaveLength(0);
      // A pid above the platform maximum never existed: a receipt, not a stack.
      await writeFile(join(directory, 'beta-service.json'), record('other-run', 4_194_304));
      expect(foreignBetaServices([directory], 'this-run')).toHaveLength(0);
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  it('refuses while another live release holds the machine', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'preflight-mode-'));
    const file = join(directory, 'mode.json');
    try {
      const env = { SOTY_RELEASE_MODE_FILE: file };
      await writeFile(file, JSON.stringify({ runId: 'aaaaaaaa-other', pid: process.pid }));
      expect(checkReleaseMode({ runId: 'mine', env })).toMatchObject({ ok: false });
      expect(checkReleaseMode({ runId: 'aaaaaaaa-other', env })).toMatchObject({ ok: true });
      await writeFile(file, JSON.stringify({ runId: 'aaaaaaaa-other', pid: 4_194_304 }));
      expect(checkReleaseMode({ runId: 'mine', env })).toMatchObject({ ok: true });
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  it('writes preflight.json in the shape the monitor reads, and merges later checks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'preflight-report-'));
    try {
      const check = (id: string, ok: boolean) => ({
        id,
        ok,
        severity: ok ? 'info' : 'error',
        message: id,
        fix: null,
        durationMs: 1
      });
      await writePreflightReport(directory, {
        runId: 'run',
        sourceSha: 'a'.repeat(40),
        report: { checks: [check('disk', true)] }
      });
      await mergePreflightChecks(directory, {
        runId: 'run',
        sourceSha: 'a'.repeat(40),
        checks: [check('gate:static', false)]
      });
      const report = JSON.parse(await readFile(join(directory, 'preflight.json'), 'utf8'));
      expect(report).toMatchObject({ schemaVersion: 1, runId: 'run', ok: false });
      expect(report.checks.map((entry: { id: string }) => entry.id)).toEqual([
        'disk',
        'gate:static'
      ]);
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  it('checks a real target and leaves sandbox rehearsals alone unless told', () => {
    expect(environmentPreflightApplies({ targetKind: 'production' }, {})).toBe(true);
    expect(environmentPreflightApplies({ targetKind: 'sandbox' }, {})).toBe(false);
    expect(
      environmentPreflightApplies({ targetKind: 'production' }, { SOTY_RELEASE_DRY_RUN: '1' })
    ).toBe(false);
    expect(
      environmentPreflightApplies({ targetKind: 'sandbox' }, { SOTY_RELEASE_ENV_PREFLIGHT: '1' })
    ).toBe(true);
  });
});

describe('release preflight: CI fast gates', () => {
  /**
   * The claim "preflight runs what Windows CI runs first" is only true while
   * the lists agree. A gate added to CI's fast form fails here until somebody
   * decides whether preflight runs it or why it does not.
   */
  it('covers every fast gate CI runs, except the ones it names and explains', async () => {
    const ci = gateIdsFor('fast');
    const preflight = await preflightGateIds();
    const deferred = Object.keys(DEFERRED_FAST_GATES);
    expect([...preflight, ...deferred].sort()).toEqual([...ci].sort());
    for (const id of deferred) expect(ci).toContain(id);
    // The static group is what preflight invokes; it must hold exactly these.
    for (const id of ['format', 'lint', 'typecheck:projects', 'design-tokens', 'tailwind-classes'])
      expect(preflight).toContain(id);
  });

  it('narrows changed files to what format:check and lint cover', () => {
    const changed = [
      'apps/web/src/a.tsx',
      'scripts/b.mjs',
      'docs/c.md',
      'release/automation/d.json',
      'package.json',
      'supabase/migrations/1.sql',
      'tests/e.test.ts'
    ];
    expect(prettierTargets(changed)).toEqual([
      'apps/web/src/a.tsx',
      'scripts/b.mjs',
      'docs/c.md',
      'package.json',
      'tests/e.test.ts'
    ]);
    expect(eslintTargets(changed)).toEqual([
      'apps/web/src/a.tsx',
      'scripts/b.mjs',
      'tests/e.test.ts'
    ]);
  });

  it('reads the files prettier refused and the gate verify-all names', () => {
    expect(
      unformattedFiles(
        'Checking formatting...\n[warn] tests/a.test.ts\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.\n'
      )
    ).toEqual(['tests/a.test.ts']);
    expect(failedGateOf('verify (fast) FAILED at gate: typecheck:tests\n  error TS2322')).toBe(
      'typecheck:tests'
    );
  });

  it('stops at the cheapest failing pass and caches only a full pass', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'preflight-gates-'));
    try {
      const calls: string[] = [];
      const sha = '56d08cf2a2cb09b460e93e43e6348ebf2e350fc7';
      const runner = (verdicts: Record<string, boolean>) => async (command: string) => {
        const name = command.endsWith('prettier')
          ? 'prettier'
          : command.endsWith('eslint')
            ? 'eslint'
            : command.endsWith('vitest')
              ? 'contracts'
              : 'static';
        calls.push(name);
        return {
          ok: verdicts[name] ?? true,
          output: verdicts[name] === false ? '[warn] scripts/x.mjs\n' : '',
          durationMs: 1
        };
      };
      // v1.8.0 -> v1.8.1 touched formatted and linted files, so all passes run.
      const failed = await runFastGates({
        cwd: process.cwd(),
        sourceSha: sha,
        base: 'v1.8.0',
        gateIds: ['format'],
        cacheDirectory: directory,
        runner: runner({ prettier: false })
      });
      expect(failed).toMatchObject({ ok: false, cached: false });
      expect(calls).toEqual(['prettier']);
      expect(failed.summary).toContain('scripts/x.mjs');

      calls.length = 0;
      const passed = await runFastGates({
        cwd: process.cwd(),
        sourceSha: sha,
        base: 'v1.8.0',
        gateIds: ['format'],
        cacheDirectory: directory,
        runner: runner({})
      });
      expect(passed).toMatchObject({ ok: true, cached: false });
      expect(calls).toEqual(['prettier', 'eslint', 'contracts', 'static']);

      calls.length = 0;
      const again = await runFastGates({
        cwd: process.cwd(),
        sourceSha: sha,
        base: 'v1.8.0',
        gateIds: ['format'],
        cacheDirectory: directory,
        runner: runner({})
      });
      expect(again).toMatchObject({ ok: true, cached: true });
      expect(calls).toEqual([]);
      // A different gate list is a different question.
      expect(cacheKey(sha, ['format'])).not.toBe(cacheKey(sha, ['format', 'lint']));
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('the channel, before promote needs it', () => {
  const binding = { previewSiteOrigin: 'https://next.example', siteOrigin: 'https://example' };
  const recorded = { version: '1.7.2', outputDigest: 'a'.repeat(64) };

  it('says production drifted from the channel as attention, with what to do', async () => {
    const { checkChannelProduction } = await import('../scripts/lib/release/channel-preflight.mjs');
    const drifted = await checkChannelProduction({
      root: '/nowhere',
      binding,
      statusImpl: async () => ({ state: { production: recorded }, live: { production: false } })
    });
    expect(drifted).toMatchObject({ ok: true, attention: true, severity: 'warning' });
    expect(drifted.fix).toContain('adopt-live');
    const matching = await checkChannelProduction({
      root: '/nowhere',
      binding,
      statusImpl: async () => ({ state: { production: recorded }, live: { production: true } })
    });
    expect(matching).toMatchObject({ ok: true, severity: 'info' });
    expect(matching.attention).toBeUndefined();
  });

  it('asks for the updater qualification only when it is deferred and not lying ready', async () => {
    const { checkPromoteQualification } =
      await import('../scripts/lib/release/channel-preflight.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'preflight-qualification-'));
    try {
      const sha = 'b'.repeat(40);
      const deferred = { SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote' };
      const read = async (file: string, wanted: string) => {
        const value = JSON.parse(await readFile(file, 'utf8'));
        if (value.sourceSha !== wanted) throw new Error('NATIVE_UPDATE_QUALIFICATION_REQUIRED');
        return value;
      };
      expect(
        await checkPromoteQualification({ sourceSha: sha, env: {}, directories: [directory], read })
      ).toMatchObject({ ok: true, severity: 'info' });
      const missing = await checkPromoteQualification({
        sourceSha: sha,
        env: deferred,
        directories: [directory],
        read
      });
      expect(missing).toMatchObject({ ok: true, attention: true });
      expect(missing.fix).toContain('--native-update-qualification');
      await writeFile(
        join(directory, 'other-qualification.json'),
        JSON.stringify({ sourceSha: 'c'.repeat(40) })
      );
      await writeFile(
        join(directory, 'native-update-qualification.json'),
        JSON.stringify({ sourceSha: sha })
      );
      const found = await checkPromoteQualification({
        sourceSha: sha,
        env: deferred,
        directories: [directory],
        read
      });
      expect(found).toMatchObject({ ok: true, severity: 'info' });
      expect(found.attention).toBeUndefined();
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});
