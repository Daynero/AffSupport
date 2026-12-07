import {
  ATTENDED_UNTIL,
  BACKEND_STEP_IDS,
  STEP_IDS,
  earlySteps,
  stepDefinition
} from './steps.mjs';

/**
 * Walks the registry in order, admitting each heavy step before it runs.
 *
 * The admission wrapper lives here rather than inside each adapter so that the
 * list of guarded boundaries is exactly the registry's `heavy` set: adding a
 * step that compiles or hashes cannot accidentally skip the machine check,
 * because the flow consults the definition, not the adapter's opinion.
 *
 * A release with no declared backend plan does not merely apply zero changes —
 * it does not run the backend steps at all, so there is no code path on which a
 * server write could happen by accident.
 *
 * `completed` is what a resumed run already did. Replaying those steps would
 * mean uploading an asset twice or applying a migration twice, so a resume
 * starts at the first step the journal does not vouch for — the flow never
 * re-derives that list, it is told.
 *
 * Two things happen beside the walk rather than inside it:
 *
 *   - **Early remote work.** A step the registry marks `early` has a remote half
 *     that needs nothing this machine builds. The adapter is asked to start it
 *     as the walk begins and to say how it ended. The step keeps its place in
 *     the order and still runs when the walk reaches it; by then it usually has
 *     nothing left to wait for. If the remote half fails first, the release
 *     stops at the next step boundary and names that step — the local work in
 *     progress is allowed to finish, and nothing new is started on top of a
 *     release that is already known not to ship.
 *   - **Bounded retries.** A step that failed for a reason `retry` recognises
 *     as transient is run again after a pause, a limited number of times. The
 *     policy decides; without one, nothing is ever repeated.
 *
 * And one thing is said at a fixed point: when the last step of the attended
 * phase completes in this walk, the flow reports `unattended_ready` with the
 * steps that vouch for it. A resumed walk that starts beyond that point says
 * nothing -- the verdict was given by the walk that earned it.
 *
 * Where that phase ends is the registry's `ATTENDED_UNTIL`. A caller may name a
 * later step (`attendedUntil`): the steps between the two have to answer as
 * well, and the half of them that can fail for a reason only a person can fix
 * is the half that was started early. So the verdict waits for the registry's
 * step to complete and for the early half of each later one to say yes -- a run
 * that builds its Mac apps on GitHub is left alone once Windows is collected
 * and the hosted Mac build is proven, while the signing that follows is still
 * to do. An early half that could not say (it broke, or was not allowed out)
 * is not a yes: the verdict then waits for the step itself, as it used to. A
 * walk resumed between the two says it again when it sees the same thing; what
 * it vouches for is as true as it was.
 *
 * @param {{
 *   run: unknown,
 *   adapter: {
 *     execute: (stepId: string, run: unknown) => Promise<{ok: boolean, error?: unknown}>,
 *     early?: (stepId: string, run: unknown, options: {signal: AbortSignal}) => Promise<{ok: boolean, error?: unknown, skipped?: boolean, inconclusive?: boolean} | null | undefined>
 *   },
 *   admission?: {withAdmission: (stepId: string, run: () => Promise<any>) => Promise<any>} | null,
 *   backendPlan?: {changes: readonly unknown[]} | null,
 *   completed?: readonly string[],
 *   onStep?: (event: {stepId: string, phase: string, [detail: string]: unknown}) => void | Promise<void>,
 *   retry?: {
 *     next: (failure: {stepId: string, error: any, attempt: number}) => {reason: string, delayMs: number, maxAttempts: number} | null,
 *     sleep: (ms: number) => Promise<void>
 *   } | null,
 *   attendedUntil?: string
 * }} options
 */
