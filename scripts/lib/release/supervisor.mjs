import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Starts the detached worker, with its output kept.
 *
 * The worker used to be spawned with every stream ignored. On 06.12 it died on
 * its first line -- the dependency closure of the checkout it was started from
 * did not match the release -- and said so on a stderr that went nowhere. The
 * runner reported "accepted", the journal stayed empty, and a night went by
 * before anybody ran the worker by hand to read one sentence.
 *
 * So both streams go to a file in the run's own directory, appended, owned by
 * the worker for its whole life. The parent closes its copy of the descriptor
 * immediately: the detached child keeps writing after the terminal is gone.
 *
 * @param {{workerPath: string, cwd: string, env: NodeJS.ProcessEnv, args?: string[], logFile?: string | null}} options
 */
export function startSupervisedWorker({ workerPath, cwd, env, args = [], logFile = null }) {
  if (!path.isAbsolute(workerPath) || !path.isAbsolute(cwd)) throw new Error('SUPERVISOR_PATH_INVALID');
  if (logFile !== null && !path.isAbsolute(logFile)) throw new Error('SUPERVISOR_PATH_INVALID');
  const output = logFile === null ? 'ignore' : openSync(logFile, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [workerPath, ...args], {
      cwd,
      env: { ...env },
      detached: true,
      shell: false,
      stdio: ['ignore', output, output]
    });
    /** @type {{code: number | null, signal: string | null} | null} */
    /** @type {{code: number | null, signal: string | null, error?: string} | null} */
    let exit = null;
    // libuv reaps the child either way; this only remembers how it ended, so a
    // worker that dies before acknowledging is reported at once and not after
    // the ready timeout -- and not mistaken for alive while it is a zombie.
    child.once('exit', (code, signal) => {
      exit = { code, signal };
    });
    child.once('error', error => {
      exit = { code: null, signal: null, error: error.message };
    });
    child.unref();
    return { pid: child.pid, workerPath, cwd, logFile, exited: () => exit };
  } finally {
    if (typeof output === 'number') closeSync(output);
  }
}

/** The last non-empty lines of a log, for a message a person can act on. */
export function logTail(file, lines = 5) {
  try {
    const text = readFileSync(file, 'utf8');
    return text
      .split('\n')
      .map(line => line.trimEnd())
      .filter(Boolean)
      .slice(-lines);
  } catch {
    return [];
  }
}

/**
 * Waits for the worker's durable acknowledgement.
 *
 * A worker that exits before acknowledging is not "slow": waiting out the
 * timeout and then saying `WORKER_READY_TIMEOUT` hides the one line that says
 * why. When a log is given and the process is gone, the refusal carries the
 * tail of that log instead.
 *
 * @param {string} file
 * @param {string} runId
 * @param {number} [timeoutMs]
 * @param {{pid?: number | null, logFile?: string | null, exited?: () => object | null}} [watch]
 */
export async function waitForWorkerReady(file, runId, timeoutMs = 2000, watch = {}) {
  const deadline = Date.now() + timeoutMs;
  const describe = code => {
    const tail = watch.logFile ? logTail(watch.logFile) : [];
    return tail.length ? `${code}: ${tail.join(' | ')}` : code;
  };
  while (Date.now() < deadline) {
    try {
      const ready = JSON.parse(await readFile(file, 'utf8'));
      if (ready?.runId === runId && ready.ready === true) return ready;
    } catch {
      // The worker writes atomically; absence while it starts is normal.
    }
    if (watch.exited?.() || (watch.pid && !processExists(watch.pid))) {
      // One last read: it may have acknowledged and finished in between.
      const ready = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
      if (ready?.runId === runId && ready.ready === true) return ready;
      throw new Error(describe('WORKER_EXITED_BEFORE_READY'));
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(describe('WORKER_READY_TIMEOUT'));
}

/** `kill(pid, 0)` sends nothing; EPERM is somebody else's live process. */
export function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error)?.code === 'EPERM';
  }
}
