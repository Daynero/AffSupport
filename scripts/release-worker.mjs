#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { getPriority, loadavg, setPriority } from 'node:os';
import path from 'node:path';
import { createJournal, recoverJournal } from './lib/release/journal.mjs';
import { recoverState } from './lib/release/recovery.mjs';
import { executeReleaseFlow } from './lib/release/flow.mjs';
import { completeStep, startStep, transition } from './lib/release/state.mjs';
import { stepDefinition } from './lib/release/steps.mjs';
import { startLeaseServer, leaseSocketPath } from './lib/release/lease-server.mjs';
import { boundedDiagnostic, diagnosticFingerprint } from './lib/release/diagnostics.mjs';
import { enqueueHandoff } from './lib/release/handoff.mjs';
import { processIdentity } from './lib/release/target-ownership.mjs';
import { loadSnapshot, runDirectory, saveSnapshot, snapshotPath } from './lib/release/store.mjs';
import { activeBinding } from './lib/release/bindings.mjs';
import { createWorkerAdmission, installedProbeFrom } from './lib/release/worker-admission.mjs';
import { currentSubstep, writeWorkerExit } from './lib/release/worker-health.mjs';
import {
  enterReleaseMode,
  leaveReleaseMode,
  readCurrentRelease,
  settleCurrentRelease
} from './lib/release/release-mode.mjs';
import { keepAwake } from './lib/release/unattended.mjs';
import { transientRetryPolicy } from './lib/release/transient.mjs';
import { attentionFor } from './lib/release/attention.mjs';
import {
  adoptWorktree,
  createOwnedWorktree,
  provisionWorktree
} from './lib/release/adapters/git-worktree.mjs';

/**
 * The process that actually performs a release.
 *
 * `release-runner start` only accepts work and hands it here; this is where the
 * pieces become one thing. It owns the admission socket for the whole machine,
 * writes the journal entry before each effect rather than after, keeps the
 * snapshot in step with the journal so a later run can tell what really
 * happened, and turns a failure into one bounded, redacted, deduplicated
 * handoff instead of a wall of log.
 *
 * It is deliberately supervised and detached: the release must survive the
 * terminal that started it closing. Nothing here calls a model.
 */

/** Only the outer run holds the host-wide slot; nested children inherit it. */
const CAPABILITY_BYTES = 32;

