import { spawn, type ChildProcess } from 'node:child_process';
import type { KeepAwakeState } from '@video-compressor/shared';
import { currentPlatform } from '../platform/platform.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';

/**
 * Keeps the computer from idling to sleep while Soty is doing work.
 *
 * Production 2026-11-26..12-03: nothing in Soty asked the system to stay awake. A Mac left to
 * stitch or upload slept after its idle timer; overnight it then woke for about ten seconds
 * every quarter of an hour (dark wake), long enough for background work to be admitted on the
 * server and never long enough to run it. 229 catalog variants ended «result unknown» that
 * way in one week, and most reports of «щось зупинилось» are the same sleep seen from a tab.
 *
 * What is asked of the system, and what is not:
 * - only *idle system sleep* is held off — the display may still sleep, and a closed lid, the
 *   sleep menu or a critical battery still put the computer to sleep;
 * - only while work is active (the same reading the power limit uses), plus a short linger:
 *   the system sleeps within seconds of the last assertion going once it has idled long
 *   enough, and background work arrives one set at a time with a pause between sets.
 *
 * Why a derived state and not acquire/release pairs: a pair that is never released keeps a
 * laptop awake in a bag. Here the helper exists exactly while the predicate holds; a job that
 * throws, hangs or is forgotten cannot hold it any longer than it is itself reported as work.
 *
 * Why a helper process: Node has no power assertion of its own. macOS ships `caffeinate`,
 * told to watch this process (`-w`), so it cannot outlive the agent however the agent ends.
 * Windows has `SetThreadExecutionState`, which holds for the life of the calling thread: one
 * resident PowerShell — the same shape as the graphics probe (windows-graphics.ts) — that
 * ends when its stdin closes, which the system does for it when the agent dies.
 */

/**
 * The Windows helper. A compile-time constant; nothing from a request reaches the shell.
 * 2147483649 is ES_CONTINUOUS | ES_SYSTEM_REQUIRED (0x80000001), 2147483648 ES_CONTINUOUS
 * alone; written in decimal because PowerShell reads the hex literal as a negative Int32.
 */
export const WINDOWS_KEEP_AWAKE_SCRIPT = [
  '$ErrorActionPreference = "Stop";',
  '$signature = \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);\';',
  '$power = Add-Type -MemberDefinition $signature -Name "Execution" -Namespace "SotyKeepAwake" -PassThru;',
  '[void]$power::SetThreadExecutionState([uint32]2147483649);',
  'while ($null -ne [Console]::In.ReadLine()) { }',
  '[void]$power::SetThreadExecutionState([uint32]2147483648);'
].join('\n');

/** How often the predicate is read when nothing pokes it. */
const POLL_MS = 5_000;
/**
 * How long the helper outlives the last moment of work. Background claims are thirty seconds
 * apart; a minute bridges two of them, so a queue of sets is one unbroken hold.
 */
const LINGER_MS = 60_000;
/** A helper that dies sooner than this never held anything. */
const EARLY_DEATH_MS = 2_000;
/** Starts that did not take before the helper is given up on until the agent restarts. */
const MAX_FAILED_STARTS = 3;

export interface KeepAwakeOptions {
  /** Whether Soty is doing work right now. Read often; must be cheap and must not throw. */
  working: () => boolean;
  /**
   * The installation's own off switch (`SOTY_KEEP_AWAKE=0`); absent means allowed. Not the
   * person's choice: while it says no, the switch in the interface is not offered at all.
   */
  enabled?: () => boolean;
  /** The person's choice as it was last stored; absent means never chosen, which is on. */
  chosen?: boolean;
  /** Stores the person's choice before it is applied. Rejecting leaves it unchanged. */
  persist?: (enabled: boolean) => Promise<void>;
  /** Called when the hold begins or ends, so an open window can say so. */
  onChange?: () => void;
  platform?: NodeJS.Platform;
  /** Injectable for tests; defaults to the platform's real helper. Null: nothing to spawn. */
  spawnHelper?: (() => ChildProcess) | null;
  pollMs?: number;
  lingerMs?: number;
  now?: () => number;
  record?: (state: 'held' | 'released' | 'unavailable', props: Record<string, string>) => void;
  onError?: (error: unknown, message: string) => void;
}

function platformHelper(platform: NodeJS.Platform): (() => ChildProcess) | null {
  if (platform === 'darwin')
    return () =>
      spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], {
        shell: false,
        stdio: 'ignore'
      });
  if (platform === 'win32')
    return () =>
      spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_KEEP_AWAKE_SCRIPT],
        { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] }
      );
  return null;
}

export class KeepAwake {
  private helper: ChildProcess | null = null;
  private helperStartedAt = 0;
  private lastWorkAt = 0;
  private failedStarts = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private chosen: boolean;
  private readonly spawnHelper: (() => ChildProcess) | null;
  private readonly pollMs: number;
  private readonly lingerMs: number;
  private readonly now: () => number;
  private readonly record: NonNullable<KeepAwakeOptions['record']>;
  private readonly onError: NonNullable<KeepAwakeOptions['onError']>;

