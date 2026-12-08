import { retryAllowed, retryDelay } from './retry.mjs';
import { stepDefinition } from './steps.mjs';

/**
 * Which failures are the world's, not the release's.
 *
 * Twelve stops in one release, and not one of them a defect in the product. A
 * `git ls-remote` that timed out, a port another session was still using, a TLS
 * handshake that did not finish: each ended the run, wrote a handoff, and waited
 * for somebody to notice and type `start` again -- thirty hours of the measured
 * releases were spent in exactly that gap. A failure that would pass if simply
 * tried again in a minute should be tried again in a minute, by the thing that
 * is already running.
 *
 * Two kinds are recognised, because they want different patience:
 *
 *   - `network`: a call that did not get through. Seconds to a few minutes.
 *   - `busy`: something this step needs is held by somebody else -- the beta
 *     port, a mounted volume. It frees when they finish, which is minutes.
 *
 * Everything else is left alone. A red gate is an answer, and asking again does
 * not change it.
 */

/** A call that did not reach the other side, in the words tools use for it. */
const NETWORK = new RegExp(
  [
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'ENOTFOUND',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'EPIPE',
    'socket hang up',
    'fetch failed',
    'network is unreachable',
    'connection (?:was )?reset',
    'connection timed out',
    'operation timed out',
    'i/o timeout',
    'TLS handshake',
    'handshake (?:failure|timeout)',
    'SSL_ERROR',
    'SSL connection',
    'could not resolve host',
    'unable to access',
    'the remote end hung up',
    'early EOF',
    'RPC failed',
    'unexpected disconnect',
    'HTTP (?:429|502|503|504)\\b',
    '\\b(?:502|503|504) (?:bad gateway|service unavailable|gateway time-?out)',
    'rate limit',
    'secondary rate',
    'temporarily unavailable',
    'could not connect to',
    'failed to connect to',
    // Apple's tools, in the words of the system's own networking. `codesign`
    // asks Apple for the time it signs at; `notarytool` uploads and then waits.
    // A release whose owner has been told to go meets these with nobody there.
    'timestamp service is not available',
    'request timed out',
    'network connection was lost',
    'internet connection appears to be offline',
    'server with the specified hostname could not be found',
    'HTTP status code: (?:429|500|502|503|504)\\b'
  ].join('|'),
  'iu'
);

/** Something the step needs is in use by somebody who will finish. */
const BUSY = new RegExp(
  [
    // package-beta-mac.sh: another beta is serving on the agent port.
    'target environment is running on port',
    'EADDRINUSE',
    'address already in use',
    // package-dmg.sh: a Soty image is open in Finder.
    'DMG volume is already mounted',
    'resource busy',
    // package-dmg.sh: Finder did not lay the disk window out in three tries. On
    // a loaded machine it answers late (an AppleEvent timeout, -1712), not never.
    'DMG_LAYOUT_FAILED',
    // The packaged-beta smoke on a loaded machine: the agent was slow, not absent.
    'agent never became reachable'
  ].join('|'),
  'iu'
);

/**
 * Codes that mean a decision has been made and must not be second-guessed.
 *
 * `EFFECT_AMBIGUOUS` above all: the step may have changed something outside
 * this machine and does not know. Repeating it is how an asset gets uploaded
 * twice.
 */
const FINAL_CODES = new Set([
  'EFFECT_AMBIGUOUS',
  'TARGET_MISMATCH',
  'INTENT_INVALID',
  'RELEASE_CANCELLED',
  'RESOURCE_WAIT',
  'PROBE_UNAVAILABLE',
  'RELEASE_ADMISSION_DENIED'
]);

const POLICIES = Object.freeze({
  // 15 s, 30 s, 60 s (each ±50%): about two minutes of patience in all.
  network: Object.freeze({ maxRetries: 3, baseMs: 15_000, maxMs: 60_000 }),
  // Four more looks, about two minutes apart: long enough for a neighbour's
  // packaging or smoke to finish, short enough that a beta left running
  // overnight is reported rather than waited on until morning.
  busy: Object.freeze({ maxRetries: 4, baseMs: 120_000, maxMs: 120_000 })
});

/**
 * Steps that are never repeated on a timer even though the registry would allow
 * it. A rehearsal applies migrations to the beta database; one that stopped
 * halfway is a question about what it left behind, not about the network.
 */
const NEVER_AUTOMATIC = new Set(['backend_beta']);

/**
 * @param {{code?: string, subject?: string} | null | undefined} error
 * @returns {{reason: 'network' | 'busy', maxRetries: number, baseMs: number, maxMs: number} | null}
 */
export function classifyTransient(error) {
  if (!error || FINAL_CODES.has(error.code ?? '')) return null;
  const subject = String(error.subject ?? '');
  if (!subject) return null;
  if (BUSY.test(subject)) return { reason: 'busy', ...POLICIES.busy };
  if (NETWORK.test(subject)) return { reason: 'network', ...POLICIES.network };
  return null;
}

/**
 * The retry policy the worker hands to the flow.
 *
 * Only steps the registry marks `bounded` are ever repeated. The four that
 * change something outside this machine -- publish, manifest, backend_apply,
 * deploy -- are `inspect-before-retry`: whether to run them again is a question
 * about what already happened, and that is not one a timer can answer.
 *
 * @param {{
 *   sleep?: (ms: number) => Promise<void>,
 *   random?: () => number,
 *   now?: () => number,
 *   classify?: typeof classifyTransient
 * }} [options]
 */
export function transientRetryPolicy({
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  random = Math.random,
  now = Date.now,
  classify = classifyTransient
} = {}) {
  /** When each step first failed in this process; the retry window opens there. */
  const firstFailureAt = new Map();
  return {
    sleep,
    /**
     * @param {{stepId: string, error: {code?: string, subject?: string} | null | undefined, attempt: number}} failure
     *   `attempt` counts the tries already made, so 1 after the first failure.
     * @returns {{reason: string, delayMs: number, maxAttempts: number} | null}
     */
    next({ stepId, error, attempt }) {
      if (stepDefinition(stepId).retry !== 'bounded' || NEVER_AUTOMATIC.has(stepId)) return null;
      const verdict = classify(error);
      if (!verdict || attempt > verdict.maxRetries) return null;
      if (!firstFailureAt.has(stepId)) firstFailureAt.set(stepId, now());
      // retry.mjs owns the outer bound: never more than five tries of one step,
      // and none later than a quarter of an hour after it first failed. The
      // clock starts at the failure, not at the step: a package that built for
      // twenty minutes and then lost the network is exactly the case to retry.
      if (
        !retryAllowed({
          attempt,
          startedAt: new Date(firstFailureAt.get(stepId)).toISOString(),
          now: new Date(now()).toISOString()
        })
      )
        return null;
      return {
        reason: verdict.reason,
        delayMs: retryDelay(attempt, { baseMs: verdict.baseMs, maxMs: verdict.maxMs, random }),
        maxAttempts: verdict.maxRetries + 1
      };
    }
  };
}
