import { closeSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { logTail, processExists } from './supervisor.mjs';

/**
 * Is anybody still driving this release, and if not, why did they stop?
 *
 * The question used to have no answer short of `ps` and a guess. The worker
 * writes a heartbeat every ten seconds; nothing ever read it except to adopt a
 * live worker, so a dead one looked exactly like a slow one -- `status` said
 * `queued` for a night. This module is the reader: one function every caller
 * (the CLI's `status`, the progress monitor, the runner's own `start`) uses, so
 * they cannot disagree about what "dead" means.
 *
 * Dead is a heartbeat older than {@link WORKER_STALE_MS} on a run that is still
 * active, or a heartbeat whose process is gone. The reason is the worker's own
 * last word when it left one (`worker-exit.json`), otherwise the last line it
 * printed (`worker.log`), otherwise the age of the silence.
 */

export const WORKER_LOG = 'worker.log';
export const WORKER_EXIT = 'worker-exit.json';
export const WORKER_HEARTBEAT = 'worker-heartbeat.json';
/** Six missed heartbeats: long enough for a stalled disk, short enough to matter. */
export const WORKER_STALE_MS = 60_000;

const ACTIVE = new Set([
  'draft',
  'preflight',
  'queued',
  'running',
  'waiting_resource',
  'waiting_remote',
  'reconciling',
  'cancelling'
]);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The worker's last word, written synchronously so it survives an exit handler.
 *
 * @param {string} directory
 * @param {{runId: string, pid?: number, exitCode?: number | null, signal?: string | null, reason?: string | null, code?: string | null}} record
 */
export function writeWorkerExit(directory, record) {
  const target = path.join(directory, WORKER_EXIT);
  const temporary = `${target}.${process.pid}.tmp`;
  const value = {
    schemaVersion: 1,
    runId: record.runId,
    pid: record.pid ?? process.pid,
    exitCode: record.exitCode ?? null,
    signal: record.signal ?? null,
    code: record.code ?? null,
    reason: record.reason ?? null,
    at: new Date().toISOString()
  };
  try {
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, target);
  } catch {
    // The run directory itself may be what failed; the log still has the line.
  }
  return value;
}

/**
 * @param {string} directory  the run directory
 * @param {{state?: string | null, now?: number, staleMs?: number, isAlive?: (pid: number) => boolean}} [options]
 * @returns {{
 *   verdict: 'alive' | 'dead' | 'stopped' | 'unknown',
 *   alive: boolean,
 *   heartbeatAgeMs: number | null,
 *   pid: number | null,
 *   currentStep: string | null,
 *   exit: object | null,
 *   lastLines: string[],
 *   reason: string | null,
 *   logFile: string
 * }}
 */
export function workerHealth(
  directory,
  { state = null, now = Date.now(), staleMs = WORKER_STALE_MS, isAlive = processExists } = {}
) {
  const logFile = path.join(directory, WORKER_LOG);
  const heartbeat = readJson(path.join(directory, WORKER_HEARTBEAT));
  const exit = readJson(path.join(directory, WORKER_EXIT));
  const lastLines = logTail(logFile, 5);
  const observedAt = heartbeat?.observedAt ? Date.parse(heartbeat.observedAt) : NaN;
  const heartbeatAgeMs = Number.isFinite(observedAt) ? Math.max(0, now - observedAt) : null;
  const pid = Number.isInteger(heartbeat?.identity?.pid) ? heartbeat.identity.pid : null;
  const base = {
    heartbeatAgeMs,
    pid,
    currentStep: heartbeat?.currentStep ?? null,
    exit,
    lastLines,
    logFile
  };
  // An exit record newer than the heartbeat is the worker saying it left.
  const exitedAfterBeat =
    exit && (!Number.isFinite(observedAt) || Date.parse(exit.at) >= observedAt - 1000);
  const active = state === null ? true : ACTIVE.has(state);
  if (!active)
    return { ...base, verdict: 'stopped', alive: false, reason: exitedAfterBeat ? exit.reason : null };
  if (exitedAfterBeat)
    return {
      ...base,
      verdict: 'dead',
      alive: false,
      reason: exit.reason ?? lastLines.at(-1) ?? `worker exited with code ${exit.exitCode}`
    };
  if (heartbeatAgeMs === null) {
    // No heartbeat yet: a worker that is still provisioning, or one that died
    // before it got that far. The log tells which, if there is one.
    return {
      ...base,
      verdict: lastLines.length ? 'unknown' : 'unknown',
      alive: false,
      reason: lastLines.at(-1) ?? null
    };
  }
  const processGone = pid !== null && !isAlive(pid);
  if (processGone || heartbeatAgeMs > staleMs)
    return {
      ...base,
      verdict: 'dead',
      alive: false,
      reason:
        lastLines.at(-1) ??
        (processGone
          ? `worker process ${pid} is gone`
          : `no heartbeat for ${Math.round(heartbeatAgeMs / 1000)} s`)
    };
  return { ...base, verdict: 'alive', alive: true, reason: null };
}

/**
 * The substep running now, read from the tail of the journal.
 *
 * Substeps are journal events only (`substep_started` / `substep_completed`,
 * relspeed/runner); the snapshot does not carry them. The newest unpaired
 * start in the last 64 KiB is the answer -- enough for any run, and a fixed
 * cost every thirty seconds however long the journal grows.
 *
 * @param {string} journalPath
 * @returns {{stepId: string | null, substepId: string} | null}
 */
export function currentSubstep(journalPath, tailBytes = 64 * 1024) {
  let text;
  try {
    const size = statSync(journalPath).size;
    const descriptor = openSync(journalPath, 'r');
    try {
      const length = Math.min(size, tailBytes);
      const buffer = Buffer.alloc(length);
      readSync(descriptor, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return null;
  }
  const finished = new Set();
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    let event;
    try {
      event = JSON.parse(lines[index]);
    } catch {
      continue; // the first line of a tail is usually cut
    }
    const payload = event?.payload ?? {};
    const key = `${payload.stepId ?? ''}:${payload.substepId ?? ''}`;
    if (event?.type === 'substep_completed') finished.add(key);
    else if (event?.type === 'substep_started' && !finished.has(key))
      return { stepId: payload.stepId ?? null, substepId: String(payload.substepId) };
    else if (event?.type === 'step_completed' || event?.type === 'step_failed') return null;
  }
  return null;
}
