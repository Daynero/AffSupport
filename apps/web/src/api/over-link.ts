/**
 * Work that lives through a break in the link to Soty.
 *
 * Soty restarts, updates or loses a request, and is back within seconds. A loop over files that
 * stops at the first failed request, and a read that calls itself failed, turn those seconds
 * into work the person has to notice and start again. `overLink` waits for Soty and asks again.
 *
 * Only for a request that may be sent twice: `CONNECTION_FAILED` does not say whether Soty got
 * the first one. A read may; an upload Soty recognises as the same file may; a request that
 * starts something new may only if Soty refuses the second by its own id.
 */
import { onAgentLinked } from './agent-link';

/** Long enough for an update to put Soty back, short enough that a person is told of a real loss. */
export const OVER_LINK_WAIT_MS = 60_000;
/** The page reports the link as soon as it is back; this is for the break it never noticed. */
export const OVER_LINK_LOOK_MS = 2_000;
/**
 * How many times work that had begun may be begun again. Hours of work live through a few breaks;
 * a file that brings Soty down every time must not be handed to it for ever.
 */
export const OVER_LINK_BREAKS = 5;

/** Soty was not reached, or restarted and no longer knows this page's token. */
export function isLinkBreak(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'CONNECTION_FAILED' || error.message === 'PAIRING_REQUIRED')
  );
}

/** Resolves when the link comes back or `ms` pass, whichever is first; rejects when aborted. */
export function agentLinkOr(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const done = () => {
      clearTimeout(timer);
      off();
      signal?.removeEventListener('abort', aborted);
    };
    const back = () => {
      done();
      resolve();
    };
    const aborted = () => {
      done();
      reject(abortError(signal));
    };
    const timer = setTimeout(back, ms);
    const off = onAgentLinked(back);
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

function abortError(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

/**
 * Runs `run`, and runs it again after a break in the link, until `waitMs` have passed with no
 * Soty or `OVER_LINK_BREAKS` breaks were not enough.
 */
export async function overLink<T>(
  run: () => Promise<T>,
  options: { signal?: AbortSignal; waitMs?: number } = {}
): Promise<T> {
  const waitMs = options.waitMs ?? OVER_LINK_WAIT_MS;
  let brokenAt: number | null = null;
  let breaks = 0;
  for (;;) {
    const askedAt = Date.now();
    try {
      return await run();
    } catch (error) {
      if (!isLinkBreak(error) || options.signal?.aborted) throw error;
      const now = Date.now();
      // A request that lived this long had Soty at the other end: this is another break.
      if (brokenAt === null || now - askedAt >= waitMs) {
        brokenAt = now;
        breaks += 1;
      }
      if (now - brokenAt >= waitMs || breaks > OVER_LINK_BREAKS) throw error;
      await agentLinkOr(OVER_LINK_LOOK_MS, options.signal);
    }
  }
}
