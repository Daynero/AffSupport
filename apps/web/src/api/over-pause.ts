/**
 * Reads that live through a short pause of the server.
 *
 * Its functions are away for some seconds whenever they are laid out anew or restarted. A read
 * asked again a moment later is answered as if nothing happened, so a person is told only of a
 * pause that lasts. Only for what may be asked twice: a lost answer does not say whether the
 * request was carried out.
 */
/** Waits before a read is asked again: about forty seconds in all. */
export const OVER_PAUSE_STEPS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 12_000, 12_000];

export const isPause = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'TEAM_TRANSPORT_UNAVAILABLE';

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

export async function overPause<T>(
  read: () => Promise<T>,
  {
    signal,
    steps = OVER_PAUSE_STEPS_MS,
    pause = isPause
  }: {
    signal?: AbortSignal;
    steps?: readonly number[];
    /** Whether the read is asked again after this error. */
    pause?: (error: unknown) => boolean;
  } = {}
): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await read();
    } catch (error) {
      const ms = steps[tries];
      if (ms === undefined || signal?.aborted || !pause(error)) throw error;
      await wait(ms, signal);
    }
  }
}