export async function writeReady(readyFile, runId) {
  await mkdir(path.dirname(readyFile), { recursive: true, mode: 0o700 });
  const temporary = `${readyFile}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(workerReady(runId)), { mode: 0o600 });
  await rename(temporary, readyFile);
}

/**
 * One line of `<runDir>/resources.ndjson` (format agreed with the monitor).
 *
 * @param {Record<string, any>} reading a probe sample as the gate took it
 * @param {Record<string, any> | null} snapshot the run as it stands
 * @param {{substepId: string} | null} [substep] from the journal's tail
 */
export function resourceSample(reading, snapshot, substep = null) {
  return {
    schemaVersion: 1,
    sampledAt: reading.observedAt ?? new Date().toISOString(),
    stepId: snapshot?.currentStep ?? null,
    substepId: substep?.substepId ?? null,
    state: snapshot?.state ?? null,
    load1: Number(loadavg()[0].toFixed(2)),
    cpuPercent: typeof reading.cpuPercent === 'number' ? Math.round(reading.cpuPercent) : null,
    memoryPressure: reading.pressure ?? null,
    availableRamBytes: reading.availableBytes ?? null,
    swapGrowthBytes: reading.swapGrowthBytes ?? null,
    diskFreeBytes: reading.diskFreeBytes ?? null,
    thermal: reading.thermal ?? null
  };
}

/**
 * The worker's niceness, which every step's children inherit.
 *
 * The wrapper used to run the whole release at nice 15, so on a machine where
 * anything else was busy the release got what was left -- the opposite of a
 * night run that should have the machine. In exclusive mode (the default) the
 * wrapper starts it unniced and the worker settles at a small niceness
 * (`SOTY_RELEASE_NICE`, default 5): the release takes the machine, and a person
 * still at it keeps a responsive desktop. Niceness can only go up without root,
 * so a worker started nicer than that stays where it is.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{getPriority: () => number, setPriority: (value: number) => void}} [os]
 * @returns {{from: number | null, to: number | null, exclusive: boolean}}
 */
export function settleReleasePriority(
  env = process.env,
  os = { getPriority: () => getPriority(), setPriority: value => setPriority(value) }
) {
  const exclusive = env.SOTY_RELEASE_EXCLUSIVE !== '0';
  let from;
  try {
    from = os.getPriority();
  } catch {
    return { from: null, to: null, exclusive };
  }
  const target = exclusive ? Number(env.SOTY_RELEASE_NICE ?? 5) : from;
  if (!Number.isInteger(target) || target <= from) return { from, to: from, exclusive };
  try {
    os.setPriority(target);
    return { from, to: target, exclusive };
  } catch {
    return { from, to: from, exclusive };
  }
}

export function workerReady(runId) {
  return { runId, ready: true, acknowledgedAt: new Date().toISOString() };
}

/**
 * A cancellation is a decision, not a note to be written over.
 *
 * `cancel` marks the run and returns; the worker keeps going, finishes whatever
 * it was doing, and saves its own state on top -- so a cancelled release
 * reported itself as blocked a second later, enqueued a repair job nobody
 * asked for, and carried on holding the machine until somebody sent it a
 * signal by hand. Twice, tonight.
 *
 * Every write the worker makes goes through here, and every write first reads
 * what is on disk. A run somebody cancelled stays cancelled, and the worker
 * learns about it at the next thing it tries to record.
 *
 * @returns {Promise<{cancelled: boolean, run: object}>}
 */
async function persist(run) {
  const persisted = await loadSnapshot(run.runId).catch(() => null);
  if (persisted?.state === 'cancelled') return { cancelled: true, run: persisted };
  await saveSnapshot(run);
  return { cancelled: false, run };
}

/**
 * Runs one step: journal first, then the effect, then the journal again.
 *
 * The order is the whole recovery story. An entry written before the effect
 * means a crash leaves "this was about to happen", which a later run can go and
 * check. An entry written only afterwards would leave the one state nobody can
 * interpret — an effect that may or may not exist, with nothing saying it was
 * ever attempted.
 */
async function performStep({ stepId, run, journal, adapter, snapshot }) {
  const step = stepDefinition(stepId);
  // Asked before the effect, because "it was already running" is not a reason
  // to start the next one.
  if ((await loadSnapshot(run.runId).catch(() => null))?.state === 'cancelled')
    return { ok: false, error: { code: 'RELEASE_CANCELLED', subject: 'the run was cancelled' } };
  // The registry says where a step's work happens; a run may know better (the
  // Mac packages are built on GitHub unless the run was told to build here).
  const placement = adapter.placement?.(stepId) ?? step;
  await journal.append('step_started', {
    stepId,
    resourceClass: step.resourceClass,
    // For whoever is watching: is this the Mac working, or the cloud.
    where: placement.where,
    load: placement.load
  });
  const active = await persist(
    startStep({ ...snapshot.current, waitReason: null, nextCheckAt: null }, stepId)
  );
  snapshot.current = active.run;
  if (active.cancelled)
    return { ok: false, error: { code: 'RELEASE_CANCELLED', subject: 'the run was cancelled' } };
  const started = Date.now();
  let result;
  try {
    result = await adapter.execute(stepId, run);
  } catch (error) {
    result = { ok: false, error: { code: 'GATE_FAILED', subject: messageOf(error) } };
  }
  await journal.append(result?.ok ? 'step_completed' : 'step_failed', {
    stepId,
    durationMs: Date.now() - started,
    error: result?.ok ? null : (result?.error ?? { code: 'GATE_FAILED' })
  });
  if (result?.ok) {
    const advanced = completeStep(startStep(snapshot.current, stepId), stepId);
    const stored = await persist(advanced);
    snapshot.current = stored.run;
    if (stored.cancelled)
      return { ok: false, error: { code: 'RELEASE_CANCELLED', subject: 'the run was cancelled' } };
    await journal.snapshot(advanced);
  }
  return result;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Packages a failure for unattended repair.
 *
 * The fingerprint is the failure, not the attempt, so the same broken thing
 * failing twice produces one job. The diagnostic is bounded and redacted before
 * it is written, because this record is the thing that leaves the machine.
 */
async function handOffFailure({ directory, runId, sourceSha, failedStep, error, journal }) {
  const fingerprint = diagnosticFingerprint({
    stepId: failedStep ?? 'unknown',
    inputDigest: sourceSha,
    error: error?.subject ?? error?.code ?? 'unknown'
  });
  const diagnostic = boundedDiagnostic({
    ok: false,
    lines: [error?.subject ?? ''].filter(Boolean),
    error: error?.code ?? 'GATE_FAILED',
    evidenceRefs: [journal.journalPath],
    resumePredicate: `release resume ${runId}`
  });
  const job = await enqueueHandoff(path.join(directory, 'handoff'), {
    jobId: `${runId}:${fingerprint.slice(0, 16)}`,
    fingerprint,
    runId,
    ...(process.env.SOTY_RELEASE_HANDOFF_OWNER === 'controller' ? { owner: 'controller' } : {}),
    payload: diagnostic
  });
  await journal.append('handoff_enqueued', { jobId: job.jobId, fingerprint });
  return job;
}

/**
 * @param {{
 *   runId: string,
 *   adapter: {
 *     execute: (stepId: string, run: unknown) => Promise<{ok: boolean, error?: unknown}>,
 *     early?: (stepId: string, run: unknown, options: {signal: AbortSignal}) => Promise<any>,
 *     attendedUntil?: () => string,
 *     placement?: (stepId: string) => {where: string, load: string} | null
 *   },
 *   backendPlan?: {changes: readonly unknown[]} | null,
 *   admission?: {withAdmission: (stepId: string, run: () => Promise<any>) => Promise<any>, setWaitReporter?: (reporter: (event: any) => Promise<void>) => void} | null,
 *   directory?: string,
 *   journal?: {append: (type: string, payload: unknown) => Promise<unknown>, snapshot: (run: unknown) => Promise<unknown>, journalPath: string} | null,
 *   retry?: Parameters<typeof executeReleaseFlow>[0]['retry']
 * }} options
 */
export async function runWorker({
  runId,
  adapter,
  backendPlan = null,
  admission = null,
  directory = runDirectory(runId),
  journal: suppliedJournal = null,
  // A failure that is the network's or a neighbour's is tried again by the
  // worker that is already running, a bounded number of times, instead of
  // ending the run and waiting for somebody to type `start`.
  retry = transientRetryPolicy()
}) {
  const journal = suppliedJournal ?? (await createJournal(directory, runId));
  // Anything the previous worker left behind is reconciled before this one
  // takes over; a torn final write is quarantined rather than trusted.
  const { events, quarantined } = await recoverJournal(journal.journalPath, runId);
  if (quarantined) await journal.append('journal_quarantined', { quarantined });

  const loaded = await loadSnapshot(runId);
  const recovered = recoverState(loaded, events);
  const snapshot = { current: recovered };
  if (recovered !== loaded) await saveSnapshot(recovered);

  const capability = randomBytes(CAPABILITY_BYTES).toString('hex');
  const lease = await startLeaseServer({
    socketPath: leaseSocketPath(runId),
    capability,
    generation: recovered.generation ?? 1,
    children: new Map()
  });
  await journal.append('worker_started', {
    pid: process.pid,
    socketPath: lease.socketPath,
    executionMode: process.env.SOTY_RELEASE_DRY_RUN === '1' ? 'dry' : 'live',
    adapterOverride: Boolean(process.env.SOTY_RELEASE_STEP_ADAPTER)
  });
  const identity = await processIdentity().catch(() => null);
  const heartbeatFile = path.join(directory, 'worker-heartbeat.json');
  const heartbeat = async () => {
    const temporary = `${heartbeatFile}.${process.pid}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify({
        runId,
        identity,
        observedAt: new Date().toISOString(),
        generation: snapshot.current.generation,
        currentStep: snapshot.current.currentStep
      }),
      { mode: 0o600 }
    );
    await rename(temporary, heartbeatFile);
  };
  await heartbeat();
  const heartbeatTimer = setInterval(() => heartbeat().catch(() => {}), 10000);
  heartbeatTimer.unref();

  // Waiting for the machine is ordinary progress, so it belongs in the journal
  // and in the snapshot `status` reads — not in a log nobody is watching.
  admission?.setWaitReporter?.(async event => {
    await journal.append('resource_wait', event);
    const waiting = {
      ...snapshot.current,
      state: 'waiting_resource',
      currentStep: event.stepId,
      waitReason: event.reason,
      nextCheckAt: new Date(event.nextCheckAt).toISOString()
    };
    snapshot.current = (await persist(waiting)).run;
  });

  // Where this run's attended phase ends: the registry's boundary, or one step
  // later when the Mac packages are built on GitHub and are waited for too.
  const attendedUntil = adapter.attendedUntil?.();
  // Once the verdict is said, a failure is one the person may have walked away
  // from: attentionFor marks it phase 2. A resumed run reads it from its journal.
  let verdictGiven = await verdictInJournal(journal.journalPath);
  try {
    const result = await executeReleaseFlow({
      run: { runId, sourceSha: recovered.sourceSha, targetKind: recovered.targetKind ?? 'sandbox' },
      backendPlan,
      admission,
      completed: recovered.completedSteps ?? [],
      retry,
      ...(attendedUntil ? { attendedUntil } : {}),
      adapter: {
        execute: (stepId, run) => performStep({ stepId, run, journal, adapter, snapshot }),
        // Remote work that can start with the run (the hosted Windows build).
        // An adapter without one -- a sandbox rehearsal -- simply has none.
        ...(typeof adapter.early === 'function'
          ? { early: async (stepId, run, options) => adapter.early?.(stepId, run, options) }
          : {})
      },
      async onStep(event) {
        if (event.phase === 'retry') {
          // Between the `step_failed` the attempt wrote and the `step_started`
          // of the next: a reader sees a failure that is being dealt with, not
          // one that is waiting for somebody.
          await journal.append('step_retry', {
            stepId: event.stepId,
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            delayMs: event.delayMs,
            reason: event.reason,
            error: event.error ?? null
          });
          return;
        }
        if (event.phase === 'early_failed') {
          // Written the moment the remote half fails, while a local step may
          // still be running: the release is already known not to ship, and
          // that should not wait for the walk to reach the step to be said.
          const error = /** @type {Record<string, unknown>} */ (event.error ?? {});
          await journal.append('remote_failed', {
            stepId: event.stepId,
            workflowRunId: error.workflowRunId ?? null,
            url: error.url ?? null,
            error: { code: error.code ?? 'GATE_FAILED', subject: error.subject ?? null }
          });
          // A variable, not a literal: attentionFor's JSDoc learns verdictGiven
          // in relspeed/runner; until then the extra field is passed unchecked.
          const context = {
            stepId: event.stepId,
            error: /** @type {any} */ (error),
            attendedUntil,
            verdictGiven
          };
          await journal.append('attention_needed', attentionFor(context));
          return;
        }
        if (event.phase === 'unattended_ready') {
          // The verdict the attended phase exists to give: everything that has
          // ever stopped a release for a knowable reason has now been run.
          verdictGiven = true;
          await journal.append('unattended_ready', {
            checks: event.checks ?? [],
            early: event.early ?? [],
            afterStepId: event.stepId
          });
          return;
        }
        // A backend step nobody declared still advances the run: it is a step
        // with no work, not a step left undone, and the journal says which.
        if (event.phase !== 'not_declared') return;
        await journal.append('step_not_declared', { stepId: event.stepId });
        const advanced = completeStep(startStep(snapshot.current, event.stepId), event.stepId);
        snapshot.current = (await persist(advanced)).run;
        await journal.snapshot(advanced);
      }
    });
    if (!result.ok) {
      const blocked = transition(
        snapshot.current.state === 'running'
          ? snapshot.current
          : { ...snapshot.current, state: 'running' },
        'blocked'
      );
      const stored = await persist(blocked);
      snapshot.current = stored.run;
      // Nobody is asked to repair a release somebody stopped on purpose.
      if (stored.cancelled) return { ok: false, state: 'cancelled', failedStep: result.failedStep };
      await journal.snapshot(blocked);
      // Two sentences for the person, beside the precise record for the repair.
      // A red hosted run was already said when it happened.
      if (!('early' in result && result.early))
        await journal.append(
          'attention_needed',
          attentionFor(
            /** @type {any} */ ({
              stepId: result.failedStep,
              error: result.error,
              attendedUntil,
              verdictGiven
            })
          )
        );
      await handOffFailure({
        directory,
        runId,
        sourceSha: recovered.sourceSha,
        failedStep: result.failedStep,
        error: result.error,
        journal
      });
      return { ok: false, state: blocked.state, failedStep: result.failedStep };
    }
    await journal.append('run_completed', { completed: result.completed });
    await journal.snapshot(snapshot.current);
    return { ok: true, state: snapshot.current.state, completed: result.completed };
  } finally {
    clearInterval(heartbeatTimer);
    // The socket is this worker's, and it does not outlive it: a stale socket
    // would let the next run's children believe they had been admitted.
    await lease.close();
  }
}

