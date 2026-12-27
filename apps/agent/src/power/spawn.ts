import os from 'node:os';
import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions
} from 'node:child_process';
import type { CpuBudget } from './governor.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';

/**
 * The single seam every heavy child process passes through.
 *
 * This exists because "one shared budget across all tools" and "a tool added
 * later is covered by default" cannot be delivered by a convention each tool has
 * to remember — there are already twenty-odd spawn sites in this codebase, and
 * the twenty-first would forget. An ESLint rule bans `node:child_process`
 * everywhere else under `apps/agent/src`, so a new tool cannot escape the budget
 * without deliberately editing the lint config.
 *
 * Light spawns (`-version` probes, native dialogs, `mdfind`) stay outside: they
 * finish in milliseconds, so throttling them would be pure overhead.
 */

/**
 * What a spawn site needs from the governor. Structural, so tools depend on the
 * capability rather than the concrete class — and so a bare test assembly can
 * pass `null` and get exactly the unmanaged behaviour it had before.
 */
export interface ManagedSpawnGovernor {
  register(child: ChildProcess, options: { toolId: string }): void;
  release(child: ChildProcess): void;
  budget(): CpuBudget;
  /** Stretches a wall-clock deadline to match the limit in force. */
  scaleTimeout(milliseconds: number): number;
  /** Resumes a child and pins it resumed, so a termination signal reaches it. */
  resumeForTermination(child: ChildProcess): void;
  /**
   * Holds a child suspended for the caller's own reason until the returned
   * function is called. The governor is the only thing allowed to stop a
   * managed child, so a tool that wants one paused asks for a hold rather than
   * signalling the process itself.
   */
  hold(child: ChildProcess, reason: string): () => void;
  /**
   * True while the host can stop work that is already running.
   *
   * A tool asks before offering a Pause: on a platform that cannot suspend a child, a button
   * that does nothing is worse than no button. The compressor's queue reads it from the
   * concrete governor; anything reaching the governor through `spawnTracked` needs it here.
   */
  throttlingSupported(): boolean;
}

export interface ManagedSpawnOptions extends SpawnOptions {
  /** Which tool is spawning. Diagnostics only; the budget is shared regardless. */
  toolId: string;
  /**
   * Work nobody is waiting on (the previews of a space): it takes the lowest scheduling
   * priority whatever the limit, so it only gets what the person is not using.
   */
  background?: boolean;
}

/**
 * Spawns a child, registers it with the governor for the lifetime of the
 * process, and applies the current scheduling priority.
 *
 * Deregistration follows `close`, or `error` when no child was spawned. A leaked entry
 * would keep the duty cycler signalling a PID the OS may have recycled onto an
 * unrelated process.
 */
export function spawnManaged(
  governor: ManagedSpawnGovernor | null,
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions & { stdio?: undefined }
): ChildProcessWithoutNullStreams;
export function spawnManaged(
  governor: ManagedSpawnGovernor | null,
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions
): ChildProcess;
export function spawnManaged(
  governor: ManagedSpawnGovernor | null,
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions
): ChildProcess {
  const { toolId, background, ...spawnOptions } = options;
  // `shell: false` is not negotiable: a filename interpolated into a shell
  // string is a command-injection hole.
  const child = spawn(command, args as string[], { ...spawnOptions, shell: false });
  journalLifecycle(toolId, child);

  // Before the governor check, and deliberately so. Escalation is about *stopping*, not
  // about throttling, and tying it to whether a resource budget happens to be attached made
  // the guarantee conditional on something unrelated: a child spawned with no governor —
  // before one is installed, or in any assembly that omits it — handled SIGTERM, carried on,
  // and nothing ever killed it. That is the exact leak the guard was written to prevent,
  // reachable through the one branch that skipped it.
  guardTermination(governor, child);
  if (!governor) {
    if (background) lowerPriority(child, os.constants.priority.PRIORITY_LOW);
    return child;
  }

  governor.register(child, { toolId });
  if (background) lowerPriority(child, os.constants.priority.PRIORITY_LOW);
  else applyPriority(governor, child);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    governor.release(child);
  };
  child.once('close', release);
  child.on('error', () => {
    if (!hasSpawnedProcess(child)) release();
  });

  return child;
}

function hasSpawnedProcess(child: ChildProcess): boolean {
  return typeof child.pid === 'number' && child.pid > 0;
}