export async function executeReleaseFlow({
  run,
  adapter,
  admission = null,
  backendPlan = null,
  completed: alreadyCompleted = [],
  onStep = () => {},
  retry = null,
  attendedUntil = ATTENDED_UNTIL
}) {
  const completed = [...alreadyCompleted];
  const backendDeclared = Boolean(backendPlan?.changes?.length);
  /** Steps recorded complete because nothing declared them: not checks anybody ran. */
  const notDeclared = new Set();
  const stop = new AbortController();

  // The step whose completion opens the verdict, and the later ones the caller
  // wants answered before it is given.
  const last = STEP_IDS.indexOf(/** @type {any} */ (attendedUntil));
  const opens = Math.min(last, STEP_IDS.indexOf(ATTENDED_UNTIL));
  const gate = opens < 0 ? null : STEP_IDS[opens];
  const beyond = opens < 0 ? [] : STEP_IDS.slice(opens + 1, last + 1);
  // Nothing left to see means an earlier walk saw it all, and said so.
  let verdictGiven = ![gate, ...beyond].some(id => id && !alreadyCompleted.includes(id));

  /**
   * The early halves, started now and never awaited by the walk.
   *
   * A watcher that throws, or one that could not reach the remote, says nothing
   * about the remote work itself: only an explicit `{ok: false}` is a failure.
   * Anything less leaves the question to the step, which asks it properly when
   * its turn comes.
   */
  const early =
    typeof adapter.early === 'function'
      ? earlySteps()
          .filter(stepId => !completed.includes(stepId))
          .map(stepId => {
            /** @type {{stepId: string, failure: unknown, vouched: boolean}} */
            const task = { stepId, failure: null, vouched: false };
            Promise.resolve()
              .then(() => adapter.early?.(stepId, run, { signal: stop.signal }))
              .then(async result => {
                if (!result || stop.signal.aborted) return;
                if (result.ok === false) {
                  task.failure = result.error ?? { code: 'GATE_FAILED' };
                  // Told the moment it is known, not when the walk next looks.
                  await onStep({ stepId, phase: 'early_failed', error: task.failure });
                  return;
                }
                // Only a plain yes is one: a watcher that was kept in, or that
                // broke, has seen nothing of the remote work.
                task.vouched = result.ok === true && !result.skipped && !result.inconclusive;
                if (task.vouched) await giveVerdict(/** @type {string} */ (gate));
              })
              .catch(() => {});
            return task;
          })
      : [];
  const earlyFailure = () =>
    early.find(task => task.failure && !completed.includes(task.stepId)) ?? null;

  /**
   * Says the release can be left, once, when everything it rests on is in.
   *
   * Asked after every step that completes and whenever an early half says yes,
   * because either can be the last thing that was missing: the hosted Mac build
   * is usually proven before Windows is collected, and sometimes after -- by
   * then the walk is already inside the Mac step, waiting for the same build.
   *
   * @param {string} stepId The step the verdict is given after.
   */
  async function giveVerdict(stepId) {
    if (verdictGiven || !gate || stop.signal.aborted || earlyFailure()) return;
    if (!completed.includes(gate)) return;
    const vouched = id => early.some(task => task.stepId === id && task.vouched);
    if (!beyond.every(id => completed.includes(id) || vouched(id))) return;
    verdictGiven = true;
    await onStep({
      stepId,
      phase: 'unattended_ready',
      checks: STEP_IDS.slice(0, last + 1).filter(
        id => completed.includes(id) && !notDeclared.has(id)
      ),
      // What was taken on the word of its early half: the step is still to run.
      early: beyond.filter(id => !completed.includes(id))
    });
  }

  try {
    for (const stepId of STEP_IDS) {
      if (completed.includes(stepId)) {
        await onStep({ stepId, phase: 'skipped' });
        continue;
      }
      if (!backendDeclared && BACKEND_STEP_IDS.includes(stepId)) {
        // Nothing declared it, so there is nothing to do — and a step with
        // nothing to do is complete, not pending. Recording it keeps the
        // dependency chain intact for the steps that follow, while the adapter is
        // never called, so no server write can happen by accident.
        completed.push(stepId);
        notDeclared.add(stepId);
        await onStep({ stepId, phase: 'not_declared' });
        continue;
      }
      const step = stepDefinition(stepId);
      const execute = () => adapter.execute(stepId, run);
      let result;
      for (let attempt = 1; ; attempt += 1) {
        const lost = earlyFailure();
        if (lost)
          return {
            ok: false,
            completed,
            failedStep: lost.stepId,
            error: lost.failure,
            early: true
          };
        await onStep({ stepId, phase: 'started', attempt });
        try {
          result =
            step.heavy && admission
              ? await admission.withAdmission(stepId, execute)
              : await execute();
        } catch (error) {
          // Keep the reason the admission authority actually gave. Reporting a
          // refused capability or a stale generation as "waiting for resources"
          // would send the operator to look at memory graphs for a problem that is
          // really a broken lease.
          const subject = error instanceof Error ? error.message : String(error);
          return {
            ok: false,
            completed,
            failedStep: stepId,
            error: { code: /^[A-Z_]+(?=:)/u.exec(subject)?.[0] ?? 'RESOURCE_WAIT', subject }
          };
        }
        if (result?.ok) break;
        const again = retry?.next({ stepId, error: result?.error, attempt }) ?? null;
        if (!again) break;
        await onStep({
          stepId,
          phase: 'retry',
          attempt,
          maxAttempts: again.maxAttempts,
          delayMs: again.delayMs,
          reason: again.reason,
          error: result?.error ?? null
        });
        await retry?.sleep(again.delayMs);
      }
      if (!result?.ok)
        return {
          ok: false,
          completed,
          failedStep: stepId,
          error: result?.error ?? { code: 'GATE_FAILED' }
        };
      completed.push(stepId);
      await onStep({ stepId, phase: 'completed' });
      await giveVerdict(stepId);
    }
    return { ok: true, completed };
  } finally {
    // Whatever is still being watched is no longer being waited for.
    stop.abort();
  }
}