  constructor(private readonly options: KeepAwakeOptions) {
    this.spawnHelper =
      options.spawnHelper === undefined
        ? platformHelper(options.platform ?? currentPlatform())
        : options.spawnHelper;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.lingerMs = options.lingerMs ?? LINGER_MS;
    this.now = options.now ?? (() => Date.now());
    this.record =
      options.record ??
      ((state, props) => {
        diagnostics.record('power', 'keep_awake', { state, ...props });
      });
    this.onError = options.onError ?? (() => {});
    this.chosen = options.chosen ?? true;
  }

  /** The installation allows it at all. A predicate that throws is read as "allowed". */
  private allowed(): boolean {
    try {
      return this.options.enabled?.() ?? true;
    } catch (error) {
      this.onError(error, 'Could not read whether keeping awake is allowed');
      return true;
    }
  }

  /** What the interface shows: the choice, whether it is in force now, whether it can be. */
  state(): KeepAwakeState {
    return {
      enabled: this.chosen,
      holding: this.holding(),
      supported: this.allowed() && !this.unavailable()
    };
  }

  /**
   * The person's switch. Stored first: a choice that would not survive a restart is not shown
   * as made. Turning it on again also forgives earlier failed starts — the person asking is
   * reason enough to try the helper once more.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.options.persist) await this.options.persist(enabled);
    this.chosen = enabled;
    if (enabled && this.spawnHelper) this.failedStarts = 0;
    this.poke();
    this.changed();
  }

  private changed(): void {
    try {
      this.options.onChange?.();
    } catch (error) {
      this.onError(error, 'Could not announce the keep-awake state');
    }
  }

  /** True while the system is being asked to stay awake. */
  holding(): boolean {
    return this.helper !== null;
  }

  /** True when this computer has no way to ask (or the way stopped working). */
  unavailable(): boolean {
    return this.spawnHelper === null || this.failedStarts >= MAX_FAILED_STARTS;
  }

  start(): void {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => this.poke(), this.pollMs);
    this.timer.unref();
    this.poke();
  }

  /**
   * Reads the predicate now. Called by work that cannot wait out a poll: a set claimed in a
   * dark wake has seconds before the system sleeps again.
   */
  poke(): void {
    if (this.closed) return;
    const on = this.chosen && this.allowed();
    let wanted = false;
    try {
      wanted = on && this.options.working();
    } catch (error) {
      this.onError(error, 'Could not read whether Soty is working');
    }
    const now = this.now();
    if (wanted) {
      this.lastWorkAt = now;
      if (!this.helper) this.hold();
      return;
    }
    // Switched off: released at once, not after the linger.
    if (this.helper && (!on || now - this.lastWorkAt >= this.lingerMs))
      this.release(on ? 'idle' : 'switched_off');
  }

  /** Ends the hold and the polling for good; the agent is shutting down. */
  stop(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.release('shutdown');
  }

  private hold(): void {
    if (!this.spawnHelper || this.failedStarts >= MAX_FAILED_STARTS) return;
    let helper: ChildProcess;
    try {
      helper = this.spawnHelper();
    } catch (error) {
      this.failed(error);
      return;
    }
    const startedAt = this.now();
    this.helper = helper;
    this.helperStartedAt = startedAt;
    helper.unref?.();
    // An unhandled 'error' on a child's stdin (the helper died first) would be fatal.
    helper.stdin?.on('error', () => {});
    const gone = (error?: unknown) => {
      if (this.helper !== helper) return;
      this.helper = null;
      // It ended by itself while it was still wanted: either it never took (counted), or
      // something outside ended it — the next poll starts another while work goes on.
      if (this.now() - startedAt < EARLY_DEATH_MS) {
        this.failed(error);
        this.changed();
        return;
      }
      this.failedStarts = 0;
      this.record('released', {
        reason: 'helper_exited',
        held: durationBucket(this.now() - startedAt)
      });
      this.changed();
    };
    helper.once('error', gone);
    helper.once('exit', () => gone());
    this.record('held', {});
    this.changed();
  }

  private release(reason: 'idle' | 'shutdown' | 'switched_off'): void {
    const helper = this.helper;
    if (!helper) return;
    this.helper = null;
    this.failedStarts = 0;
    this.record('released', { reason, held: durationBucket(this.now() - this.helperStartedAt) });
    try {
      helper.stdin?.end();
    } catch {
      /* The helper is being ended either way. */
    }
    try {
      helper.kill();
    } catch (error) {
      this.onError(error, 'Could not end the keep-awake helper');
    }
    if (reason !== 'shutdown') this.changed();
  }

  private failed(error: unknown): void {
    this.failedStarts += 1;
    if (error !== undefined) this.onError(error, 'The keep-awake helper did not start');
    if (this.failedStarts === MAX_FAILED_STARTS) this.record('unavailable', {});
  }
}