/**
 * Tells the diagnostics journal that a tool's child started and how it ended (031 FR-054).
 *
 * The tool id and the shape of the exit — clean, non-zero, by signal, or never started — plus
 * a duration bucket. Not the command, not the arguments, not the exit code's meaning, not a
 * byte of stderr: the journal is copied into support threads, and the command line carries
 * the file name. One exit record per child, after `close` or a proven failure to spawn.
 */
function journalLifecycle(toolId: string, child: ChildProcess): void {
  const startedAt = Date.now();
  diagnostics.record('spawn', 'started', { tool: toolId });
  let reported = false;
  const report = (outcome: 'ok' | 'nonzero' | 'signal' | 'spawn_error') => {
    if (reported) return;
    reported = true;
    diagnostics.record('spawn', 'exited', {
      tool: toolId,
      outcome,
      duration: durationBucket(Date.now() - startedAt)
    });
  };
  child.on('error', () => {
    if (!hasSpawnedProcess(child)) report('spawn_error');
  });
  child.once('close', (code, signal) => {
    if (signal) report('signal');
    else report(code === 0 ? 'ok' : 'nonzero');
  });
}

/**
 * Lowers a child's scheduling priority so Soty yields to whatever the user is
 * doing in the foreground.
 *
 * Applied at spawn only, and only when a limit is in force. Two reasons it is
 * never adjusted afterwards: at 100% the process must be indistinguishable from
 * one spawned before this feature existed, and on POSIX an unprivileged process
 * cannot lower its own nice value again, so a "restore" would silently fail.
 * The live ceiling is the duty cycler's job; this is only politeness.
 */
function applyPriority(governor: ManagedSpawnGovernor, child: ChildProcess): void {
  const { priority } = governor.budget();
  if (priority !== null) lowerPriority(child, priority);
}

function lowerPriority(child: ChildProcess, priority: number): void {
  if (typeof child.pid !== 'number') return;
  try {
    os.setPriority(child.pid, priority);
  } catch {
    // Priority is an optimisation, never a requirement: a platform or policy
    // that refuses it must not fail the job.
  }
}

/**
 * Signals the duty cycler must never be allowed to fight over.
 *
 * SIGSTOP/SIGCONT *are* the throttle. Everything else is a caller trying to end
 * the process, and a stopped process does not receive a terminable signal until
 * something resumes it.
 */
const THROTTLE_SIGNALS = new Set<NodeJS.Signals>(['SIGSTOP', 'SIGCONT']);

/**
 * How long a managed child may take to honour a graceful termination before it
 * is killed outright.
 *
 * Scaled by the limit in force, never used raw: a throttled child is only
 * scheduled for a fraction of every duty period, so a fixed budget would shrink
 * in effective terms exactly when the process needs it most. Two seconds is the
 * grace the compressor queue already used for its own shutdown escalation, and
 * it comfortably fits inside the governor's termination pin.
 */
const TERMINATION_GRACE_MS = 2_000;

/** Signals that end a process outright; nothing to escalate to. */
function isForceSignal(signal: NodeJS.Signals | number | undefined): boolean {
  return signal === 'SIGKILL' || signal === 9;
}

/**
 * Makes every termination request actually end a managed child, whoever sends
 * it and whatever the child does about it.
 *
 * Two things are guaranteed here. First, the signal REACHES the child: SIGTERM
 * is queued, not delivered, while a process is stopped, so a cancel that lands
 * in a duty cycle's off-window would simply be ignored until the next
 * on-window. Second, the signal WORKS: a child that handles SIGTERM and then
 * carries on — or one wedged inside a native inference loop that never returns
 * to its signal handler — is killed outright once the grace period expires.
 *
 * The second guarantee is why "the UI says stopped but the machine stays at
 * 60%" was possible at all. Most call sites paired SIGTERM with their own
 * escalation; the ones that forgot leaked a full-speed FFmpeg or whisper into a
 * session that believed it was idle, and the leak was invisible until someone
 * looked at the power readout.
 *
 * Both are wrapped at the spawn seam rather than fixed at the ~fifteen `kill`
 * sites for the same reason spawning is: "resume, then signal, then escalate"
 * is a convention every future tool would have to remember, and the one that
 * forgets fails intermittently and only under load. Playwright's browser is the
 * one managed child that does not come through here, so
 * `landing-preview/renderer.ts` makes the same calls explicitly.
 */
