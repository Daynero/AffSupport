/**
 * Long work of the program's own, done in turns with everything else it has to do.
 *
 * The program is one thread: while a loop of its own runs, nothing else does — no answer to the
 * page's «are you there», no progress of a render, no stop. The refinement of a long video ran for
 * minutes in one go, and for those minutes the page said the program was gone (beta, 2026-12-21).
 * Work given here as steps runs for a slice of time, then lets the waiting requests through, then
 * goes on; between slices it looks whether it was told to stop.
 */

/** How long the work runs before it gives way, in milliseconds: short enough not to be felt. */
export const PACED_SLICE_MS = 12;

const giveWay = () => new Promise<void>(resolve => setImmediate(resolve));

/**
 * Runs the steps to their result. Rejects with the signal's reason as soon as a slice ends after
 * the signal was aborted; the steps are then closed and do nothing more.
 */
export async function runPaced<T>(
  steps: Generator<void, T, void>,
  signal: AbortSignal,
  sliceMs: number = PACED_SLICE_MS
): Promise<T> {
  let since = performance.now();
  try {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      if (performance.now() - since < sliceMs) continue;
      await giveWay();
      signal.throwIfAborted();
      since = performance.now();
    }
  } finally {
    steps.return(undefined as never);
  }
}
