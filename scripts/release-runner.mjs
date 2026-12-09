#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { appendFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { readIntent } from './lib/release/intent.mjs';
import { cancelRun, initialRun, resumeRun, transition } from './lib/release/state.mjs';
import { preflight } from './lib/release/preflight.mjs';
import { installedDependencies } from './lib/release/dependencies.mjs';
import { acquireOwnership, registerChild } from './lib/release/ownership.mjs';
import { loadSnapshot, runDirectory, runnerRoot, saveSnapshot } from './lib/release/store.mjs';
import { WORKER_EXIT, WORKER_LOG, workerHealth } from './lib/release/worker-health.mjs';
import { releaseMetrics } from './lib/release/metrics.mjs';
import { STEP_IDS, stepDefinition } from './lib/release/steps.mjs';
import { startSupervisedWorker, waitForWorkerReady } from './lib/release/supervisor.mjs';
import { readJournal } from './lib/release/journal.mjs';
import { processIdentity } from './lib/release/target-ownership.mjs';

/**
 * The whole command surface of the release runner.
 *
 * Six commands, one envelope, and exit codes that mean something a script can
 * branch on: accepted is not completed, waiting is not failure, and cancelled is
 * neither. That distinction is the point. A release on a slow machine spends
 * most of its life waiting — for the machine, for a workflow, for a download —
 * and a caller that cannot tell waiting from broken will either poll a dead run
 * forever or abandon a healthy one.
 */

/**
 * Exit codes from contracts/cli.md.
 *
 * `ACTIVE` covers every state a run can still leave on its own, including
 * resource waits, which are ordinary progress rather than a problem.
 */
const EXIT = Object.freeze({
  ACCEPTED: 0,
  BLOCKED: 1,
  INVALID: 2,
  ACTIVE: 3,
  CANCELLED: 4
});

/**
 * Whether `start` checks the machine first.
 *
 * Always for a real target. A sandbox rehearsal and a dry run substitute their
 * own destinations and need none of the keys, ports or inputs; forcing it
 * either way is for tests and for a person who knows why.
 */
export function environmentPreflightApplies(intent, env = process.env) {
  if (env.SOTY_RELEASE_ENV_PREFLIGHT === '1') return true;
  if (env.SOTY_RELEASE_ENV_PREFLIGHT === '0') return false;
  return intent.targetKind !== 'sandbox' && env.SOTY_RELEASE_DRY_RUN !== '1';
}

/**
 * Begun before start froze the updater decision: a run that exists and was
 * not merely refused by the environment preflight (which freezes nothing).
 *
 * @param {{lastError?: {code?: string} | null} | null | undefined} previous
 */
export function legacyRunOf(previous) {
  return Boolean(previous) && previous?.lastError?.code !== 'PREFLIGHT_REFUSED';
}

/**
 * What `start` and `preflight` both ask the machine, built in one place.
 *
 * `preflight` used to ask without the intent, so it answered for a release
 * that does not qualify the macOS updater ("без автооновлення") while `start`,
 * with the intent, froze `deferred/intent-qualify` (1.8.2).
 *
 * @param {any} intent
 * @param {{previous?: any, cwd?: string, env?: NodeJS.ProcessEnv}} [options]
 */
export function environmentRequest(
  intent,
  { previous = null, cwd = process.cwd(), env = process.env } = {}
) {
  return {
    cwd,
    env,
    sourceSha: intent.sourceSha,
    runId: intent.runId,
    runnerRoot: runnerRoot(),
    unattended: true,
    intent,
    resumedWithoutDecision: legacyRunOf(previous)
  };
}

/**
 * The backend plan the worker will apply, read the way the worker reads it
 * (`SOTY_RELEASE_BACKEND_PLAN`, relative to the working directory both share).
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function readBackendPlan(env = process.env) {
  return env.SOTY_RELEASE_BACKEND_PLAN
    ? JSON.parse(await readFile(env.SOTY_RELEASE_BACKEND_PLAN, 'utf8'))
    : null;
}

/**
 * `preflight`: the answer `start` would act on, without acting.
 *
 * Same intent, same backend plan, same machine checks. It read neither the
 * plan nor the intent before 1.8.2 and showed an empty plan and no updater for
 * a release with 25 migrations, 24 functions and a planned qualification.
 *
 * @param {any} intent
 * @param {{
 *   bindings: unknown,
 *   env?: NodeJS.ProcessEnv,
 *   cwd?: string,
 *   dependencies?: () => {probe: {inspect: () => Promise<any>}, bridge: {inspect: () => Promise<any>}},
 *   inspect?: (request: ReturnType<typeof environmentRequest>) => Promise<{ok: boolean, checks: any[], nativeUpdates?: unknown}>
 * }} options
 */