function guardTermination(governor: ManagedSpawnGovernor | null, child: ChildProcess): void {
  const nativeKill = child.kill.bind(child);
  let escalation: NodeJS.Timeout | null = null;
  const cancelEscalation = () => {
    if (escalation) clearTimeout(escalation);
    escalation = null;
  };
  child.once('close', cancelEscalation);
  child.on('error', () => {
    if (!hasSpawnedProcess(child)) cancelEscalation();
  });

  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    if (typeof signal === 'string' && THROTTLE_SIGNALS.has(signal)) return nativeKill(signal);
    // Resuming is the governor's job and only matters if there is one — a child nobody
    // suspended is already able to receive the signal.
    governor?.resumeForTermination(child);
    const delivered = nativeKill(signal as NodeJS.Signals | number | undefined);
    // One escalation per child, armed by the first graceful signal. Re-arming
    // on every repeated SIGTERM would push the deadline out indefinitely for a
    // caller that retries, which is the opposite of what it is asking for.
    if (!isForceSignal(signal) && !escalation && child.exitCode === null) {
      escalation = setTimeout(
        () => {
          escalation = null;
          // A no-op once the child has been reaped: Node drops the handle on
          // exit, so this can never signal a PID the OS has recycled.
          nativeKill('SIGKILL');
          // Throttling stretches wall-clock time, so the grace period stretches with it. With
          // no governor there is no throttling and the raw period is the right one.
        },
        governor?.scaleTimeout(TERMINATION_GRACE_MS) ?? TERMINATION_GRACE_MS
      );
      // Never hold the process open for a kill nobody is waiting on.
      escalation.unref();
    }
    return delivered;
  };
}

/**
 * The governor this process is running under.
 *
 * Spawn sites buried several call frames deep (whisper and the
 * static-edge detector) would otherwise have to thread a governor through every
 * intermediate signature, touching dozens of call sites and tests for no
 * behavioural gain. There is exactly one machine, so exactly one budget: a
 * process-scoped registry is the honest model.
 *
 * This is NOT module-level *server* state — `buildServer` still receives the
 * governor explicitly through its deps, so a test can assemble a real server
 * around its own instance. Tests that exercise a spawn site directly install a
 * fake here, or install nothing and get exactly the unmanaged behaviour the
 * code had before this feature.
 */
let activeGovernor: ManagedSpawnGovernor | null = null;

export function setActiveGovernor(governor: ManagedSpawnGovernor | null): void {
  activeGovernor = governor;
}

export function activeGovernorOrNull(): ManagedSpawnGovernor | null {
  return activeGovernor;
}

/** Thread budget for the process-wide governor; null when unrestricted or absent. */
/**
 * How many threads a local inference engine gets when the governor has no say.
 *
 * Two cores stay with the interface and the OS whatever the count: a floor of four on a
 * four-core laptop was every core, on exactly the machines this matters for. Capped at
 * eight because a hyper-threaded Windows box counts sixteen "CPUs" that share eight cores'
 * caches. On Apple Silicon the GPU does the work and the count barely matters either way.
 */
export function defaultInferenceThreads(cpuCount = os.cpus().length): number {
  return Math.max(2, Math.min(8, cpuCount - 2));
}

/** The governor's budget when it has one, the default otherwise. */
export function inferenceThreads(): number {
  return activeThreadBudget() ?? defaultInferenceThreads();
}

export function activeThreadBudget(): number | null {
  return activeGovernor?.budget().threadBudget ?? null;
}

/**
 * `spawnManaged` bound to the process-wide governor, for deep call sites.
 * Behaviour is identical; it simply saves threading the governor through.
 */
export function spawnTracked(
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions & { stdio?: undefined }
): ChildProcessWithoutNullStreams;
export function spawnTracked(
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions
): ChildProcess;
export function spawnTracked(
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions
): ChildProcess {
  return spawnManaged(activeGovernor, command, args, options);
}

/**
 * A wall-clock budget stretched to match the resource limit in force.
 *
 * Every deadline over managed work goes through here: at a reduced limit a child is
 * duty-cycled and takes proportionally longer, and a fixed budget would fail it for
 * honouring the user's own setting. Written once; four copies of it had drifted into four
 * files.
 */
export function scaled(milliseconds: number): number {
  return activeGovernorOrNull()?.scaleTimeout(milliseconds) ?? milliseconds;
}
