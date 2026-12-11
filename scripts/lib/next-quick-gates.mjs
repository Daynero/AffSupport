/**
 * Green gates a batch already passed, so `next:quick --skip-related` need not run the same
 * tests again on the same commit (owner decision 2026-12-10: «дозволяю» — publish on next
 * without a second test run when these tests already passed on this very commit).
 *
 * A record names the exact source commit and the base the gates measured the change from.
 * `--skip-related` is honoured only when the last record for that pair is green; anything
 * else is refused before any step runs. Lint, typecheck, the build and the env check stay.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const GATES_LOG = 'release/automation/next-quick-gates.jsonl';
export const NO_GREEN_GATES = 'NEXT_QUICK_NO_GREEN_GATES';
/** The exit code of a refused `--skip-related`, distinct from a failed step's 1. */
export const NO_GREEN_GATES_EXIT = 3;

const SHA = /^[0-9a-f]{40}$/u;

/**
 * The last record for this source and base, if it is green; a later red record for the same
 * pair overrides an earlier green one.
 * @param {string} text the gates log
 * @param {{sourceSha: string, base: string}} pair
 */
export function greenGatesFor(text, { sourceSha, base }) {
  const records = text
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    })
    .filter(entry => entry?.sourceSha === sourceSha && entry?.base === base);
  const last = records.at(-1);
  return last?.ok === true ? last : null;
}

/**
 * @param {string} root
 * @param {{sourceSha: string, base: string}} pair
 * @returns {Record<string, unknown>} the green record
 */
export function requireGreenGates(root, pair) {
  const file = path.join(root, GATES_LOG);
  const found = existsSync(file) ? greenGatesFor(readFileSync(file, 'utf8'), pair) : null;
  if (!found) {
    const error = new Error(
      `${NO_GREEN_GATES}: no green gates recorded for ${pair.sourceSha.slice(0, 10)} from ` +
        `${pair.base.slice(0, 10)} in ${GATES_LOG}; run the tests, or drop --skip-related.`
    );
    Object.assign(error, { code: NO_GREEN_GATES });
    throw error;
  }
  return found;
}

/**
 * Appends a record of gates that ran. The log file is kept by digest, so the record points
 * at the exact output it vouches for.
 * @param {string} root
 * @param {{sourceSha: string, base: string, ok: boolean, log: string, files?: number, tests?: number, at?: string}} gates
 */
export function recordGates(root, gates) {
  if (!SHA.test(gates.sourceSha) || !SHA.test(gates.base))
    throw new Error('recordGates: sourceSha and base must be full commit ids');
  if (!existsSync(gates.log)) throw new Error(`recordGates: no gates log at ${gates.log}`);
  const entry = {
    sourceSha: gates.sourceSha,
    base: gates.base,
    ok: gates.ok === true,
    log: path.resolve(gates.log),
    logSha256: createHash('sha256').update(readFileSync(gates.log)).digest('hex'),
    ...(gates.files === undefined ? {} : { files: gates.files }),
    ...(gates.tests === undefined ? {} : { tests: gates.tests }),
    at: gates.at ?? new Date().toISOString()
  };
  mkdirSync(path.join(root, path.dirname(GATES_LOG)), { recursive: true, mode: 0o700 });
  appendFileSync(path.join(root, GATES_LOG), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return entry;
}
