import { TeamApiError } from '../../api/team';

/** Waits between the retries of a lost "the run is over" (about a minute in all). */
export const CANCEL_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000, 40_000];

/**
 * Tells the space a failed run is over, and keeps telling it while the network is down.
 *
 * The first answer is awaited, as before; when it does not come, the rest are sent in the
 * background so the next file of the queue is not held up. A final answer — a refusal included —
 * ends it: only a call that never arrived (a retryable failure) is worth repeating.
 */
export async function cancelUntilHeard(
  send: () => Promise<unknown>,
  delays: readonly number[] = CANCEL_RETRY_DELAYS_MS,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
): Promise<void> {
  const heard = (error: unknown) => error instanceof TeamApiError && !error.retryable;
  try {
    await send();
    return;
  } catch (error) {
    if (heard(error)) return;
  }
  void (async () => {
    for (const delay of delays) {
      await wait(delay);
      try {
        await send();
        return;
      } catch (error) {
        if (heard(error)) return;
      }
    }
  })();
}
