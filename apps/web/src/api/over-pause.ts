/**
 * Reads that live through a short pause of the server.
 *
 * Its functions are away for some seconds whenever they are laid out anew or restarted. A read
 * asked again a moment later is answered as if nothing happened, so a person is told only of a
 * pause that lasts. Only for what may be asked twice: a lost answer does not say whether the
 * request was carried out.
 */
import { TeamApiError } from './team';

/** Waits before a read is asked again: about forty seconds in all. */
export const OVER_PAUSE_STEPS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 12_000, 12_000];

const isPause = (error: unknown) =>
  error instanceof TeamApiError && error.code === 'TEAM_TRANSPORT_UNAVAILABLE';

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export async function overPause<T>(
  read: () => Promise<T>,
  options: { signal?: AbortSignal; steps?: readonly number[] } = {}
): Promise<T> {
  const steps = options.steps ?? OVER_PAUSE_STEPS_MS;
  for (let tries = 0; ; tries += 1) {
    try {
      return await read();
    } catch (error) {
      const ms = steps[tries];
      if (ms === undefined || !isPause(error) || options.signal?.aborted) throw error;
      await wait(ms, options.signal);
    }
  }
}
