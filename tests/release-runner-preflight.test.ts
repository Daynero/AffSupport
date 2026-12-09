import { execFileSync } from 'node:child_process';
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
  fastGatesEnv,
  preflightGateIds,
  prettierTargets,
  runFastGates,
  STATIC_GATE_COMMAND,
  STATIC_TIMEOUT_MS,
  unformattedFiles
} from '../scripts/lib/release/fast-gates.mjs';
import { gateIdsFor, parseArgs } from '../scripts/verify-all.mjs';
import { environmentPreflightApplies, runPreflight } from '../scripts/release-runner.mjs';
import { resolveIntent } from '../scripts/lib/release/intent.mjs';
import { sandboxIntent } from './support/release-runner/fixtures';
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

  it('invokes exactly the gates it claims, and never the suite', async () => {
    // Until 1.8.2 the command said `--group=static`, which verify-all ignored:
    // the claim above held while the command ran the whole fast form.
    const [script, ...argv] = STATIC_GATE_COMMAND;
    expect(script).toBe('scripts/verify-all.mjs');
    const args = parseArgs(argv);
    expect(args).toMatchObject({ form: 'fast', gates: 'static' });
    const invoked = gateIdsFor(args.form as 'fast', args.gates);
    expect(invoked).not.toContain('suite');
    expect([...invoked].sort()).toEqual([...(await preflightGateIds())].sort());
  });

  it('runs the gates with TMPDIR on the internal disk, whatever the worker was given', async () => {
    // The worker's TMPDIR is the USB release volume; the suite's fsyncs there
    // ran into their own timeouts and failed gate:static twice in 1.8.2.
    const directory = await mkdtemp(join(tmpdir(), 'preflight-gates-env-'));
    try {
      const seen: NodeJS.ProcessEnv[] = [];
      const staticTimeouts: number[] = [];
      const result = await runFastGates({
        cwd: directory,
        sourceSha: 'a'.repeat(40),
        base: null,
        gateIds: ['format'],
        env: { TMPDIR: '/Volumes/Release/tmp', SOTY_KEEP: '1' },
        runner: async (
          _command: string,
          args: string[],
          options: { env: NodeJS.ProcessEnv; timeoutMs: number }
        ) => {
          seen.push(options.env);
          if (args.includes('--gates=static')) staticTimeouts.push(options.timeoutMs);
          return { ok: true, output: '', durationMs: 1 };
        }
      });
      expect(result.ok).toBe(true);
      expect(seen.length).toBeGreaterThan(0);
      for (const env of seen) {
        expect(env.SOTY_KEEP).toBe('1');
        if (process.platform !== 'win32') expect(env.TMPDIR).toBe('/tmp');
      }
      // The static group is about 5 minutes; its bound is a hang guard sized
      // for that, not for the suite (which takes about 50 on the release Mac).
      expect(staticTimeouts).toEqual([STATIC_TIMEOUT_MS]);
      expect(STATIC_TIMEOUT_MS).toBeGreaterThanOrEqual(15 * 60_000);
      expect(STATIC_TIMEOUT_MS).toBeLessThan(30 * 60_000);
    } finally {
      await removeTemporaryDirectory(directory);
    }
    expect(fastGatesEnv({ TMPDIR: '/Volumes/Release/tmp' }, 'darwin').TMPDIR).toBe('/tmp');
    expect(fastGatesEnv({ TMPDIR: 'C:\\Temp' }, 'win32').TMPDIR).toBe('C:\\Temp');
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
      // Its own two-commit history: a CI checkout is shallow and has neither
      // the release tags nor old commits, so the repository's own cannot be used.
      const repo = join(directory, 'repo');
      await mkdir(join(repo, 'scripts'), { recursive: true });
      // The contracts pass runs the contract tests that exist in the checkout.
      await mkdir(join(repo, 'tests'), { recursive: true });
      await writeFile(join(repo, 'tests', 'workflow-contract.test.ts'), '');
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          [
            '-c',
            'user.name=t',
            '-c',
            'user.email=t@example.invalid',
            '-c',
            'commit.gpgsign=false',
            ...args
          ],
          { cwd: repo, encoding: 'utf8' }
        ).trim();
      git('init', '-q');
      await writeFile(join(repo, 'README.md'), 'base\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      git('tag', 'v0.0.1');
      await writeFile(join(repo, 'scripts', 'x.mjs'), 'export const x = 1;\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'change');
      const cacheDirectory = join(directory, 'cache');
      const calls: string[] = [];
      const sha = git('rev-parse', 'HEAD');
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
      // The change touched a formatted and linted file, so all passes run.
      const failed = await runFastGates({
        cwd: repo,
        sourceSha: sha,
        base: 'v0.0.1',
        gateIds: ['format'],
        cacheDirectory,
        runner: runner({ prettier: false })
      });
      expect(failed).toMatchObject({ ok: false, cached: false });
      expect(calls).toEqual(['prettier']);
      expect(failed.summary).toContain('scripts/x.mjs');

      calls.length = 0;
      const passed = await runFastGates({
        cwd: repo,
        sourceSha: sha,
        base: 'v0.0.1',
        gateIds: ['format'],
        cacheDirectory,
        runner: runner({})
      });
      expect(passed).toMatchObject({ ok: true, cached: false });
      expect(calls).toEqual(['prettier', 'eslint', 'contracts', 'static']);

      calls.length = 0;
      const again = await runFastGates({
        cwd: repo,
        sourceSha: sha,
        base: 'v0.0.1',
        gateIds: ['format'],
        cacheDirectory,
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

describe('preflight answers what start will act on', () => {
  it('asks the machine with the intent, and reads the backend plan the worker will apply', async () => {
    // 1.8.2: preflight asked without the intent and without the plan, and said
    // "no updater" and an empty plan for a release with both.
    const directory = await mkdtemp(join(tmpdir(), 'preflight-parity-'));
    const previous = process.env.SOTY_RELEASE_RUNNER_DIR;
    process.env.SOTY_RELEASE_RUNNER_DIR = directory;
    try {
      const planPath = join(directory, 'backend-plan.json');
      await writeFile(
        planPath,
        JSON.stringify({
          changes: [
            {
              id: '20261209000000_parity',
              kind: 'migration',
              digest: 'c'.repeat(64),
              targetId: sandboxIntent.targetId,
              position: 'before-readiness',
              compatibleWithPrevious: true
            }
          ]
        })
      );
      const intent = resolveIntent({ ...sandboxIntent, nativeUpdates: 'qualify' });
      const requests: Array<Record<string, unknown>> = [];
      const available = { inspect: async () => ({ ok: true }) };
      const { ok, data } = await runPreflight(intent, {
        bindings: {
          [sandboxIntent.targetId]: {
            kind: 'sandbox',
            bindingId: sandboxIntent.targetId,
            repository: 'example/sandbox',
            releaseRepository: 'example/sandbox-releases',
            siteOrigin: 'https://sandbox.example.test',
            cloudflareProject: 'sandbox-pages',
            supabaseProject: 'sandbox-db',
            signingKeyFingerprint: 'sandbox-public',
            artifactUrlBase: 'https://example.test/sandbox'
          }
        },
        env: {
          ...process.env,
          SOTY_RELEASE_ENV_PREFLIGHT: '1',
          SOTY_RELEASE_BACKEND_PLAN: planPath
        },
        dependencies: () => ({ probe: available, bridge: available }),
        inspect: async request => {
          requests.push(request);
          return {
            ok: true,
            checks: [],
            nativeUpdates: { policy: 'deferred', reason: 'intent-qualify' }
          };
        }
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        intent: { nativeUpdates: 'qualify', runId: sandboxIntent.runId },
        sourceSha: sandboxIntent.sourceSha,
        unattended: true,
        resumedWithoutDecision: false
      });
      expect(data.backendPlan.changes.map((change: { id: string }) => change.id)).toEqual([
        '20261209000000_parity'
      ]);
      expect(data.environment).toMatchObject({ nativeUpdates: { reason: 'intent-qualify' } });
      expect(data.failures).toEqual([]);
      expect(ok).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.SOTY_RELEASE_RUNNER_DIR;
      else process.env.SOTY_RELEASE_RUNNER_DIR = previous;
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
    expect(matching).not.toHaveProperty('attention');
  });
});

describe('the macOS updater, decided at start (after 1.8.1)', () => {
  const sha = 'b'.repeat(40);
  const read = async (file: string, wanted: string) => {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (value.sourceSha !== wanted) throw new Error('NATIVE_UPDATE_QUALIFICATION_REQUIRED');
    return value;
  };

  it('ships without the updater unless a record exists or the intent plans one', async () => {
    const plan = await import('../scripts/lib/release/native-updates-plan.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'preflight-native-'));
    try {
      const deferredEnv = { SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote' };
      const directories = [join(directory, 'native-update-qualification')];
      // The env's deferral alone is what stopped 1.8.1: it no longer turns the updater on.
      const unplanned = await plan.resolveNativeUpdates({
        intent: { sourceSha: sha },
        env: deferredEnv,
        directories,
        read
      });
      expect(unplanned).toEqual({ policy: 'disabled', record: null, reason: 'not-planned' });
      expect(plan.nativeUpdatesCheck(unplanned, { sourceSha: sha })).toMatchObject({
        severity: 'info',
        ok: true
      });

      const planned = await plan.resolveNativeUpdates({
        intent: { sourceSha: sha, nativeUpdates: 'qualify' },
        env: deferredEnv,
        directories,
        read
      });
      expect(planned.policy).toBe('deferred');
      expect(plan.nativeUpdatesCheck(planned, { sourceSha: sha })).toMatchObject({
        attention: true
      });

      await mkdir(directories[0]);
      await writeFile(
        join(directories[0], 'other-qualification.json'),
        JSON.stringify({ sourceSha: 'c'.repeat(40) })
      );
      await writeFile(
        join(directories[0], 'native-update-qualification.json'),
        JSON.stringify({ sourceSha: sha })
      );
      const recorded = await plan.resolveNativeUpdates({
        intent: { sourceSha: sha },
        env: {},
        directories,
        read
      });
      expect(recorded).toMatchObject({ policy: 'enabled', reason: 'record' });
      expect(plan.nativeUpdatesCheck(recorded, { sourceSha: sha }).fix).toBeNull();

      // The owner's off switch wins over a record.
      expect(
        (
          await plan.resolveNativeUpdates({
            intent: { sourceSha: sha },
            env: { SOTY_NATIVE_UPDATES: 'disabled' },
            directories,
            read
          })
        ).policy
      ).toBe('disabled');
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  it('freezes the first answer and hands every step the matching env', async () => {
    const plan = await import('../scripts/lib/release/native-updates-plan.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'preflight-native-frozen-'));
    try {
      const first = plan.freezeNativeUpdates(
        directory,
        { policy: 'disabled', record: null, reason: 'not-planned' },
        { sourceSha: sha }
      );
      const second = plan.freezeNativeUpdates(
        directory,
        { policy: 'enabled', record: '/r.json', reason: 'record' },
        { sourceSha: sha }
      );
      expect(second.policy).toBe('disabled');
      expect(first.policy).toBe('disabled');
      expect(plan.readFrozenNativeUpdates(directory)?.policy).toBe('disabled');

      const env: Record<string, string> = {
        SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote',
        SOTY_NATIVE_UPDATE_QUALIFICATION: '/stale.json'
      };
      plan.applyNativeUpdates(env, first);
      expect(env).toEqual({ SOTY_NATIVE_UPDATES: 'disabled' });
      plan.applyNativeUpdates(env, { policy: 'enabled', record: '/r.json', reason: 'record' });
      expect(env).toEqual({ SOTY_NATIVE_UPDATE_QUALIFICATION: '/r.json' });
      plan.applyNativeUpdates(env, { policy: 'deferred', record: null, reason: 'intent-qualify' });
      expect(env).toEqual({ SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote' });
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('the updater decision, at the edges', () => {
  it('keeps what the env said for a run begun before decisions were frozen', async () => {
    const plan = await import('../scripts/lib/release/native-updates-plan.mjs');
    expect(
      plan.legacyNativeUpdates({ SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote' })
    ).toMatchObject({
      policy: 'deferred',
      reason: 'legacy-env'
    });
    expect(plan.legacyNativeUpdates({ SOTY_NATIVE_UPDATES: 'disabled' }).policy).toBe('disabled');
    expect(plan.legacyNativeUpdates({}).policy).toBe('enabled');
  });

  it('notices a tracked env overlay that would beat the decision', async () => {
    const plan = await import('../scripts/lib/release/native-updates-plan.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'preflight-native-overlay-'));
    try {
      await mkdir(join(directory, 'config'));
      await writeFile(join(directory, 'config/production.env'), 'VITE_X=1\n');
      expect(plan.overlaysSettingNativeUpdates(directory)).toEqual([]);
      await writeFile(
        join(directory, 'config/production.env'),
        'VITE_X=1\nSOTY_NATIVE_UPDATES=disabled\n'
      );
      expect(plan.overlaysSettingNativeUpdates(directory)).toEqual(['config/production.env']);
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('the hourly channel question', () => {
  it('marks an answer production never gave as unverified, and a real answer as not', async () => {
    const { checkChannelProduction } = await import('../scripts/lib/release/channel-preflight.mjs');
    const binding = { previewSiteOrigin: 'https://next.example', siteOrigin: 'https://example' };
    const production = { version: '1.8.1', outputDigest: 'a'.repeat(64) };
    const silent = await checkChannelProduction({
      root: '/nowhere',
      binding,
      statusImpl: async () => ({ state: { production }, live: { production: null } })
    });
    expect(silent).toMatchObject({ attention: true, unverified: true });
    const broken = await checkChannelProduction({
      root: '/nowhere',
      binding,
      statusImpl: async () => {
        throw new Error('CHANNEL_STATE_INVALID');
      }
    });
    expect(broken).toMatchObject({ unverified: true });
    const drifted = await checkChannelProduction({
      root: '/nowhere',
      binding,
      statusImpl: async () => ({ state: { production }, live: { production: false } })
    });
    expect(drifted).toMatchObject({ attention: true });
    expect(drifted).not.toHaveProperty('unverified');
  });
});

describe('the updater decision meets the Mac build path', () => {
  it('refuses an updater qualified at packaging when the Mac is built on GitHub', async () => {
    const { nativeUpdatesReady } = await import('../scripts/lib/release/preflight-env.mjs');
    const plan = await import('../scripts/lib/release/native-updates-plan.mjs');
    const decision = { policy: 'enabled', record: '/r.json', reason: 'record' };
    const cloud = await nativeUpdatesReady({
      cwd: '/nowhere',
      sourceSha: 'b'.repeat(40),
      env: {},
      decision,
      plan
    });
    expect(cloud).toMatchObject({ ok: false, id: 'native-updates' });
    expect(cloud.fix).toContain('SOTY_RELEASE_MACOS_BUILD=local');
    const off = await nativeUpdatesReady({
      cwd: '/nowhere',
      sourceSha: 'b'.repeat(40),
      env: {},
      decision: { policy: 'disabled', record: null, reason: 'not-planned' },
      plan
    });
    expect(off).toMatchObject({ ok: true, id: 'native-updates' });
  });
});