export async function runPreflight(
  intent,
  {
    bindings,
    env = process.env,
    cwd = process.cwd(),
    dependencies = () => installedDependencies(env),
    inspect
  }
) {
  const { probe, bridge } = dependencies();
  const backendPlan = await readBackendPlan(env);
  const result = await preflight(intent, { bindings, probe, bridge, backendPlan });
  const previous = await loadSnapshot(intent.runId).catch(error => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  const ask =
    inspect ??
    (request =>
      import('./lib/release/preflight-env.mjs').then(module =>
        module.inspectReleaseEnvironment(request)
      ));
  // The same machine checks `start` makes, so a person can ask first.
  const environment = environmentPreflightApplies(intent, env)
    ? await ask(environmentRequest(intent, { previous, cwd, env }))
    : null;
  const environmentFailures = (environment?.checks ?? [])
    .filter(check => !check.ok)
    .map(check => ({
      code: 'PREFLIGHT_REFUSED',
      subject: check.message,
      fix: check.fix,
      check: check.id
    }));
  const failures = [...result.failures, ...environmentFailures];
  const ok = failures.length === 0;
  return {
    ok,
    // Heavy prerequisites are reported, never performed: preflight reads.
    data: {
      ...result,
      ok,
      failures,
      environment,
      scheduledWork: STEP_IDS.filter(id => stepDefinition(id).heavy)
    }
  };
}

/** How long the worker has to acknowledge its start. */
const READY_TIMEOUT_MS = Number(process.env.SOTY_RELEASE_READY_TIMEOUT_MS) || 10_000;
/**
 * How long `start` watches the worker through provisioning.
 *
 * The worker acknowledges on its first line, then builds its checkout: `git
 * worktree add`, the dependency comparison, the private files, the shared
 * build. Every death on 06.12 happened in there, minutes after "accepted". So
 * `start` answers when the worker has reached its loop (its first heartbeat),
 * or has died -- with its own sentence -- or when this bound runs out, in which
 * case the run is accepted and still provisioning (`status` follows it).
 *
 * The bound fits inside the callers' own: a two-minute shell tool call, and the
 * release controller's sixty-second `exec`, which passes a shorter one. The
 * machine checks before the spawn already catch what used to kill the worker
 * here; this catches what nobody predicted.
 */
const START_WATCH_MS = Number(process.env.SOTY_RELEASE_START_WATCH_MS ?? 90_000);

/**
 * Resolves with the worker's health if it dies before its first heartbeat,
 * else null (it reached its loop, finished cleanly, or the bound ran out).
 *
 * @param {{exited?: () => object | null}} worker
 * @param {string} directory
 * @param {number} windowMs
 */
export async function watchEarlyExit(worker, directory, windowMs) {
  const deadline = Date.now() + windowMs;
  const heartbeat = path.join(directory, 'worker-heartbeat.json');
  while (Date.now() < deadline) {
    const status = /** @type {{code?: number | null} | null} */ (worker.exited?.() ?? null);
    // A clean exit is a run that finished quickly, not one that died.
    if (status && status.code === 0) return null;
    if (status) {
      // Give the exit handler's synchronous write a moment to land.
      await new Promise(resolve => setTimeout(resolve, 50));
      const health = workerHealth(directory);
      return {
        ...health,
        exitStatus: status,
        reason: health.exit?.reason ?? health.lastLines.at(-1) ?? 'the worker exited without a word'
      };
    }
    if (existsSync(heartbeat)) return null;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return null;
}

const ACTIVE_STATES = new Set([
  'draft',
  'preflight',
  'queued',
  'running',
  'waiting_resource',
  'waiting_remote',
  'reconciling',
  'cancelling'
]);

/** @param {{ok: boolean, command: string, runId?: string | null, state?: string | null, data?: unknown, error?: unknown}} value */
export function envelope({ ok, command, runId = null, state = null, data = null, error = null }) {
  return {
    schemaVersion: 1,
    ok,
    command,
    runId,
    state,
    generatedAt: new Date().toISOString(),
    data,
    error
  };
}

export function printEnvelope(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** Report tells the caller what happened; its exit code tells a script what to do next. */
export function reportExitCode(state) {
  if (state === 'completed') return EXIT.ACCEPTED;
  if (state === 'cancelled') return EXIT.CANCELLED;
  if (ACTIVE_STATES.has(state)) return EXIT.ACTIVE;
  return EXIT.BLOCKED;
}

/**
 * What `status` puts in `data` beyond the raw snapshot.
 *
 * Read locally, with no network call: the phase the run is in, what it is
 * waiting for and until when, and where the result will be. A status command
 * that had to ask GitHub how a run was doing would be unusable exactly when it
 * matters — offline, rate-limited, or mid-outage.
 */
export function statusProjection(snapshot) {
  const completed = new Set(snapshot.completedSteps ?? []);
  const nextStep = STEP_IDS.find(id => !completed.has(id)) ?? null;
  return {
    phase: snapshot.currentStep ?? nextStep,
    completedSteps: snapshot.completedSteps ?? [],
    remainingSteps: STEP_IDS.filter(id => !completed.has(id)),
    resourceClass: nextStep ? stepDefinition(nextStep).resourceClass : null,
    waiting:
      snapshot.state === 'waiting_resource' || snapshot.state === 'waiting_remote'
        ? {
            reason: snapshot.waitReason ?? snapshot.state,
            nextCheckAt: snapshot.nextCheckAt ?? null
          }
        : null,
    publicationState: snapshot.publicationState ?? 'none',
    resultLocation: path.join(runDirectory(snapshot.runId), 'snapshot.json'),
    // Whether anybody is still driving the run, and if not, its last word.
    worker: workerHealth(runDirectory(snapshot.runId), { state: snapshot.state }),
    lastError: snapshot.lastError ?? null
  };
}

/**
 * A file named on the command line, relative to where the command runs.
 *
 * The usage said `<absolute-json-path>`, and `--intent=<file>` was not read at
 * all, so a relative path or the `=` form read as "you must give an absolute
 * path". Both are accepted; the error for a missing file names the full path.
 *
 * @param {string} value
 * @param {string} [cwd]
 */
export function inputPath(value, cwd = process.cwd()) {
  return path.resolve(cwd, value);
}

/** Flags that take the next argument as their value, which is then not a positional. */
const VALUE_FLAGS = new Set(['--intent', '--bindings']);

/** `--json` is accepted and is also the only output shape; the flag is for callers' scripts. */
function parseArguments(argv) {
  const positional = argv.filter(
    (value, index) => !value.startsWith('--') && !VALUE_FLAGS.has(argv[index - 1])
  );
  const flag = name => {
    const inline = argv.find(value => value.startsWith(`--${name}=`));
    if (inline !== undefined) return inline.slice(name.length + 3) || null;
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? (argv[index + 1] ?? null) : null;
  };
  return { command: positional[0] ?? null, positional: positional.slice(1), flag };
}

async function main(argv) {
  const { command, positional, flag } = parseArguments(argv);
  /** @type {(() => Promise<void>) | null} */
  let releaseOwnership = null;
  try {
    if (command === 'status' || command === 'report') {
      const runId = positional[0];
      if (!runId) throw new Error(`Usage: release ${command} <run-id>`);
      const snapshot = await loadSnapshot(runId);
      const projection = statusProjection(snapshot);
      const data =
        command === 'report'
          ? {
              ...snapshot,
              ...projection,
              metrics: releaseMetrics(
                await readJournal(path.join(runDirectory(runId), 'journal.ndjson'), runId).catch(
                  error => {
                    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
                      return [];
                    throw error;
                  }
                )
              )
            }
          : { ...snapshot, ...projection };
      printEnvelope(envelope({ ok: true, command, runId, state: snapshot.state, data }));
      // Status answers "is this readable"; report answers "is this done".
      process.exitCode = command === 'report' ? reportExitCode(snapshot.state) : EXIT.ACCEPTED;
      return;
    }

    if (command === 'cancel') {
      const runId = positional[0];
      if (!runId) throw new Error(`Usage: release ${command} <run-id>`);
      const snapshot = await loadSnapshot(runId);
      const next = cancelRun(snapshot);
      await saveSnapshot(next);
      printEnvelope(
        envelope({
          ok: true,
          command,
          runId,
          state: next.state,
          data: { ...next, ...statusProjection(next) }
        })
      );
      process.exitCode = EXIT.CANCELLED;
      return;
    }

    /**
     * `resume` is `start` for a run that exists, or it says that it is not.
     *
     * It used to move the snapshot to `reconciling` and answer "accepted" --
     * with no worker started, so nothing moved, and in 1.8.2 a person read the
     * answer as "the release is going again". Only `start` starts a worker, and
     * it needs the intent (the run directory does not keep one). So `resume
     * <run-id> --intent <file>` runs exactly the `start` path below, and
     * `resume <run-id>` alone changes nothing and names the command that does.
     */
    if (command === 'resume' && !flag('intent')) {
      const runId = positional[0];
      if (!runId) throw new Error('Usage: release resume <run-id> --intent <intent.json>');
      const snapshot = await loadSnapshot(runId);
      printEnvelope(
        envelope({
          ok: false,
          command,
          runId,
          state: snapshot.state,
          error: {
            code: 'INTENT_REQUIRED',
            subject:
              'resume without --intent starts no worker; the run was not changed and is not moving.',
            fix: `npm run release -- start --intent <intent.json of this run> (or resume ${runId} --intent <intent.json>): only these start a worker, and start continues a blocked or cancelled run.`
          },
          data: { ...snapshot, ...statusProjection(snapshot) }
        })
      );
      process.exitCode = EXIT.INVALID;
      return;
    }

    const intentPath = flag('intent');
    if (!['preflight', 'start', 'resume'].includes(command) || !intentPath)
      throw new Error(
        'Usage: release <preflight|start> --intent <intent.json> [--json] | release resume <run-id> --intent <intent.json>'
      );
    const intent = await readIntent(inputPath(intentPath));
    if (command === 'resume' && positional[0] !== intent.runId)
      throw new Error(
        `RUN_ID_MISMATCH: the intent is for run ${intent.runId}, not ${positional[0]}`
      );

    if (command === 'preflight') {
      const bindingsPath = flag('bindings');
      if (!bindingsPath) throw new Error('preflight requires --bindings <bindings.json>');
      const bindings = JSON.parse(await readFile(inputPath(bindingsPath), 'utf8'));
      const { ok, data } = await runPreflight(intent, { bindings });
      printEnvelope(
        envelope({
          ok,
          command,
          runId: intent.runId,
          state: ok ? 'preflight' : 'blocked',
          data,
          error: data.failures[0] ?? null
        })
      );
      process.exitCode = ok ? EXIT.ACCEPTED : EXIT.INVALID;
      return;
    }

    const directory = runDirectory(intent.runId);
    const ownership = await acquireOwnership(directory, {
      runId: intent.runId,
      pid: process.pid,
      startedAt: Date.now(),
      bootId: process.env.SOTY_BOOT_ID ?? 'unknown'
    });
    if (!ownership.acquired) {
      printEnvelope(
        envelope({
          ok: false,
          command,
          runId: intent.runId,
          state: 'blocked',
          error: {
            code: 'RELEASE_CONFLICT',
            subject: 'An active run owns this target.',
            resumePredicate: 'owner exits'
          },
          data: ownership.owner
        })
      );
      process.exitCode = EXIT.BLOCKED;
      return;
    }

    releaseOwnership = ownership.release ?? null;
    let previous;
    try {
      previous = await loadSnapshot(intent.runId);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const legacyRun = legacyRunOf(previous);
    if (
      previous &&
      (previous.sourceSha !== intent.sourceSha ||
        previous.version !== ('version' in intent ? intent.version : null) ||
        previous.targetId !== intent.targetId)
    )
      throw new Error('RUN_IDENTITY_CONFLICT');
    if (previous && previous.state !== 'completed') {
      /**
       * No heartbeat is no worker, not an invalid intent.
       *
       * A worker that died before its first heartbeat -- the commonest death,
       * on provisioning -- left a run nobody could start again: `start` read
       * the file, got ENOENT, and reported `INTENT_INVALID`, so every retry
       * needed a new run id and threw away everything the old one had built.
       * Without a heartbeat there is nothing to adopt; the run is resumed.
       */
      const heartbeat = await readFile(path.join(directory, 'worker-heartbeat.json'), 'utf8')
        .then(text => JSON.parse(text))
        .catch(error => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
          throw error;
        });
      if (heartbeat && !heartbeat.identity) throw new Error('WORKER_OWNERSHIP_AMBIGUOUS');
      const actual = heartbeat ? await processIdentity(heartbeat.identity.pid) : null;
      if (
        heartbeat &&
        actual &&
        actual.bootId === heartbeat.identity.bootId &&
        actual.startMarker === heartbeat.identity.startMarker
      ) {
        await releaseOwnership?.();
        releaseOwnership = null;
        printEnvelope(
          envelope({
            ok: true,
            command,
            runId: intent.runId,
            state: previous.state,
            data: { adopted: true }
          })
        );
        return;
      }
    }
    if (previous?.state === 'completed') {
      await releaseOwnership?.();
      releaseOwnership = null;
      printEnvelope(
        envelope({ ok: true, command, runId: intent.runId, state: 'completed', data: previous })
      );
      return;
    }
    /**
     * The machine is checked before a worker is spent on it.
     *
     * Seconds of reads -- dependencies, keys, Intel inputs, the beta line,
     * the beta ports, disk, another release -- that used to be discovered one
     * per restart, hours apart. A refusal blocks the run with the first
     * failing check's sentence and leaves `preflight.json` for the monitor;
     * `start` again after the fix resumes the same run.
     */
    if (environmentPreflightApplies(intent)) {
      const { inspectReleaseEnvironment, firstRefusal, writePreflightReport } =
        await import('./lib/release/preflight-env.mjs');
      const { createJournal } = await import('./lib/release/journal.mjs');
      const journal = await createJournal(directory, intent.runId);
      const report = await inspectReleaseEnvironment({
        ...environmentRequest(intent, { previous }),
        // Anything preflight changes on the machine is recorded, with what.
        onEvent: async ({ type, ...payload }) => {
          await journal.append(type ?? 'preflight_effect', payload);
        }
      });
      await journal.append('preflight_environment', {
        ok: report.ok,
        checks: report.checks.map(check => ({
          id: check.id,
          ok: check.ok,
          severity: check.severity
        }))
      });
      await writePreflightReport(directory, {
        runId: intent.runId,
        sourceSha: intent.sourceSha,
        report
      });
      // A check that passes but needs a person later says so in the format the
      // monitor already shows for stops (relspeed/runner `attention_needed`).
      for (const check of report.checks.filter(item => item.attention))
        await journal.append('attention_needed', {
          code: check.id,
          reason: check.message,
          action: check.fix,
          stepId: 'preflight',
          phase: 1
        });
      const refusal = firstRefusal(report);
      if (!refusal && report.nativeUpdates) {
        // Frozen before the worker starts: every step, and every resume, sees one answer.
        const { freezeNativeUpdates } = await import('./lib/release/native-updates-plan.mjs');
        const decision = freezeNativeUpdates(directory, report.nativeUpdates, {
          sourceSha: intent.sourceSha
        });
        await journal.append('native_updates', {
          policy: decision.policy,
          reason: decision.reason,
          record: decision.record
        });
      }
      if (refusal) {
        // No worker is driving this run (a live one was adopted above), so
        // blocked is simply true; a cancelled run stays cancelled.
        const base = previous ?? initialRun(intent);
        const blocked = {
          ...base,
          state: base.state === 'cancelled' ? 'cancelled' : 'blocked',
          currentStep: null,
          updatedAt: new Date().toISOString()
        };
        await saveSnapshot({
          ...blocked,
          lastError: {
            code: 'PREFLIGHT_REFUSED',
            subject: refusal.message,
            fix: refusal.fix,
            check: refusal.id
          }
        });
        printEnvelope(
          envelope({
            ok: false,
            command,
            runId: intent.runId,
            state: 'blocked',
            error: {
              code: 'PREFLIGHT_REFUSED',
              subject: refusal.message,
              fix: refusal.fix,
              check: refusal.id
            },
            data: { checks: report.checks, preflight: path.join(directory, 'preflight.json') }
          })
        );
        process.exitCode = EXIT.BLOCKED;
        return;
      }
    }
    const queued = previous
      ? ['blocked', 'cancelled'].includes(previous.state)
        ? resumeRun(previous)
        : { ...previous, state: 'reconciling' }
      : transition(transition(initialRun(intent), 'preflight'), 'queued');
    await saveSnapshot(queued);
    await import('./lib/release/task-store.mjs').then(({ atomicRecord }) =>
      atomicRecord(path.join(directory, 'worker-ready.json'), { runId: intent.runId, ready: false })
    );
    // Runs without the environment preflight (sandbox, dry run) decide the
    // updater here, from the intent the worker never sees; a frozen answer stands.
    {
      const plan = await import('./lib/release/native-updates-plan.mjs');
      // A run begun before there was a frozen answer keeps what its env said
      // rather than changing course halfway (see legacyRun).
      if (!plan.readFrozenNativeUpdates(directory))
        plan.freezeNativeUpdates(
          directory,
          legacyRun
            ? plan.legacyNativeUpdates()
            : await plan.resolveNativeUpdates({
                intent,
                directories: plan.qualificationDirectories(runnerRoot())
              }),
          { sourceSha: intent.sourceSha }
        );
    }
    // A new attempt starts with no stale last word or heartbeat from the
    // previous worker: their appearance is how `start` knows this one's fate.
    await rm(path.join(directory, WORKER_EXIT), { force: true });
    await rm(path.join(directory, 'worker-heartbeat.json'), { force: true });
    const logFile = path.join(directory, WORKER_LOG);
    await appendFile(
      logFile,
      `--- ${new Date().toISOString()} start ${intent.runId} from ${process.cwd()} ---\n`,
      { mode: 0o600 }
    );
    const worker = startSupervisedWorker({
      workerPath: path.resolve('scripts/release-worker.mjs'),
      cwd: process.cwd(),
      env: process.env,
      args: ['--ready-file', path.join(directory, 'worker-ready.json'), intent.runId],
      logFile
    });
    await registerChild(directory, {
      pid: worker.pid,
      startedAt: Date.now(),
      runId: intent.runId,
      role: 'worker'
    });
    // The worker acknowledges durably before this command returns, so a closed
    // terminal cannot leave a release that nobody is driving.
    const ready = await waitForWorkerReady(
      path.join(directory, 'worker-ready.json'),
      intent.runId,
      READY_TIMEOUT_MS,
      { pid: worker.pid, logFile, exited: worker.exited }
    );
    await import('./lib/release/release-mode.mjs')
      .then(({ writeCurrentRelease }) =>
        writeCurrentRelease({
          runId: intent.runId,
          runDirectory: directory,
          runnerRoot: runnerRoot(),
          sourceSha: intent.sourceSha,
          version: 'version' in intent ? intent.version : null,
          state: queued.state,
          targetKind: intent.targetKind,
          dryRun: process.env.SOTY_RELEASE_DRY_RUN === '1'
        })
      )
      .catch(() => {});
    /**
     * Accepted is said only after the worker has survived its first seconds.
     *
     * The ready file is written on the worker's first line, before it builds
     * its checkout, and the commonest death -- a dependency closure that does
     * not match, a key that is missing -- comes right after. Waiting a few
     * seconds more costs nothing and turns "accepted" followed by a silent
     * night into a refusal with the worker's own sentence in it.
     */
    const early = await watchEarlyExit(worker, directory, START_WATCH_MS);
    if (early) {
      printEnvelope(
        envelope({
          ok: false,
          command,
          runId: intent.runId,
          state: 'blocked',
          error: { code: 'WORKER_EXITED', subject: early.reason },
          data: { worker: early }
        })
      );
      process.exitCode = EXIT.BLOCKED;
      return;
    }
    if (!ownership.release) throw new Error('Ownership release handle is unavailable');
    await ownership.release();
    releaseOwnership = null;
    printEnvelope(
      envelope({
        ok: true,
        command,
        runId: intent.runId,
        state: queued.state,
        data: {
          ...statusProjection(queued),
          accepted: true,
          worker: {
            pid: worker.pid,
            acknowledgedAt: ready.acknowledgedAt,
            logFile,
            // Still building its checkout when `start` stopped watching.
            provisioning: !existsSync(path.join(directory, 'worker-heartbeat.json'))
          }
        }
      })
    );
    process.exitCode = EXIT.ACCEPTED;
  } catch (error) {
    printEnvelope(
      envelope({
        ok: false,
        command: command ?? 'release',
        error: {
          code: 'INTENT_INVALID',
          subject: error instanceof Error ? error.message : String(error)
        }
      })
    );
    process.exitCode = EXIT.INVALID;
  } finally {
    await releaseOwnership?.();
  }
}

// `process.argv[1]` is absent when this module is imported by an evaluated
// script or a test harness; asking for its URL there would crash on import.
const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  await main(process.argv.slice(2));
}
