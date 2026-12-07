/**
 * One whole-video encode at a time, across every run of the agent.
 *
 * A page now hands the agent several re-stitch runs together. Almost all of a run is stream
 * copies, which share a processor well — but two kinds of step re-encode a whole video: the
 * recovery of a body whose copied tracks disagree, and the conversion of an HEVC source. Each
 * already takes every thread the power limit allows, so three at once finish no sooner than
 * three in turn; they only hold three encoders' memory at the same time on a computer that may
 * have eight gigabytes for everything. So they take turns, and everything else runs beside them.
 *
 * The wait is given up when the run is cancelled: `null` then, and the work never starts.
 */

let turn: Promise<void> = Promise.resolve();

export async function heavyEncodeTurn<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>
): Promise<T | null> {
  const before = turn;
  let release = () => {};
  turn = new Promise<void>(resolve => (release = resolve));
  try {
    // The one after this waits for `release`, which comes only once the one before has ended
    // too — a cancelled wait leaves the line in order.
    if (signal) await Promise.race([before, aborted(signal)]);
    else await before;
    if (signal?.aborted) {
      void before.then(release);
      release = () => {};
      return null;
    }
    return await work();
  } finally {
    release();
  }
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}