// `process.argv[1]` is absent when this module is imported by an evaluated
// script or a test harness; asking for its URL there would crash on import.
/**
 * Whether this run's journal already says the verdict. A substring test, not a
 * parse: the journal is validated elsewhere, and the line is the worker's own.
 *
 * @param {string | undefined} journalPath
 */
export async function verdictInJournal(journalPath) {
  if (!journalPath) return false;
  try {
    return (await readFile(journalPath, 'utf8')).includes('"type":"unattended_ready"');
  } catch {
    return false;
  }
}

const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const [flag, readyFile, runId] = process.argv.slice(2);
  if (flag !== '--ready-file' || !path.isAbsolute(readyFile) || !runId) {
    process.stderr.write(
      'release-worker is supervised by release-runner; direct execution is disabled.\n'
    );
    process.exitCode = 2;
  } else {
    // Acknowledge durably first. The runner is waiting on this file, and a
    // release that cannot prove it was accepted must not start doing work.
    await writeReady(readyFile, runId);
    const directory = runDirectory(runId);
    /**
     * The worker's last word, whatever ends it.
     *
     * Its streams go to `worker.log` now, but a log is read by a person; the
     * monitor and `status` need one field that says why the driver stopped.
     * Written synchronously from `exit`, so an uncaught error, a refusal and a
     * clean finish all leave the same record behind.
     */
    let exitReason = null;
    let exitCode = null;
    const leaveRecord = code => {
      writeWorkerExit(directory, { runId, exitCode: code, code: exitCode, reason: exitReason });
      try {
        leaveReleaseMode({ runId });
      } catch {
        // A missing /tmp record is already the state we want.
      }
      // The owner's FocusBar pointer goes with the driver, unless it finished.
      let state = null;
      try {
        state = JSON.parse(readFileSync(snapshotPath(runId), 'utf8')).state ?? null;
      } catch {
        // No snapshot: not completed.
      }
      settleCurrentRelease({ runId, state });
    };
    // An earlier release's lingering card is gone by the time this one runs.
    readCurrentRelease();
    process.once('exit', leaveRecord);
    const crash = error => {
      exitReason = `worker crashed: ${messageOf(error)}`;
      exitCode = 'WORKER_CRASHED';
      process.stderr.write(`${exitReason}\n${error instanceof Error ? error.stack : ''}\n`);
      process.exit(70);
    };
    process.once('uncaughtException', crash);
    process.once('unhandledRejection', crash);
    for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) {
      process.once(signal, () => {
        exitReason = `worker stopped by ${signal}`;
        exitCode = 'WORKER_SIGNALLED';
        process.exit(128 + (signal === 'SIGTERM' ? 15 : signal === 'SIGINT' ? 2 : 1));
      });
    }
    // A night run must not sleep halfway; caffeinate ends with this process.
    const awake = keepAwake(process.pid);
    const priority = settleReleasePriority();
    // Every other session's heavy work waits on this record while it exists.
    try {
      enterReleaseMode({ runId, phase: 'starting' });
    } catch {
      // /tmp unwritable is no reason to refuse a release.
    }
    const modeTimer = setInterval(() => {
      loadSnapshot(runId)
        .then(current =>
          enterReleaseMode({ runId, phase: current.currentStep ?? current.state ?? null })
        )
        .catch(() => {});
    }, 10_000);
    modeTimer.unref();
    const snapshot = await loadSnapshot(runId);
    const backendPlan = process.env.SOTY_RELEASE_BACKEND_PLAN
      ? JSON.parse(await readFile(process.env.SOTY_RELEASE_BACKEND_PLAN, 'utf8'))
      : null;
    // The real executor by default. An installation may point at its own module
    // instead, which is how a sandbox rehearsal substitutes safe destinations
    // without this file knowing anything about them.
    const { createStepAdapter } = process.env.SOTY_RELEASE_STEP_ADAPTER
      ? await import(pathToFileURL(process.env.SOTY_RELEASE_STEP_ADAPTER).href)
      : await import('./lib/release/step-adapter.mjs');
    let adapter;
    let worktree = null;
    /**
     * The journal is made here, not inside the worker loop, because the step
     * adapter needs it as much as the loop does.
     *
     * `backend_apply` writes its own receipts -- one per migration and function,
     * before and after -- and refuses outright without somewhere to write them.
     * The adapter's `journal` parameter defaults to null and nothing ever passed
     * one, so the step that applies the release to the production database
     * reported `ACCESS_UNAVAILABLE` and stopped, at the end of a release that
     * had already published both installers and moved the beta line.
     */
    const journal = await createJournal(runDirectory(runId), runId);
    /**
     * Readiness compares against the beta line as the remote has it.
     *
     * `verify-beta-promotion` defaults to a local `beta`, and on this machine
     * the local `beta` belongs to whichever worktree checked it out last -- on
     * 07.12 it was days stale and the release stopped at readiness until
     * somebody exported this by hand in a wrapper. The runner fetches
     * `origin/beta` itself before it compares, so that is the honest default.
     */
    process.env.BETA_BRANCH ||= 'origin/beta';
    // CI's fast gates in the preflight step: on for a production release, off
    // for a sandbox; an explicit SOTY_RELEASE_FAST_GATES=0 is a rehearsal.
    process.env.SOTY_RELEASE_FAST_GATES ??= snapshot.targetKind === 'production' ? '1' : '0';
    /**
     * Whether the macOS updater ships, as start decided it (native-updates-plan.mjs):
     * every step inherits the answer, so packaging, the manifest and promote agree.
     */
    {
      const plan = await import('./lib/release/native-updates-plan.mjs');
      const decision =
        plan.readFrozenNativeUpdates(runDirectory(runId)) ??
        // Only a run begun before start froze decisions gets here: keep its env's word.
        plan.freezeNativeUpdates(runDirectory(runId), plan.legacyNativeUpdates(), {
          sourceSha: snapshot.sourceSha
        });
      plan.applyNativeUpdates(process.env, decision);
      await journal.append('native_updates', {
        policy: decision.policy,
        reason: decision.reason,
        record: decision.record
      });
    }
    try {
      const identity = {
        journal,
        // The adapter defaults to an empty environment, which is right for a
        // test and wrong for a release: the direct git calls -- the manifest
        // commit, the promotion -- take that environment verbatim rather than
        // merging it over the process's, so they ran with no PATH at all. Git
        // itself still resolved, because Node finds the binary by the parent's
        // path, but the credential helper is a shell command and a shell with
        // no PATH finds nothing: `gh: command not found`, after both installers
        // were published.
        env: process.env,
        runId,
        version: snapshot.version ?? process.env.SOTY_RELEASE_VERSION,
        sourceSha: snapshot.sourceSha,
        binding: activeBinding(),
        backendPlan,
        allowRemote: process.env.SOTY_RELEASE_DRY_RUN !== '1'
      };
      // Identity first, and deliberately before anything exists: a run with no
      // version has no release to perform, and a checkout made for it would be a
      // directory nobody asked for and nobody removes.
      adapter = await createStepAdapter(identity);
      /**
       * Every step runs against the commit this release names, not against
       * whatever the checkout happens to hold.
       *
       * The module for this was written and tested and never called, so the
       * runner declared a `sourceSha` and then built the working tree. On a
       * repository where somebody is working in parallel — which is the case
       * this whole feature exists for — that ships their unfinished work under a
       * version verified without it. It came within one step of doing exactly
       * that.
       *
       * The worker keeps its own directory: the journal, the snapshot and the
       * run state stay where `status` can find them. Only the steps move.
       */
      // A run that failed kept its checkout on purpose; a resume takes it back
      // rather than rebuilding everything the first attempt already produced.
      const record = path.join(runDirectory(runId), 'worktree.json');
      worktree =
        (await adoptWorktree({
          cwd: process.cwd(),
          sourceSha: snapshot.sourceSha,
          directory: await readFile(record, 'utf8')
            .then(text => JSON.parse(text).directory)
            .catch(() => null)
        })) ?? (await createOwnedWorktree({ cwd: process.cwd(), sourceSha: snapshot.sourceSha }));
      await writeFile(
        record,
        `${JSON.stringify({ directory: worktree.directory, sourceSha: worktree.sourceSha }, null, 2)}\n`,
        { mode: 0o600 }
      );
      const provisioning = await provisionWorktree({
        cwd: process.cwd(),
        directory: worktree.directory,
        // Every file borrowed from another checkout is named in the journal,
        // with where it came from: a key copied in is a fact somebody may need.
        onProvision: entry => journal.append('worktree_provisioned', entry).then(() => {})
      });
      if (awake)
        await journal.append('keep_awake', { caffeinatePid: awake.pid, watching: process.pid });
      await journal.append('priority', priority);
      process.stdout.write(
        `release-worker ${'adopted' in worktree ? 'resuming in' : 'building in'} ${worktree.directory} ` +
          `at ${worktree.sourceSha.slice(0, 12)} ` +
          `(provisioned: ${provisioning.provisioned.join(', ') || 'nothing'})\n`
      );
      adapter = await createStepAdapter({ ...identity, cwd: worktree.directory });
    } catch (error) {
      // A run whose frozen identity or destination cannot be resolved has
      // nothing it may legitimately do. Saying so is the honest outcome;
      // exiting zero would look exactly like a release that had run.
      exitReason = `release-worker cannot act on this run: ${messageOf(error)}`;
      exitCode = 'WORKER_REFUSED';
      process.stderr.write(`${exitReason}\n`);
      process.exitCode = 2;
      adapter = null;
      /**
       * A refusal is a blocked run, not a queued one.
       *
       * The snapshot used to stay `queued` while the only process that could
       * advance it had already exited -- `status` reported a release waiting
       * its turn that would never come. Blocked is honest, carries the reason,
       * and is exactly what `resume` accepts once the cause is fixed.
       */
      try {
        const current = await loadSnapshot(runId);
        if (current.state !== 'cancelled' && current.state !== 'completed') {
          const blocked = transition(
            ['queued', 'reconciling', 'running', 'waiting_resource'].includes(current.state)
              ? current
              : { ...current, state: 'queued' },
            'blocked'
          );
          await saveSnapshot({
            ...blocked,
            lastError: { code: 'WORKER_REFUSED', subject: messageOf(error) }
          });
        }
        await journal.append('worker_refused', { reason: messageOf(error) });
      } catch {
        // The exit record below still says why.
      }
    }
    if (adapter) {
      const profile = JSON.parse(
        await readFile(new URL('../config/release-resource-profiles.json', import.meta.url), 'utf8')
      ).default;
      const admission = await createWorkerAdmission({
        runId,
        profile,
        probe: await installedProbeFrom(),
        volumePath: worktree?.directory ?? process.cwd(),
        onWait: () => {},
        // The load timeline the monitor learns each step's real profile from.
        // Its own file, beside the journal: a sample every thirty seconds would
        // otherwise grow the journal's hash chain for no recovery purpose.
        onSample: async reading => {
          const current = await loadSnapshot(runId).catch(() => null);
          const substep = currentSubstep(journal.journalPath);
          await appendFile(
            path.join(runDirectory(runId), 'resources.ndjson'),
            `${JSON.stringify(resourceSample(reading, current, substep))}\n`,
            { mode: 0o600 }
          );
        }
      });
      try {
        const result = await runWorker({ runId, backendPlan, adapter, admission, journal });
        process.exitCode = result.ok ? 0 : 1;
        if (!result.ok) {
          exitCode = 'RUN_BLOCKED';
          exitReason = `run ${result.state} at ${result.failedStep ?? 'unknown step'}`;
        }
      } finally {
        admission.stop();
        // Left in place when the run did not finish: a resumed release wants the
        // same checkout, and a worktree is cheap next to a rebuild.
        if (worktree && process.exitCode === 0) await worktree.remove().catch(() => {});
      }
    }
    clearInterval(modeTimer);
  }
}
