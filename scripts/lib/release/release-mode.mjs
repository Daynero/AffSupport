import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { processExists } from './supervisor.mjs';

/**
 * "A release is running: hold your heavy work."
 *
 * Every other session on this machine used to find out by `pgrep -f
 * release-worker.mjs`, which also matched its own shells and once cost an hour.
 * This is the same statement as a file with an owner: the worker writes it when
 * it starts, rewrites the phase on every heartbeat, and removes it when it
 * leaves. A record whose pid is gone is a release that crashed, not one that is
 * running, so readers check the pid and ignore it -- no lock outlives its owner.
 *
 * The record is tiny and flat on purpose, so a shell can read the pid with
 * `sed` and a Swift monitor with one decode.
 */

/**
 * The machine-wide record, or null inside a test run that did not name its own.
 *
 * Tests start real workers; one of them claiming the machine-wide file would
 * pause every other session's heavy work for as long as it ran, and would
 * point the owner's monitor at a sandbox run.
 */
export function releaseModeFile(env = process.env) {
  if (env.SOTY_RELEASE_MODE_FILE) return env.SOTY_RELEASE_MODE_FILE;
  return env.VITEST ? null : '/tmp/soty-release-mode.json';
}

function globalPointerFile(env) {
  if (env.SOTY_RELEASE_CURRENT_FILE) return env.SOTY_RELEASE_CURRENT_FILE;
  return env.VITEST ? null : path.join(homedir(), 'Library/Application Support/Soty/release-current.json');
}

function atomicWrite(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o644 });
  renameSync(temporary, file);
}

function readRecord(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @param {{runId: string, phase?: string | null, since?: string, pid?: number}} owner
 * @param {NodeJS.ProcessEnv} [env]
 */
export function enterReleaseMode({ runId, phase = null, since, pid = process.pid }, env = process.env) {
  const file = releaseModeFile(env);
  if (!file) return null;
  const current = readRecord(file);
  const record = {
    schemaVersion: 1,
    runId,
    pid,
    since: since ?? (current?.runId === runId && current.pid === pid ? current.since : new Date().toISOString()),
    phase
  };
  atomicWrite(file, record);
  return record;
}

/** Removes the record only if it is still this owner's. */
export function leaveReleaseMode({ runId, pid = process.pid }, env = process.env) {
  const file = releaseModeFile(env);
  if (!file) return false;
  const current = readRecord(file);
  if (!current || (current.runId === runId && current.pid === pid)) {
    rmSync(file, { force: true });
    return true;
  }
  return false;
}

/** The running release, or null when none is (including one that crashed). */
export function activeReleaseMode(env = process.env, isAlive = processExists) {
  const file = releaseModeFile(env);
  const record = file ? readRecord(file) : null;
  if (!record || !Number.isInteger(record.pid) || !isAlive(record.pid)) return null;
  return record;
}

/**
 * Where a run says it is the current one.
 *
 * Two pointers, because two readers look in two places: the release panel has
 * always read `<runnerRoot>/current-release.json`, and the Mac monitor reads one
 * fixed file under Application Support so it needs no knowledge of which
 * checkout the runner was started from.
 *
 * The global one is the owner's: whatever it names shows up in the FocusBar.
 * So only a real release writes it -- a production target, not a dry run --
 * and a rehearsal, a sandbox or a test never puts a card in front of them.
 *
 * @param {{runId: string, runDirectory: string, sourceSha?: string, version?: string | null, state?: string, runnerRoot: string, targetKind?: string, dryRun?: boolean}} run
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{scratchRoots?: readonly string[]}} [options]
 */
export function writeCurrentRelease(run, env = process.env, { scratchRoots = SCRATCH_ROOTS } = {}) {
  const startedAt = new Date().toISOString();
  atomicWrite(path.join(run.runnerRoot, 'current-release.json'), {
    schemaVersion: 1,
    runId: run.runId,
    sourceSha: run.sourceSha ?? null,
    version: run.version ?? null,
    state: run.state ?? null,
    runDirectory: run.runDirectory,
    startedAt
  });
  const global = globalPointerFile(env);
  if (!global || !globalPointerApplies(run, scratchRoots)) return;
  try {
    atomicWrite(global, {
      schemaVersion: 1,
      runId: run.runId,
      runDirectory: run.runDirectory,
      startedAt
    });
  } catch {
    // A pointer for a monitor is a convenience; it never blocks a release.
  }
}

/** Temporary directories: a runner root under one is a rehearsal. */
export const SCRATCH_ROOTS = Object.freeze([
  tmpdir(),
  '/tmp',
  '/private/tmp',
  '/var/folders',
  '/private/var/folders'
]);

/** How long a finished release stays on the owner's FocusBar. */
export const CURRENT_RELEASE_LINGER_MS = 30 * 60_000;

/**
 * A real release: a production target, not a dry run, and not a rehearsal --
 * one whose runner root is a temporary directory, which is where every test and
 * simulation outside vitest puts its runs.
 *
 * @param {{targetKind?: string, dryRun?: boolean, runnerRoot?: string}} run
 * @param {readonly string[]} [scratchRoots]
 */
export function globalPointerApplies(run, scratchRoots = SCRATCH_ROOTS) {
  if (run.targetKind !== 'production' || run.dryRun === true) return false;
  if (!run.runnerRoot) return true;
  const root = path.resolve(run.runnerRoot);
  return !scratchRoots.some(
    scratch => root === path.resolve(scratch) || root.startsWith(`${path.resolve(scratch)}${path.sep}`)
  );
}

/**
 * The worker is leaving: the owner's pointer must not outlive what it names.
 *
 * Only a pointer naming this run is touched. A run that did not complete is
 * removed at once -- a card for a driver that is gone is the stale card the
 * FocusBar must not show. A completed one stays for {@link CURRENT_RELEASE_LINGER_MS}
 * with `expiresAt`, so the owner sees it finished; {@link readCurrentRelease}
 * and the next start remove it after that.
 *
 * @param {{runId: string, state?: string | null}} run
 * @returns {'removed' | 'expiring' | 'untouched'}
 */
export function settleCurrentRelease(run, env = process.env, now = Date.now()) {
  const global = globalPointerFile(env);
  if (!global) return 'untouched';
  const record = readRecord(global);
  if (record?.runId !== run.runId) return 'untouched';
  try {
    if (run.state !== 'completed') {
      rmSync(global, { force: true });
      return 'removed';
    }
    atomicWrite(global, {
      ...record,
      state: 'completed',
      expiresAt: new Date(now + CURRENT_RELEASE_LINGER_MS).toISOString()
    });
    return 'expiring';
  } catch {
    return 'untouched';
  }
}

/**
 * The owner's pointer as a reader should see it: null when absent or expired,
 * and an expired one is removed on the way.
 */
export function readCurrentRelease(env = process.env, now = Date.now()) {
  const global = globalPointerFile(env);
  if (!global) return null;
  const record = readRecord(global);
  if (!record) return null;
  if (record.expiresAt && Date.parse(record.expiresAt) <= now) {
    rmSync(global, { force: true });
    return null;
  }
  return record;
}
